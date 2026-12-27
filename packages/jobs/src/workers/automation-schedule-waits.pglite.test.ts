/**
 * A CRON SLOT FIRES FROM ITS WAIT, ONCE.
 *
 * An active cron automation waits for its slot as one Wait (origin
 * `schedule`, then `run_flow`). The Wait's effect fires the slot through the
 * run door with the claim `schedule:<automationId>:<slotMs>`, moves
 * `nextRunAt` by compare-and-set and arms the next slot's Wait; a try that died
 * part way is sent again and starts no second run; a slot that no longer
 * stands (schedule edited, paused, rule expired) ends its Wait `superseded`
 * and runs nothing. The coverage pass gives back a Wait that is missing.
 *
 * Real: the waits door (its unique index as 0499 ships it), the evaluator
 * (`evaluateWait`, its claim and its fire), the run door with its claim
 * (0230's unique index), daily cap and starter, the re-sync door and the
 * coverage pass, on PGlite. Replaced: the queue (recorded); the Wait fact door
 * is emptied, so a Wait's history is appended to `events` directly.
 *
 * NOT covered: two processes on a real Postgres (PGlite is one connection);
 * the exact-time job itself (`scheduleWaitDueJobs`, waits.pglite.test.ts);
 * the status doors calling the re-sync (automation-status.pglite.test.ts in
 * the database package).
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
import {
  armScheduleWait,
  db,
  registerWaitFactDoor,
  syncScheduleWaits,
} from "@synap/database";
import { historyWaitFactDoor } from "@synap/database/testing/fact-doors";
import {
  coverScheduleWaits,
  scheduleRunFlowWaitEffect,
} from "./automation-schedule-waits.js";
import { evaluateWait, registerWaitEffect } from "./waits.js";

const OWNER = randomUUID();
const SPACE = randomUUID();
// Microseconds on purpose: the column keeps them, a JS Date does not.
const SLOT = "2026-01-05 09:00:00.123456+00";
const SLOT_MS = Date.parse("2026-01-05T09:00:00.123Z");
const SLOT_ISO = new Date(SLOT_MS).toISOString();
const LATER = "2026-01-05 10:30:00+00";

const rows = async <T>(sql: string, params: unknown[] = []) =>
  (await h.client!.query<T>(sql, params)).rows;

async function cronAutomation(
  over: {
    status?: string;
    metadata?: object;
    config?: object;
    workspaceId?: string | null;
    slot?: string | null;
  } = {}
): Promise<string> {
  const id = randomUUID();
  await h.client!.query(
    `insert into automations (id, name, workspace_id, created_by, status, trigger_type, trigger_config, flow_definition, next_run_at, metadata)
     values ($1, $2, $3, $4, $5, 'cron', $8::jsonb, '{"nodes":[],"edges":[]}'::jsonb, $6, $7::jsonb)`,
    [
      id,
      `Morning ${id}`,
      over.workspaceId === undefined ? SPACE : over.workspaceId,
      OWNER,
      over.status ?? "active",
      over.slot === undefined ? SLOT : over.slot,
      JSON.stringify(over.metadata ?? {}),
      JSON.stringify(over.config ?? { expression: "0 9 * * *" }),
    ]
  );
  return id;
}

/** Arm slot T's Wait the way every door does (`armScheduleWait`). */
async function armSlot(id: string): Promise<string> {
  const r = await armScheduleWait(db, {
    automationId: id,
    ownerId: OWNER,
    workspaceId: SPACE,
    slot: new Date(SLOT_MS),
  });
  expect(r?.status).toBe("created");
  return (r as { wait: { id: string } }).wait.id;
}

/** The Wait's exact-time job, as `scheduleWaitDueJobs` sends it. */
const fireDue = (waitId: string, now = new Date()) =>
  evaluateWait({ waitId, eventId: null, why: "due", dueAt: SLOT_ISO }, now);
/** A later try, once a dead runner's claim ran out (the waits tick's). */
const afterClaim = () => new Date(Date.now() + 5 * 60_000);
const startsSent = () => h.sent.filter((s) => s.queue === "automation-execute");

const runsOf = (id: string) =>
  rows<{ status: string; error_message: string | null }>(
    `select status, error_message from automation_runs where automation_id = $1 order by status`,
    [id]
  );
const waitsOf = (id: string) =>
  rows<{
    id: string;
    state: string;
    outcome_code: string | null;
    then: { kind: string; params: { automationId: string; slot: string } };
    origin: string;
  }>(
    `select id, state, outcome_code, "then", origin from waits where subject_type = 'automation' and subject_id = $1 order by created_at, id`,
    [id]
  );
const nextRunAtOf = async (id: string) =>
  (
    await rows<{ next_run_at: Date }>(
      `select next_run_at from automations where id = $1`,
      [id]
    )
  )[0]!.next_run_at;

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
    create unique index uq_waits_waiting on waits
      (subject_type, subject_id, subject_part, until_ref, until_to, (("then"->>'kind')))
      nulls not distinct where state = 'waiting';
    create function die_before_move() returns trigger language plpgsql as $$
      begin
        if old.next_run_at is distinct from new.next_run_at
           and current_setting('test.die', true) = 'on' then
          raise exception 'the runner died';
        end if;
        return new;
      end $$;
    create trigger die_before_move before update on automations for each row
      execute function die_before_move();
  `);
  // A Wait's history lands in `events` directly (no outbox here).
  registerWaitFactDoor(historyWaitFactDoor);
  registerWaitEffect("run_flow", scheduleRunFlowWaitEffect);
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(
    "delete from automations; delete from automation_runs; delete from automation_claims; delete from waits; delete from events; delete from skills; delete from users; select set_config('test.die', 'off', false);"
  );
  h.sent.length = 0;
  h.sendFails = false;
});

describe("a cron slot's Wait", () => {
  it("fires the slot on time, leaves its time fact, and arms the next slot", async () => {
    const id = await cronAutomation();
    const waitId = await armSlot(id);

    expect(await fireDue(waitId)).toBe("fired");

    expect(await runsOf(id)).toEqual([
      { status: "running", error_message: null },
    ]);
    expect(h.sent).toHaveLength(1);
    // The slot's time fact is on the log.
    expect(
      await rows(
        `select type from events where subject_id = $1 order by type`,
        [waitId]
      )
    ).toEqual([{ type: "wait.created" }, { type: "wait.fired" }]);
    expect(await rows(`select claim_key from automation_claims`)).toEqual([
      { claim_key: `schedule:${id}:${SLOT_MS}` },
    ]);
    // Moved forward (no catch-up), and the next slot waits as a Wait.
    const next = await nextRunAtOf(id);
    expect(next.getTime()).toBeGreaterThan(Date.now());
    const ws = await waitsOf(id);
    expect(ws.map((w) => w.state)).toEqual(["fired", "waiting"]);
    expect(ws[1]!.then).toEqual({
      kind: "run_flow",
      params: { automationId: id, slot: next.toISOString() },
    });
    expect(ws[1]!.origin).toBe("schedule");

    // The run names the moment it was due, and a clock roots its own chain.
    const [run] = await rows<{ id: string; payload: object }>(
      `select id, trigger_payload as payload from automation_runs`
    );
    expect(run!.payload).toEqual({
      type: "cron",
      expression: "0 9 * * *",
      scheduledAt: SLOT_ISO,
    });
    expect(h.sent[0]!.data.cause).toMatchObject({ chainId: run!.id, depth: 0 });

    // The same job delivered again does nothing.
    expect(await fireDue(waitId)).toBe("ended");
    expect(await runsOf(id)).toHaveLength(1);
  });

  /** RED with the raw `now` in `runOutside`'s input: `deferred` to the tick. */
  it("fires at its time when the worker's clock reads a few ms before it", async () => {
    const id = await cronAutomation();
    const waitId = await armSlot(id);

    expect(await fireDue(waitId, new Date(SLOT_MS - 5))).toBe("fired");

    expect(startsSent()).toHaveLength(1);
    expect((await nextRunAtOf(id)).getTime()).toBeGreaterThan(SLOT_MS);
    expect((await waitsOf(id)).map((w) => w.state)).toEqual([
      "fired",
      "waiting",
    ]);
  });

  it("whose runner died after starting the run is sent again: one run, and the next slot armed", async () => {
    const id = await cronAutomation();
    const waitId = await armSlot(id);
    await h.client!.exec("select set_config('test.die', 'on', false)");
    await expect(fireDue(waitId)).rejects.toThrow();
    await h.client!.exec("select set_config('test.die', 'off', false)");
    // The slot is not lost: its Wait waits on, its row holds the slot.
    expect((await waitsOf(id)).map((w) => w.state)).toEqual(["waiting"]);
    expect((await nextRunAtOf(id)).getTime()).toBe(SLOT_MS);

    expect(await fireDue(waitId, afterClaim())).toBe("fired");

    // Non-vacuity: the second try reached the run door (its refused row).
    expect(await runsOf(id)).toEqual([
      { status: "running", error_message: null },
      { status: "skipped", error_message: "event_claim_already_held" },
    ]);
    expect(startsSent()).toHaveLength(1);
    const ws = await waitsOf(id);
    expect(ws[0]).toMatchObject({ state: "fired", outcome_code: "claim_held" });
    expect((await nextRunAtOf(id)).getTime()).toBeGreaterThan(Date.now());
    expect(ws.map((w) => w.state)).toEqual(["fired", "waiting"]);
  });

  it("whose job could not be sent is tried again and then runs", async () => {
    const id = await cronAutomation();
    const waitId = await armSlot(id);
    h.sendFails = true;
    await expect(fireDue(waitId)).rejects.toThrow("queue down");
    expect((await waitsOf(id)).map((w) => w.state)).toEqual(["waiting"]);

    h.sendFails = false;
    expect(await fireDue(waitId, afterClaim())).toBe("fired");
    expect(startsSent()).toHaveLength(1);
    expect((await waitsOf(id)).map((w) => w.state)).toEqual([
      "fired",
      "waiting",
    ]);
  });

  it("over the daily cap leaves a visible skipped run, and the next slot armed", async () => {
    const id = await cronAutomation({
      config: { expression: "0 9 * * *", maxRunsPerDay: 1 },
    });
    await h.client!.query(
      `insert into automation_runs (id, automation_id, status, started_at) values ($1, $2, 'failed', now())`,
      [randomUUID(), id]
    );
    const waitId = await armSlot(id);
    expect(await fireDue(waitId)).toBe("fired");

    expect(await runsOf(id)).toEqual([
      { status: "failed", error_message: null },
      { status: "skipped", error_message: "daily_cap_reached" },
    ]);
    expect(startsSent()).toHaveLength(0);
    expect((await waitsOf(id)).map((w) => w.state)).toEqual([
      "fired",
      "waiting",
    ]);
  });

  it("of a pod-wide automation runs in no space", async () => {
    const id = await cronAutomation({ workspaceId: null });
    expect(await fireDue(await armSlot(id))).toBe("fired");
    expect(h.sent[0]!.data.workspaceId).toBeNull();
  });

  it("of an edited schedule runs nothing at the old slot", async () => {
    const id = await cronAutomation();
    const waitId = await armSlot(id);
    // A door moved the schedule without re-syncing its Wait.
    await h.client!.query(
      `update automations set next_run_at = $2 where id = $1`,
      [id, LATER]
    );

    expect(await fireDue(waitId)).toBe("superseded");

    expect(await runsOf(id)).toEqual([]);
    expect(h.sent).toHaveLength(0);
    expect((await waitsOf(id))[0]).toMatchObject({
      state: "superseded",
      outcome_code: "slot_moved",
    });
  });

  it("of a paused automation, or one whose rule expired, runs nothing", async () => {
    const paused = await cronAutomation();
    const pausedWait = await armSlot(paused);
    await h.client!.query(
      `update automations set status = 'paused' where id = $1`,
      [paused]
    );
    const ruleId = randomUUID();
    await h.client!.query(
      `insert into skills (id, name, metadata) values ($1, 'rule', $2::jsonb)`,
      [
        ruleId,
        JSON.stringify({ rule: { expiresAt: "2026-01-01T00:00:00.000Z" } }),
      ]
    );
    const expired = await cronAutomation({ metadata: { ruleId } });
    const expiredWait = await armSlot(expired);

    expect(await fireDue(pausedWait)).toBe("superseded");
    expect(await fireDue(expiredWait)).toBe("superseded");

    expect(await runsOf(paused)).toEqual([]);
    expect(await runsOf(expired)).toEqual([]);
    expect((await waitsOf(paused))[0]!.outcome_code).toBe("not_active");
    expect((await waitsOf(expired))[0]!.outcome_code).toBe("rule_expired");
  });
});

describe("the Wait of a rule's schedule", () => {
  const ruled = async (expiresAt: string | null) => {
    const ruleId = randomUUID();
    await h.client!.query(
      `insert into skills (id, name, metadata) values ($1, 'rule', $2::jsonb)`,
      [ruleId, JSON.stringify({ rule: expiresAt ? { expiresAt } : {} })]
    );
    return { ruleId, id: await cronAutomation({ metadata: { ruleId } }) };
  };

  it("fires while the rule is in date, or has no review date", async () => {
    for (const expiresAt of ["2099-01-01T00:00:00.000Z", null]) {
      const { id } = await ruled(expiresAt);
      expect(await fireDue(await armSlot(id))).toBe("fired");
    }
  });

  it("an expired rule changes nothing on the row; renewing it resumes the schedule at once", async () => {
    const { ruleId, id } = await ruled("2026-01-01T00:00:00.000Z");
    expect(await fireDue(await armSlot(id))).toBe("superseded");
    expect((await nextRunAtOf(id)).getTime()).toBe(SLOT_MS);
    expect((await coverScheduleWaits()).armed).toBe(0);

    await h.client!.query(
      `update skills set metadata = '{"rule":{}}'::jsonb where id = $1`,
      [ruleId]
    );
    expect((await coverScheduleWaits()).armed).toBe(1);
    // Its slot is already past: judged now, not by the next tick.
    const again = (await waitsOf(id)).find((w) => w.state === "waiting")!;
    expect(h.sent).toEqual([
      { queue: "waits", data: expect.objectContaining({ waitId: again.id }) },
    ]);
    expect(await fireDue(again.id)).toBe("fired");
    expect(startsSent()).toHaveLength(1);
  });
});

describe("a slot at midnight UTC", () => {
  it("still waits for that instant, not the start of the owner's day", async () => {
    // THE ONE DATE RULE reads `…T00:00:00.000Z` as a whole day, due at the
    // start of the owner's day: 23:00 UTC the day before, for Paris.
    await h.client!.query(
      `insert into users (id, timezone) values ($1, 'Europe/Paris')`,
      [OWNER]
    );
    const id = await cronAutomation();
    const midnight = Date.parse("2026-01-06T00:00:00.000Z");
    const r = await armScheduleWait(db, {
      automationId: id,
      ownerId: OWNER,
      workspaceId: SPACE,
      slot: new Date(midnight),
    });

    expect(r?.status).toBe("created");
    const [w] = await rows<{
      until_at: Date;
      then: { params: { slot: string } };
    }>(`select until_at, "then" from waits where subject_id = $1`, [id]);
    expect(w!.until_at.getTime()).toBe(midnight + 1);
    expect(w!.then.params.slot).toBe("2026-01-06T00:00:00.000Z");
  });
});

describe("the doors that move a schedule re-sync its Wait", () => {
  it("an edit cancels the old slot's Wait and arms the new one", async () => {
    const id = await cronAutomation();
    await syncScheduleWaits(db, id);
    expect((await waitsOf(id)).map((w) => w.state)).toEqual(["waiting"]);

    await h.client!.query(
      `update automations set next_run_at = $2 where id = $1`,
      [id, LATER]
    );
    await syncScheduleWaits(db, id);

    const ws = await waitsOf(id);
    expect(ws.map((w) => [w.state, w.outcome_code])).toEqual([
      ["cancelled", "schedule_moved"],
      ["waiting", null],
    ]);
    expect(ws[1]!.then.params.slot).toBe(new Date(LATER).toISOString());
  });

  it("a pause disarms: the Wait is cancelled and its slot runs nothing", async () => {
    const id = await cronAutomation();
    await syncScheduleWaits(db, id);
    const [armed] = await waitsOf(id);

    await h.client!.query(
      `update automations set status = 'paused' where id = $1`,
      [id]
    );
    await syncScheduleWaits(db, id);

    expect(await waitsOf(id)).toMatchObject([
      { state: "cancelled", outcome_code: "schedule_stopped" },
    ]);
    expect(await fireDue(armed!.id)).toBe("ended");
    expect(await runsOf(id)).toEqual([]);
  });
});

describe("the schedule coverage pass", () => {
  it("arms an active cron automation with no Wait once, and only it", async () => {
    const id = await cronAutomation();
    const paused = await cronAutomation({ status: "paused" });

    expect(await coverScheduleWaits()).toEqual({ checked: 1, armed: 1 });
    // Nothing lacks a Wait now: the pass reads nothing.
    expect(await coverScheduleWaits()).toEqual({ checked: 0, armed: 0 });

    const ws = await waitsOf(id);
    expect(ws).toHaveLength(1);
    expect(ws[0]).toMatchObject({ state: "waiting", origin: "schedule" });
    expect(ws[0]!.then.params.slot).toBe(SLOT_ISO);
    expect(await waitsOf(paused)).toEqual([]);
  });

  it("a slot missed while the pod was off runs once, late, and the next is planned from now", async () => {
    const id = await cronAutomation();
    await coverScheduleWaits();
    const [late] = await waitsOf(id);
    expect(await fireDue(late!.id)).toBe("fired");

    expect(await runsOf(id)).toHaveLength(1);
    expect(startsSent()).toHaveLength(1);
    expect((await nextRunAtOf(id)).getTime()).toBeGreaterThan(Date.now());
  });

  it("does not read or touch an automation that already waits on its slot", async () => {
    const waiting = await cronAutomation();
    const waitId = await armSlot(waiting);
    const lacking = await cronAutomation();
    // A Wait on another slot does not count: this one is re-armed.
    const stale = await cronAutomation();
    await armScheduleWait(db, {
      automationId: stale,
      ownerId: OWNER,
      workspaceId: SPACE,
      slot: new Date(Date.parse(LATER)),
    });
    const before = await waitsOf(waiting);

    // checked counts only what lacks a Wait on its slot (non-vacuity: 2, not 3).
    expect(await coverScheduleWaits()).toEqual({ checked: 2, armed: 2 });

    expect(await waitsOf(waiting)).toEqual(before);
    expect((await waitsOf(waiting))[0]!.id).toBe(waitId);
    expect(await waitsOf(lacking)).toHaveLength(1);
    expect(await waitsOf(stale)).toHaveLength(2);
  });

  it("gives an active schedule with no slot its next one, and starts nothing", async () => {
    const id = await cronAutomation({ slot: null });
    await coverScheduleWaits();

    const next = await nextRunAtOf(id);
    // Forward, in its zone (UTC when it names none): no missed slot replayed.
    expect(next.getTime()).toBeGreaterThan(Date.now());
    expect(next.getUTCHours()).toBe(9);
    const ws = await waitsOf(id);
    expect(ws.map((w) => w.then.params.slot)).toEqual([next.toISOString()]);
    expect(await runsOf(id)).toEqual([]);
    expect(h.sent).toEqual([]);
  });

  it("parks a schedule it cannot read in error, where its author sees why", async () => {
    const bad = await cronAutomation({
      slot: null,
      config: { expression: "not a cron" },
    });
    const none = await cronAutomation({ slot: null, config: {} });
    await coverScheduleWaits();

    const read = async (id: string) =>
      (
        await rows<{ status: string; error_message: string }>(
          `select status, error_message from automations where id = $1`,
          [id]
        )
      )[0]!;
    expect(await read(bad)).toMatchObject({
      status: "error",
      error_message: expect.stringContaining('"not a cron"'),
    });
    expect((await read(none)).status).toBe("error");
    expect(await waitsOf(bad)).toEqual([]);
  });
});
