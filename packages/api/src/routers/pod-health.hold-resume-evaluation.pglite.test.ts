/**
 * `podHealth.setHoldResumeEvaluation` / `podHealth.holdResumeEvaluation`:
 * THE write door of the pod setting `holdResumeEvaluation` (W-off, founder
 * decision F3), through the REAL procedures on PGlite with every
 * @synap/database table and the REAL switch (`holdResumeSwitch`, read from
 * the health metric's readings). Stood in: the pod-admin check, and the
 * read-only and audit middlewares.
 *
 * Rows, each ruling out a wrong outcome:
 *  - a member, or a pod admin's KEY (an agent's, a person's API key), is
 *    refused and nothing is written (rules out "any admin caller flips how
 *    paused work resumes");
 *  - a signed-in pod admin asks `off`: the value AND who/when/from land in
 *    one row, and the worker's own reader sees `off`;
 *  - asked is not off: with no clean week of readings it stays ON, and the
 *    answer says why; with one, it is off (rules out "the door IS the
 *    switch");
 *  - asking what is already asked writes nothing; `on` takes it back.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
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
import {
  HOLDS_WITHOUT_WAIT_METRIC,
  HOLD_RESUME_OFF_CLEAN_DAYS,
  readHoldResumeEvaluation,
  resetHoldResumeSwitchForTests,
} from "@synap/jobs/workers/hold-resume.js";

const ADMIN = "11111111-1111-4111-8111-111111111111";
const MEMBER = "33333333-3333-4333-8333-333333333333";
const DAY = 86_400_000;

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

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
    await q<{ settings: Record<string, unknown> }>(
      `select settings from pod_settings`
    )
  ).map((r) => r.settings);

/** One 0 a day of the holds-without-wait metric, the oldest 8 days back. */
async function cleanWeek(now = new Date()) {
  for (let d = 0; d <= HOLD_RESUME_OFF_CLEAN_DAYS; d++) {
    await q(
      `insert into health_snapshots (id, metric_key, section, value, exact, mark, reason, detail, at)
       values ($1, $2, 'work', 0, true, 'ok', 'r', '{}'::jsonb, $3)`,
      [
        randomUUID(),
        HOLDS_WITHOUT_WAIT_METRIC,
        new Date(now.getTime() - (d + 0.01) * DAY).toISOString(),
      ]
    );
  }
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  h.admins.add(ADMIN);
});

afterEach(async () => {
  await q(`delete from pod_settings`);
  await q(`delete from health_snapshots`);
  resetHoldResumeSwitchForTests();
});

describe("podHealth.setHoldResumeEvaluation — the governed door", () => {
  it("a member, or a pod admin's key, is refused; nothing is written", async () => {
    await expect(
      caller(MEMBER).setHoldResumeEvaluation({ choice: "off" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      caller(ADMIN, "agent").setHoldResumeEvaluation({ choice: "off" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      caller(ADMIN, "api_key").setHoldResumeEvaluation({ choice: "off" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await settings()).toEqual([]);
    expect(await readHoldResumeEvaluation()).toBeNull();
  });

  it("a signed-in pod admin asks off: the value and who/when land in one row; asked is not off until the clean week", async () => {
    // Another setting already there is kept.
    await q(`insert into pod_settings (id, settings) values ($1, $2::jsonb)`, [
      randomUUID(),
      JSON.stringify({ presence: { mode: "enforce" } }),
    ]);
    const out = await caller(ADMIN).setHoldResumeEvaluation({ choice: "off" });
    expect(out).toMatchObject({
      changed: true,
      asked: "off",
      off: false,
      code: "too_young",
      reason: expect.stringContaining("has not been read"),
      lastChange: { by: ADMIN, from: "on", to: "off" },
    });
    const [row] = await settings();
    expect(row).toMatchObject({
      presence: { mode: "enforce" },
      holdResumeEvaluation: "off",
      holdResumeEvaluationChange: { by: ADMIN, from: "on", to: "off" },
    });
    // The worker's own reader sees the ask.
    expect(await readHoldResumeEvaluation()).toBe("off");

    // With a clean week, the same ask IS off.
    await cleanWeek();
    expect(await caller(ADMIN).holdResumeEvaluation()).toMatchObject({
      asked: "off",
      off: true,
      code: "clean",
    });
  });

  it("asking again writes nothing; `on` takes it back", async () => {
    await caller(ADMIN).setHoldResumeEvaluation({ choice: "off" });
    const [first] = await settings();
    const again = await caller(ADMIN).setHoldResumeEvaluation({
      choice: "off",
    });
    expect(again.changed).toBe(false);
    expect((await settings())[0]).toEqual(first);

    await cleanWeek();
    const back = await caller(ADMIN).setHoldResumeEvaluation({ choice: "on" });
    expect(back).toMatchObject({
      changed: true,
      asked: "on",
      off: false,
      lastChange: { from: "off", to: "on" },
    });
    expect(await readHoldResumeEvaluation()).toBe("on");
  });

  it("no row yet: the door creates it; a raw stored `OFF ` reads as asked off", async () => {
    await caller(ADMIN).setHoldResumeEvaluation({ choice: "off" });
    expect(await settings()).toHaveLength(1);
    await q(`update pod_settings set settings = $1::jsonb`, [
      JSON.stringify({ holdResumeEvaluation: " OFF " }),
    ]);
    expect(await caller(ADMIN).holdResumeEvaluation()).toMatchObject({
      asked: "off",
      lastChange: null,
    });
    expect(
      (await caller(ADMIN).setHoldResumeEvaluation({ choice: "off" })).changed
    ).toBe(false);
  });
});
