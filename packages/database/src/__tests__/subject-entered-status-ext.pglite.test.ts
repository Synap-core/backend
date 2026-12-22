/**
 * REAL-POSTGRES (PGlite) test of 0558, which extends `subject_entered_status`
 * for the last two entered-status readers.
 *
 * Every answer is held equal to the log read it replaces, over the same rows,
 * through both doors that write the table: the backfill (events already there
 * when 0558 runs) and the insert trigger (events written after):
 *   - `lastTransitionAt` (0556's read): the "any status" row, role_key ''.
 *   - status-groups' `lastMove`: the `occurredAt` of the LATEST move by
 *     (recordedAt, timestamp, id), per entity and role.
 *   - interaction-evidence: the newest move INTO `sent` / `replied`, per touch.
 * Also: role_key and to_status in the key, a malformed `recordedAt` never
 * failing an insert, a re-hold skipped (the one named divergence from the
 * status-groups log read, which counted it), `role: ''` moves excluded (the old
 * reads matched `role IS NULL` / `role = slug`), and the backfill running once.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import type { PgTable } from "drizzle-orm/pg-core";
import { events } from "../schema/index.js";
import { ddlFor } from "../services/lifecycle/__tests__/lifecycle-pglite.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const migration = (f: string) =>
  readFileSync(resolve(HERE, "../../migrations", f), "utf8");

const T0 = Date.parse("2026-12-01T00:00:00.000Z");
const at = (mins: number) => new Date(T0 + mins * 60_000).toISOString();
const iso = (v: unknown) => new Date(v as string).toISOString();

async function insert(
  pg: PGlite,
  e: {
    type?: string;
    subjectType?: string;
    subjectId: string;
    min: number;
    data?: Record<string, unknown>;
    id?: string;
  }
): Promise<string> {
  const id = e.id ?? randomUUID();
  await pg.query(
    `insert into events (id, type, subject_type, subject_id, user_id, timestamp, data)
     values ($1, $2, $3, $4, 'u1', $5, $6::jsonb)`,
    [
      id,
      e.type ?? "entity.transition.completed",
      e.subjectType ?? "entity",
      e.subjectId,
      at(e.min),
      JSON.stringify(e.data ?? {}),
    ]
  );
  return id;
}

/** `lastTransitionAt`'s read before 0556 (the log scan). */
const ANY_SCAN = `
  SELECT subject_type || ':' || subject_id AS k, max("timestamp") AS at
    FROM events
   WHERE type IN (
       'entity.transition.completed', 'track.transition.completed',
       'focus_session.transition.completed', 'playbook_run.transition.completed',
       'proposal.transition.completed', 'slot.transition.completed',
       'link.transition.completed')
     AND (subject_type <> 'entity' OR data->>'role' IS NULL)
     AND NOT coalesce((data->>'from') = (data->>'to'), false)
   GROUP BY subject_type, subject_id`;
const ANY_PROJECTED = `
  SELECT subject_type || ':' || subject_id AS k, entered_at AS at
    FROM subject_entered_status
   WHERE role_key = '' AND to_status = ''`;

/**
 * status-groups' `lastMove` before 0558 (the log scan, as it was written; the
 * old code is not a function any more, this is its SQL). It matched the kind
 * with `role IS NULL` and a role with `role = slug`: an event with `role: ''`
 * is neither, so it is excluded here (`IS DISTINCT FROM ''`, the same set).
 * It did NOT skip a re-hold (`from` = `to`): the projection does, the one
 * named divergence, handled by `withoutRehold` below.
 */
const MOVE_SCAN = `
  SELECT subject_id || '|' || coalesce(data->>'role', '') AS k,
         (array_agg(coalesce((data->>'occurredAt')::timestamptz, "timestamp")
            ORDER BY coalesce((data->>'recordedAt')::timestamptz, "timestamp") DESC,
                     "timestamp" DESC, id DESC))[1] AS at
    FROM events
   WHERE subject_type = 'entity' AND type = 'entity.transition.completed'
     AND data->>'role' IS DISTINCT FROM ''
   GROUP BY subject_id, coalesce(data->>'role', '')`;
const MOVE_PROJECTED = `
  SELECT subject_id || '|' || role_key AS k, move_occurred_at AS at
    FROM subject_entered_status
   WHERE subject_type = 'entity' AND to_status = ''`;

/** interaction-evidence's read before 0558. */
const TOUCH_SCAN = `
  SELECT subject_id || '|' || (data->>'to') AS k, max("timestamp") AS at
    FROM events
   WHERE type = 'entity.transition.completed'
     AND data->>'to' IN ('sent', 'replied')
     AND data->>'role' IS NULL
   GROUP BY subject_id, data->>'to'`;
const TOUCH_PROJECTED = `
  SELECT subject_id || '|' || to_status AS k, entered_at AS at
    FROM subject_entered_status
   WHERE subject_type = 'entity' AND role_key = ''
     AND to_status IN ('sent', 'replied')`;

/** The scan and the projection agree everywhere but on a re-held entity. */
function withoutRehold(
  ids: { rehold: string }[],
  m: Record<string, string>
): Record<string, string> {
  const held = new Set(ids.map((i) => `${i.rehold}|`));
  return Object.fromEntries(Object.entries(m).filter(([k]) => !held.has(k)));
}

async function byKey(pg: PGlite, sql: string) {
  const rows = (await pg.query<{ k: string; at: string }>(sql)).rows;
  return Object.fromEntries(rows.map((r) => [r.k, iso(r.at)]));
}

/** The fixture, `offset` minutes later for the second half. */
async function fixture(pg: PGlite, offset: number) {
  const t = (n: number) => offset + n;
  const ids = {
    backdated: randomUUID(),
    roled: randomUUID(),
    touch: randomUUID(),
    touch2: randomUUID(),
    track: randomUUID(),
    noTo: randomUUID(),
    rehold: randomUUID(),
    emptyRole: randomUUID(),
  };
  const move = (
    subjectId: string,
    min: number,
    data: Record<string, unknown>
  ) => insert(pg, { subjectId, min, data });

  // A backdated move that was RECORDED last: its occurredAt (early) is the
  // answer under the lastMove rule, though a later `max(occurredAt)` differs.
  await move(ids.backdated, t(1), {
    from: "a",
    to: "b",
    occurredAt: at(t(1)),
    recordedAt: at(t(1)),
  });
  await move(ids.backdated, t(2), {
    from: "b",
    to: "c",
    occurredAt: at(t(-500)),
    recordedAt: at(t(2)),
  });
  // Same recordedAt, tie broken by event timestamp.
  await move(ids.backdated, t(3), {
    from: "c",
    to: "d",
    occurredAt: at(t(3)),
    recordedAt: at(t(2)),
  });
  // A role's moves are its own row; the kind's row is untouched by them.
  await move(ids.roled, t(4), { from: "x", to: "y" });
  await move(ids.roled, t(8), { from: "x", to: "z", role: "client" });
  await move(ids.roled, t(9), { from: "z", to: "w", role: "client" });
  await move(ids.roled, t(6), { from: "q", to: "r", role: "partner" });
  // Touches: newest move INTO each status, a role's `sent` never counts.
  await move(ids.touch, t(1), { from: "draft", to: "sent" });
  await move(ids.touch, t(5), { from: "sent", to: "replied" });
  await move(ids.touch, t(7), { from: "replied", to: "sent" });
  await move(ids.touch, t(3), { from: "draft", to: "sent" });
  await move(ids.touch, t(20), { from: "x", to: "sent", role: "client" });
  await move(ids.touch2, t(2), { from: "draft", to: "drafted" });
  // Other subject type, shared id.
  await insert(pg, {
    type: "track.transition.completed",
    subjectType: "track",
    subjectId: ids.track,
    min: t(6),
    data: { from: "open", to: "active" },
  });
  // A move with no `to`: it dates the subject but makes no status row.
  await move(ids.noTo, t(5), { from: "a" });
  // An entity re-hold (from = to) is the LATEST move: the old lastMove read
  // counted it (offset+12), the projection skips it (offset+10).
  await move(ids.rehold, t(10), { from: "a", to: "b" });
  await move(ids.rehold, t(12), { from: "b", to: "b" });
  // `role: ''` moves: the old reads (`role IS NULL`, `role = slug`) never saw
  // them, and the projection skips them. One later than the kind's move, one
  // INTO `sent`.
  await move(ids.emptyRole, t(1), { from: "a", to: "b" });
  await move(ids.emptyRole, t(30), { from: "b", to: "c", role: "" });
  await move(ids.emptyRole, t(31), { from: "c", to: "sent", role: "" });
  return ids;
}

describe("0558 subject_entered_status: role, status, and the latest-move pointer", () => {
  let pg: PGlite;
  let before: Awaited<ReturnType<typeof fixture>>;
  let after: Awaited<ReturnType<typeof fixture>>;

  beforeAll(async () => {
    pg = new PGlite();
    await pg.exec(ddlFor(events as unknown as PgTable));
    await pg.exec(migration("0548_event_projections.sql"));
    await pg.exec(migration("0556_subject_entered_status.sql"));
    before = await fixture(pg, 0); // 0556's trigger keeps its own rows
    await pg.exec(migration("0558_subject_entered_status_ext.sql")); // backfill
    after = await fixture(pg, 1000); // 0558's trigger
  }, 120_000);

  it("lastTransitionAt is unchanged: the any-row equals the log scan", async () => {
    const scan = await byKey(pg, ANY_SCAN);
    // Non-vacuous: both halves, every case.
    expect(Object.keys(scan).length).toBeGreaterThanOrEqual(10);
    expect(await byKey(pg, ANY_PROJECTED)).toEqual(scan);
  });

  it("lastMove equals the log read, per entity and role, both halves", async () => {
    const scan = await byKey(pg, MOVE_SCAN);
    const projected = await byKey(pg, MOVE_PROJECTED);
    expect(Object.keys(scan).length).toBeGreaterThanOrEqual(12);
    expect(withoutRehold([before, after], projected)).toEqual(
      withoutRehold([before, after], scan)
    );
    // The named divergence, in both halves: the old read counted the re-hold.
    for (const [ids, off] of [
      [before, 0],
      [after, 1000],
    ] as const) {
      expect(scan[`${ids.rehold}|`]).toBe(at(off + 12));
      expect(projected[`${ids.rehold}|`]).toBe(at(off + 10));
    }
    // `role: ''` moves: not in the old read, no row in the projection.
    for (const [ids, off] of [
      [before, 0],
      [after, 1000],
    ] as const) {
      expect(scan[`${ids.emptyRole}|`]).toBe(at(off + 1));
      expect(projected[`${ids.emptyRole}|`]).toBe(at(off + 1));
    }
  });

  it("the latest move is by recordedAt, then timestamp, never max(occurredAt)", async () => {
    const p = await byKey(pg, MOVE_PROJECTED);
    for (const [ids, off] of [
      [before, 0],
      [after, 1000],
    ] as const) {
      // Moves 2 and 3 share recordedAt: the later timestamp (3) wins.
      expect(p[`${ids.backdated}|`]).toBe(at(off + 3));
      // Without move 3 the backdated one would win with its early occurredAt.
    }
    const only = randomUUID();
    await insert(pg, {
      subjectId: only,
      min: 1,
      data: { occurredAt: at(-500), recordedAt: at(10), to: "b" },
    });
    await insert(pg, {
      subjectId: only,
      min: 2,
      data: { occurredAt: at(2), recordedAt: at(5), to: "c" },
    });
    expect((await byKey(pg, MOVE_PROJECTED))[`${only}|`]).toBe(at(-500));
  });

  it("interaction-evidence's read: the newest entry INTO sent / replied, per touch", async () => {
    const scan = await byKey(pg, TOUCH_SCAN);
    expect(Object.keys(scan).length).toBeGreaterThanOrEqual(4);
    // A `role: ''` move INTO sent is no touch, in the scan and the projection.
    expect(scan[`${after.emptyRole}|sent`]).toBeUndefined();
    expect(await byKey(pg, TOUCH_PROJECTED)).toEqual(scan);
  });

  it("role_key keeps a role's moves out of the kind's rows", async () => {
    const p = await byKey(pg, MOVE_PROJECTED);
    for (const [ids, off] of [
      [before, 0],
      [after, 1000],
    ] as const) {
      expect(p[`${ids.roled}|`]).toBe(at(off + 4));
      expect(p[`${ids.roled}|client`]).toBe(at(off + 9));
      expect(p[`${ids.roled}|partner`]).toBe(at(off + 6));
    }
    // A role's `sent` is not the touch's `sent`.
    const t = await byKey(pg, TOUCH_PROJECTED);
    expect(t[`${after.touch}|sent`]).toBe(at(1007));
  });

  it("to_status holds one row per status entered; a move with no `to` makes none", async () => {
    const rows = (
      await pg.query<{ to_status: string }>(
        `SELECT to_status FROM subject_entered_status
          WHERE subject_id = $1 ORDER BY to_status`,
        [after.noTo]
      )
    ).rows;
    expect(rows.map((r) => r.to_status)).toEqual([""]);
    const touch = (
      await pg.query<{ to_status: string }>(
        `SELECT to_status FROM subject_entered_status
          WHERE subject_id = $1 AND role_key = '' ORDER BY to_status`,
        [after.touch]
      )
    ).rows;
    expect(touch.map((r) => r.to_status)).toEqual(["", "replied", "sent"]);
  });

  it("an entity re-hold is skipped (the one divergence from the old lastMove read)", async () => {
    const id = randomUUID();
    await insert(pg, { subjectId: id, min: 60, data: { from: "a", to: "b" } });
    await insert(pg, { subjectId: id, min: 70, data: { from: "b", to: "b" } });
    expect((await byKey(pg, MOVE_PROJECTED))[`${id}|`]).toBe(at(60));
    // The log read would have said 70: that is the named parity effect.
    expect((await byKey(pg, MOVE_SCAN))[`${id}|`]).toBe(at(70));
  });

  it("an older move written later never moves either pointer back", async () => {
    const id = randomUUID();
    await insert(pg, {
      subjectId: id,
      min: 80,
      data: { from: "a", to: "b", occurredAt: at(80), recordedAt: at(80) },
    });
    await insert(pg, {
      subjectId: id,
      min: 75,
      data: { from: "b", to: "b2", occurredAt: at(75), recordedAt: at(75) },
    });
    const p = await byKey(pg, MOVE_PROJECTED);
    expect(p[`${id}|`]).toBe(at(80));
    expect((await byKey(pg, ANY_PROJECTED))[`entity:${id}`]).toBe(at(80));
  });

  it("the backfill runs once and is safe to run again", async () => {
    const snapshot = async () =>
      (
        await pg.query(
          `SELECT * FROM subject_entered_status ORDER BY subject_type, subject_id, role_key, to_status`
        )
      ).rows;
    const first = await snapshot();
    await pg.exec(migration("0558_subject_entered_status_ext.sql"));
    expect(await snapshot()).toEqual(first);
  });

  // Last: the log scans above cast `recordedAt` unguarded and would fail
  // on these rows, which is exactly what the projection must not do.
  it("a malformed recordedAt / occurredAt never fails the insert", async () => {
    const id = randomUUID();
    await insert(pg, {
      subjectId: id,
      min: 50,
      data: { to: "b", recordedAt: "not a date", occurredAt: { x: 1 } },
    });
    await insert(pg, {
      subjectId: id,
      min: 51,
      data: { to: "c", recordedAt: "2026-13-45T99:00:00Z", occurredAt: 12 },
    });
    const r = (
      await pg.query<{ at: string; rec: string }>(
        `SELECT move_occurred_at AS at, move_recorded_at AS rec
           FROM subject_entered_status
          WHERE subject_id = $1 AND to_status = ''`,
        [id]
      )
    ).rows[0]!;
    // Both fall back to the event's own timestamp.
    expect(iso(r.at)).toBe(at(51));
    expect(iso(r.rec)).toBe(at(51));
  });
});
