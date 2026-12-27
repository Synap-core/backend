/**
 * NO RUN IS LOST BETWEEN ITS CLAIM AND ITS JOB.
 *
 * `fireAutomationRun` writes the run row, its exactly-once claim and its
 * `automation-execute` job in ONE transaction. A process that dies part way,
 * or a send that fails, leaves none of the three, so the caller's retry fires
 * it: exactly one run with exactly one job, for a cron slot and for an event.
 *
 * Real: the door, the claim's unique index (0230), the starter, and pg-boss
 * itself on its own schema (`getConstructionPlans`) in the same PGlite, its
 * job written through the caller's transaction (`sendIn`).
 *
 * NOT covered: two connections (PGlite is one, so a second fire waits for the
 * whole of the first, never at the unique index); postgres.js binding
 * pg-boss's insert (PGlite's driver binds it here; checked by hand on
 * Postgres 16 with every `startAfter` form).
 */
import { db } from "@synap/database";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import PgBoss from "pg-boss";
import type { PGlite } from "@electric-sql/pglite";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  return { client: null as unknown };
});

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client;
  return { ...actual, db: drizzle(client) };
});

import type { PgTable } from "drizzle-orm/pg-core";
import { pgliteTableDdl } from "@synap/database/testing/pglite-table-ddl";
import {
  automationClaims,
  automationRuns,
  automations,
} from "@synap/database/schema";
import { fireAutomationRun, type AutomationFire } from "./automation-fire.js";
import {
  AUTOMATION_EXECUTE_QUEUE,
  type AutomationStartSender,
} from "./automation-start.js";
import { sendIn } from "./send-in-transaction.js";

const client = () => h.client as PGlite;
const SPACE = randomUUID();
let boss: PgBoss;
let automationId: string;

/** pg-boss, with the moment a test makes the process die. */
const dying = (when: "before" | "after"): AutomationStartSender => ({
  async send(queue, data, options) {
    if (when === "before") throw new Error("queue down");
    await boss.send(queue, data, options as PgBoss.SendOptions);
    throw new Error("the process died before the commit");
  },
});

const slot = (): Omit<AutomationFire, "boss"> => ({
  automationId,
  runWorkspaceId: SPACE,
  triggerPayload: { type: "cron" },
  runSubjectEntityId: undefined,
  triggerConfig: {},
  claimKey: `schedule:${automationId}:1`,
  cause: null,
  tick: true,
  triggeredBy: null,
  producerAgentUserId: null,
  logContext: {},
});
const event = (id: string): Omit<AutomationFire, "boss"> => ({
  ...slot(),
  tick: undefined,
  triggerPayload: { type: "event" },
  claimKey: `${automationId}:event:${id}`,
  triggeredBy: "user-1",
  triggerEventId: id,
  durable: true,
});

/** What a fire left behind: runs, claims, and jobs a worker can take. */
async function left() {
  const all = async (sql: string) =>
    (await client().query<{ v: string }>(sql)).rows.map((r) => r.v);
  return {
    runs: await all(
      `select status as v from automation_runs order by started_at`
    ),
    claims: await all(`select owner_run_id::text as v from automation_claims`),
    jobs: await all(
      `select data->>'runId' as v from pgboss.job where name = '${AUTOMATION_EXECUTE_QUEUE}'`
    ),
  };
}

beforeAll(async () => {
  await client().exec(PgBoss.getConstructionPlans("pgboss"));
  for (const t of [automations, automationRuns, automationClaims])
    await client().exec(pgliteTableDdl(t as unknown as PgTable));
  await client().exec(`create unique index claims_once on automation_claims
    (coalesce(workspace_id, '00000000-0000-0000-0000-000000000000'::uuid), namespace, claim_key);`);
  boss = new PgBoss({
    schema: "pgboss",
    migrate: false,
    supervise: false,
    schedule: false,
    db: {
      executeSql: async (text: string, values: unknown[]) =>
        (values?.length
          ? await client().query(text, values)
          : (await client().exec(text)).at(-1)) as { rows: unknown[] },
    } as PgBoss.Db,
  });
  await boss.start();
  await boss.createQueue(AUTOMATION_EXECUTE_QUEUE);
}, 120_000);

beforeEach(async () => {
  await client().exec(
    "delete from automation_claims; delete from automation_runs; delete from automations; delete from pgboss.job;"
  );
  automationId = randomUUID();
  await client().query(
    `insert into automations (id, workspace_id, created_by, name, status, trigger_type)
     values ($1, $2, 'user-1', 'A', 'active', 'event')`,
    [automationId, SPACE]
  );
});

describe.each([
  ["a cron slot", slot],
  ["a durable event", () => event("11111111-1111-4111-8111-111111111111")],
])("%s", (_name, fire) => {
  it.each(["before", "after"] as const)(
    "whose process dies %s its job is written keeps nothing, and its retry runs it once",
    async (when) => {
      await expect(
        fireAutomationRun({ ...fire(), boss: dying(when) })
      ).rejects.toThrow();
      expect(await left()).toEqual({ runs: [], claims: [], jobs: [] });

      const out = await fireAutomationRun({ ...fire(), boss });
      expect(out.status).toBe("started");
      expect(await left()).toEqual({
        runs: ["running"],
        claims: [out.runId],
        jobs: [out.runId],
      });
    }
  );

  it("fired twice at once is one run and one job", async () => {
    const outs = await Promise.all([
      fireAutomationRun({ ...fire(), boss }),
      fireAutomationRun({ ...fire(), boss }),
    ]);
    const started = outs.filter((o) => o.status === "started");
    expect(started).toHaveLength(1);
    const after = await left();
    expect(after.jobs).toEqual([started[0]!.runId]);
    expect(after.claims).toEqual([started[0]!.runId]);
    expect(after.runs.filter((s) => s === "running")).toHaveLength(1);
  });
});

describe("the job", () => {
  it("carries what the starter sends, whole", async () => {
    const out = await fireAutomationRun({ ...slot(), boss });
    const [job] = await boss.fetch<Record<string, unknown>>(
      AUTOMATION_EXECUTE_QUEUE
    );
    expect(job!.data).toMatchObject({
      runId: out.runId,
      automationId,
      workspaceId: SPACE,
      cause: { by: "automation", chainId: out.runId, depth: 0 },
      producerAgentUserId: null,
    });
  });

  it("that could not be written (no such queue) keeps no run", async () => {
    const nowhere: AutomationStartSender = { send: async () => null };
    await expect(
      fireAutomationRun({ ...slot(), boss: nowhere })
    ).rejects.toThrow("no job was written");
    expect(await left()).toEqual({ runs: [], claims: [], jobs: [] });
  });

  it("a guard that refuses the run keeps its record and writes no job", async () => {
    await fireAutomationRun({
      ...event("one"),
      triggerEventId: undefined,
      boss,
    });
    const out = await fireAutomationRun({
      ...event("two"),
      triggerEventId: undefined,
      triggerConfig: { maxRunsPerDay: 1 },
      boss,
    });
    expect(out).toMatchObject({ status: "skipped", reason: "daily_cap" });
    const after = await left();
    expect(after.runs.sort()).toEqual(["running", "skipped"]);
    expect(after.jobs).toHaveLength(1);
  });
});

describe("sendIn", () => {
  it.each([
    ["seconds", 30],
    ["a date", new Date(Date.now() + 60_000)],
  ])("takes a delay given as %s", async (_name, startAfter) => {
    const id = await db.transaction((tx) =>
      boss.send(
        AUTOMATION_EXECUTE_QUEUE,
        { runId: "later" },
        { startAfter, db: sendIn(tx) as PgBoss.Db }
      )
    );
    const { rows } = await client().query<{ later: boolean }>(
      `select start_after > now() + interval '20 seconds' as later from pgboss.job where id = $1`,
      [id]
    );
    expect(rows).toEqual([{ later: true }]);
  });
});
