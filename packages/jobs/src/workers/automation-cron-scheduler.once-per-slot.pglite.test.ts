/**
 * ONE SCHEDULED SLOT STARTS ONE RUN.
 *
 * The scheduler inserted the run row itself and moved `nextRunAt` with no
 * compare-and-set: two overlapping ticks both saw the due slot and both
 * started it. It now fires through THE run-creation door
 * (`fireAutomationRun`, claim `schedule:<automationId>:<slotMs>`) and moves
 * `nextRunAt` only while the row still holds the slot it read.
 *
 * Real: the scheduler, the fire door, its claim, daily cap and starter, on
 * PGlite. Replaced: the queue (recorded). NOT covered: two processes on a
 * real Postgres (PGlite is one connection, so the overlap is interleaved
 * statements); a run that fails and releases its claim before the slower tick
 * claims.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  return {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    sent: [] as Array<{ queue: string; data: Record<string, any> }>,
    sendFails: false,
  };
});

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return { ...actual, db: drizzle(client, { schema }) };
});
vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    getBoss: () => ({
      send: async (queue: string, data: Record<string, any>) => {
        if (h.sendFails) throw new Error("queue down");
        h.sent.push({ queue, data });
        return "job";
      },
    }),
  };
});

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { pgliteTableDdl } from "@synap/database/testing/pglite-table-ddl";
import * as schema from "@synap/database/schema";
import { handleAutomationCronScheduler } from "./automation-cron-scheduler.js";

const OWNER = randomUUID();
const SPACE = randomUUID();
// Microseconds on purpose: the column keeps them, the JS Date the scheduler
// reads does not.
const SLOT = "2026-01-05 09:00:00.123456+00";
const SLOT_MS = Date.parse("2026-01-05T09:00:00.123Z");

async function dueAutomation(
  over: { workspaceId?: string | null; config?: object } = {}
): Promise<string> {
  const id = randomUUID();
  await h.client!.query(
    `insert into automations (id, name, workspace_id, created_by, status, trigger_type, trigger_config, flow_definition, next_run_at)
     values ($1, 'Morning', $2, $3, 'active', 'cron', $4::jsonb, '{"nodes":[],"edges":[]}'::jsonb, $5)`,
    [
      id,
      over.workspaceId === undefined ? SPACE : over.workspaceId,
      OWNER,
      JSON.stringify({ expression: "0 9 * * *", ...over.config }),
      SLOT,
    ]
  );
  return id;
}

const rows = async <T>(sql: string, params: unknown[] = []) =>
  (await h.client!.query<T>(sql, params)).rows;
const runsOf = (id: string) =>
  rows<{ status: string; error_message: string | null }>(
    `select status, error_message from automation_runs where automation_id = $1 order by status`,
    [id]
  );
/** How many times `next_run_at` changed, and where it is now. */
const slotOf = async (id: string) => ({
  moves: (await rows(`select 1 from slot_moves where id = $1`, [id])).length,
  nextRunAt: (
    await rows<{ next_run_at: Date }>(
      `select next_run_at from automations where id = $1`,
      [id]
    )
  )[0]!.next_run_at,
});

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (t): t is PgTable => {
      try {
        getTableConfig(t as PgTable);
        return true;
      } catch {
        return false;
      }
    }
  );
  for (const t of new Map(
    tables.map((t) => [getTableConfig(t).name, t])
  ).values())
    await h.client!.exec(pgliteTableDdl(t));
  await h.client!.exec(`
    create unique index claims_once on automation_claims
      (coalesce(workspace_id, '00000000-0000-0000-0000-000000000000'::uuid), namespace, claim_key);
    create table slot_moves (id uuid);
    create function record_slot_move() returns trigger language plpgsql as $$
      begin insert into slot_moves values (new.id); return new; end $$;
    create trigger slot_moved after update on automations for each row
      when (old.next_run_at is distinct from new.next_run_at)
      execute function record_slot_move();
  `);
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(
    "delete from automations; delete from automation_runs; delete from automation_claims; delete from slot_moves;"
  );
  h.sent.length = 0;
  h.sendFails = false;
});

describe("a due cron slot", () => {
  it("starts one run across two ticks, and a later tick does nothing", async () => {
    const id = await dueAutomation();
    await handleAutomationCronScheduler();
    await handleAutomationCronScheduler();

    expect(await runsOf(id)).toEqual([
      { status: "running", error_message: null },
    ]);
    expect(h.sent).toHaveLength(1);
    const after = await slotOf(id);
    expect(after.moves).toBe(1);
    expect(after.nextRunAt.getTime()).toBeGreaterThan(Date.now());

    const [run] = await rows<{ id: string; payload: Record<string, unknown> }>(
      `select id, trigger_payload as payload from automation_runs`
    );
    expect(run!.payload).toEqual({
      type: "cron",
      expression: "0 9 * * *",
      scheduledAt: new Date(SLOT_MS).toISOString(),
    });
    // A tick roots its own chain.
    expect(h.sent[0]!.data.cause).toMatchObject({
      chainId: run!.id,
      depth: 0,
    });
    expect(await rows(`select claim_key from automation_claims`)).toEqual([
      { claim_key: `schedule:${id}:${SLOT_MS}` },
    ]);
  });

  it("starts one run when two ticks overlap", async () => {
    const id = await dueAutomation();
    await Promise.all([
      handleAutomationCronScheduler(),
      handleAutomationCronScheduler(),
    ]);

    // The slower tick saw the same slot (non-vacuity: it reached the claim)
    // and left only its refused row.
    expect(await runsOf(id)).toEqual([
      { status: "running", error_message: null },
      { status: "skipped", error_message: "event_claim_already_held" },
    ]);
    expect(h.sent).toHaveLength(1);
    expect((await slotOf(id)).moves).toBe(1);
  });

  it("over the daily cap leaves a visible skipped run and moves on", async () => {
    const id = await dueAutomation({ config: { maxRunsPerDay: 1 } });
    await h.client!.query(
      `insert into automation_runs (automation_id, status, started_at) values ($1, 'completed', now())`,
      [id]
    );
    await handleAutomationCronScheduler();

    expect(await runsOf(id)).toEqual([
      { status: "completed", error_message: null },
      { status: "skipped", error_message: "daily_cap_reached" },
    ]);
    expect(h.sent).toHaveLength(0);
    expect((await slotOf(id)).moves).toBe(1);
  });

  it("of a pod-wide automation still runs, in no space", async () => {
    const id = await dueAutomation({ workspaceId: null });
    await handleAutomationCronScheduler();

    expect(await runsOf(id)).toEqual([
      { status: "running", error_message: null },
    ]);
    expect(h.sent[0]!.data.workspaceId).toBeNull();
  });

  it("whose job could not be sent is retried by the next tick", async () => {
    const id = await dueAutomation();
    h.sendFails = true;
    await handleAutomationCronScheduler();
    expect((await slotOf(id)).moves).toBe(0);

    h.sendFails = false;
    await handleAutomationCronScheduler();
    expect(h.sent).toHaveLength(1);
    expect((await slotOf(id)).moves).toBe(1);
  });
});
