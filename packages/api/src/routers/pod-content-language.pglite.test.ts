/**
 * `podContentLanguage.get` / `.set` (language packs, W2a): the ONE language
 * the pod's names are written in, through the REAL procedures on PGlite with
 * every @synap/database table. Stood in: the pod-admin check, and the
 * read-only and audit middlewares.
 *
 * Rows, each ruling out a wrong outcome:
 *  - a member, or a pod admin's KEY (an agent's, a person's API key), is
 *    refused and nothing is written (rules out "an agent switches the names
 *    everyone reads to another language");
 *  - never chosen: the read says English, not chosen (rules out an older pod
 *    whose names change before its owner chooses, decision D2);
 *  - a signed-in admin sets French: stored with who, when and from what in
 *    the same row, read back by the ONE reader every pass asks;
 *  - a language the pod does not speak is refused.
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

import { podContentLanguageRouter } from "./pod-content-language.js";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import type { Context } from "../types/context.js";
import { getDb, readPodContentLanguage } from "@synap/database";

const ADMIN = "11111111-1111-4111-8111-111111111111";
const MEMBER = "33333333-3333-4333-8333-333333333333";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

/** A signed-in person (a browser session), or a key when `keyType` is set. */
const caller = (userId: string, keyType?: string) =>
  podContentLanguageRouter.createCaller({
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

describe("podContentLanguage — the pod's ONE language of names", () => {
  it("never chosen: English, not chosen, and the reader says English", async () => {
    expect(await caller(MEMBER).get()).toEqual({
      language: "en",
      chosen: false,
      lastChange: null,
      canManage: false,
    });
    expect(await readPodContentLanguage(await getDb())).toBe("en");
  });

  it("refuses a member, an agent key and a person's API key; nothing is written", async () => {
    await expect(caller(MEMBER).set({ language: "fr" })).rejects.toThrow();
    await expect(
      caller(ADMIN, "agent").set({ language: "fr" })
    ).rejects.toThrow(/signed in to pod admin/);
    await expect(
      caller(ADMIN, "api_key").set({ language: "fr" })
    ).rejects.toThrow(/signed in to pod admin/);
    expect(await settings()).toEqual([]);
  });

  it("a signed-in admin sets French: stored with its change, read by the one reader", async () => {
    await q(
      `insert into pod_settings (settings) values ('{"consoleTheme":{"css":"x","updatedAt":"t","updatedBy":null}}'::jsonb)`
    );
    const out = await caller(ADMIN).set({ language: "fr" });
    expect(out).toMatchObject({
      language: "fr",
      chosen: true,
      lastChange: { by: ADMIN, from: "en", to: "fr" },
      canManage: true,
    });
    const [stored] = await settings();
    expect(stored).toMatchObject({
      contentLanguage: "fr",
      contentLanguageChange: { by: ADMIN, from: "en", to: "fr" },
      // The rest of the blob is kept.
      consoleTheme: { css: "x" },
    });
    expect(await readPodContentLanguage(await getDb())).toBe("fr");
    // Back to English: the change says from French.
    expect(
      (await caller(ADMIN).set({ language: "en" })).lastChange
    ).toMatchObject({ from: "fr", to: "en" });
    expect(await readPodContentLanguage(await getDb())).toBe("en");
  });

  it("refuses a language the pod does not speak", async () => {
    await expect(
      caller(ADMIN).set({ language: "de" as never })
    ).rejects.toThrow();
    expect(await settings()).toEqual([]);
  });
});
