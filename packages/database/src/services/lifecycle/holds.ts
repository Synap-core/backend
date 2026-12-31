/**
 * THE CURRENT HOLD (status-flow plan W4) — read off the transition log, the
 * hold's only store.
 *
 * A hold travels in the transition that entered (or carried) the pause
 * (`TransitionBase.hold`, the rule in `decideMoveHold`). The log read here is
 * `lifecycle_transition_outbox`: every transition is written there in the SAME
 * transaction as the status it records (0324) and is kept after delivery, so a
 * pause's hold is readable the moment the pause commits — unlike the `events`
 * row, which a goal's or a session's move gets only when the sweeper delivers
 * it. A hold is CURRENT when its transition is the subject's latest and the
 * subject still stands in that status (a status written outside the doors —
 * born, merged, synced — has no transition, so it carries no hold).
 *
 * ONE helper, five questions: the holds of given subjects (a read, the
 * carried hold of a `paused → paused` move), the holds whose `until.date` has
 * come (the resume sweep), the holds waiting on a thing that just
 * moved (the `until.moves` resume), the holds waiting on a dev fact
 * (`pr:` / `main:` / `job:` / `ai:`, the sweep's second half), every
 * hold waiting on a thing's move (the sweep's safety net for a lost wake, read
 * with that thing's moves, `listSubjectMoves`), and the holds whose `reviewBy`
 * has passed (the status watcher, W6). A passed `reviewBy` never moves
 * anything.
 */
import { and, eq, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { createLogger } from "@synap-core/core";
import { ISO_STAMP_PATTERN } from "@synap-core/types/needs-you/rule";
import {
  HOLD_WAIT_NOT_YOURS_MESSAGE,
  holdResumesAt,
  holdWaitSlotMatches,
  parseHoldMovesRef,
  parseHoldWaitRef,
  type Hold,
  type MoveHoldDecision,
  type RecordedHold,
  type TransitionSubjectType,
} from "@synap-core/types/lifecycle";
import { dateNeedsZone, startsAtIn } from "@synap-core/types/time";
import { personalRequestVisibleWhere } from "../../utils/personal-proposal-targets.js";
import { personTimeZone } from "../../utils/person-time-zone.js";
import type * as schema from "../../schema/index.js";
import { lifecycleTransitionOutbox } from "../../schema/lifecycle-transition-outbox.js";
import { entities } from "../../schema/entities.js";
import { entityFacets } from "../../schema/entity-facets.js";
import { projectTracks } from "../../schema/project-tracks.js";
import { focusSessions } from "../../schema/focus-sessions.js";
import { proposals } from "../../schema/proposals.js";
import { playbookRuns } from "../../schema/playbook-runs.js";

const logger = createLogger({ module: "holds" });

type Db = PostgresJsDatabase<typeof schema>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** A thing that can be held: an entity (kind lifecycle, or a role's facet), a goal, a session. */
export interface HoldSubjectRef {
  subjectType: TransitionSubjectType;
  subjectId: string;
  /** A role's lifecycle lives on its facet; null for the kind's own. */
  facetId?: string | null;
}

export interface CurrentHold extends Required<HoldSubjectRef> {
  role: string | null;
  /** The paused status it stands in. */
  status: string;
  hold: RecordedHold;
  transitionId: string;
  /** The person the paused thing's move was attributed to. */
  userId: string;
  workspaceId: string | null;
  /**
   * When a dated hold resumes, as an instant (ISO): the start of its day in
   * the owner's zone (THE TRIGGER rule, `holdResumesAt`), a time at its
   * instant. Null when nothing resumes it on a date.
   */
  resumesAt: string | null;
  /** `until.date` has come: the resume sweep resumes it. */
  resumeDue: boolean;
  /** `reviewBy` has passed: a signal for the watcher, never a move. */
  reviewDue: boolean;
}

/**
 * A move refused by the hold rule (`decideMoveHold`): thrown inside a writer's
 * transaction so nothing lands; each door turns it into its own refusal
 * (BAD_REQUEST on the wire, `refused` from `moveStatus`).
 */
export class HoldRefusedError extends Error {
  /** A refusal of the caller's input: the api maps it to 400 (`isSynapLikeError`). */
  readonly statusCode = 400;
  readonly code: Extract<MoveHoldDecision, { ok: false }>["code"];
  constructor(decision: Extract<MoveHoldDecision, { ok: false }>) {
    super(decision.message);
    this.name = "HoldRefusedError";
    this.code = decision.code;
  }
}

/**
 * A hold that waits on an answer or a proposal (`HoldWaitRef`, plan 07f8a997
 * W1 part C) names the WAITER's own work: the slot must be declared on a
 * session `ownerUserId` owns, the proposal filed under one. Refused
 * (`HOLD_INVALID`, a 400) before anything is written, so a typo or someone
 * else's id never becomes a pause nothing can resume. Any other hold passes.
 * The hold-resume worker reads the same floor again when it evaluates.
 */
export async function assertHoldWaitRefOwned(
  db: Db | Tx,
  hold: Hold | null | undefined,
  ownerUserId: string | null | undefined
): Promise<void> {
  const until = hold?.until;
  if (!until || !("moves" in until)) return;
  const ref = parseHoldWaitRef(until.moves);
  if (!ref) return;
  const refuse = () => {
    throw new HoldRefusedError({
      ok: false,
      code: "HOLD_INVALID",
      message: HOLD_WAIT_NOT_YOURS_MESSAGE,
    });
  };
  if (!ownerUserId) refuse();
  if (ref.kind === "answer") {
    const [row] = await db
      .select({ expectedOutputs: focusSessions.expectedOutputs })
      .from(focusSessions)
      .where(
        and(
          eq(focusSessions.id, ref.sessionId),
          eq(focusSessions.userId, ownerUserId!)
        )
      )
      .limit(1);
    const slots = Array.isArray(row?.expectedOutputs)
      ? (row!.expectedOutputs as Array<{ key?: unknown; label?: unknown }>)
      : [];
    if (!slots.some((slot) => holdWaitSlotMatches(slot, ref.slot))) refuse();
    return;
  }
  const [row] = await db
    .select({ id: proposals.id })
    .from(proposals)
    .innerJoin(focusSessions, eq(focusSessions.id, proposals.sessionId))
    .where(
      and(
        eq(proposals.id, ref.proposalId),
        eq(focusSessions.userId, ownerUserId!),
        // Somebody else's own request answers as one that does not exist;
        // whoever asked for it may wait on it.
        or(
          personalRequestVisibleWhere(ownerUserId!),
          eq(proposals.subjectUserId, ownerUserId!)
        )
      )
    )
    .limit(1);
  if (!row) refuse();
}

export type HoldFilter =
  | { subjects: readonly HoldSubjectRef[] }
  | { resumeDueBy: Date }
  | { reviewDueBy: Date }
  | { awaiting: { subjectType: string; subjectId: string } }
  /** Every hold whose `until.moves` names a dev fact (`HoldDevRef`). */
  | { awaitingDevFacts: true }
  /** Every hold whose `until.moves` names an answer or a proposal (`HoldWaitRef`). */
  | { awaitingWaitRefs: true }
  /**
   * Every hold whose `until.moves` names a transition subject
   * (`parseHoldMovesRef`: `entity:<id>`, `focus_session:<id>`, ...).
   */
  | { awaitingSubjects: true }
  /** Every current hold (the status watcher's wait episodes ask about each). */
  | { current: true };

/** A row owed before W1 has no subject fields: it is an entity's. */
const SUBJECT_TYPE = (a: string) =>
  sql.raw(`coalesce(${a}.transition->>'subjectType', 'entity')`);
const SUBJECT_ID = (a: string) =>
  sql.raw(
    `coalesce(${a}.transition->>'subjectId', ${a}.transition->>'entityId')`
  );
/** Order of record: stamped at the move (W4), else the row's own time. */
const RECORDED = (a: string) =>
  sql.raw(
    `coalesce((${a}.transition->>'recordedAt')::timestamptz, ${a}.created_at)`
  );

function filterSql(filter: HoldFilter): SQL {
  if ("subjects" in filter) {
    const ids = [...new Set(filter.subjects.map((s) => s.subjectId))];
    return sql`${SUBJECT_ID("o")} IN (${sql.join(
      ids.map((id) => sql`${id}`),
      sql`, `
    )})`;
  }
  if ("resumeDueBy" in filter) {
    // Never cast in SQL: one stored date that does not parse would fail the
    // whole sweep. Every dated hold is read; `listHolds` keeps the due ones
    // and skips (and logs) a date that does not parse.
    return sql`jsonb_typeof(o.transition->'hold'->'until'->'date') = 'string'`;
  }
  if ("reviewDueBy" in filter) {
    // Compared as TEXT in the one stamp shape `recordHold` writes: a stored
    // value in any other shape is skipped, never cast (a bad row must not
    // fail the watcher's whole read).
    return sql`(o.transition->'hold'->>'reviewBy') ~ ${ISO_STAMP_PATTERN} AND (o.transition->'hold'->>'reviewBy') <= ${filter.reviewDueBy.toISOString()}`;
  }
  if ("current" in filter) return sql`TRUE`;
  if ("awaitingDevFacts" in filter) {
    return sql`(o.transition->'hold'->'until'->>'moves') ~ '^(pr|main|job|ai):'`;
  }
  if ("awaitingWaitRefs" in filter) {
    return sql`(o.transition->'hold'->'until'->>'moves') ~ '^(answer|proposal):'`;
  }
  if ("awaitingSubjects" in filter) {
    // The partial index's own predicate (0374); which `moves` name a subject
    // is decided by `parseHoldMovesRef` below, never a second list here.
    return sql`(o.transition->'hold'->'until'->>'moves') IS NOT NULL`;
  }
  return sql`o.transition->'hold'->'until'->>'moves' = ${`${filter.awaiting.subjectType}:${filter.awaiting.subjectId}`}`;
}

interface HeldTransition {
  transitionId: string;
  subjectType: TransitionSubjectType;
  subjectId: string;
  facetId?: string | null;
  role?: string | null;
  to: string;
  userId: string;
  workspaceId: string | null;
  hold: RecordedHold;
}

/** The current holds matching `filter` (see the header). */
export async function listHolds(
  db: Db | Tx,
  filter: HoldFilter,
  now: Date = new Date()
): Promise<CurrentHold[]> {
  if ("subjects" in filter && filter.subjects.length === 0) return [];
  const res = await db.execute(sql`
    SELECT o.transition AS "transition"
      FROM ${lifecycleTransitionOutbox} o
     WHERE o.transition->>'category' = 'paused'
       AND jsonb_typeof(o.transition->'hold') = 'object'
       AND ${filterSql(filter)}
       AND NOT EXISTS (
         SELECT 1 FROM ${lifecycleTransitionOutbox} n
          WHERE ${SUBJECT_ID("n")} = ${SUBJECT_ID("o")}
            AND ${SUBJECT_TYPE("n")} = ${SUBJECT_TYPE("o")}
            AND (n.transition->>'facetId') IS NOT DISTINCT FROM (o.transition->>'facetId')
            -- latest by record time, then row time, then id: one winner, always
            AND (${RECORDED("n")}, n.created_at, n.transition_id)
              > (${RECORDED("o")}, o.created_at, o.transition_id)
       )`);
  // postgres.js returns the rows; the PGlite driver (tests) wraps them.
  const raw = (
    Array.isArray(res) ? res : ((res as { rows?: unknown[] }).rows ?? [])
  ) as Array<{ transition: HeldTransition | string }>;
  const zones = new Map<string, string>();
  let held = raw.map((r) =>
    typeof r.transition === "string"
      ? (JSON.parse(r.transition) as HeldTransition)
      : r.transition
  );
  if ("subjects" in filter) {
    const wanted = new Set(
      filter.subjects.map(
        (s) => `${s.subjectType}:${s.subjectId}:${s.facetId ?? ""}`
      )
    );
    held = held.filter((t) =>
      wanted.has(`${t.subjectType}:${t.subjectId}:${t.facetId ?? ""}`)
    );
  }
  if ("resumeDueBy" in filter) {
    held = dueByDate(
      held,
      filter.resumeDueBy,
      await ownerZones(db, held, zones)
    );
  }
  if ("awaitingSubjects" in filter) {
    held = held.filter((t) => {
      const until = t.hold.until;
      return (
        until != null &&
        "moves" in until &&
        parseHoldMovesRef(until.moves) != null
      );
    });
  }
  const standing = await statusesNow(db, held);
  const nowMs = now.getTime();
  const current = held.filter((t) => standing.get(keyOf(t)) === t.to);
  await ownerZones(db, current, zones);
  return current.map((t) => {
    const resumesAt = holdResumesAt(t.hold, zones.get(t.userId));
    return {
      subjectType: t.subjectType,
      subjectId: t.subjectId,
      facetId: t.facetId ?? null,
      role: t.role ?? null,
      status: t.to,
      hold: t.hold,
      transitionId: t.transitionId,
      userId: t.userId,
      workspaceId: t.workspaceId ?? null,
      resumesAt,
      resumeDue: resumesAt !== null && Date.parse(resumesAt) <= nowMs,
      reviewDue:
        t.hold.reviewBy != null && Date.parse(t.hold.reviewBy) <= nowMs,
    };
  });
}

/** One move of an awaited thing, as the transition log recorded it. */
export interface SubjectMove {
  subjectType: TransitionSubjectType;
  subjectId: string;
  transitionId: string;
  to: string;
  category: string;
  /** When it was recorded (ISO): the order the reactor saw the moves in. */
  recordedAt: string;
}

/**
 * Every move the transition log recorded for these things, oldest first: what
 * a hold on a thing's move (`until.moves` = `entity:<id>`, ...) is decided on
 * when the move's own delivery to the hold-resume reactor was not seen (the
 * sweep, a pause recorded after the move). Read by the subject index
 * (0374); one thing has few moves. A failed read throws: it is never "no move".
 */
export async function listSubjectMoves(
  db: Db | Tx,
  subjects: readonly { subjectType: string; subjectId: string }[]
): Promise<SubjectMove[]> {
  if (subjects.length === 0) return [];
  const ids = [...new Set(subjects.map((s) => s.subjectId))];
  const res = await db.execute(sql`
    SELECT ${SUBJECT_TYPE("o")} AS "subjectType",
           ${SUBJECT_ID("o")} AS "subjectId",
           o.transition_id AS "transitionId",
           o.transition->>'to' AS "to",
           o.transition->>'category' AS "category",
           coalesce(o.transition->>'recordedAt', to_json(o.created_at) #>> '{}') AS "recordedAt"
      FROM ${lifecycleTransitionOutbox} o
     WHERE ${SUBJECT_ID("o")} IN (${sql.join(
       ids.map((id) => sql`${id}`),
       sql`, `
     )})
     ORDER BY ${RECORDED("o")}, o.created_at, o.transition_id`);
  const raw = (
    Array.isArray(res) ? res : ((res as { rows?: unknown[] }).rows ?? [])
  ) as SubjectMove[];
  const wanted = new Set(
    subjects.map((s) => `${s.subjectType}:${s.subjectId}`)
  );
  return raw.filter((m) => wanted.has(`${m.subjectType}:${m.subjectId}`));
}

/**
 * Did a PERSON set `value` on this thing after `since`? A reaction asks it
 * before it overwrites what its plan read: a status, off the transition log,
 * or the stage a session stands at, off its stage ledger (a stage move owes no
 * transition). A person's word is their own move, or an approval that applied
 * one; a move a rule made in their name (it carries a `cause`) is not. Times
 * are compared to the millisecond, as `since` is stored: a move written with
 * the fact itself is not after it.
 */
export async function personSetSince(
  db: Db | Tx,
  input: {
    subjectType: TransitionSubjectType;
    subjectId: string;
    value: string;
    since: string;
  }
): Promise<boolean> {
  const { subjectType, subjectId, value, since } = input;
  const ledger =
    subjectType === "focus_session"
      ? sql` UNION ALL
        SELECT 1 FROM ${focusSessions} s, jsonb_array_elements(s.stage_history) e
         WHERE s.id = ${subjectId}::uuid
           AND e->>'stageKey' = ${value}
           AND e->>'actor' = e->>'userId'
           AND e->'bySystem' IS NULL
           AND (e->>'enteredAt')::timestamptz > ${since}::timestamptz`
      : sql``;
  const res = await db.execute(sql`
    SELECT 1 FROM ${lifecycleTransitionOutbox} o
     WHERE ${SUBJECT_ID("o")} = ${subjectId}
       AND ${SUBJECT_TYPE("o")} = ${subjectType}
       AND date_trunc('milliseconds', o.created_at) > ${since}::timestamptz
       AND o.transition->>'to' = ${value}
       AND (o.transition->>'approvedBy' IS NOT NULL
            OR (o.transition->>'actorKind' = 'human'
                AND o.transition->>'cause' IS NULL))
    ${ledger}
     LIMIT 1`);
  const rows = Array.isArray(res)
    ? res
    : ((res as { rows?: unknown[] }).rows ?? []);
  return rows.length > 0;
}

/**
 * The owners' zones of the dated holds whose date needs one (a whole day, a
 * time with no offset): one read per owner, never per hold.
 */
async function ownerZones(
  db: Db | Tx,
  held: readonly HeldTransition[],
  /** Zones already read in this call: an owner is read once, never twice. */
  zones: Map<string, string> = new Map()
): Promise<Map<string, string>> {
  const owners = new Set(
    held
      .filter((t) => {
        const until = t.hold.until;
        return until != null && "date" in until && dateNeedsZone(until.date);
      })
      .map((t) => t.userId)
  );
  for (const userId of owners) {
    if (zones.has(userId)) continue;
    zones.set(userId, await personTimeZone(db, userId));
  }
  return zones;
}

/**
 * The dated holds whose `until.date` has come. A hold's date is a TRIGGER
 * (THE ONE DATE RULE, `startsAtIn`): a whole day (`2026-12-20`, recorded as
 * `2026-12-20T00:00:00.000Z`) resumes at the START of that day in its
 * owner's zone, never at midnight UTC; a time at its instant. A date that
 * does not parse is one bad row, not a failed sweep: it is skipped and
 * logged with its subject, and every other hold still resumes.
 */
function dueByDate(
  held: readonly HeldTransition[],
  dueBy: Date,
  zones: ReadonlyMap<string, string>
): HeldTransition[] {
  const dueMs = dueBy.getTime();
  return held.filter((t) => {
    const until = t.hold.until;
    const at =
      until != null && "date" in until
        ? (startsAtIn(String(until.date), zones.get(t.userId)) ?? NaN)
        : NaN;
    if (Number.isNaN(at)) {
      logger.warn(
        {
          subjectType: t.subjectType,
          subjectId: t.subjectId,
          transitionId: t.transitionId,
          date: until != null && "date" in until ? until.date : null,
        },
        "hold: until.date does not parse — this hold is skipped, the others resume"
      );
      return false;
    }
    return at <= dueMs;
  });
}

function keyOf(t: {
  subjectType: string;
  subjectId: string;
  facetId?: string | null;
}) {
  return `${t.subjectType}:${t.facetId ?? t.subjectId}`;
}

/**
 * Where each held thing stands NOW, read from its own table — a hold is
 * current only while the thing still stands in the status its transition
 * moved it to.
 */
async function statusesNow(
  db: Db | Tx,
  held: readonly HeldTransition[]
): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  const ids = (pick: (t: HeldTransition) => string | null) => [
    ...new Set(held.map(pick).filter((v): v is string => v != null)),
  ];
  const kinds = ids((t) =>
    t.subjectType === "entity" && !t.facetId ? t.subjectId : null
  );
  const facets = ids((t) =>
    t.subjectType === "entity" ? (t.facetId ?? null) : null
  );
  const tracks = ids((t) => (t.subjectType === "track" ? t.subjectId : null));
  const sessions = ids((t) =>
    t.subjectType === "focus_session" ? t.subjectId : null
  );
  // A run's pause (`waiting_on_you`, `stale`, `proposed`) records a hold
  // too. Proposals and slots have no paused status.
  const runs = ids((t) =>
    t.subjectType === "playbook_run" ? t.subjectId : null
  );
  if (kinds.length) {
    for (const r of await db
      .select({ id: entities.id, status: entities.status })
      .from(entities)
      .where(and(inArray(entities.id, kinds), isNull(entities.deletedAt))))
      out.set(`entity:${r.id}`, r.status);
  }
  if (facets.length) {
    for (const r of await db
      .select({ id: entityFacets.id, status: entityFacets.status })
      .from(entityFacets)
      .where(
        and(inArray(entityFacets.id, facets), isNull(entityFacets.deletedAt))
      ))
      out.set(`entity:${r.id}`, r.status);
  }
  if (tracks.length) {
    for (const r of await db
      .select({ id: projectTracks.id, status: projectTracks.status })
      .from(projectTracks)
      .where(inArray(projectTracks.id, tracks)))
      out.set(`track:${r.id}`, r.status);
  }
  if (sessions.length) {
    for (const r of await db
      .select({ id: focusSessions.id, status: focusSessions.status })
      .from(focusSessions)
      .where(inArray(focusSessions.id, sessions)))
      out.set(`focus_session:${r.id}`, r.status);
  }
  if (runs.length) {
    for (const r of await db
      .select({ id: playbookRuns.id, status: playbookRuns.status })
      .from(playbookRuns)
      .where(inArray(playbookRuns.id, runs)))
      out.set(`playbook_run:${r.id}`, r.status);
  }
  return out;
}
