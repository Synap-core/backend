/**
 * Inbound webhook sources (0362) on a real `webhook_subscriptions` table
 * (PGlite, with the migration's own CHECK and unique index):
 *   - a source is an `inbound` row with no url and no event types; its secret
 *     comes back ONCE (create, replace), never from a list, and is kept in
 *     the creator's vault, never on the row (0562: the vault cases live in
 *     `inbound-source.vault.pglite.test.ts`);
 *   - one source per (space, name): a second create is a 409;
 *   - an automation's DECLARED source (`triggerConfig.webhookSource.name`)
 *     binds to the space's source of that name when it exists, and NEVER
 *     creates one (a source is a person's credential);
 *   - a person creating the source binds every automation of the space that
 *     declared its name (unbound, or bound to a deleted twin) and is theirs
 *     (or their agent's) — and nothing in another space, on another trigger
 *     type, or another member's.
 */
import { describe, it, expect, vi, beforeAll } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

vi.setConfig({ testTimeout: 120_000 });

const h = vi.hoisted(() => {
  // A source's secret goes into the vault, which encrypts with this key.
  process.env.VAULT_SERVER_KEY = "ef".repeat(32);
  return {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
  };
});

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return { ...actual, db: drizzle(client, { schema }) };
});

import {
  bindDeclaredWebhookSource,
  createInboundWebhookSource,
  listInboundWebhookSources,
  rotateInboundWebhookSecret,
} from "./inbound-source.js";
import * as schema from "@synap/database/schema";
import { pgliteSchemaDdl } from "../../__tests__/pglite-ddl.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const migration = (file: string) =>
  readFileSync(resolve(HERE, "../../../../database/migrations", file), "utf8");

const WS1 = "00000000-0000-4000-8000-0000000000a1";
const WS2 = "00000000-0000-4000-8000-0000000000a2";

beforeAll(async () => {
  process.env.PUBLIC_URL = "https://pod.example.test/";
  await h.client!.exec(
    pgliteSchemaDdl([
      schema.webhookSubscriptions,
      schema.secrets,
      schema.automations,
      schema.users,
    ])
  );
  // The source's creator and their agent: an automation either owns binds.
  await h.client!.exec(
    `INSERT INTO users (id, email, user_type, created_by_user_id) VALUES
       ('u-1', 'u1@x.test', 'human', null),
       ('u-2', 'u2@x.test', 'human', null),
       ('agent-of-u-1', 'a1@x.test', 'agent', 'u-1')`
  );
  // The CHECKs and the one-source-per-name index, as the migrations write them.
  await h.client!.exec(migration("0362_webhook_subscriptions_direction.sql"));
  await h.client!.exec(migration("0562_webhook_subscriptions_secret_ref.sql"));
});

const row = async (id: string) =>
  (
    await h.client!.query<{
      direction: string;
      url: string | null;
      event_types: string[];
      secret: string | null;
      secret_ref: string | null;
      user_id: string;
    }>(
      `SELECT direction, url, event_types, secret, secret_ref, user_id FROM webhook_subscriptions WHERE id = $1`,
      [id]
    )
  ).rows[0]!;

describe("inbound webhook sources", () => {
  it("creates an inbound row with no url; the secret comes back once, the list never carries it", async () => {
    const { source, secret } = await createInboundWebhookSource({
      userId: "u-1",
      workspaceId: WS1,
      name: "  GitHub ",
    });
    expect(source).toMatchObject({
      name: "GitHub",
      workspaceId: WS1,
      active: true,
      inboundPath: `/api/webhooks/inbound/${source.id}`,
      inboundUrl: `https://pod.example.test/api/webhooks/inbound/${source.id}`,
    });
    expect(secret).toMatch(/^[0-9a-f]{64}$/);
    expect(await row(source.id)).toEqual({
      direction: "inbound",
      url: null,
      event_types: [],
      secret: null,
      secret_ref: expect.stringMatching(/^vault:\/\//),
      user_id: "u-1",
    });
    const listed = await listInboundWebhookSources(WS1);
    expect(listed.map((s) => s.id)).toContain(source.id);
    expect(JSON.stringify(listed)).not.toContain(secret);
  });

  it("a second source with the same name in the space is a 409", async () => {
    await expect(
      createInboundWebhookSource({
        userId: "u-1",
        workspaceId: WS1,
        name: "github",
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("replacing the secret returns a new one once; another space cannot reach the row", async () => {
    const [source] = await listInboundWebhookSources(WS1);
    const ref = (await row(source!.id)).secret_ref!;
    const sealed = async () =>
      (
        await h.client!.query<{ encrypted_data: string }>(
          `SELECT encrypted_data FROM secrets WHERE id = $1`,
          [ref.replace(/^vault:\/\//, "")]
        )
      ).rows[0]!.encrypted_data;
    const before = await sealed();
    await expect(
      rotateInboundWebhookSecret({ id: source!.id, workspaceId: WS2 })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await sealed()).toBe(before);
    await rotateInboundWebhookSecret({ id: source!.id, workspaceId: WS1 });
    expect(await sealed()).not.toBe(before);
    expect((await row(source!.id)).secret_ref).toBe(ref);
  });
});

const autoRow = async (id: string) =>
  (
    await h.client!.query<{
      trigger_config: Record<string, unknown>;
      version: number;
    }>(`SELECT trigger_config, version FROM automations WHERE id = $1`, [id])
  ).rows[0]!;

describe("an automation's declared source", () => {
  const A = {
    unbound: "00000000-0000-4000-8000-0000000000b1",
    stale: "00000000-0000-4000-8000-0000000000b2",
    otherSpace: "00000000-0000-4000-8000-0000000000b3",
    otherTrigger: "00000000-0000-4000-8000-0000000000b4",
    otherName: "00000000-0000-4000-8000-0000000000b5",
    ownAgent: "00000000-0000-4000-8000-0000000000b6",
    otherOwner: "00000000-0000-4000-8000-0000000000b7",
  };

  beforeAll(async () => {
    for (const [id, ws, type, config, owner] of [
      [A.unbound, WS2, "webhook", { webhookSource: { name: "CI" } }, "u-1"],
      [
        A.stale,
        WS2,
        "webhook",
        {
          webhookSource: { name: "ci" },
          webhookSubscriptionId: "00000000-0000-4000-8000-00000000dead",
        },
        "u-1",
      ],
      [A.otherSpace, WS1, "webhook", { webhookSource: { name: "CI" } }, "u-1"],
      [A.otherTrigger, WS2, "event", { webhookSource: { name: "CI" } }, "u-1"],
      [
        A.otherName,
        WS2,
        "webhook",
        { webhookSource: { name: "Forms" } },
        "u-1",
      ],
      [
        A.ownAgent,
        WS2,
        "webhook",
        { webhookSource: { name: "CI" } },
        "agent-of-u-1",
      ],
      [A.otherOwner, WS2, "webhook", { webhookSource: { name: "CI" } }, "u-2"],
    ] as const) {
      await h.client!.query(
        `INSERT INTO automations (id, workspace_id, trigger_type, trigger_config, created_by) VALUES ($1,$2,$3,$4::jsonb,$5)`,
        [id, ws, type, JSON.stringify(config), owner]
      );
    }
  });

  const declare = (name: unknown, over: Record<string, unknown> = {}) =>
    bindDeclaredWebhookSource({
      workspaceId: WS2,
      triggerType: "webhook",
      triggerConfig: { webhookSource: { name }, keep: 1 },
      ...over,
    });

  it("binds to nothing — and creates nothing — while the space has no such source", async () => {
    const out = await declare("CI");
    expect(out).toEqual({
      triggerConfig: { webhookSource: { name: "CI" }, keep: 1 },
      source: null,
    });
    expect(
      (await listInboundWebhookSources(WS2)).map((s) => s.name)
    ).not.toContain("CI");
  });

  it("a person creating the source binds their own automations of the space that declared it, nothing else", async () => {
    const { source, boundAutomations } = await createInboundWebhookSource({
      userId: "u-1",
      workspaceId: WS2,
      name: "CI",
    });
    expect(boundAutomations).toBe(3);
    for (const id of [A.unbound, A.stale, A.ownAgent]) {
      const r = await autoRow(id);
      expect(r.trigger_config.webhookSubscriptionId, id).toBe(source.id);
      expect(r.version, id).toBe(2);
    }
    // Another member's automation is theirs to bind (by saving it).
    for (const id of [
      A.otherSpace,
      A.otherTrigger,
      A.otherName,
      A.otherOwner,
    ]) {
      const r = await autoRow(id);
      expect(r.trigger_config.webhookSubscriptionId, id).toBeUndefined();
      expect(r.version, id).toBe(1);
    }
  });

  it("then an install (any case of the name) binds to that same source", async () => {
    const [ci] = (await listInboundWebhookSources(WS2)).filter(
      (s) => s.name === "CI"
    );
    const out = await declare("ci");
    expect(out.source?.id).toBe(ci!.id);
    expect(out.triggerConfig).toEqual({
      webhookSource: { name: "ci" },
      keep: 1,
      webhookSubscriptionId: ci!.id,
    });
  });

  it("a config that declares nothing is returned as is", async () => {
    const config = { webhookSubscriptionId: "x" };
    const out = await bindDeclaredWebhookSource({
      workspaceId: WS2,
      triggerType: "webhook",
      triggerConfig: config,
    });
    expect(out).toEqual({ triggerConfig: config, source: null });
  });

  it.each([
    ["a malformed declaration", () => declare(""), /webhookSource must be/],
    [
      "a non-webhook trigger",
      () => declare("CI", { triggerType: "event" }),
      /read only by a `webhook` trigger/,
    ],
    [
      "an automation with no space",
      () => declare("CI", { workspaceId: null }),
      /needs a space/,
    ],
  ])("refuses %s", async (_label, call, reason) => {
    await expect(call()).rejects.toThrow(reason);
  });
});
