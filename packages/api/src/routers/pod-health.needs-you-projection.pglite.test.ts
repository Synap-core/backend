/**
 * `podHealth.setNeedsYouProjection`: THE write door of the pod setting
 * `needsYouProjection`, through the REAL procedures on PGlite. Stood in: the
 * pod-admin check, and the read-only and audit middlewares.
 *
 * A member, an agent's key and a person's API key are refused and nothing is
 * written; a signed-in pod admin turns it on and off, keeping other settings.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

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

import { podHealthRouter } from "./pod-health.js";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import type { Context } from "../types/context.js";

const ADMIN = "11111111-1111-4111-8111-111111111111";
const MEMBER = "33333333-3333-4333-8333-333333333333";

/** A signed-in person (a browser session), or a key when `keyType` is set. */
const caller = (userId: string, keyType?: string) =>
  podHealthRouter.createCaller({
    authenticated: true,
    userId,
    session: { id: "s-1" },
    ...(keyType ? { keyType } : {}),
  } as unknown as Context);

const settings = async () =>
  (
    await h.client!.query<{ settings: Record<string, unknown> }>(
      `select settings from pod_settings`
    )
  ).rows.map((r) => r.settings);

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  h.admins.add(ADMIN);
});

describe("podHealth.setNeedsYouProjection", () => {
  it("refuses a member and any key; a signed-in pod admin turns it on and off", async () => {
    for (const refused of [
      caller(MEMBER),
      caller(ADMIN, "agent"),
      caller(ADMIN, "api_key"),
    ]) {
      await expect(
        refused.setNeedsYouProjection({ enabled: true })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    expect(await settings()).toEqual([]);
    await h.client!.query(
      `insert into pod_settings (id, settings) values ($1, $2::jsonb)`,
      [randomUUID(), JSON.stringify({ presence: { mode: "enforce" } })]
    );
    expect(await caller(ADMIN).needsYouProjection()).toEqual({
      enabled: false,
      lastRun: null,
    });
    for (const enabled of [true, false]) {
      await caller(ADMIN).setNeedsYouProjection({ enabled });
      expect(await settings()).toEqual([
        { presence: { mode: "enforce" }, needsYouProjection: enabled },
      ]);
      expect(await caller(ADMIN).needsYouProjection()).toEqual({
        enabled,
        lastRun: null,
      });
    }
  });

  it("states the last comparison, made before its repair", async () => {
    await h.client!.query(`update pod_settings set settings = $1::jsonb`, [
      JSON.stringify({
        needsYouShadow: {
          compared: { at: "2026-12-30T10:00:00Z", differences: 3 },
        },
      }),
    ]);
    expect((await caller(ADMIN).needsYouProjection()).lastRun).toEqual({
      at: "2026-12-30T10:00:00Z",
      differences: 3,
    });
  });
});
