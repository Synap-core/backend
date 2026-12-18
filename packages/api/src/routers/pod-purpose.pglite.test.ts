/**
 * `podPurpose.get` / `podPurpose.set` (R4 wave 1): what this pod is for,
 * through the REAL procedures on PGlite with every @synap/database table.
 * Stood in: the pod-admin check, and the read-only and audit middlewares.
 *
 * Rows, each ruling out a wrong outcome:
 *  - a member, or a pod admin's KEY (an agent's, a person's API key), is
 *    refused and nothing is written (rules out "an agent changes what the
 *    pod is for, and so which of its own writes get reviewed");
 *  - a signed-in pod admin sets a team pod: it lands in `pod_settings`, the
 *    read gives the team's line, and the MCP door's read sees it at once
 *    (rules out "a stale cache keeps telling AIs the old purpose");
 *  - a team pod with no name is refused (rules out a team line naming no one);
 *  - unset: the read says so and offers a suggestion from the pod's facts
 *    (a handed-over pod is offered as team), never applied.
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

import { podPurposeRouter } from "./pod-purpose.js";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import type { Context } from "../types/context.js";
import {
  invalidatePodPurposeCache,
  podScopeForInstructions,
} from "../services/pod-purpose/pod-purpose.js";

const ADMIN = "11111111-1111-4111-8111-111111111111";
const MEMBER = "33333333-3333-4333-8333-333333333333";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

/** A signed-in person (a browser session), or a key when `keyType` is set. */
const caller = (userId: string, keyType?: string) =>
  podPurposeRouter.createCaller({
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
  invalidatePodPurposeCache();
});

describe("podPurpose.set — the governed door", () => {
  it("refuses a member, an agent key and a person's API key; nothing is written", async () => {
    await expect(
      caller(MEMBER).set({ kind: "team", subjectName: "Sillage" })
    ).rejects.toThrow();
    await expect(
      caller(ADMIN, "agent").set({ kind: "team", subjectName: "Sillage" })
    ).rejects.toThrow(/signed in to pod admin/);
    await expect(
      caller(ADMIN, "api_key").set({ kind: "team", subjectName: "Sillage" })
    ).rejects.toThrow(/signed in to pod admin/);
    expect(await settings()).toEqual([]);
  });

  it("a signed-in admin sets a team pod: stored, read back, and the MCP door sees it at once", async () => {
    // The MCP door read first, so a cached "unset" would be what goes stale.
    expect((await podScopeForInstructions()).kind).toBe("unset");

    const out = await caller(ADMIN).set({
      kind: "team",
      subjectName: "  Sillage\n",
      source: "onboarding",
    });
    expect(out.purpose).toMatchObject({
      kind: "team",
      subject: { name: "Sillage" },
      setBy: ADMIN,
      source: "onboarding",
    });
    expect(out.scope.line).toMatch(/^This is the Sillage team pod/);

    const [stored] = await settings();
    expect(stored!.purpose).toMatchObject({
      kind: "team",
      subject: { name: "Sillage" },
    });
    expect((await podScopeForInstructions()).line).toMatch(
      /^This is the Sillage team pod/
    );
    expect(await caller(MEMBER).get()).toMatchObject({
      purpose: { kind: "team" },
      canManage: false,
    });
  });

  it("a team pod must name who it serves", async () => {
    await expect(
      caller(ADMIN).set({ kind: "team", subjectName: "  " })
    ).rejects.toThrow(/names the company or project/);
    expect(await settings()).toEqual([]);
  });

  it("other settings on the row survive a change of purpose", async () => {
    await q(
      `insert into pod_settings (id, settings) values (gen_random_uuid(), $1::jsonb)`,
      [JSON.stringify({ holdResumeEvaluation: "off" })]
    );
    await caller(ADMIN).set({ kind: "personal" });
    const [stored] = await settings();
    expect(stored).toMatchObject({
      holdResumeEvaluation: "off",
      purpose: { kind: "personal" },
    });
  });
});

describe("podPurpose.get — unset", () => {
  it("says unset and suggests personal on a pod never handed over", async () => {
    const out = await caller(ADMIN).get();
    expect(out).toMatchObject({
      purpose: null,
      suggested: "personal",
      canManage: true,
      scope: { kind: "unset" },
    });
    expect(await settings()).toEqual([]);
  });

  it("suggests team on a handed-over pod (managedBy), and applies nothing", async () => {
    await q(
      `insert into pod_settings (id, settings) values (gen_random_uuid(), $1::jsonb)`,
      [JSON.stringify({ managedBy: { userId: ADMIN, since: "2026-12-15" } })]
    );
    const out = await caller(ADMIN).get();
    expect(out).toMatchObject({ purpose: null, suggested: "team" });
    const [stored] = await settings();
    expect(stored).not.toHaveProperty("purpose");
  });
});
