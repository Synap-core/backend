/**
 * The projections of the `events` log (0548, 0549): `repo_state` and
 * `session_activity`, written by triggers on `events` in the event's own
 * transaction. The events are written through the REAL writer every door
 * reaches in the end (`EventRepository.append`: the outbox drain and the
 * observations door), on `events` drawn from the drizzle schema with 0548
 * and 0549 applied; a back-stamp is the playbook-run worker's own UPDATE.
 * PGlite has no TimescaleDB: the trigger on a compressed chunk is
 * `event-projections.live.test.ts`'s.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import type { SynapEvent } from "@synap-core/core";
import { EventRepository } from "../repositories/event-repository.js";
import { events } from "../schema/index.js";
import { ddlFor } from "../services/lifecycle/__tests__/lifecycle-pglite.js";
import type { PgTable } from "drizzle-orm/pg-core";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (f: string) =>
  readFileSync(resolve(HERE, "../../migrations", f), "utf8");
const M0548 = read("0548_event_projections.sql");
const M0549 = read("0549_session_activity_on_back_stamp.sql");
const M0559 = read("0559_repo_state_acting_trust_only.sql");

/** The playbook-run worker's back-stamp (`backStampEventSession`), verbatim. */
const BACK_STAMP = `UPDATE events SET session_id = $1 WHERE id = $2 AND session_id IS NULL`;

let pg: PGlite;
let repo: EventRepository;
const q = async <T>(sql: string, params: unknown[] = []) =>
  (await pg.query<T>(sql, params)).rows;

const USER = "person-1";
const WS = randomUUID();
const at = (iso: string) => new Date(iso);

function event(over: Partial<SynapEvent> & { type: string }): SynapEvent {
  return {
    id: randomUUID(),
    version: "v1",
    subjectId: randomUUID(),
    subjectType: "entity",
    data: {},
    metadata: {},
    userId: USER,
    workspaceId: WS,
    source: "api",
    timestamp: at("2026-12-10T10:00:00Z"),
    ...over,
  } as SynapEvent;
}
const snapshot = (repoName: string, ts: string) =>
  event({
    type: "dev.repo_snapshot",
    subjectType: "repo_snapshot",
    data: { repo: repoName, observedAt: ts },
    timestamp: at(ts),
  });

const trustedSnapshot = (repoName: string, at: Date, trust: string) =>
  event({
    type: "dev.repo_snapshot",
    subjectType: "repo_snapshot",
    data: { repo: repoName, observedAt: at.toISOString(), trust },
    timestamp: at,
  });

// Written BEFORE 0548 runs: only the backfill can project them.
const before = {
  snapshot: snapshot("Synap-core/Old", "2026-12-01T00:00:00Z"),
  session: randomUUID(),
  activity: null as SynapEvent | null,
};

// Back-stamped AFTER 0548 ran and BEFORE 0549 did: only 0549's backfill can
// project it (0548's triggers fire on INSERT only).
const gap = {
  session: randomUUID(),
  activity: null as SynapEvent | null,
  projectedBefore0549: -1,
};

beforeAll(async () => {
  pg = new PGlite();
  // `events` drawn from the drizzle schema (pglite-ddl-ratchet: no
  // hand-built DDL in tests); 0548 itself comes from its migration file.
  await pg.exec(ddlFor(events as unknown as PgTable));
  repo = new EventRepository({
    unsafe: async (sql: string, params: unknown[]) =>
      (await pg.query(sql, params)).rows,
  } as never);
  before.activity = event({
    type: "entity.update.completed",
    sessionId: before.session,
    timestamp: at("2026-12-01T00:00:00Z"),
  });
  await repo.append(before.snapshot);
  await repo.append(before.activity);
  await pg.exec(M0548);

  gap.activity = event({
    type: "entity.update.completed",
    timestamp: at("2026-12-19T01:00:00Z"),
  });
  await repo.append(gap.activity);
  await pg.query(BACK_STAMP, [gap.session, gap.activity.id]);
  gap.projectedBefore0549 = (
    await q(`SELECT 1 FROM session_activity WHERE session_id = $1`, [
      gap.session,
    ])
  ).length;
  await pg.exec(M0549);

  // Before 0559: a keyed snapshot, then a newer one from a source with only a
  // shared secret. The pointer moved to the unverified one.
  const recent = (ms: number) => new Date(Date.now() - ms);
  await repo.append(trustedSnapshot("Synap-core/Unv", recent(2_000), "keyed"));
  await repo.append(
    trustedSnapshot("Synap-core/Unv", recent(1_000), "asserted")
  );
  await repo.append(
    trustedSnapshot("Synap-core/Gone", recent(1_000), "asserted")
  );
  await pg.exec(M0559);
});

describe("0559: repo_state follows only snapshots a hold acts on", () => {
  it("repairs a pointer that stood on an unverified snapshot: back to the newest acting one, or gone", async () => {
    const rows = await q<{ trust: string | null }>(
      `SELECT e.data->>'trust' AS trust FROM repo_state rs
         JOIN events e ON e.id = rs.event_id AND e."timestamp" = rs.event_at
        WHERE rs.repo = 'synap-core/unv'`
    );
    expect(rows).toEqual([{ trust: "keyed" }]);
    expect(
      await q(`SELECT 1 FROM repo_state WHERE repo = 'synap-core/gone'`)
    ).toEqual([]);
  });

  it("an unverified snapshot never moves the pointer; a keyed one does", async () => {
    const keyed = trustedSnapshot(
      "Synap-core/Fresh",
      new Date(Date.now() - 3_000),
      "keyed"
    );
    const asserted = trustedSnapshot(
      "Synap-core/Fresh",
      new Date(Date.now() - 1_000),
      "asserted"
    );
    await repo.append(keyed);
    await repo.append(asserted);
    expect(
      await q(`SELECT event_id FROM repo_state WHERE repo = 'synap-core/fresh'`)
    ).toEqual([{ event_id: keyed.id }]);
    const unknown = trustedSnapshot("Synap-core/Fresh", new Date(), "other");
    await repo.append(unknown);
    expect(
      await q(`SELECT event_id FROM repo_state WHERE repo = 'synap-core/fresh'`)
    ).toEqual([{ event_id: keyed.id }]);
  });
});

describe("0548: the event projections", () => {
  it("backfills what the log held before the triggers existed", async () => {
    expect(
      await q(
        `SELECT repo, event_id FROM repo_state WHERE repo = 'synap-core/old'`
      )
    ).toEqual([{ repo: "synap-core/old", event_id: before.snapshot.id }]);
    expect(
      await q(`SELECT event_id FROM session_activity WHERE session_id = $1`, [
        before.session,
      ])
    ).toEqual([{ event_id: before.activity!.id }]);
  });

  it("repo_state: an appended snapshot is projected in its own write", async () => {
    const s1 = snapshot("Synap-core/Backend", "2026-12-10T10:00:00Z");
    await repo.append(s1);
    const rows = await q<{ event_id: string; event_at: Date }>(
      `SELECT event_id, event_at FROM repo_state WHERE repo = 'synap-core/backend'`
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.event_id).toBe(s1.id);
    expect(new Date(rows[0]!.event_at).toISOString()).toBe(
      "2026-12-10T10:00:00.000Z"
    );
  });

  it("repo_state: newest wins, a backdated snapshot never replaces it", async () => {
    const newer = snapshot("Synap-core/Browser", "2026-12-10T12:00:00Z");
    const older = snapshot("Synap-core/Browser", "2026-12-10T08:00:00Z");
    await repo.append(newer);
    await repo.append(older);
    expect(
      await q(
        `SELECT event_id FROM repo_state WHERE repo = 'synap-core/browser'`
      )
    ).toEqual([{ event_id: newer.id }]);
    const newest = snapshot("Synap-core/Browser", "2026-12-10T13:00:00Z");
    await repo.append(newest);
    expect(
      await q(
        `SELECT event_id FROM repo_state WHERE repo = 'synap-core/browser'`
      )
    ).toEqual([{ event_id: newest.id }]);
  });

  it("repo_state: one row per writer and space, so a floor sees its own", async () => {
    const mine = snapshot("Synap-core/Relay", "2026-12-10T10:00:00Z");
    const theirs = {
      ...snapshot("Synap-core/Relay", "2026-12-10T11:00:00Z"),
      userId: "person-2",
      workspaceId: randomUUID(),
    } as SynapEvent;
    await repo.append(mine);
    await repo.append(theirs);
    const rows = await q<{ user_id: string; event_id: string }>(
      `SELECT user_id, event_id FROM repo_state WHERE repo = 'synap-core/relay' ORDER BY user_id`
    );
    expect(rows).toEqual([
      { user_id: USER, event_id: mine.id },
      { user_id: "person-2", event_id: theirs.id },
    ]);
  });

  it("session_activity: a completed write in a session is its newest activity", async () => {
    const session = randomUUID();
    const a = event({
      type: "entity.create.completed",
      sessionId: session,
      timestamp: at("2026-12-10T10:00:00Z"),
    });
    const b = event({
      type: "document.update.completed",
      subjectType: "document",
      sessionId: session,
      timestamp: at("2026-12-10T11:00:00Z"),
    });
    await repo.append(a);
    await repo.append(b);
    expect(
      await q(`SELECT event_id FROM session_activity WHERE session_id = $1`, [
        session,
      ])
    ).toEqual([{ event_id: b.id }]);
  });

  it("session_activity: the session's own bookkeeping is not activity, its lifecycle is", async () => {
    const session = randomUUID();
    const work = event({
      type: "entity.update.completed",
      sessionId: session,
      timestamp: at("2026-12-10T10:00:00Z"),
    });
    const ofSession = (type: string, ts: string) =>
      event({
        type,
        subjectType: "focus_session",
        subjectId: session,
        sessionId: session,
        timestamp: at(ts),
      });
    await repo.append(work);
    // Later bookkeeping, a later request: not activity.
    await repo.append(
      ofSession("focus_session.update.completed", "2026-12-10T11:00:00Z")
    );
    await repo.append(
      event({
        type: "entity.update.requested",
        sessionId: session,
        timestamp: at("2026-12-10T11:30:00Z"),
      })
    );
    const rows = await q<{ event_id: string; subject_key: string }>(
      `SELECT event_id, subject_key FROM session_activity WHERE session_id = $1 ORDER BY subject_key`,
      [session]
    );
    expect(rows).toEqual([{ event_id: work.id, subject_key: "" }]);
    // A lifecycle bookend is activity, keyed by its focus-session subject.
    const close = ofSession(
      "focus_session.close.completed",
      "2026-12-10T12:00:00Z"
    );
    await repo.append(close);
    expect(
      await q(
        `SELECT event_id, subject_key FROM session_activity WHERE session_id = $1 ORDER BY subject_key`,
        [session]
      )
    ).toEqual([
      { event_id: work.id, subject_key: "" },
      { event_id: close.id, subject_key: session },
    ]);
  });

  it("an event with no session and no repo projects nothing", async () => {
    const [{ n: r0 }] = await q<{ n: number }>(
      `SELECT count(*)::int AS n FROM repo_state`
    );
    const [{ n: s0 }] = await q<{ n: number }>(
      `SELECT count(*)::int AS n FROM session_activity`
    );
    await repo.append(event({ type: "entity.create.completed" }));
    const [{ n: r1 }] = await q<{ n: number }>(
      `SELECT count(*)::int AS n FROM repo_state`
    );
    const [{ n: s1 }] = await q<{ n: number }>(
      `SELECT count(*)::int AS n FROM session_activity`
    );
    expect([r1, s1]).toEqual([r0, s0]);
  });

  it("is idempotent: 0548 runs again without error or change", async () => {
    const snap = async () => [
      await q(`SELECT * FROM repo_state ORDER BY repo, user_id`),
      await q(
        `SELECT * FROM session_activity ORDER BY session_id, subject_key`
      ),
    ];
    const was = await snap();
    await pg.exec(M0548);
    // 0548's backfill re-adds the asserted snapshots; 0559's repair (which
    // runs after it in a real upgrade) removes them again.
    await pg.exec(M0559);
    expect(await snap()).toEqual(was);
  });
});

describe("0549: a back-stamped event reaches session_activity", () => {
  it("an activity event stamped with its session after it was written is projected", async () => {
    const session = randomUUID();
    const triggering = event({
      type: "entity.update.completed",
      timestamp: at("2026-12-20T10:00:00Z"),
    });
    await repo.append(triggering);
    expect(
      await q(`SELECT 1 FROM session_activity WHERE session_id = $1`, [session])
    ).toEqual([]);
    await pg.query(BACK_STAMP, [session, triggering.id]);
    const rows = await q<{ event_id: string; event_at: Date }>(
      `SELECT event_id, event_at FROM session_activity WHERE session_id = $1`,
      [session]
    );
    expect(rows.map((r) => r.event_id)).toEqual([triggering.id]);
    expect(new Date(rows[0]!.event_at).toISOString()).toBe(
      "2026-12-20T10:00:00.000Z"
    );
  });

  it("the back-stamp keeps the rule: a non-activity event stays out", async () => {
    const session = randomUUID();
    const requested = event({
      type: "entity.update.requested",
      timestamp: at("2026-12-20T10:00:00Z"),
    });
    const bookkeeping = event({
      type: "focus_session.update.completed",
      subjectType: "focus_session",
      subjectId: session,
      timestamp: at("2026-12-20T10:00:00Z"),
    });
    await repo.append(requested);
    await repo.append(bookkeeping);
    await pg.query(BACK_STAMP, [session, requested.id]);
    await pg.query(BACK_STAMP, [session, bookkeeping.id]);
    expect(
      await q(`SELECT 1 FROM session_activity WHERE session_id = $1`, [session])
    ).toEqual([]);
  });

  it("newest wins: a back-stamp of an older event never replaces a newer one", async () => {
    const session = randomUUID();
    const newer = event({
      type: "entity.create.completed",
      sessionId: session,
      timestamp: at("2026-12-20T12:00:00Z"),
    });
    const older = event({
      type: "entity.update.completed",
      timestamp: at("2026-12-20T09:00:00Z"),
    });
    await repo.append(newer);
    await repo.append(older);
    await pg.query(BACK_STAMP, [session, older.id]);
    expect(
      await q(`SELECT event_id FROM session_activity WHERE session_id = $1`, [
        session,
      ])
    ).toEqual([{ event_id: newer.id }]);
  });

  it("backfills a back-stamp made between 0548 and 0549", async () => {
    expect(gap.projectedBefore0549).toBe(0);
    expect(
      await q(`SELECT event_id FROM session_activity WHERE session_id = $1`, [
        gap.session,
      ])
    ).toEqual([{ event_id: gap.activity!.id }]);
  });

  it("is idempotent: 0549 runs again without error or change", async () => {
    const was = await q(
      `SELECT * FROM session_activity ORDER BY session_id, subject_key`
    );
    await pg.exec(M0549);
    expect(
      await q(`SELECT * FROM session_activity ORDER BY session_id, subject_key`)
    ).toEqual(was);
  });
});
