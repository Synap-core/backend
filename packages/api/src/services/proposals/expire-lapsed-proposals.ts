/**
 * expireLapsedProposals — retire pending proposals whose MOMENT PASSED.
 *
 * ── Why this is not the TTL that was removed ────────────────────────────────
 * A default `expiresAt` once dropped rows out of the queue with no status
 * change and no notification while `orient` still counted them (the C2 note
 * in `insert-pending-proposal.ts`). This writes a STATUS a reader can see —
 * `EXPIRED`, meaning *nobody decided this*. Nothing disappears.
 *
 * ── Session death is the trigger; this is the BACKSTOP ──────────────────────
 * OpenID CIBA's rule is that a server "is encouraged to terminate the
 * authentication when it knows the client is no longer interested in the
 * result". Closing the focus session is that signal, and `completeSession`
 * fires this for its own proposals directly. This pass exists for the 158 of
 * 441 ephemeral rows that carry NO session at all, and for sessions that die
 * without a clean close.
 *
 * Runs on the existing `stale-proposal-cron` (every 6h) — a second cron for a
 * second reason to walk the same table would be the duplication this codebase
 * keeps paying for.
 */

import {
  GATE_PROPOSAL_TYPES,
  UNANSWERED_REQUEST_ENDS_AFTER_DAYS,
  UNANSWERED_REQUEST_ENDS_AFTER_MS,
  isSessionBoundDraft,
  unansweredEndsAt,
} from "@synap-core/types/proposals/fate";
import { TERMINAL_SESSION_STATUSES } from "@synap-core/types/focus-sessions";
import { formatMessage } from "@synap-core/types/i18n";
import { markProposalNotificationsActioned } from "../../notifications/mark-proposal-notifications-actioned.js";
import {
  db,
  proposals,
  proposalSnoozes,
  focusSessions,
  users,
  ProposalStatus,
  drizzleSql,
  eq,
  and,
  inArray,
  isNotNull,
  like,
  lt,
  notInArray,
  transitionProposal,
  expireOrphanedStageGates,
  UNDECIDED_PROPOSAL_STATUSES,
  endedByNoPersonSet,
  NOT_KEPT_BY_A_PERSON,
  NOT_PARTLY_APPLIED,
  retireProposalsSatisfiedBy,
  personalRequestSql,
} from "@synap/database";
import type { FailureErrorClass } from "@synap-core/types/failures";
import { createLogger } from "@synap-core/core";
import { discardProposalSourceBlob } from "../../utils/store-entity-source-blob.js";
import { scrubGuestPayloads } from "../forms/guest-retention.js";
import {
  CAPABILITY_RUN_PROPOSAL_TYPE,
  CLASS_LIFETIME_HOURS,
  capabilityRunVerbId,
  classifyProposal,
  proposalLifetimeHours,
} from "./proposal-class.js";
import { newestSetAsideUntil, objectWorkProposalSql } from "./proposal-fate.js";
import { INSTANT_CURSOR_FORMAT } from "../../utils/keyset-cursor.js";
import { resolveProposalWaits } from "./proposal-waits.js";

const MIN_LIFETIME_MS =
  Math.min(
    ...Object.values(CLASS_LIFETIME_HOURS).filter(
      (h): h is number => h !== null
    )
  ) *
  60 *
  60 *
  1000;

const logger = createLogger({ module: "expire-lapsed-proposals" });

/**
 * SESSION-BOUND DRAFTS: document edits — they die when their session closes,
 * but no clock ever sweeps them.
 *
 * Why a second rule rather than a lifetime on the class: a document edit
 * proposal is `objectWork` and that classification is right — a draft of a
 * document is exactly as reviewable next week as today, so the 6-hourly cron
 * must never touch it. What it is NOT is reviewable after the session that
 * produced it is gone: the agent's reasoning, its context and the reader's own
 * attention all left with the session, and an unanswered draft outliving them
 * is queue debt, not a decision anyone still owes. Session close is a signal
 * the clock does not have, so it gets its own predicate.
 *
 * The rule is `isDocumentEditProposal` (`@synap-core/types/proposals/intent`):
 * the patch door's types on a document, plus the legacy `ai_edit`. ONE
 * classifier, also read by the browser's close moment to say which pending
 * drafts this close PROVABLY expires — so the pod and the sentence cannot
 * disagree. Keyed on the (targetType, proposalType) PAIR: an entity `update`
 * outlives the session.
 */
// Declared in `@synap-core/types/proposals/fate` (beside the fate rule that
// reads it), re-exported here for the pod's callers.
export { isSessionBoundDraft };

/**
 * Does closing a session retire this pending proposal?
 *
 * Two independent reasons, one predicate: it belongs to a class WITH a lifetime
 * (an outbound call whose moment passed), or it is a session-bound draft. Both
 * are "the context is gone"; neither touches a proposed entity or a merge
 * candidate, which outlive the session by design.
 */
export function diesWithSession(
  proposalType: string,
  targetType: string,
  /** A capability run's verb (`capabilityRunVerbId(data)`) — see `DURABLE_OBJECT_VERBS`. */
  runVerbId?: string | null
): boolean {
  if (proposalLifetimeHours(proposalType, targetType, runVerbId) !== null)
    return true;
  return isSessionBoundDraft({ targetType, proposalType });
}

/**
 * Failure classes kept OFF the lapse clock (plan 8032a127 D2, decision F3): a
 * sweep must never expire a failure a person is about to fix or retry. A
 * retry clears it as it is (`transient`); a person fixes a connection or a
 * setup (`auth`, `no_connection`, `not_connected`, `missing_field`), a right
 * (`permission`), or must check what happened (`conflict`: the outcome is
 * unclear). Every other class needs the request itself changed, so its moment
 * passes like a pending one's; an unclassified one (`unknown`, or none) too.
 */
export const LAPSE_EXEMPT_FAILURE_CLASSES: ReadonlySet<FailureErrorClass> =
  new Set<FailureErrorClass>([
    "transient",
    "auth",
    "no_connection",
    "not_connected",
    "missing_field",
    "permission",
    "conflict",
  ]);

/** The `data.failure.errorClass` of a failed row, when it carries one. */
function failureClassOf(data: unknown): string | undefined {
  const failure =
    data && typeof data === "object"
      ? (data as { failure?: { errorClass?: unknown } }).failure
      : undefined;
  return typeof failure?.errorClass === "string"
    ? failure.errorClass
    : undefined;
}

/** A failed row whose failure class is kept off the lapse clock. */
function failureKeptOffTheClock(data: unknown): boolean {
  const cls = failureClassOf(data);
  return (
    cls !== undefined &&
    LAPSE_EXEMPT_FAILURE_CLASSES.has(cls as FailureErrorClass)
  );
}

/** The proposal types of a RUN request: a skill, playbook or capability run. */
const RUN_PROPOSAL_TYPES: ReadonlySet<string> = new Set([
  "run",
  CAPABILITY_RUN_PROPOSAL_TYPE,
]);

/**
 * Does this undecided row end when its session ends? `diesWithSession`, or a
 * RUN request whose approval failed for a reason a retry or a person's fix
 * would not clear (any verb, any class: a playbook run, or a run of a verb
 * that acts on a durable object, which `diesWithSession` keeps).
 *
 * A run ends with its job; a record outlives it. So a failed create, update
 * or capture is NOT ended here (plan 8032a127 D7: the record it carries may
 * still be wanted, its author or the founder decides), nor a failure kept
 * off the lapse clock ({@link LAPSE_EXEMPT_FAILURE_CLASSES}).
 *
 * Read by the session's close ({@link expireSessionEphemerals}) and by the
 * 6-hourly catch-up for sessions that ended before it
 * ({@link expireFailedRowsOfEndedSessions}): one rule, two moments.
 */
export function endsWithItsSession(row: {
  proposalType: string;
  targetType: string;
  status?: string | null;
  data?: unknown;
}): boolean {
  if (
    diesWithSession(
      row.proposalType,
      row.targetType,
      capabilityRunVerbId(row.data)
    )
  )
    return true;
  return (
    row.status === ProposalStatus.APPROVAL_FAILED &&
    RUN_PROPOSAL_TYPES.has(row.proposalType) &&
    !failureKeptOffTheClock(row.data)
  );
}

/** The minimum a row must carry for the lapse decision. */
export interface LapseCandidate {
  id: string;
  proposalType: string;
  targetType: string;
  createdAt: Date;
  /**
   * `pending` (absent: read as pending) or `approval_failed`. A failed row's
   * clock starts at its failure (`reviewedAt`, written by the failure write),
   * not at its filing, and an exempt failure class never lapses
   * ({@link LAPSE_EXEMPT_FAILURE_CLASSES}).
   */
  status?: string;
  reviewedAt?: Date | null;
  /**
   * The raw `proposals.data` — read ONLY for a capability run's `verbId`, which
   * decides whether the run acts on a durable object (never expires) or is an
   * outbound call (24h). Absent ⇒ classed as an outbound call.
   */
  data?: unknown;
}

/**
 * Which candidates have lapsed — the whole decision, pure and testable.
 *
 * Separated from the query because THIS is where a mistake costs a human their
 * decision. Two properties matter more than the arithmetic:
 *   - a class with a `null` lifetime is never selected, and
 *   - an unrecognised proposalType classifies as `objectWork` (no lifetime), so
 *     a type this code has not been taught can never be swept.
 * Both mean the failure direction is KEEPING a proposal, never losing one.
 *
 * Strictly greater-than: a proposal exactly at its limit is still answerable.
 */
export function selectLapsedIds(
  candidates: readonly LapseCandidate[],
  now: Date
): string[] {
  const out: string[] = [];
  for (const p of candidates) {
    const hours = proposalLifetimeHours(
      p.proposalType,
      p.targetType,
      capabilityRunVerbId(p.data)
    );
    if (hours === null) continue;
    const failed = p.status === ProposalStatus.APPROVAL_FAILED;
    if (failed && failureKeptOffTheClock(p.data)) continue;
    const since = failed ? (p.reviewedAt ?? p.createdAt) : p.createdAt;
    if (now.getTime() - since.getTime() > hours * 60 * 60 * 1000) {
      out.push(p.id);
    }
  }
  return out;
}

/**
 * Discard the staged source blobs of proposals this scan just EXPIRED.
 *
 * EXPIRED is terminal and is reached with NO human action at all — the whole
 * point of the scanner — so nothing downstream will ever decide these blobs'
 * fate. This was the dominant leak path: every un-triaged file-carrying
 * proposal orphaned its bytes AND its `documents` row, permanently.
 *
 * `userId: null` says what is true — a scanner has no acting human. The discard
 * door then deletes the document as its OWN owner, reading both the storage key
 * and the deleting principal off the loaded `documents` row, so this can never
 * become a cross-tenant delete. Best-effort per row: one unlucky blob must not
 * abort an expiry pass that has already written its statuses.
 */
async function discardExpiredSourceBlobs(
  expiredIds: string[],
  rows: Array<{ id: string; data: unknown }>
): Promise<void> {
  if (expiredIds.length === 0) return;
  const expired = new Set(expiredIds);
  for (const row of rows) {
    if (!expired.has(row.id)) continue;
    try {
      await discardProposalSourceBlob({
        database: db,
        userId: null,
        proposalData: row.data,
      });
    } catch (err) {
      logger.warn(
        { err, proposalId: row.id },
        "expiry: discarding the staged source blob failed (status already written)"
      );
    }
  }
}

/**
 * GUEST PROPOSALS carry their own clock. A public form's guest submission is stamped `expires_at = filed + retentionDays` by the guest door
 * (`services/forms/guest-submit.ts`), and it is the ONLY proposal population
 * whose `expires_at` this sweeper honours: the actor must be a form actor
 * (`users.agent_type LIKE 'form:%'`, written only by the forms door). Every
 * other row keeps the class-lifetime rule above — the legacy `expires_at`
 * values of the removed default TTL stay inert, as the C2 note requires.
 *
 * Pure half: a row lapses when its `expiresAt` is strictly in the past.
 */
export function selectLapsedGuestIds(
  rows: ReadonlyArray<{ id: string; expiresAt: Date | null }>,
  now: Date
): string[] {
  return rows
    .filter(
      (r) =>
        r.expiresAt instanceof Date && r.expiresAt.getTime() < now.getTime()
    )
    .map((r) => r.id);
}

/** The agent type of a form actor (written only by the forms door). */
const FORM_ACTOR_AGENT_TYPE = "form:%";

/**
 * A guest's submission, as SQL: filed by a form actor. It keeps its own clock
 * (the form's `retentionDays`, {@link selectLapsedGuestIds}), so the
 * unanswered rule never ends it early. `EXISTS`, not `NOT IN`, so a row with
 * no actor is not a guest's.
 */
const isGuestSubmissionSql = drizzleSql<boolean>`EXISTS (SELECT 1 FROM ${users} WHERE ${users.id} = ${proposals.agentUserId} AND ${users.agentType} LIKE ${FORM_ACTOR_AGENT_TYPE})`;

/** Pending guest proposals whose own expiry passed (query half). */
async function findLapsedGuestProposals(
  now: Date
): Promise<Array<{ id: string; expiresAt: Date | null; data: unknown }>> {
  const formActors = db
    .select({ id: users.id })
    .from(users)
    .where(like(users.agentType, FORM_ACTOR_AGENT_TYPE));
  const rows = (await db
    .select({
      id: proposals.id,
      expiresAt: proposals.expiresAt,
      data: proposals.data,
    })
    .from(proposals)
    .where(
      and(
        eq(proposals.status, ProposalStatus.PENDING),
        isNotNull(proposals.expiresAt),
        lt(proposals.expiresAt, now),
        inArray(proposals.agentUserId, formActors)
      )
    )) as Array<{ id: string; expiresAt: Date | null; data: unknown }>;
  return rows;
}

/** The sweep's call: a scrub failure is logged and retried next run. */
async function scrubExpiredGuestPayloadsSafely(): Promise<void> {
  try {
    const n = await scrubGuestPayloads();
    if (n > 0) logger.info({ scrubbed: n }, "expiry: guest payloads scrubbed");
  } catch (err) {
    logger.warn(
      { err },
      "expiry: guest payload scrub failed (retried next run)"
    );
  }
}

/**
 * The failed rows of sessions that had ALREADY ended and that end with their
 * session ({@link endsWithItsSession}): EXPIRED as their session's close
 * would have, stamped `session_ended`, naming no person, not scored. The
 * close ends them since #1090; this is the catch-up for a session that ended
 * before (census bcef4627: four playbook runs of sessions closed on 5 Oct, a
 * playbook update of one closed on 7 Oct) or whose close ran no helper.
 * Failed rows only: a pending row of an ended session is not this sweep's.
 * Unlike the close, it never ends a failure kept off the lapse clock, on any
 * arm: the row has outlived its close, so it is likely waiting on a person's
 * fix. Returns the ids it moved.
 */
export async function expireFailedRowsOfEndedSessions(
  now: Date
): Promise<string[]> {
  const failed = await db
    .select({
      id: proposals.id,
      proposalType: proposals.proposalType,
      targetType: proposals.targetType,
      status: proposals.status,
      data: proposals.data,
    })
    .from(proposals)
    .where(
      and(
        eq(proposals.status, ProposalStatus.APPROVAL_FAILED),
        drizzleSql`EXISTS (SELECT 1 FROM ${focusSessions}
          WHERE ${focusSessions.id} = ${proposals.sessionId}
            AND ${inArray(focusSessions.status, [...TERMINAL_SESSION_STATUSES])})`
      )
    );
  // Failed rows only, re-read here: `endsWithItsSession` alone also takes a
  // pending outward call, which is the lapse clock's. And never a failure
  // kept off the lapse clock, whatever the arm: a send waiting on a person's
  // fix (a missing profile, a connection) keeps its repair card.
  const ids = failed
    .filter(
      (p) =>
        p.status === ProposalStatus.APPROVAL_FAILED &&
        !failureKeptOffTheClock(p.data) &&
        endsWithItsSession(p)
    )
    .map((p) => p.id);
  if (ids.length === 0) return [];
  const rows = await transitionProposal(db, {
    to: ProposalStatus.EXPIRED,
    set: { ...endedByNoPersonSet(), updatedAt: now },
    ended: { reason: "session_ended" },
    from: [ProposalStatus.APPROVAL_FAILED],
    where: and(inArray(proposals.id, ids), NOT_PARTLY_APPLIED),
  }).returning({ id: proposals.id });
  const moved = rows.map((r) => r.id);
  await discardExpiredSourceBlobs(moved, failed);
  return moved;
}

/**
 * UNANSWERED REQUESTS END (founder-validated plan W5, 7 Dec 2026; agent
 * reports b429e0 "the queue grows with no aging", bf70fc). Every rule above
 * retires a request whose MOMENT passed; an ordinary pending request (a
 * record, a document, a message to send outside) never aged, so the queue
 * only grew (209 pending on 4 Dec, the oldest from 2 Nov). Now a pending
 * request that ages out ({@link agesOutUnanswered}: object work, never a
 * gate) and that nobody decided, set aside or revised for
 * {@link UNANSWERED_REQUEST_ENDS_AFTER_DAYS} days is EXPIRED, with the end
 * reason this sweep already writes (`lapsed`: "Nobody decided it in time. Ask
 * again if you still need it."), never silently: `list_proposals` and every
 * history say so, and the job it was filed in gets one line in its room
 * ({@link unansweredRoomLine}).
 *
 * A guest's submission to a public form never ends here: it carries its own
 * clock, the form's `retentionDays` (1 to 365, default 30), and its answers
 * are scrubbed when it expires, so 14 days would break the owner's setting.
 */

/** What the decision reads of one pending request: no payload, three keys. */
export interface UnansweredCandidate {
  id: string;
  proposalType: string;
  targetType: string;
  createdAt: Date | string;
  /** A capability run's `data.verbId` (its class reads it), else null. */
  verbId?: string | null;
  /** The newest revision's time (`revision_history[-1].at`): someone acted on it. */
  lastRevisedAt?: Date | string | null;
  /**
   * The latest time any reader set it aside until (`proposal_snoozes`): it
   * came back to them then, so its clock restarts there; one in the future
   * keeps it.
   */
  lastSetAsideUntil?: Date | string | null;
}

/**
 * Which candidates ended unanswered — pure. The end clock is
 * `unansweredEndsAt` (`@synap-core/types/proposals/fate`), the one every read
 * door stamps as the fate's `endsAt`: last touch (filing, a revision, or the
 * end of a Later) plus 14 days. An unreadable filing time starts no clock
 * (fails toward keeping), and the limit is strict: a request exactly at it is
 * still answerable. What waits on a request is resolved after this, for the
 * due ones only (`resolveProposalWaits`, pod lens).
 *
 * "Opened" is not a touch: the pod records no opening of a request
 * (`user_entity_state` holds entities, views and inbox items only).
 */
export function selectUnansweredIds(
  candidates: readonly UnansweredCandidate[],
  now: Date
): string[] {
  const out: string[] = [];
  for (const p of candidates) {
    const endsAt = unansweredEndsAt({
      proposalClass: classifyProposal(
        p.proposalType,
        p.targetType,
        p.verbId ?? null
      ),
      proposalType: p.proposalType,
      createdAt: p.createdAt,
      lastRevisedAt: p.lastRevisedAt,
      lastSetAsideUntil: p.lastSetAsideUntil,
    });
    if (endsAt !== null && now.getTime() > Date.parse(endsAt)) out.push(p.id);
  }
  return out;
}

/**
 * The line its job's room gets: what ended, why, and what to do. A pod
 * notice (role system); the filing AI reads it in its room, the person sees
 * it there too.
 */
export function unansweredRoomLine(count: number): string {
  return formatMessage(
    "{n, plural, one {# request filed here} other {# requests filed here}} ended: nobody decided {n, plural, one {it} other {them}} in {days} days. File again if you still need {n, plural, one {it} other {them}}.",
    { n: count, days: UNANSWERED_REQUEST_ENDS_AFTER_DAYS },
    "en"
  );
}

/** One room line per job whose requests just ended. Best-effort: never throws. */
async function tellRoomsOfUnanswered(
  ended: ReadonlyArray<{ id: string; sessionId: string | null }>,
  now: Date
): Promise<void> {
  const perSession = new Map<string, number>();
  for (const r of ended) {
    if (r.sessionId)
      perSession.set(r.sessionId, (perSession.get(r.sessionId) ?? 0) + 1);
  }
  if (perSession.size === 0) return;
  try {
    const sessions = await db
      .select({
        id: focusSessions.id,
        userId: focusSessions.userId,
        channelId: focusSessions.channelId,
      })
      .from(focusSessions)
      .where(inArray(focusSessions.id, [...perSession.keys()]));
    // Lazy: the playbook module sits above this one.
    const { roomLine } = await import("../playbooks/stage-child.js");
    const day = now.toISOString().slice(0, 10);
    for (const s of sessions) {
      await roomLine(
        s,
        unansweredRoomLine(perSession.get(s.id) ?? 0),
        `unanswered-requests:${s.id}:${day}`
      );
    }
  } catch (err) {
    logger.warn(
      { err },
      "unanswered requests: room notice failed (the requests already ended)"
    );
  }
}

/** How many candidates one page of the unanswered sweep reads. */
export const UNANSWERED_PAGE = 500;

/**
 * Expire the pending requests that ended unanswered ({@link
 * selectUnansweredIds}). Bounded: pages of {@link UNANSWERED_PAGE} pending
 * rows filed before the limit, oldest first (keyset on filing time and id,
 * the 0490 index, the cursor at MICROSECOND precision: `created_at` is a
 * `defaultNow()` timestamptz and a JS `Date` keeps milliseconds, so a Date
 * cursor would read the rows of its millisecond again, forever when a whole
 * page of kept rows shares one), with the class filter in SQL (`objectWork`
 * only, gates and guests' submissions left out), the newest Later read for
 * the page's ids only (`newestSetAsideUntil`, the read the doors share), and
 * no payload read (the verb, the slot keys a waiting job reads, the last
 * revision's time). A request something waits on (a slot a job owes, a
 * paused run; `resolveProposalWaits`) is never ended (decision 15d8816a), nor
 * one a person reopened after the reconciler closed it.
 * The write re-asserts `pending`, that nobody set it aside since the
 * read, and that the row did not change since the read (a revision or a
 * decision in between always wins). Returns the ids it moved.
 */
export async function expireUnansweredRequests(
  now: Date = new Date()
): Promise<string[]> {
  const cutoff = new Date(now.getTime() - UNANSWERED_REQUEST_ENDS_AFTER_MS);
  const ended: Array<{
    id: string;
    sessionId: string | null;
    sourceFile: unknown;
  }> = [];
  let after: { at: string; id: string } | null = null;
  for (;;) {
    const read = await db
      .select({
        id: proposals.id,
        proposalType: proposals.proposalType,
        targetType: proposals.targetType,
        createdAt: proposals.createdAt,
        // The keyset cursor, as SQL formats the µs instant (never a Date).
        cursorAt: drizzleSql<string>`to_char(${proposals.createdAt} at time zone 'UTC', ${INSTANT_CURSOR_FORMAT})`,
        sessionId: proposals.sessionId,
        status: proposals.status,
        updatedAt: drizzleSql<string>`coalesce(${proposals.updatedAt}::text, '')`,
        verbId: drizzleSql<string | null>`${proposals.data} ->> 'verbId'`,
        // Only the keys a waiting job's slot is matched on, never the payload.
        data: drizzleSql<unknown>`jsonb_build_object('expectedKey', ${proposals.data} -> 'expectedKey', 'expectedLabel', ${proposals.data} -> 'expectedLabel')`,
        lastRevisedAt: drizzleSql<
          string | null
        >`${proposals.revisionHistory} -> -1 ->> 'at'`,
      })
      .from(proposals)
      .where(
        and(
          eq(proposals.status, ProposalStatus.PENDING),
          lt(proposals.createdAt, cutoff),
          notInArray(proposals.proposalType, [...GATE_PROPOSAL_TYPES]),
          objectWorkProposalSql(),
          drizzleSql`NOT ${isGuestSubmissionSql}`,
          NOT_KEPT_BY_A_PERSON,
          after
            ? drizzleSql`(${proposals.createdAt}, ${proposals.id}) > (${after.at}::timestamptz, ${after.id}::uuid)`
            : undefined
        )
      )
      .orderBy(proposals.createdAt, proposals.id)
      .limit(UNANSWERED_PAGE);
    if (read.length === 0) break;
    // Typed apart from `read`: the cursor feeds the next page's read, so an
    // inferred `last` would make `read` reference itself (TS7022).
    const last: { cursorAt: string; id: string } = read[read.length - 1]!;
    after = { at: last.cursorAt, id: last.id };
    const later = await newestSetAsideUntil(read.map((r) => r.id));
    const page = read.map((r) => ({
      ...r,
      lastSetAsideUntil: later.get(r.id) ?? null,
    }));
    const due = new Set(selectUnansweredIds(page, now));
    const rows = page.filter((r) => due.has(r.id));
    if (rows.length > 0) {
      const waits = await resolveProposalWaits(rows, "pod");
      const ending = rows.filter((r) => !waits.get(r.id)?.waits);
      if (ending.length > 0) {
        const moved = await transitionProposal(db, {
          to: ProposalStatus.EXPIRED,
          set: { ...endedByNoPersonSet(), updatedAt: now },
          ended: { reason: "lapsed" },
          from: [ProposalStatus.PENDING],
          where: and(
            inArray(
              proposals.id,
              ending.map((r) => r.id)
            ),
            NOT_KEPT_BY_A_PERSON,
            // Unchanged since the read: a revision restarts its clock.
            drizzleSql`(${proposals.id}::text || '|' || coalesce(${proposals.updatedAt}::text, '')) IN (${drizzleSql.join(
              ending.map((r) => drizzleSql`${`${r.id}|${r.updatedAt}`}`),
              drizzleSql`, `
            )})`,
            drizzleSql`NOT EXISTS (SELECT 1 FROM ${proposalSnoozes}
              WHERE ${proposalSnoozes.proposalId} = ${proposals.id}
                AND ${proposalSnoozes.snoozedUntil} > ${cutoff})`
          ),
        }).returning({
          id: proposals.id,
          sessionId: proposals.sessionId,
          personal: drizzleSql<boolean>`${personalRequestSql()}`,
          // Only the staged-file key the blob discard reads, never the payload.
          sourceFile: drizzleSql<unknown>`${proposals.data} -> 'sourceFile'`,
        });
        ended.push(...moved);
      }
    }
    if (page.length < UNANSWERED_PAGE) break;
  }
  if (ended.length === 0) return [];
  const moved = ended.map((r) => r.id);
  markProposalNotificationsActioned(moved);
  await discardExpiredSourceBlobs(
    moved,
    ended.map((r) => ({ id: r.id, data: { sourceFile: r.sourceFile } }))
  );
  // A room is read by more than the person: their requests are not counted.
  await tellRoomsOfUnanswered(
    ended.filter((r) => !r.personal),
    now
  );
  logger.info(
    { expired: moved.length, proposalIds: moved },
    "expired requests nobody decided in time (unanswered)"
  );
  return moved;
}

export interface ExpireLapsedResult {
  scanned: number;
  expired: number;
}

/**
 * Expire every undecided proposal past its class lifetime: a pending one from
 * its filing, a failed one from its failure (exempt classes never).
 *
 * Classes with a `null` lifetime are never touched, and an unrecognised
 * proposalType falls to `objectWork` (no lifetime) — so this pass fails toward
 * KEEPING a decision, never toward losing one.
 */
export async function expireLapsedProposals(
  now: Date = new Date()
): Promise<ExpireLapsedResult> {
  // Only the columns the class rule reads. Status is the sole filter: a
  // workspace-scoped and a pod-wide proposal lapse identically, so this
  // deliberately does NOT carry `scanStaleProposals`' `isNotNull(workspaceId)`
  // restriction — that scan is about a workspace disappearing, this one is
  // about time passing.
  // Bounded by the SHORTEST lifetime any class has: nothing younger than that
  // can have lapsed, so the index does the work and memory stays flat as the
  // pod grows. The pure decision below still applies each class's own limit.
  const oldestPossiblyLive = new Date(now.getTime() - MIN_LIFETIME_MS);
  // A failed row lapses from its failure, which is never before its filing,
  // so the same `createdAt` bound still holds for it.
  const pending = await db
    .select({
      id: proposals.id,
      proposalType: proposals.proposalType,
      targetType: proposals.targetType,
      createdAt: proposals.createdAt,
      status: proposals.status,
      reviewedAt: proposals.reviewedAt,
      // Carried so an expiry can discard a staged source blob (see
      // `discardExpiredSourceBlobs`), for a capability run's `verbId`, which
      // the class rule reads (`DURABLE_OBJECT_VERBS`), and for a failed row's
      // failure class.
      data: proposals.data,
    })
    .from(proposals)
    .where(
      and(
        inArray(proposals.status, [...UNDECIDED_PROPOSAL_STATUSES]),
        lt(proposals.createdAt, oldestPossiblyLive)
      )
    );

  const lapsed = selectLapsedIds(pending, now);

  // Guest-form proposals past their OWN expiry (see selectLapsedGuestIds). A
  // failure here must not cost the class sweep above its pass: logged, and the
  // guest rows simply wait for the next 6-hourly run.
  let guestRows: Array<{ id: string; expiresAt: Date | null; data: unknown }> =
    [];
  try {
    guestRows = await findLapsedGuestProposals(now);
  } catch (err) {
    logger.warn(
      { err },
      "expiry: guest-proposal scan failed (retried next run)"
    );
  }
  for (const id of selectLapsedGuestIds(guestRows, now)) {
    if (!lapsed.includes(id)) lapsed.push(id);
  }
  // An app's ask for one more thing past its own `expiresAt` (7 days, plan
  // 647ebfd4): the app's next ask expires its own too; this is the backstop
  // for an app that never asks again. Same failure rule as the guest scan.
  try {
    // Lazy: `permission-check.ts` imports this module, and the ask service
    // imports `permission-check.ts` (a static import here is a cycle).
    const { lapsedAppAskIds } = await import("../app-access-ask.js");
    for (const id of await lapsedAppAskIds(now)) {
      if (!lapsed.includes(id)) lapsed.push(id);
    }
  } catch (err) {
    logger.warn({ err }, "expiry: app-ask scan failed (retried next run)");
  }
  // The same for an AI's ask for one more thing (`agent/connect` of mode
  // "add", services/agent-access-ask.ts), lazy for the same cycle.
  try {
    const { lapsedAgentAskIds } = await import("../agent-access-ask.js");
    for (const id of await lapsedAgentAskIds(now)) {
      if (!lapsed.includes(id)) lapsed.push(id);
    }
  } catch (err) {
    logger.warn({ err }, "expiry: agent-ask scan failed (retried next run)");
  }
  const seen = new Set(pending.map((p) => p.id));
  const candidates = [...pending, ...guestRows.filter((g) => !seen.has(g.id))];

  // Stage gates of a session that already ENDED: their approval can only fail
  // (the session's end expires its gates since 9 Nov; these were left before
  // that, or by a race). Expired here by the same door, ended
  // `session_ended` on the one stamp (`data.ended`). Same failure rule as the
  // scans above.
  let orphanedGates: string[] = [];
  try {
    orphanedGates = await expireOrphanedStageGates(db);
  } catch (err) {
    logger.warn(
      { err },
      "expiry: orphaned stage-gate scan failed (retried next run)"
    );
  }
  if (orphanedGates.length > 0) {
    markProposalNotificationsActioned(orphanedGates);
    logger.info(
      { expired: orphanedGates.length, proposalIds: orphanedGates },
      "expired stage gates of sessions that had already ended"
    );
  }

  // Failed rows of sessions that had already ended, which their close would
  // end today (a run, never a record). Same failure rule as the scans above.
  let endedWithSession: string[] = [];
  try {
    endedWithSession = await expireFailedRowsOfEndedSessions(now);
  } catch (err) {
    logger.warn(
      { err },
      "expiry: failed rows of ended sessions scan failed (retried next run)"
    );
  }
  if (endedWithSession.length > 0) {
    markProposalNotificationsActioned(endedWithSession);
    logger.info(
      { expired: endedWithSession.length, proposalIds: endedWithSession },
      "expired failed requests of sessions that had already ended"
    );
  }
  // Requests nobody decided in time (plan W5). Same failure rule.
  let unanswered: string[] = [];
  try {
    unanswered = await expireUnansweredRequests(now);
  } catch (err) {
    logger.warn(
      { err },
      "expiry: unanswered requests scan failed (retried next run)"
    );
  }
  // Updates whose target already holds every proposed value (filed after the
  // entity changed, or before this door existed). Same failure rule.
  let noOpUpdates: string[] = [];
  try {
    noOpUpdates = await retireNoOpEntityUpdates();
  } catch (err) {
    logger.warn(
      { err },
      "expiry: no-op entity update scan failed (retried next run)"
    );
  }
  // Personal requests: a waiting run's account read if nobody had, and a
  // request whose person is gone ended (`settle-personal-requests.ts`). Same
  // failure rule.
  let personGone: string[] = [];
  try {
    const { settlePersonalRequests } =
      await import("./settle-personal-requests.js");
    const settled = await settlePersonalRequests(now);
    personGone = settled.expired;
    if (settled.read + settled.handedToPerson + personGone.length > 0) {
      logger.info(
        settled,
        "settled personal requests (account read, handed to a person, or ended)"
      );
    }
  } catch (err) {
    logger.warn(
      { err },
      "expiry: personal request scan failed (retried next run)"
    );
  }
  const endedBefore =
    orphanedGates.length +
    endedWithSession.length +
    unanswered.length +
    noOpUpdates.length +
    personGone.length;

  if (lapsed.length === 0) {
    await scrubExpiredGuestPayloadsSafely();
    return { scanned: pending.length, expired: endedBefore };
  }

  // Chunked, and re-asserting in the WHERE the status each row was READ in: a
  // human may have approved (or retried) one of these between the read and
  // the write, and an expiry must never overwrite a real decision, nor expire
  // a failed row a revise just reopened on the failure's clock.
  const CHUNK = 500;
  let expired = 0;
  /** Ids this scan actually moved to EXPIRED — collected, not fired per chunk. */
  const actionedIds: string[] = [];
  const readFailed = new Set(
    pending
      .filter((p) => p.status === ProposalStatus.APPROVAL_FAILED)
      .map((p) => p.id)
  );
  for (const [from, ids] of [
    [ProposalStatus.PENDING, lapsed.filter((id) => !readFailed.has(id))],
    [ProposalStatus.APPROVAL_FAILED, lapsed.filter((id) => readFailed.has(id))],
  ] as const) {
    for (let i = 0; i < ids.length; i += CHUNK) {
      const batch = ids.slice(i, i + CHUNK);
      const rows = await transitionProposal(db, {
        to: ProposalStatus.EXPIRED,
        set: {
          ...endedByNoPersonSet(),
          updatedAt: now,
        },
        ended: { reason: "lapsed" },
        from: [from],
        where: and(inArray(proposals.id, batch), NOT_PARTLY_APPLIED),
      }).returning({ id: proposals.id });
      for (const r of rows) actionedIds.push(r.id);
      expired += rows.length;
    }
  }

  await discardExpiredSourceBlobs(actionedIds, candidates);
  await scrubExpiredGuestPayloadsSafely();

  // Expired = no longer decidable: its bell rows leave with it (one door with
  // approve/reject). ONE write for the whole scan rather than one per chunk —
  // the chunking exists to bound the UPDATE's id list, and there is no reason
  // for the notification write to inherit that bound. The helper no-ops on an
  // empty list, so a scan that expired nothing issues no query at all.
  markProposalNotificationsActioned(actionedIds);

  logger.info(
    { scanned: pending.length, expired },
    "expired lapsed proposals (moment passed, never decided)"
  );
  return { scanned: pending.length, expired: expired + endedBefore };
}

/** Entities one sweep judges: bounded, the rest wait for the next run. */
const NO_OP_UPDATE_ENTITIES_PER_RUN = 500;

/**
 * The sweep arm of `retireProposalsSatisfiedBy` (fact `entity_updated`): every
 * entity carrying an undecided agent `entity/update` proposal is judged by the
 * ONE rule, so a request filed after its target already held the values leaves
 * the review queue too (the write-time call only sees writes that happen
 * later). Returns the expired ids; throws on a failed read or write.
 */
export async function retireNoOpEntityUpdates(): Promise<string[]> {
  // Oldest pending request first, so a run that stops at the cap resumes
  // where the oldest waiting request is, never on an arbitrary 500.
  const oldestFirst = drizzleSql`min(${proposals.createdAt})`;
  const targets = await db
    .select({ entityId: proposals.targetId })
    .from(proposals)
    .where(
      and(
        inArray(proposals.status, [...UNDECIDED_PROPOSAL_STATUSES]),
        eq(proposals.targetType, "entity"),
        eq(proposals.proposalType, "update"),
        isNotNull(proposals.agentUserId),
        // Never retired, so it must not take one of the run's places.
        NOT_KEPT_BY_A_PERSON
      )
    )
    .groupBy(proposals.targetId)
    .orderBy(oldestFirst)
    .limit(NO_OP_UPDATE_ENTITIES_PER_RUN);
  const expired: string[] = [];
  let failure: unknown = null;
  for (const { entityId } of targets) {
    if (!entityId) continue;
    // Marked per entity: a throw further on never loses ids already retired.
    try {
      const ids = await retireProposalsSatisfiedBy({
        kind: "entity_updated",
        entityId,
      });
      if (ids.length > 0) {
        expired.push(...ids);
        markProposalNotificationsActioned(ids);
      }
    } catch (err) {
      failure ??= err;
      logger.warn({ err, entityId }, "expiry: no-op update check failed");
    }
  }
  if (expired.length > 0) {
    logger.info(
      { expired: expired.length, proposalIds: expired },
      "expired entity updates whose target already holds every proposed value"
    );
  }
  // A failed read or write is not an empty answer: the run says so (the caller
  // logs it and retries next run), after every entity was tried.
  if (failure) throw failure;
  return expired;
}

/**
 * Expire a closing session's still-undecided proposals (pending, or whose
 * approval failed) whose CONTEXT died with it; a failed one of any failure
 * class, as nobody is left to retry it (plan 8032a127 D2).
 *
 * The real trigger. Called from `completeSession`, best-effort: a session must
 * close even if this fails, so it never throws.
 *
 * `endsWithItsSession` decides — classes with a lifetime (ephemeral outbound
 * calls), the session-bound drafts (`isSessionBoundDraft`), and a failed run.
 * Closing a session must not discard a proposed entity or a merge candidate
 * that happened to be created during it; those outlive the session by design.
 */
export async function expireSessionEphemerals(
  sessionId: string,
  now: Date = new Date()
): Promise<number> {
  try {
    const pending = await db
      .select({
        id: proposals.id,
        proposalType: proposals.proposalType,
        targetType: proposals.targetType,
        status: proposals.status,
        data: proposals.data,
        personal: drizzleSql<boolean>`${personalRequestSql()}`,
      })
      .from(proposals)
      .where(
        and(
          eq(proposals.sessionId, sessionId),
          inArray(proposals.status, [...UNDECIDED_PROPOSAL_STATUSES])
        )
      );

    const ids = pending.filter(endsWithItsSession).map((p) => p.id);
    if (ids.length === 0) return 0;

    const rows = await transitionProposal(db, {
      to: ProposalStatus.EXPIRED,
      set: {
        ...endedByNoPersonSet(),
        updatedAt: now,
      },
      ended: { reason: "session_ended" },
      from: UNDECIDED_PROPOSAL_STATUSES,
      where: and(inArray(proposals.id, ids), NOT_PARTLY_APPLIED),
    }).returning({ id: proposals.id });
    // The count goes back to whoever closes the session.
    const personal = new Set(
      pending.filter((p) => p.personal).map((p) => p.id)
    );
    // Expired = no longer decidable: its bell rows leave with it (one door with approve/reject).
    markProposalNotificationsActioned(rows.map((r) => r.id));
    await discardExpiredSourceBlobs(
      rows.map((r) => r.id),
      pending
    );

    if (rows.length > 0) {
      logger.info(
        { sessionId, expired: rows.length },
        "session closed — expired its unanswered session-bound proposals"
      );
    }
    return rows.filter((r) => !personal.has(r.id)).length;
  } catch (err) {
    // A lens on the queue is worth less than the session close itself.
    logger.warn({ err, sessionId }, "session-close expiry failed (non-fatal)");
    return 0;
  }
}
