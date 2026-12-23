/**
 * The needs-you agent clock's projection (0550): `session_agent_clock`, per
 * session the newest agent event (`write_at`) and the newest that is not the
 * asking itself (`work_at`), written by triggers on `events` in the event's
 * own transaction. The events are written through the REAL writer every door
 * reaches in the end (`EventRepository.append`), on `events` drawn from the
 * drizzle schema with 0550 applied; the back-stamp and a delete are raw SQL,
 * as their writers are.
 *
 * Each case rules out a wrong outcome: a human's event or an event with no
 * session moving the clock; the asking moving the work clock; a backdated
 * event replacing a newer one; a back-stamped event (`playbook-run.ts`)
 * missed; an event moved away, re-dated or deleted leaving a maximum that is
 * no longer in the log. After all of them, the projection equals the scan it
 * stands in for (the grouped read `sessionAgentEventClocks` made), on every
 * session. PGlite has no TimescaleDB: a row trigger on a compressed chunk is
 * `event-projections.live.test.ts`'s fact (0548).
 */
import { beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import type { SynapEvent } from "@synap-core/core";
import type { PgTable } from "drizzle-orm/pg-core";
import { NEEDS_YOU_ASKING_EVENT_TYPES } from "@synap-core/types/needs-you/rule";
import { EventRepository } from "../repositories/event-repository.js";
import { events } from "../schema/index.js";
import { ddlFor } from "../services/lifecycle/__tests__/lifecycle-pglite.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const M0550 = readFileSync(
  resolve(HERE, "../../migrations/0550_session_agent_clock.sql"),
  "utf8"
);

const ASKED = "focus_session.slot_asked.completed";
const AGENT = "agent-of-person";

let pg: PGlite;
let repo: EventRepository;
const q = async <T>(sql: string, params: unknown[] = []) =>
  (await pg.query<T>(sql, params)).rows;

function event(
  over: Partial<SynapEvent> & { type: string; timestamp: Date }
): SynapEvent {
  return {
    id: randomUUID(),
    version: "v1",
    subjectId: randomUUID(),
    subjectType: "entity",
    data: {},
    metadata: {},
    userId: "person-1",
    source: "api",
    ...over,
  } as SynapEvent;
}
const at = (hhmm: string) => new Date(`2026-12-10T${hhmm}:00.000Z`);
const agentEvent = (
  sessionId: string | undefined,
  type: string,
  hhmm: string
) =>
  event({
    type,
    sessionId,
    agentUserId: AGENT,
    isAgent: true,
    timestamp: at(hhmm),
  });
const humanEvent = (sessionId: string, hhmm: string) =>
  event({ type: "entity.update.completed", sessionId, timestamp: at(hhmm) });

/** The projection's row of `session`, as ISO strings; null when it has none. */
async function clock(session: string) {
  const rows = await q<{
    write_at: Date | string;
    work_at: Date | string | null;
  }>(
    `SELECT write_at, work_at FROM session_agent_clock WHERE session_id = $1`,
    [session]
  );
  if (rows.length === 0) return null;
  const iso = (v: Date | string | null) =>
    v == null ? null : new Date(v).toISOString();
  return { write: iso(rows[0]!.write_at), work: iso(rows[0]!.work_at) };
}
const want = (write: string, work: string | null) => ({
  write: at(write).toISOString(),
  work: work === null ? null : at(work).toISOString(),
});

// Written BEFORE 0550 runs: only the backfill can project them.
const backfilled = randomUUID();

beforeAll(async () => {
  pg = new PGlite();
  // `events` drawn from the drizzle schema (pglite-ddl-ratchet); 0550 itself
  // comes from its migration file.
  await pg.exec(ddlFor(events as unknown as PgTable));
  repo = new EventRepository({
    unsafe: async (sql: string, params: unknown[]) =>
      (await pg.query(sql, params)).rows,
  } as never);
  await repo.append(agentEvent(backfilled, "entity.update.completed", "10:00"));
  await repo.append(agentEvent(backfilled, ASKED, "11:00"));
  await repo.append(humanEvent(backfilled, "12:00"));
  await pg.exec(M0550);
});

describe("0550: the agent clock projection", () => {
  it("backfills what the log held before the triggers existed", async () => {
    expect(await clock(backfilled)).toEqual(want("11:00", "10:00"));
  });

  it("insert: newest wins, the asking moves only write_at, a human's event and a session-less one move nothing", async () => {
    const s = randomUUID();
    await repo.append(agentEvent(s, "entity.update.completed", "10:00"));
    await repo.append(agentEvent(s, "entity.create.completed", "09:00"));
    expect(await clock(s)).toEqual(want("10:00", "10:00"));
    await repo.append(agentEvent(s, ASKED, "12:00"));
    expect(await clock(s)).toEqual(want("12:00", "10:00"));
    await repo.append(humanEvent(s, "13:00"));
    await repo.append(
      agentEvent(undefined, "entity.update.completed", "14:00")
    );
    expect(await clock(s)).toEqual(want("12:00", "10:00"));
  });

  it("insert: a session whose agent only asked has no work clock", async () => {
    const s = randomUUID();
    await repo.append(agentEvent(s, ASKED, "10:00"));
    expect(await clock(s)).toEqual(want("10:00", null));
  });

  it("update: the back-stamp projects the event onto its session; moving it away recomputes the old one", async () => {
    const first = randomUUID();
    const second = randomUUID();
    const trigger = agentEvent(undefined, "entity.create.completed", "10:30");
    await repo.append(trigger);
    expect(await clock(first)).toBeNull();
    // `backStampEventSession`'s write: session_id set where it was NULL.
    await pg.query(
      `UPDATE events SET session_id = $1 WHERE id = $2 AND session_id IS NULL`,
      [first, trigger.id]
    );
    expect(await clock(first)).toEqual(want("10:30", "10:30"));
    await pg.query(`UPDATE events SET session_id = $1 WHERE id = $2`, [
      second,
      trigger.id,
    ]);
    expect(await clock(first)).toBeNull();
    expect(await clock(second)).toEqual(want("10:30", "10:30"));
  });

  it("update and delete: a maximum that leaves the log is recomputed from what remains", async () => {
    const s = randomUUID();
    const early = agentEvent(s, "entity.update.completed", "09:00");
    const late = agentEvent(s, "entity.update.completed", "11:00");
    const asked = agentEvent(s, ASKED, "12:00");
    for (const e of [early, late, asked]) await repo.append(e);
    expect(await clock(s)).toEqual(want("12:00", "11:00"));
    await pg.query(`UPDATE events SET "timestamp" = $1 WHERE id = $2`, [
      at("08:00").toISOString(),
      asked.id,
    ]);
    expect(await clock(s)).toEqual(want("11:00", "11:00"));
    await pg.query(`DELETE FROM events WHERE id = $1`, [late.id]);
    expect(await clock(s)).toEqual(want("09:00", "09:00"));
    await pg.query(`DELETE FROM events WHERE session_id = $1`, [s]);
    expect(await clock(s)).toBeNull();
  });

  it("equals the scan it stands in for, on every session", async () => {
    const scan = await q(
      `SELECT e.session_id::text AS session_id,
              max(e."timestamp") AS write_at,
              max(e."timestamp") FILTER (WHERE e.type NOT IN ('${ASKED}')) AS work_at
         FROM events e
        WHERE e.session_id IS NOT NULL AND e.agent_user_id IS NOT NULL
        GROUP BY e.session_id ORDER BY 1`
    );
    const projected = await q(
      `SELECT session_id::text AS session_id, write_at, work_at
         FROM session_agent_clock ORDER BY 1`
    );
    expect(scan.length).toBeGreaterThan(3);
    expect(projected).toEqual(scan);
  });

  it("is idempotent: 0550 runs again without error or change", async () => {
    const was = await q(
      `SELECT * FROM session_agent_clock ORDER BY session_id`
    );
    await pg.exec(M0550);
    expect(
      await q(`SELECT * FROM session_agent_clock ORDER BY session_id`)
    ).toEqual(was);
  });
});

describe("0550 parity: the asking list is the rule's", () => {
  // SQL cannot import a TypeScript constant: every `type NOT IN (...)` of
  // the migration (the recompute, the trigger, the backfill) must list
  // exactly NEEDS_YOU_ASKING_EVENT_TYPES, or the work clock it keeps parts
  // from the one the bounded readers compute (`needs-you-predicate.ts`).
  it("every list in the migration equals NEEDS_YOU_ASKING_EVENT_TYPES", () => {
    const sql = M0550.replace(/--[^\n]*/g, "");
    const lists = [...sql.matchAll(/\btype\s+NOT\s+IN\s*\(([^)]*)\)/gi)].map(
      (m) => [...m[1]!.matchAll(/'([^']*)'/g)].map((x) => x[1]!).sort()
    );
    expect(lists).toHaveLength(3);
    for (const l of lists)
      expect(l).toEqual([...NEEDS_YOU_ASKING_EVENT_TYPES].sort());
  });
});
