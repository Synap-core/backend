/**
 * `transcription.settings` / `transcription.setSettings` (WP6 S1): the
 * dictation engines' order and the cloud switch, through the REAL procedures
 * on PGlite with every @synap/database table. Stood in: the pod-admin check,
 * and the read-only and audit middlewares.
 *
 * Rows, each ruling out a wrong outcome:
 *  - a member, or a pod admin's KEY, is refused and nothing is written
 *    (rules out "an agent decides where the pod's audio may go");
 *  - a signed-in admin's order lands in `pod_settings.transcription`,
 *    normalised, and reads back for a member, who may not manage it;
 *  - a reorder keeps a stored id the sender did not send (rules out "a
 *    reorder by one admin drops the engine only another person sees");
 *  - the switch alone leaves the order; other settings on the row survive.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  admins: new Set<string>(),
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  const mocked = { ...actual, getDb: async () => db };
  Object.defineProperty(mocked, "db", { get: () => db, enumerable: true });
  return mocked;
});
vi.mock("../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodAdmin: vi.fn(async (userId: string) => h.admins.has(userId)),
}));
vi.mock("../middleware/read-only-guard.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { readOnlyGuardMiddleware: t.middleware(({ next }) => next()) };
});
vi.mock("../middleware/audit-log.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { auditLogMiddleware: t.middleware(({ next }) => next()) };
});

import { transcriptionRouter } from "./transcription.js";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import type { Context } from "../types/context.js";

const ADMIN = "11111111-1111-4111-8111-111111111111";
const MEMBER = "33333333-3333-4333-8333-333333333333";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

/** A signed-in person (a browser session), or a key when `keyType` is set. */
const caller = (userId: string, keyType?: string) =>
  transcriptionRouter.createCaller({
    authenticated: true,
    userId,
    session: { id: "s-1" },
    ...(keyType ? { keyType } : {}),
  } as unknown as Context);

const settings = async () =>
  (
    await q<{ settings: Record<string, unknown> }>(
      `select settings from pod_settings`
    )
  ).map((r) => r.settings);

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  h.admins.add(ADMIN);
});

afterEach(async () => {
  await q(`delete from pod_settings`);
});

describe("transcription.setSettings — the governed door", () => {
  it("refuses a member, an agent key and a person's API key; nothing is written", async () => {
    await expect(
      caller(MEMBER).setSettings({ allowCloud: false })
    ).rejects.toThrow();
    await expect(
      caller(ADMIN, "agent").setSettings({ allowCloud: false })
    ).rejects.toThrow(/signed in to pod admin/);
    await expect(
      caller(ADMIN, "api_key").setSettings({ allowCloud: false })
    ).rejects.toThrow(/signed in to pod admin/);
    expect(await settings()).toEqual([]);
  });

  it("refuses an empty change and a malformed id", async () => {
    await expect(caller(ADMIN).setSettings({})).rejects.toThrow();
    await expect(
      caller(ADMIN).setSettings({ order: ["groq"] })
    ).rejects.toThrow();
    expect(await settings()).toEqual([]);
  });

  it("nothing stored: no order, cloud allowed; a member reads it and may not manage it", async () => {
    expect(await caller(MEMBER).settings()).toMatchObject({
      order: [],
      allowCloud: true,
      changedBy: null,
      canManage: false,
    });
  });

  it("a signed-in admin's order is stored once per id and reads back", async () => {
    const out = await caller(ADMIN).setSettings({
      order: ["provider:openai", "provider:groq", "provider:openai"],
    });
    expect(out).toMatchObject({
      order: ["provider:openai", "provider:groq"],
      allowCloud: true,
      changedBy: ADMIN,
      canManage: true,
    });
    const [stored] = await settings();
    expect(stored!.transcription).toMatchObject({
      order: ["provider:openai", "provider:groq"],
      allowCloud: true,
      changedBy: ADMIN,
    });
    expect(await caller(MEMBER).settings()).toMatchObject({
      order: ["provider:openai", "provider:groq"],
      canManage: false,
    });
  });

  it("a reorder keeps a stored id the sender did not send, after theirs", async () => {
    await caller(ADMIN).setSettings({
      order: ["tool:media-transcribe", "provider:groq", "provider:openai"],
    });
    const out = await caller(ADMIN).setSettings({
      order: ["provider:openai", "provider:groq"],
    });
    expect(out.order).toEqual([
      "provider:openai",
      "provider:groq",
      "tool:media-transcribe",
    ]);
  });

  it("the switch alone leaves the order; other settings on the row survive", async () => {
    await q(
      `insert into pod_settings (id, settings) values (gen_random_uuid(), $1::jsonb)`,
      [JSON.stringify({ holdResumeEvaluation: "off" })]
    );
    await caller(ADMIN).setSettings({ order: ["provider:groq"] });
    const out = await caller(ADMIN).setSettings({ allowCloud: false });
    expect(out).toMatchObject({ order: ["provider:groq"], allowCloud: false });
    const [stored] = await settings();
    expect(stored!.holdResumeEvaluation).toBe("off");
    expect(stored!.transcription).toMatchObject({ allowCloud: false });
  });
});
