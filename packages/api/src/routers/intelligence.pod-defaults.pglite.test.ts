/**
 * `intelligence.setPodDefaults` / `getPodDefaults` driven through the REAL
 * procedures on PGlite.
 *
 * What this pins: the door PATCHES `intelligenceDefaults` instead of replacing
 * it, so saving ONE field never clears its siblings. The previous body did
 * `settings || { intelligenceDefaults: input }`, which replaced the whole
 * object — a partial save silently dropped every key it did not mention.
 * (Found while adding a key here; the key itself, a TypeSafe-only consent
 * flag, was withdrawn on 2026-09-20 — provider choice is an operator decision,
 * uniform across providers — but the patch semantics it exposed are the real
 * regression guard and stay.)
 *
 * Also pinned (W4, founder 28 Nov 2026): the embedding model is saved only
 * when one of the pod's enabled providers with a key lists it AND its vectors
 * match the stored ones; a refused choice stores nothing. What was saved is
 * read back through the REAL readers the embedding callers use
 * (`readPodEmbeddingModel`, `readPodVisionModelPreference`). Chat and reasoning
 * defaults are gone: an old row's keys are not returned.
 *
 * Stubbed: `db` → a PGlite drizzle over `pod_settings` + `ai_providers`;
 * `isPodAdmin` → true (the admin gate is not what this test is about).
 */

import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  h.db = drizzle(client);
  return { ...actual, db: h.db, getDb: async () => h.db };
});

vi.mock("../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodAdmin: async () => true,
}));

vi.mock("../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: async () => false,
}));

import { intelligenceRouter } from "./intelligence.js";
import { readPodVisionModelPreference } from "../services/intake/pod-vision-preference.js";
import { readPodEmbeddingModel } from "@synap/database";

const caller = () =>
  intelligenceRouter.createCaller({
    authenticated: true,
    userId: "admin-1",
  } as never);

/** Read back through the REAL capture-side reader, not the router's own echo. */
const storedVisionModel = () =>
  readPodVisionModelPreference(
    h.db as Parameters<typeof readPodVisionModelPreference>[0]
  );

const storedEmbeddingModel = () =>
  readPodEmbeddingModel(h.db as Parameters<typeof readPodEmbeddingModel>[0]);

const TIERS = {
  embeddingModelId: null,
  visionModelId: "vision-y",
};

/** One provider row of this pod (enabled, with a key unless said). */
async function addProvider(
  providerId: string,
  models: string[],
  opts: { enabled?: boolean; key?: string | null } = {}
) {
  await h.client!.query(
    `insert into ai_providers (provider_id, name, enabled, encrypted_api_key, models) values ($1, $2, $3, $4, $5::jsonb)`,
    [
      providerId,
      providerId,
      opts.enabled ?? true,
      opts.key === undefined ? "enc:key" : opts.key,
      JSON.stringify(models.map((id) => ({ id }))),
    ]
  );
}

describe("intelligence.setPodDefaults — patch, never replace (real door, PGlite)", () => {
  beforeAll(async () => {
    await h.client!.exec(
      `create table pod_settings (id uuid primary key default gen_random_uuid(), settings jsonb not null default '{}'::jsonb, created_at timestamptz not null default now(), updated_at timestamptz not null default now());
       create table ai_providers (id uuid primary key default gen_random_uuid(), provider_id text not null unique, name text not null, enabled boolean not null default true, encrypted_api_key text, models jsonb not null default '[]'::jsonb);`
    );
  });
  beforeEach(async () => {
    await h.client!.exec(`delete from pod_settings; delete from ai_providers;`);
  });

  it("first write on an empty pod (insert path) stores what was sent", async () => {
    await caller().setPodDefaults(TIERS);
    expect(await storedVisionModel()).toBe("vision-y");
    expect((await caller().getPodDefaults()).defaults).toMatchObject(TIERS);
  });

  it("a PARTIAL save keeps the keys it did not mention", async () => {
    // The discriminating row: with the old replace-the-object body, this
    // second call dropped visionModelId entirely.
    await addProvider("mine", ["text-embedding-3-small"]);
    await caller().setPodDefaults(TIERS);
    await caller().setPodDefaults({
      embeddingModelId: "mine/text-embedding-3-small",
    });
    expect((await caller().getPodDefaults()).defaults).toMatchObject({
      ...TIERS,
      embeddingModelId: "mine/text-embedding-3-small",
    });
    expect(await storedVisionModel()).toBe("vision-y");
  });

  it("an explicit null CLEARS that key without touching the others", async () => {
    await addProvider("mine", ["text-embedding-3-small"]);
    await caller().setPodDefaults({
      embeddingModelId: "mine/text-embedding-3-small",
      visionModelId: "vision-y",
    });
    await caller().setPodDefaults({ visionModelId: null });
    expect(await storedVisionModel()).toBeUndefined();
    expect(await storedEmbeddingModel()).toBe("mine/text-embedding-3-small");
  });

  it("an old row's chat and reasoning defaults are answered as null, never the stored value", async () => {
    await h.client!.exec(
      `insert into pod_settings (settings) values ('{"intelligenceDefaults":{"chatModelId":"chat-x","reasoningModelId":"r-x","visionModelId":"vision-y"}}'::jsonb);`
    );
    expect((await caller().getPodDefaults()).defaults).toEqual({
      embeddingModelId: null,
      visionModelId: "vision-y",
      chatModelId: null,
      reasoningModelId: null,
    });
  });
});

describe("intelligence.setPodDefaults — the embedding model (BYOK, real door, PGlite)", () => {
  beforeEach(async () => {
    await h.client!.exec(`delete from pod_settings; delete from ai_providers;`);
  });

  it("saves <providerId>/text-embedding-3-small of the pod's own provider, and the embedding callers read it", async () => {
    await addProvider("my-openrouter", ["openai/text-embedding-3-small"]);
    await caller().setPodDefaults({
      embeddingModelId: "my-openrouter/openai/text-embedding-3-small",
    });
    expect(await storedEmbeddingModel()).toBe(
      "my-openrouter/openai/text-embedding-3-small"
    );
  });

  it("unset: the callers read no model (the IS default, as before)", async () => {
    await caller().setPodDefaults({ visionModelId: "vision-y" });
    expect(await storedEmbeddingModel()).toBeUndefined();
  });

  it("refuses a model whose vectors are another size than the stored ones, and stores nothing", async () => {
    await addProvider("mine", ["text-embedding-3-large"]);
    await expect(
      caller().setPodDefaults({
        embeddingModelId: "mine/text-embedding-3-large",
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("1536"),
    });
    expect(await storedEmbeddingModel()).toBeUndefined();
  });

  it("refuses a model no provider that is on and has a key lists", async () => {
    await addProvider("off", ["text-embedding-3-small"], { enabled: false });
    await addProvider("keyless", ["text-embedding-3-small"], { key: null });
    for (const embeddingModelId of [
      "off/text-embedding-3-small",
      "keyless/text-embedding-3-small",
    ]) {
      await expect(
        caller().setPodDefaults({ embeddingModelId })
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    expect(await storedEmbeddingModel()).toBeUndefined();
  });
});
