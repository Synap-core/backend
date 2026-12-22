/**
 * REAL-POSTGRES (PGlite) test of 0556's two projection fixes.
 *
 * 1. `subject_entered_status` equals the log read it replaces
 *    (`lastTransitionAt`'s: the newest transition event per subject, an
 *    entity's own lifecycle only, never a re-hold), through both doors that
 *    write it: the backfill (events already there when 0556 runs) and the
 *    insert trigger (events written after). The fixture holds every case
 *    that tells the rule apart: several moves, a newer re-hold, a newer role
 *    move, two subject types sharing an id, a subject with only a re-hold.
 *    The scan below is the log read `lastTransitionAt` made before 0556.
 *
 * 2. `repo_state` follows a snapshot stamped with a session after it was
 *    written (finding e107b425): the snapshot projects under its new key,
 *    and the old key falls back to its newest other snapshot, or goes.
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

async function insert(
  pg: PGlite,
  e: {
    type: string;
    subjectType: string;
    subjectId: string;
    min: number;
    data?: Record<string, unknown>;
    sessionId?: string | null;
    id?: string;
    userId?: string;
    workspaceId?: string | null;
  }
): Promise<string> {
  const id = e.id ?? randomUUID();
  await pg.query(
    `insert into events (id, type, subject_type, subject_id, user_id, timestamp, data, session_id, workspace_id)
     values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9)`,
    [
      id,
      e.type,
      e.subjectType,
      e.subjectId,
      e.userId ?? "u1",
      at(e.min),
      JSON.stringify(e.data ?? {}),
      e.sessionId ?? null,
      e.workspaceId ?? null,
    ]
  );
  return id;
}

/** The log read `lastTransitionAt` made before 0556, every subject at once. */
const LOG_SCAN = `
  SELECT subject_type, subject_id, max("timestamp") AS at
    FROM events
   WHERE type IN (
       'entity.transition.completed', 'track.transition.completed',
       'focus_session.transition.completed', 'playbook_run.transition.completed',
       'proposal.transition.completed', 'slot.transition.completed',
       'link.transition.completed')
     AND (subject_type <> 'entity' OR data->>'role' IS NULL)
     AND NOT coalesce((data->>'from') = (data->>'to'), false)
   GROUP BY subject_type, subject_id`;

const iso = (v: unknown) => new Date(v as string).toISOString();

async function byKey(pg: PGlite, sql: string) {
  const rows = (
    await pg.query<{ subject_type: string; subject_id: string; at: string }>(
      sql
    )
  ).rows;
  return Object.fromEntries(
    rows.map((r) => [`${r.subject_type}:${r.subject_id}`, iso(r.at)])
  );
}

/** The fixture, `offset` minutes later for the second half. */
async function fixture(pg: PGlite, offset: number) {
  const ids = {
    moved: randomUUID(),
    rehold: randomUUID(),
    roled: randomUUID(),
    shared: randomUUID(),
    onlyRehold: randomUUID(),
  };
  const t = (n: number) => offset + n;
  // Several moves: the newest wins.
  for (const n of [1, 5, 3])
    await insert(pg, {
      type: "entity.transition.completed",
      subjectType: "entity",
      subjectId: ids.moved,
      min: t(n),
      data: { from: "a", to: "b" },
    });
  // A newer re-hold is no entry: the older move stands.
  await insert(pg, {
    type: "focus_session.transition.completed",
    subjectType: "focus_session",
    subjectId: ids.rehold,
    min: t(2),
    data: { from: "active", to: "paused" },
  });
  await insert(pg, {
    type: "focus_session.transition.completed",
    subjectType: "focus_session",
    subjectId: ids.rehold,
    min: t(9),
    data: { from: "paused", to: "paused" },
  });
  // A newer role move is the facet's: the entity's own move stands.
  await insert(pg, {
    type: "entity.transition.completed",
    subjectType: "entity",
    subjectId: ids.roled,
    min: t(4),
    data: { from: "x", to: "y" },
  });
  await insert(pg, {
    type: "entity.transition.completed",
    subjectType: "entity",
    subjectId: ids.roled,
    min: t(8),
    data: { from: "x", to: "y", role: "client" },
  });
  // Two subject types sharing an id are two subjects.
  await insert(pg, {
    type: "track.transition.completed",
    subjectType: "track",
    subjectId: ids.shared,
    min: t(6),
    data: { from: "open", to: "active" },
  });
  await insert(pg, {
    type: "slot.transition.completed",
    subjectType: "slot",
    subjectId: ids.shared,
    min: t(7),
    data: { from: "open", to: "met" },
  });
  // Only a re-hold: no entry at all.
  await insert(pg, {
    type: "proposal.transition.completed",
    subjectType: "proposal",
    subjectId: ids.onlyRehold,
    min: t(3),
    data: { from: "pending", to: "pending" },
  });
  // Not a transition: never read.
  await insert(pg, {
    type: "entity.update.completed",
    subjectType: "entity",
    subjectId: ids.moved,
    min: t(20),
  });
  return ids;
}

describe("0556 subject_entered_status: the log read, kept by a trigger", () => {
  let pg: PGlite;
  let before: Awaited<ReturnType<typeof fixture>>;
  let after: Awaited<ReturnType<typeof fixture>>;

  beforeAll(async () => {
    pg = new PGlite();
    await pg.exec(ddlFor(events as unknown as PgTable));
    await pg.exec(migration("0548_event_projections.sql"));
    before = await fixture(pg, 0); // read by 0556's backfill
    await pg.exec(migration("0556_subject_entered_status.sql"));
    after = await fixture(pg, 100); // written by its trigger
  }, 120_000);

  it("equals the log scan, every subject, both halves", async () => {
    const scan = await byKey(pg, LOG_SCAN);
    const projected = await byKey(
      pg,
      `SELECT subject_type, subject_id, entered_at AS at FROM subject_entered_status`
    );
    // Non-vacuous: both halves and every case are in the scan.
    expect(Object.keys(scan)).toHaveLength(10);
    expect(projected).toEqual(scan);
  });

  it("holds the rule's cases", async () => {
    for (const [ids, off] of [
      [before, 0],
      [after, 100],
    ] as const) {
      const p = await byKey(
        pg,
        `SELECT subject_type, subject_id, entered_at AS at FROM subject_entered_status`
      );
      expect(p[`entity:${ids.moved}`]).toBe(at(off + 5));
      expect(p[`focus_session:${ids.rehold}`]).toBe(at(off + 2));
      expect(p[`entity:${ids.roled}`]).toBe(at(off + 4));
      expect(p[`track:${ids.shared}`]).toBe(at(off + 6));
      expect(p[`slot:${ids.shared}`]).toBe(at(off + 7));
      expect(p[`proposal:${ids.onlyRehold}`]).toBeUndefined();
    }
  });

  it("an older move written later never moves the pointer back", async () => {
    await insert(pg, {
      type: "entity.transition.completed",
      subjectType: "entity",
      subjectId: after.moved,
      min: 101,
      data: { from: "b", to: "c" },
    });
    const p = await byKey(
      pg,
      `SELECT subject_type, subject_id, entered_at AS at FROM subject_entered_status`
    );
    expect(p[`entity:${after.moved}`]).toBe(at(105));
  });
});

describe("0556 repo_state follows a back-stamped snapshot (finding e107b425)", () => {
  let pg: PGlite;
  const snap = (
    repo: string,
    min: number,
    sessionId: string | null = null,
    o: { userId?: string; workspaceId?: string } = {}
  ) =>
    insert(pg, {
      type: "dev.repo_snapshot",
      subjectType: "repo_snapshot",
      subjectId: repo,
      min,
      data: { repo, ...(o.workspaceId ? { workspaceId: o.workspaceId } : {}) },
      sessionId,
      userId: o.userId,
    });
  const pointers = async (repo: string) =>
    Object.fromEntries(
      (
        await pg.query<{ session_key: string; event_id: string }>(
          `SELECT session_key, event_id FROM repo_state WHERE repo = $1`,
          [repo]
        )
      ).rows.map((r) => [r.session_key, r.event_id])
    );

  beforeAll(async () => {
    pg = new PGlite();
    await pg.exec(ddlFor(events as unknown as PgTable));
    await pg.exec(migration("0548_event_projections.sql"));
    await pg.exec(migration("0556_subject_entered_status.sql"));
  }, 120_000);

  it("the new key takes the snapshot; the old key falls back to its newest other one", async () => {
    const older = await snap("org/a", 1);
    const newer = await snap("org/a", 2);
    expect(await pointers("org/a")).toEqual({ "": newer });
    const session = randomUUID();
    await pg.query(`UPDATE events SET session_id = $1 WHERE id = $2`, [
      session,
      newer,
    ]);
    expect(await pointers("org/a")).toEqual({ "": older, [session]: newer });
  });

  it("the fallback is the NEWEST other snapshot of the SAME key", async () => {
    // In the old key (lower(repo), user u1, no space, no session): three
    // snapshots, one spelled in another case. Outside it, newer ones that a
    // looser recompute would take: another user, another space. An ASC
    // order would take `oldest`; a key without lower() would miss `middle`.
    const oldKey = async () =>
      (
        await pg.query<{ event_id: string }>(
          `SELECT event_id FROM repo_state
            WHERE repo = 'org/d' AND user_id = 'u1' AND workspace_key = '|' AND session_key = ''`
        )
      ).rows.map((r) => r.event_id);
    await snap("org/d", 1);
    const middle = await snap("ORG/D", 2);
    const newest = await snap("org/d", 3);
    await snap("org/d", 5, null, { userId: "u2" });
    await snap("org/d", 6, null, { workspaceId: "w2" });
    expect(await oldKey()).toEqual([newest]);
    await pg.query(`UPDATE events SET session_id = $1 WHERE id = $2`, [
      randomUUID(),
      newest,
    ]);
    expect(await oldKey()).toEqual([middle]);
  });

  it("the old key goes when it had no other snapshot", async () => {
    const only = await snap("org/b", 3);
    const session = randomUUID();
    await pg.query(`UPDATE events SET session_id = $1 WHERE id = $2`, [
      session,
      only,
    ]);
    expect(await pointers("org/b")).toEqual({ [session]: only });
  });

  it("a key that pointed elsewhere is left alone", async () => {
    const older = await snap("org/c", 1);
    const newer = await snap("org/c", 2);
    const session = randomUUID();
    await pg.query(`UPDATE events SET session_id = $1 WHERE id = $2`, [
      session,
      older,
    ]);
    expect(await pointers("org/c")).toEqual({ "": newer, [session]: older });
  });
});
