/**
 * OWED OUTPUTS — the pod-wide read for "what is blocked on YOU".
 *
 * An agent that cannot take a deliverable hands the slot to the human
 * (`blockExpectedOutput`): `owner: 'human'` + `blockedReason` + `why` +
 * `owedSince`. That half shipped and is live. This is the other half — reading
 * those slots back, across every session the user owns, so a "needs you" surface
 * exists at all.
 *
 * ── WHY THIS IS NOT COMPOSED OVER `focusSessions.list` ──────────────────────
 * That door is `limit`-capped at 50 in SQL and its own comments forbid
 * post-filtering three times, for the reason that applies here with full force:
 * owed slots ACCUMULATE ON OLD, CLOSED SESSIONS — precisely the rows that fall
 * off page one. A page-then-filter read of this population under-reports
 * silently and gets more wrong the longer the pod is used. So the predicate is a
 * WHERE clause, and the population is every session the user owns regardless of
 * age or status.
 *
 * ── THE PREDICATE, AND THE TRAP IN IT ───────────────────────────────────────
 * `status` is normally ABSENT on a slot — the docblock on `ExpectedOutput.status`
 * says "Absent ⇒ treat as `pending`", and on the live pod 19 of 37 owed slots
 * carry no `status` key at all. So the obvious spellings are BOTH wrong and both
 * fail SILENTLY, returning half the rows:
 *
 *     slot->>'status' != 'done'        -- NULL != 'done' → NULL → row rejected
 *     NOT (slot->>'status' = 'done')   -- NOT NULL       → NULL → row rejected
 *
 * `IS DISTINCT FROM` is the operator that means what it says on a missing key,
 * and it is what `triage.ts` already uses for exactly this shape. `owner`, by
 * contrast, is ALWAYS written explicitly by the block door, so a positive
 * `= 'human'` match on it is complete.
 *
 * ── SQL AND ITS TYPESCRIPT TWIN LIVE IN ONE FILE ────────────────────────────
 * The same rule `triage.ts` states: the predicate exists exactly twice — once as
 * SQL (the WHERE clause, so the read is complete) and once in TypeScript
 * (`isOwedSlot`, which picks the slots back out of the rows the SQL returned).
 * They MUST agree, so they are kept side by side; a copy in a router is how the
 * two fork.
 *
 * ── ORDERING ────────────────────────────────────────────────────────────────
 * `owedSince` is the ordering key (oldest first) and the reason it exists:
 * `focus_sessions.updatedAt` cannot serve, because any unrelated write to the
 * session would resurface an owed slot to the top forever.
 *
 * Rows are ordered in SQL by the session's OLDEST owed slot, then the flattened
 * slots are ordered again in TypeScript — the row order alone cannot order slots
 * that share a session. Comparing `owedSince` as TEXT is chronological here
 * because every stamp is written by `new Date().toISOString()`: fixed-width,
 * UTC, `Z`-suffixed ISO-8601, which sorts lexicographically iff it sorts
 * chronologically. Nothing else may write the field (`reconcileOwedSince` owns
 * the invariant), so that is a property of the system, not a hope.
 */

import {
  db,
  focusSessions,
  links,
  WORKER_TARGET_LINK_ROLE,
  and,
  or,
  eq,
  inArray,
  drizzleSql,
  OWED_SLOT_CLAUSES,
  owedSlotPredicateIn,
  owedSlotWhere,
  needsYouClassSince,
  needsYouSlotClassSql,
  SLOT_HAS_ASK_SQL,
  sessionAgentEventClocks,
  sessionLastAgentActivitySql,
  sessionLastAgentWorkSql,
  sessionTurnInFlightSql,
} from "@synap/database";
import type { SQL } from "@synap/database";
import {
  classifyOwedAsk,
  foldedBehind,
  withMoreLine,
  NEEDS_YOU_STOPPED_AFTER_MS,
  type NeedsYouFoldCounts,
  type NeedsYouSlotClass,
} from "@synap-core/types/needs-you/rule";
import {
  isPlannedSessionStatus,
  resolveSessionTitle,
} from "@synap-core/types/focus-sessions";
import {
  deliverableOwedBy,
  isDeliverableOutstanding,
  isOwedByYouIn,
  deriveSlotKeys,
} from "@synap-core/types/units";
import { OPEN_SESSION_STATUSES } from "./session-statuses.js";
import { normalizeExpectedLabel } from "./expected-label.js";
import {
  askCauseKeyOf,
  askEndsWithSession,
  effectiveSlotAsk,
  effectiveAskCause,
  effectiveSlotUnblocks,
  type AskCause,
  type AskCardSlot,
  type SlotAnchor,
} from "@synap-core/types/ask";
import type {
  ExpectedOutput,
  OutputRef,
  SlotAskRead,
  SlotBlocks,
  SlotClearedBy,
  SlotPendingRelay,
} from "@synap/playbooks";
import type { NeedsYouBlocks } from "@synap-core/types/needs-you";
import type { ResolvedScope } from "../../utils/scope-filter.js";
import { sessionScopeConditions } from "./session-scope.js";
import { sessionReadableWhere } from "../../access/session-visibility.js";
import { grantReadPredicate } from "../../access/grant-read.js";
import {
  sessionSubjectWhere,
  type SessionSubject,
} from "./session-subject-where.js";
import { notTriagePendingWhere, triagePendingWhere } from "./triage.js";

/**
 * THE owed-slot predicate — `OWED_SLOT_CLAUSES` (the clause SET, as data),
 * `owedSlotWhere()` (sessions holding at least one owed slot) and the shared
 * fragment the ORDER BY composes — now lives in `@synap/database`
 * (`utils/owed-slot-predicate.ts`), re-exported here unchanged.
 *
 * ⚠️ It existed as the same three lines typed out inside BOTH SQL builders,
 * and the suite asserted them with `toContain`. Membership is not completeness:
 * adding `AND slot->>'kind' = 'doc'` to both builders narrowed the pod-wide
 * "blocked on you" read to documents — hiding every other blocked slot from the
 * one screen that exists to show them — and all 23 tests stayed GREEN. So the
 * clauses are a value both builders compose, and the guard asserts the SET.
 *
 * It MOVED (W2 calm, 2026-09-28) because the reapers in `@synap/jobs` — which
 * cannot import this package — must refuse to close or stale a session the
 * person still owes, by the SAME predicate this read counts with. A copy in
 * jobs would be how the two disagree.
 */
export { OWED_SLOT_CLAUSES, owedSlotWhere };

/**
 * SQL: an index-usable POSITIVE PREFILTER, and nothing more.
 *
 * `@>` containment is the only part of the predicate a GIN/partial index can
 * serve, and it can only express a positive match — it cannot say
 * "status is not done". So it narrows the candidate set to sessions that have
 * ever handed a slot to the human, and {@link owedSlotWhere} then decides. It is
 * SAFE to AND in only because `owner: 'human'` is always written explicitly:
 * a slot this misses could not have matched the exact predicate either.
 *
 * Paired with the partial index in migration 0250. Dropping the index makes this
 * a redundant-but-correct clause, never a wrong answer.
 */
export function owedSlotPrefilter(): SQL {
  return drizzleSql`${focusSessions.expectedOutputs} @> '[{"owner": "human"}]'::jsonb`;
}

/**
 * SQL: rank a session by its OLDEST owed slot — the twin of the TypeScript sort
 * at the end of {@link listOwedSlots}, and exported so the two can be compared.
 *
 * `coalesce(..., MISSING_OWED_SINCE)` is load-bearing, not cosmetic. `min()`
 * SKIPS NULLs, so a session holding one UNSTAMPED slot and one stamped
 * `2026-09-01` ranked by the September date — while the TypeScript sort places
 * that unstamped slot FIRST of everything, via the same sentinel. The two
 * orderings disagreed on exactly the anomalous row, and because this ORDER BY
 * decides which rows survive `.limit()`, the globally-oldest slot was the one
 * the page could silently drop. One sentinel, both orderings.
 *
 * `NULLS FIRST` is kept as a belt: with the coalesce in place the expression can
 * only be NULL when a session matched the WHERE but yields no slot here, which
 * the shared predicate makes unreachable.
 */
export function owedSlotOrder(): SQL {
  return drizzleSql`(
    SELECT min(coalesce(slot->>'owedSince', ${MISSING_OWED_SINCE})) FROM jsonb_array_elements(
      CASE WHEN jsonb_typeof(${focusSessions.expectedOutputs}) = 'array'
           THEN ${focusSessions.expectedOutputs}
           ELSE '[]'::jsonb END
    ) AS slot
    WHERE ${owedSlotPredicateIn(focusSessions.expectedOutputs)}
  ) ASC NULLS FIRST`;
}

/**
 * THE derivation in TypeScript — the shared deliverable rule itself
 * (`isOwedByYouIn`, `@synap-core/types/units`), never a local body. The
 * SQL {@link owedSlotWhere} mirrors it and is held to it by a PGlite parity
 * test in `@synap/database`. `outputs` is the slot's session's whole
 * `expected_outputs` list: a criterion's grade is owed only once the output
 * it checks is delivered.
 */
export function isOwedSlot(
  slot: ExpectedOutput,
  outputs: readonly unknown[]
): boolean {
  return isOwedByYouIn(slot, outputs);
}

/**
 * The sort key for a slot with NO `owedSince` — an anomaly the invariant should
 * make impossible, but which a legacy row or a write around the doors can still
 * produce. It must sort BEFORE every real stamp (an unorderable slot is shown at
 * the top, where an anomaly belongs, never buried as if it were new), and it is
 * shared by BOTH orderings — the SQL `ORDER BY` that decides which rows survive
 * the page limit, and the TypeScript sort that orders the flattened slots. A
 * sentinel used by only one of the two is how they disagreed.
 *
 * `signalFromOwedSlot` maps it to the epoch (it is an Invalid Date, and NaN
 * loses every comparison silently) — the same intent, one layer up.
 */
export const MISSING_OWED_SINCE = "0000-00-00";

/** One owed deliverable, with just enough of its session to be actionable. */
export interface OwedSlot {
  sessionId: string;
  /**
   * The session holds an open pull request outcome: this ask blocks it. Set
   * only when true; the needs-you order puts it first and the rule never folds
   * it by age.
   */
  blocksOpenPr?: true;
  sessionGoal: string | null;
  /**
   * The session's DISPLAY NAME (`resolveSessionTitle` — its title, else the
   * goal's first line, clipped): what a needs-you card names the session by.
   * `null` only when the session has neither.
   */
  sessionTitle: string | null;
  /** The session's lifecycle state — an owed slot outlives its session. */
  sessionStatus: string;
  /**
   * The thing the session is ABOUT (`focus_sessions.subject_entity_id`), or
   * null. What lets a reader place the ask on its thing — a post's page, a
   * deal's card — without re-reading the session.
   */
  subjectEntityId: string | null;
  workspaceId: string | null;
  projectId: string | null;
  /** The DECLARED label — the key every slot door matches on. */
  label: string;
  /**
   * What identifies the ask in its session: the slot's stored key, else the one
   * derived for it (`deriveSlotKeys`), unique even where two share a label.
   */
  slotKey?: string;
  kind: string;
  icon?: string;
  blockedReason?: ExpectedOutput["blockedReason"];
  /** One line naming WHICH thing is missing. */
  why?: string;
  /** When it became the human's. Always present — the invariant guarantees it. */
  owedSince: string;
  /** The agent's claim that it produced this after all, if it made one. */
  claimedDone?: boolean;
  /**
   * For a criterion slot, the `SessionCriterion.key` it stands for — so a tray
   * can open the scorecard ON that criterion instead of matching its prose
   * label. Absent on every ordinary slot and on criterion slots filed before
   * the field existed; absence means "no criterion to highlight".
   */
  criterionKey?: string;
  /**
   * WHERE the agent pointed the person (`ExpectedOutput.ref`) — carried so a
   * tray row can open the door without re-reading the whole session. Floored
   * at write time (`isOutputRefVisible`) by the declaring door; this read is
   * behind the same owner floor.
   */
  ref?: OutputRef;
  /**
   * WHERE on an object the question was asked (`ExpectedOutput.anchor`,
   * server-stamped). Set ONLY when THIS reader can read the anchored document
   * or entity (`withReadableAnchors`): an unreadable one is dropped, never
   * shown unnamed. {@link anchorTitle} is its live title.
   */
  anchor?: SlotAnchor;
  /** The anchored object's live title, read under the reader's floor. */
  anchorTitle?: string;
  /**
   * HOW the person can answer (`ExpectedOutput.ask`) — carried so a tray can
   * quick-answer a confirm / choose in place. Its `lookedAt` ("what I looked
   * at") arrives with each ref's `title` resolved through the READER's access
   * floor; a ref the reader cannot see is dropped (`looked-at.ts`).
   */
  ask?: SlotAskRead;
  /**
   * A relayed answer waiting for the person's tap (`ExpectedOutput.
   * pendingRelay`, a `commitment` an agent relayed from a chat) — carried so
   * the row is a one-tap Confirm / "Not what I said" in place.
   */
  pendingRelay?: SlotPendingRelay;
  /**
   * WHO asked (`ExpectedOutput.askedBy`, the agent user) and its display
   * NAME, resolved by {@link listOwedSlots} in one batched read — the same
   * `actorDisplayName` the session roster shows. The name is absent when the
   * pod cannot name the asker; a card then names the cause, or nobody.
   */
  askedBy?: string;
  askedByName?: string;
  /**
   * WHAT raised it when no agent did (`effectiveAskCause`: the stamped cause,
   * else a criterion / param slot's own) — the card's door.
   */
  askCause?: AskCause;
  /**
   * WHAT MOVES when the person answers (`effectiveSlotUnblocks`): the slot's
   * declared line, else its cause's. Absent when neither says (decision E).
   */
  unblocks?: string;
  /**
   * THE needs-you rule's class for this slot (`classifyOwedAsk`,
   * `@synap-core/types/needs-you/rule`, decision E): `needs_you` is the
   * headline; `working` / `stopped` / `review_later` / `from_system` are its
   * folds. Set by the NEEDS-YOU read only (`needsYouLens`), which measures the
   * session's agent evidence in the same query; absent on every other read.
   */
  needsYouClass?: NeedsYouSlotClass;
  /**
   * The close door's receipt that the closing agent kept this ask owed past
   * its session (`ExpectedOutput.keptOwedAt`) — the card's fate then never
   * says it ends with the session.
   */
  keptOwedAt?: string;
  /**
   * The person set it aside until then (`ExpectedOutput.laterUntil`): the
   * rule reads it as Review later until that instant (`isSetAside`).
   */
  laterUntil?: string;
  /**
   * A param slot's param (`ExpectedOutput.paramName`): what it asks the
   * person to set. Its cause is already on `askCause`; the name travels so a
   * surface hands the whole row to the card adapter (`askCardSlotOf`).
   */
  paramName?: string;
  /**
   * The slot's stored ask version (`ExpectedOutput.askVersion`): an answer
   * sends it back so a revised question is refused. Absent when the slot has
   * none, never defaulted.
   */
  askVersion?: number;
  /** What the ask is caused by (`askCauseKeyOf`, over the whole slot). */
  causeKey?: string;
  /**
   * How many asks this one stands for, itself included, when others were
   * merged into it. Set by the NEEDS-YOU read only (`needsYouLens`).
   */
  askCount?: number;
  /**
   * The blocker as DECLARED (`ExpectedOutput.blocks` / `blockerKey` /
   * `clearedBy`, plan e7f753db §9): which thing and status it holds up, its
   * domain name, what clears it. Read by THE waiting-on collector; the
   * need-you card reads {@link blockedThing}, the same blocker resolved.
   */
  blocks?: SlotBlocks;
  blockerKey?: string;
  clearedBy?: SlotClearedBy;
  /**
   * The thing this ask holds up, RESOLVED for a need-you card: the declared
   * `blocks.entityId`, else the session's subject; its name, the status it
   * stands on and the status it cannot reach yet (`blocks.to`, else its next
   * main-path status). Resolved by the needs-you read only
   * (`withBlockedThings`), under the READER's entity floor: a thing the
   * reader may not read is not named. Absent when the ask names no thing.
   */
  blockedThing?: NeedsYouBlocks;
}

export interface ListOwedSlotsParams {
  /** Owner floor. `focus_sessions` is owner-private; this is never optional. */
  userId: string;
  scope: ResolvedScope;
  /** Cap on SLOTS returned, not on sessions scanned. */
  limit: number;
  /**
   * Leave out slots on an undecided agent DRAFT (`notTriagePendingWhere`, the
   * one triage rule the project path's default lens uses). Applied in SQL,
   * so drafts cannot eat the `limit`. The needs-you count and tray no longer
   * pass it: since 2026-10-22 they read `needsYouLens` (a draft's asks count).
   */
  excludeDrafts?: boolean;
  /**
   * The inverse lens: ONLY slots on an undecided agent draft
   * (`triagePendingWhere`). The needs-you "draft row" reads it — one row per
   * draft that asks the person something (`draft-asks.ts`). Never combined
   * with `excludeDrafts`; the two would select nothing.
   */
  onlyDrafts?: boolean;
  /**
   * THE NEEDS-YOU LENS (founder decision 2026-10-22): every owed slot on a
   * session that is NOT an undecided agent draft, PLUS the owed slots WITH AN
   * ASK on the caller's own drafts. A blocking question an agent asks the
   * person is theirs to answer whether or not they accepted the draft; the
   * draft itself stays one "Proposed" row to accept or reject
   * (`signalsFromDraftAsks`). A draft's slots WITHOUT an ask stay out.
   *
   * "With an ask" is the ONE reading every surface renders —
   * `effectiveSlotAsk` (`@synap-core/types/ask`), so an ask-less `decision`
   * slot counts as its derived Yes / No. SQL only PREFILTERS drafts to those
   * holding an owed slot that could carry one (stored `ask` object or a
   * `decision` blocker — a superset); the TypeScript projection decides,
   * exactly, per slot. Never combined with `excludeDrafts` / `onlyDrafts`.
   * Read through `listNeedsYouOwed` (`services/signals/needs-you-owed.ts`).
   */
  needsYouLens?: boolean;
  /**
   * The caller counts the slots and never reads their needs-you class (the
   * waiting-on, `readWaitingOnSourcesFor`): skip the open-PR read behind
   * `blocksOpenPr`, which only moves the class. The waiting-on reads its PR
   * states once, in `readOpenWorkUnits`, under the caller's lens.
   */
  withoutOpenPrFact?: boolean;
  /**
   * The open-PR read to ask under `needsYouLens` (a needs-you read's ONE
   * shared read, `sharedOpenPrRead`). Absent = `sessionIdsBlockingOpenPr`
   * under the owner floor. A failed read THROWS.
   */
  openPrRead?: (sessionIds: readonly string[]) => Promise<Set<string>>;
  /**
   * The caller never shows a need-you card (the waiting-on collector): skip
   * resolving the thing each ask holds up (`blockedThing`), which only the
   * card reads. The needs-you lens resolves it by default.
   */
  withoutBlockedThings?: boolean;
  /**
   * CONTAINER lenses below the project: only this session's slots, or only
   * slots of sessions in this track. In SQL, like the workspace/project lens —
   * owed slots accumulate on OLD sessions, so a page-then-filter pass would
   * under-report silently. A track's sessions carry the track's project
   * (`focus_sessions.track_id` doc), so session ⊂ track ⊂ project nests.
   */
  sessionId?: string;
  trackId?: string;
  /** Only these sessions' slots (the homes' "asks you" over open work). */
  sessionIds?: readonly string[];
  /**
   * A CONTAINER read (the waiting-on collector's goal question,
   * `readWaitingOnFor` `container`): the caller floored `sessionIds` at a
   * container the reader may count — a goal's open runs, every member's, like
   * its criterion marks — so the owner floor gives way to exactly those ids;
   * the calling key's grant still narrows. The caller names only the slots of
   * sessions the reader may read. Requires `sessionIds`.
   */
  containerFloored?: boolean;
  /**
   * Only slots of sessions ON these things (`sessionSubjectWhere`) — an intent
   * surface's needs-you. In SQL, for the same reason as the container lenses.
   */
  subject?: SessionSubject;
  /** The clock the needs-you class is read against (`needsYouLens`). Absent ⇒ now. */
  now?: Date;
  /**
   * The HEADLINE slots, as THE count read them in SQL
   * (`countNeedsYouOwed().headline`, keys from {@link owedSlotKey}): under
   * `needsYouLens` the page holds their sessions first and their slots first,
   * so the cap never drops a fresh ask the headline is for (decision
   * a93a7086: the page used to keep the 100 OLDEST, and the headline read 1
   * of the 112 asks that needed the person). Absent = oldest first, as before.
   */
  leadSlotKeys?: ReadonlySet<string>;
}

/** The key one owed slot is named by across the count and the page. */
export function owedSlotKey(sessionId: string, label: unknown): string {
  return `${sessionId}\u0000${typeof label === "string" ? label : ""}`;
}

type OwedRow = {
  id: string;
  /** Optional: a caller that selected no title reads as "no title". */
  title?: string | null;
  goal: string | null;
  status: string;
  workspaceId: string | null;
  projectId: string | null;
  /** Optional: a caller that selected no subject reads as "about nothing". */
  subjectEntityId?: string | null;
  expectedOutputs: unknown;
  /** Selected only under `needsYouLens`: the session is an undecided draft. */
  isDraft?: boolean;
  /**
   * Selected only under `needsYouLens`: the facts the needs-you rule reads,
   * measured by the SQL twin's own fragments (`sessionLastAgentActivitySql`,
   * `sessionTurnInFlightSql`) so the two twins read ONE measure.
   */
  startedAt?: Date | string | null;
  turnInFlight?: boolean;
  lastAgentActivityAt?: Date | string | null;
  lastAgentWorkAt?: Date | string | null;
  /**
   * The session holds an open PR outcome (`sessionIdsBlockingOpenPr`), read by
   * the caller that measured the facts above. Absent = not measured.
   */
  blocksOpenPr?: boolean;
};

/**
 * SQL superset of "this draft holds an owed slot that carries an ask" — a
 * stored `ask` object, or a `decision` blocker (whose ask `effectiveSlotAsk`
 * derives). A PREFILTER, like `owedSlotPrefilter`: the exact rule is
 * `effectiveSlotAsk` in {@link listOwedSlots}'s projection.
 */
function draftAskPrefilter(): SQL {
  return drizzleSql`EXISTS (
    SELECT 1 FROM jsonb_array_elements(
      CASE WHEN jsonb_typeof(${focusSessions.expectedOutputs}) = 'array'
           THEN ${focusSessions.expectedOutputs}
           ELSE '[]'::jsonb END
    ) AS slot
    WHERE ${owedSlotPredicateIn(focusSessions.expectedOutputs)}
      AND (jsonb_typeof(slot->'ask') = 'object'
           OR slot->>'blockedReason' = 'decision')
  )`;
}

/**
 * Flatten one session's slot array into the owed ones. Pure, so the projection
 * is testable without a database.
 */
export function projectOwedSlots(
  row: OwedRow,
  now: Date = new Date()
): OwedSlot[] {
  // A planned step owes nothing until it starts (P2): the TypeScript twin of
  // `sessionOwesWhere` in the read's WHERE (`owedSlotWhere`).
  if (isPlannedSessionStatus(row.status)) return [];
  const outputs: ExpectedOutput[] = Array.isArray(row.expectedOutputs)
    ? (row.expectedOutputs as ExpectedOutput[])
    : [];
  // The rule's session facts, when the read measured them (`needsYouLens`).
  const facts =
    row.lastAgentActivityAt !== undefined
      ? {
          status: row.status,
          turnInFlight: row.turnInFlight === true,
          lastAgentActivityAt: row.lastAgentActivityAt,
          lastAgentWorkAt: row.lastAgentWorkAt ?? null,
          startedAt: row.startedAt ?? null,
          blocksOpenPr: row.blocksOpenPr === true,
          expectedOutputs: outputs,
        }
      : null;
  const owed: OwedSlot[] = [];
  const keys = deriveSlotKeys(outputs);
  for (const [i, slot] of outputs.entries()) {
    if (!slot || typeof slot !== "object") continue;
    if (!isOwedSlot(slot, outputs)) continue;
    // THE rule's class, on the needs-you read. A slot it puts in NO list
    // (folded under a head still asked, A5 and L6b; parked, A4 check 3) has
    // no row: the SQL count gives it no class either
    // (`needsYouSlotClassSql`), and a row with no class would be drawn in
    // the headline (`owedSlotClassOf`), one card more than the count says
    // (finding 70f4b9fd).
    const needsYouClass = facts ? classifyOwedAsk(slot, facts, now) : undefined;
    if (needsYouClass === null) continue;
    // The invariant (`owedSince` present IFF `owner === 'human'`) is enforced on
    // every write path, but this read must not INVENT a timestamp for a row that
    // predates it or was written around the doors: a slot with no stamp cannot
    // be ordered, and silently sorting it as "now" would bury the oldest work.
    // Skipping it would hide it, so it sorts as the OLDEST thing there is —
    // visible, and at the top where an anomaly belongs.
    const owedSince =
      typeof slot.owedSince === "string" ? slot.owedSince : MISSING_OWED_SINCE;
    // A decision slot stored without an ask reads as its derived confirm.
    const ask = effectiveSlotAsk(slot);
    owed.push({
      sessionId: row.id,
      sessionGoal: row.goal,
      sessionTitle: resolveSessionTitle(row) || null,
      sessionStatus: row.status,
      subjectEntityId: row.subjectEntityId ?? null,
      workspaceId: row.workspaceId,
      projectId: row.projectId,
      label: slot.label,
      ...(keys[i] ? { slotKey: keys[i] } : {}),
      kind: slot.kind,
      ...(slot.icon !== undefined ? { icon: slot.icon } : {}),
      ...(slot.blockedReason !== undefined
        ? { blockedReason: slot.blockedReason }
        : {}),
      // The current head of folded questions says how many wait behind it
      // (A5), derived here on read so a promoted head says it too.
      ...withFoldedLine(slot, outputs),
      owedSince,
      ...(slot.claimedDone !== undefined
        ? { claimedDone: slot.claimedDone }
        : {}),
      ...(slot.criterionKey !== undefined
        ? { criterionKey: slot.criterionKey }
        : {}),
      // Truthiness, not `!== undefined`: a STORED slot never carries `null`
      // (the merge deletes it), and a legacy row that somehow does must read
      // as "no pointer", not leak the wire's CLEAR into a read model.
      ...(slot.ref ? { ref: slot.ref } : {}),
      // Raw here (the projection is pure); `stampOwedSlots` floors it on the reader.
      ...(slot.anchor ? { anchor: slot.anchor } : {}),
      ...(ask ? { ask } : {}),
      ...(slot.pendingRelay ? { pendingRelay: slot.pendingRelay } : {}),
      ...(slot.askedBy ? { askedBy: slot.askedBy } : {}),
      ...askCauseOf(slot),
      ...unblocksOf(slot),
      ...(needsYouClass ? { needsYouClass } : {}),
      ...(facts?.blocksOpenPr ? { blocksOpenPr: true as const } : {}),
      ...(slot.keptOwedAt ? { keptOwedAt: slot.keptOwedAt } : {}),
      ...(slot.laterUntil ? { laterUntil: slot.laterUntil } : {}),
      ...(slot.paramName ? { paramName: slot.paramName } : {}),
      ...(slot.askVersion !== undefined ? { askVersion: slot.askVersion } : {}),
      ...causeOfAsk(slot),
      ...blockerOf(slot),
    });
  }
  return owed;
}

function causeOfAsk(slot: ExpectedOutput): Pick<OwedSlot, "causeKey"> {
  const causeKey = askCauseKeyOf(slot);
  return causeKey ? { causeKey } : {};
}

/**
 * Each slot with a cause, with how many asks were merged into it: one read for
 * the page (`countMergedAsks`), none when no slot names a cause.
 */
async function withAskCounts(
  userId: string,
  rows: ReadonlyArray<{ id: string; expectedOutputs: unknown }>,
  slots: OwedSlot[]
): Promise<OwedSlot[]> {
  const sessionIds = slots.flatMap((s) => (s.causeKey ? [s.sessionId] : []));
  if (sessionIds.length === 0) return slots;
  const { countMergedAsks, mergedAskCountKey } =
    await import("./merged-asks.js");
  const merged = await countMergedAsks(userId, sessionIds);
  if (merged.size === 0) return slots;
  const outputsOf = new Map(
    rows.map((r) => [r.id, (r.expectedOutputs ?? []) as ExpectedOutput[]])
  );
  return slots.map((s) => {
    if (!s.causeKey) return s;
    const outputs = outputsOf.get(s.sessionId) ?? [];
    const i = outputs.findIndex(
      (o) => o?.label === s.label && isOwedSlot(o, outputs)
    );
    const key = deriveSlotKeys(outputs)[i];
    const n = key
      ? merged.get(mergedAskCountKey({ sessionId: s.sessionId, key }))
      : undefined;
    return n ? { ...s, askCount: n + 1 } : s;
  });
}

/** `why`, plus the "+N more" line when folded questions wait behind it (A5). */
function withFoldedLine(
  slot: ExpectedOutput,
  outputs: readonly ExpectedOutput[]
): Pick<OwedSlot, "why"> {
  const n = foldedBehind(
    slot as unknown as Record<string, unknown>,
    outputs as unknown as ReadonlyArray<Record<string, unknown>>
  );
  if (n === 0) return slot.why !== undefined ? { why: slot.why } : {};
  return { why: withMoreLine(slot.why, n) };
}

/** The declared blocker trio, carried as stored (absent fields stay absent). */
function blockerOf(
  slot: ExpectedOutput
): Pick<OwedSlot, "blocks" | "blockerKey" | "clearedBy"> {
  return {
    ...(isPlainObject(slot.blocks) ? { blocks: slot.blocks } : {}),
    ...(typeof slot.blockerKey === "string" && slot.blockerKey
      ? { blockerKey: slot.blockerKey }
      : {}),
    ...(isPlainObject(slot.clearedBy) ? { clearedBy: slot.clearedBy } : {}),
  };
}

function isPlainObject<T>(v: T | null | undefined): v is T {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function unblocksOf(slot: ExpectedOutput): { unblocks?: string } {
  const line = effectiveSlotUnblocks(slot as AskCardSlot);
  return line ? { unblocks: line } : {};
}

function askCauseOf(slot: ExpectedOutput): { askCause?: AskCause } {
  const cause = effectiveAskCause(slot as AskCardSlot);
  return cause ? { askCause: cause } : {};
}

/**
 * The askers' display names, in ONE users read for the whole page
 * (`participantDisplayNames`, the roster's own naming). Loaded lazily, like
 * "What I looked at", so a page with no asker pays nothing. An asker the pod
 * cannot name keeps its id and gets no name, never its id as a name.
 */
async function withAskerNames(slots: OwedSlot[]): Promise<OwedSlot[]> {
  const ids = [
    ...new Set(slots.flatMap((s) => (s.askedBy ? [s.askedBy] : []))),
  ];
  if (ids.length === 0) return slots;
  const { participantDisplayNames } =
    await import("../tracks/track-participant-store.js");
  const names = await participantDisplayNames(ids);
  return slots.map((s) => {
    const name = s.askedBy ? names.get(s.askedBy) : undefined;
    return name ? { ...s, askedByName: name } : s;
  });
}

/**
 * The sessions an owed read looks at: the owner floor (or a container's
 * floor), the lens, the owed-slot predicate and the draft rule. ONE builder
 * for the page ({@link listOwedSlots}) and THE count ({@link countNeedsYouOwed}),
 * so the number and the rows read one population.
 */
/** `ids` as ONE bound `uuid[]` parameter (never one parameter per id). */
function uuidArrayParam(ids: readonly string[]): SQL {
  return drizzleSql`${`{${ids.join(",")}}`}::uuid[]`;
}

/**
 * Which of `ids` hold an open PR (`sessionIdsBlockingOpenPr`, loaded on first
 * use): the read the page and the count make when the caller shares none.
 * One loader for both, so this generic file names the dev module once.
 */
export function readBlockingOpenPr(
  userId: string,
  ids: readonly string[],
  roster?: boolean
): Promise<Set<string>> {
  return import("../dev-loop/open-pr-blocking.js").then((m) =>
    m.sessionIdsBlockingOpenPr({ userId, roster }, ids)
  );
}

function owedSessionConditions(
  params: Omit<ListOwedSlotsParams, "limit">
): SQL[] {
  const { userId, scope } = params;
  if (params.containerFloored && !params.sessionIds) {
    throw new Error("listOwedSlots: a container read names its sessionIds");
  }
  const conditions: SQL[] = [
    // THE session read predicate, owner-only (`roster` off: what the person
    // owes is on the sessions they OWN). Without a key grant it is exactly the
    // bare owner floor; under a scoped key it ANDs the key's grant (`session`
    // subject), so this read is bounded by the grant like `GET /focus-sessions`
    // and a space-scoped key (a pod app) reads only its granted spaces' asks.
    // A container read keeps the grant alone: its ids are the caller's floor.
    params.containerFloored
      ? (grantReadPredicate(focusSessions) ?? drizzleSql`true`)
      : sessionReadableWhere({ userId }),
    ...sessionScopeConditions(scope),
    owedSlotPrefilter(),
    owedSlotWhere(),
  ];
  if (params.sessionId) conditions.push(eq(focusSessions.id, params.sessionId));
  if (params.sessionIds)
    conditions.push(inArray(focusSessions.id, [...params.sessionIds]));
  if (params.trackId)
    conditions.push(eq(focusSessions.trackId, params.trackId));
  if (params.subject) conditions.push(sessionSubjectWhere(params.subject));
  if (params.excludeDrafts) conditions.push(notTriagePendingWhere());
  if (params.onlyDrafts) conditions.push(triagePendingWhere());
  if (params.needsYouLens) {
    conditions.push(
      or(
        notTriagePendingWhere(),
        and(triagePendingWhere(), draftAskPrefilter())
      ) as SQL
    );
  }
  return conditions;
}

/**
 * Every slot owed by this user, oldest first — across every session they own,
 * open or closed, in any workspace the lens allows.
 *
 * NO status filter, deliberately. A slot handed to the human on a session that
 * has since closed / failed / gone stale is STILL owed: the work was declared,
 * the session ended, and somebody still has to do it. The only exit besides
 * doing it is `cancelled`, which STAMPS `retiredAt` on the way out
 * (`complete-session.ts`) and so drops out of the predicate above — a receipt,
 * never a delete.
 */
export async function listOwedSlots(
  params: ListOwedSlotsParams
): Promise<OwedSlot[]> {
  const { userId, limit } = params;
  const conditions = owedSessionConditions(params);
  const leadIds = params.leadSlotKeys
    ? [...new Set([...params.leadSlotKeys].map((k) => k.split("\u0000")[0]!))]
    : [];
  // The headline's sessions first (`leadSlotKeys`), then oldest owed first.
  const pageOrder: SQL[] =
    leadIds.length > 0
      ? [
          drizzleSql`(CASE WHEN ${inArray(focusSessions.id, leadIds)} THEN 0 ELSE 1 END)`,
          owedSlotOrder(),
        ]
      : [owedSlotOrder()];

  // The needs-you lens reads each session's agent evidence ONCE for the PAGE
  // (`sessionAgentEventClocks`), never per session or per slot and never
  // over every candidate. The page's ids are chosen ONCE, in a CTE with the page's own
  // WHERE, order and limit (`ny_page`); the clocks and the page both read it.
  const pageIds = params.needsYouLens
    ? db.$with("ny_page").as(
        db
          .select({ id: focusSessions.id })
          .from(focusSessions)
          .where(and(...conditions))
          .orderBy(...pageOrder)
          .limit(limit)
      )
    : undefined;
  // The clocks feed only the rule's class (`projectOwedSlots`), so they count
  // agent events and room posts since the stopped clock, as the count does:
  // an older one never moves the class. Taken before the class's own clock,
  // so it can only see MORE, never less.
  const clocks = pageIds
    ? sessionAgentEventClocks(
        "focus_sessions",
        drizzleSql`SELECT ny_page.id FROM ny_page`,
        {
          since: new Date(
            (params.now ?? new Date()).getTime() - NEEDS_YOU_STOPPED_AFTER_MS
          ),
        }
      )
    : undefined;
  // The lens always has its clocks (`pageIds` is the lens); the class bound
  // stands in for the type only.
  const evidence = clocks ?? needsYouClassSince(params.now ?? new Date());
  const fields = {
    id: focusSessions.id,
    title: focusSessions.title,
    goal: focusSessions.goal,
    status: focusSessions.status,
    workspaceId: focusSessions.workspaceId,
    projectId: focusSessions.projectId,
    subjectEntityId: focusSessions.subjectEntityId,
    expectedOutputs: focusSessions.expectedOutputs,
    ...(params.needsYouLens
      ? {
          isDraft: drizzleSql<boolean>`(${triagePendingWhere()})`,
          startedAt: focusSessions.startedAt,
          turnInFlight: drizzleSql<boolean>`${sessionTurnInFlightSql("focus_sessions")}`,
          lastAgentActivityAt: drizzleSql<
            Date | string | null
          >`${sessionLastAgentActivitySql("focus_sessions", evidence)}`,
          lastAgentWorkAt: drizzleSql<
            Date | string | null
          >`${sessionLastAgentWorkSql("focus_sessions", evidence)}`,
        }
      : {}),
  };
  // Oldest owed slot first, computed from the same predicate the WHERE uses
  // (under `leadSlotKeys`, the headline's sessions before it: `pageOrder`).
  // Rows are capped at `limit` because a session yields at least one slot, so
  // `limit` rows can never yield fewer than `limit` slots when more exist —
  // and the ones this cuts are, by this ordering, the NEWEST (or, with a
  // lead, the newest of the rest: never a headline ask the page can hold).
  const rows =
    pageIds && clocks
      ? await db
          .with(pageIds)
          .select(fields)
          .from(focusSessions)
          .leftJoin(clocks.table, clocks.on)
          // The page IS `ny_page`: its rows already passed every condition.
          .where(
            drizzleSql`${focusSessions.id} IN (SELECT ny_page.id FROM ny_page)`
          )
          .orderBy(owedSlotOrder())
          .limit(limit)
      : await db
          .select(fields)
          .from(focusSessions)
          .where(and(...conditions))
          .orderBy(owedSlotOrder())
          .limit(limit);

  // The page's slots, oldest first (the headline's first, `leadSlotKeys`),
  // given the sessions that hold an open PR. Which slots it holds and in
  // which order never depend on that fact (it moves only a slot's class and
  // its `blocksOpenPr`): the lead is THE count's, read before this page.
  const lead = params.needsYouLens ? params.leadSlotKeys : undefined;
  const leadRank = (s: OwedSlot) =>
    lead?.has(owedSlotKey(s.sessionId, s.label)) ? 0 : 1;
  const pageOf = (blocking: ReadonlySet<string>): OwedSlot[] =>
    rows
      .flatMap((r) => {
        const owed = projectOwedSlots(
          { ...(r as OwedRow), blocksOpenPr: blocking.has(r.id) },
          params.now
        );
        // The needs-you lens: on a DRAFT only the slots with an ask count
        // (`ask` here is already `effectiveSlotAsk`, see `projectOwedSlots`).
        return params.needsYouLens && (r as OwedRow).isDraft
          ? owed.filter((s) => s.ask != null)
          : owed;
      })
      .sort(
        (a, b) =>
          leadRank(a) - leadRank(b) ||
          (a.owedSince < b.owedSince ? -1 : a.owedSince > b.owedSince ? 1 : 0)
      )
      .slice(0, limit);
  const stamp = async (slots: OwedSlot[]) => {
    const stamped = await stampOwedSlots(userId, slots, {
      // An option flag, absent = off (the truthiness the read always used).
      blockedThings:
        params.needsYouLens === true && !params.withoutBlockedThings,
    });
    return params.needsYouLens ? withAskCounts(userId, rows, stamped) : stamped;
  };

  // The needs-you rule reads whether the session blocks an open PR: one read
  // for the page, the same helper every other classifier calls (or the
  // caller's shared read). A failed read THROWS: never "no open PR".
  if (!params.needsYouLens || params.withoutOpenPrFact) {
    return stamp(pageOf(new Set()));
  }
  const ids = rows.map((r) => r.id);
  // The page's names and things need only which slots it holds, so they are
  // read beside the open-PR read (a shared one waits for its other
  // consumers), then laid onto the classified slots one for one.
  const [blocking, stamped] = await Promise.all([
    params.openPrRead
      ? params.openPrRead(ids)
      : readBlockingOpenPr(userId, ids),
    stamp(pageOf(new Set())),
  ]);
  // `stamped` was projected with no open PR: only the class and the flag move.
  return pageOf(blocking).map((slot, i) => ({
    ...stamped[i]!,
    ...("needsYouClass" in slot ? { needsYouClass: slot.needsYouClass } : {}),
    ...(slot.blocksOpenPr ? { blocksOpenPr: slot.blocksOpenPr } : {}),
  }));
}

/**
 * THE needs-you owed count, by class (decision a93a7086, founder 8 Dec 2026):
 * every owed ask of the needs-you lens is CLASSIFIED AND COUNTED IN SQL
 * (`needsYouSlotClassSql`, the rule's twin, held equal by its PGlite parity
 * test), never by counting the rows of a capped page. The page kept the 100
 * OLDEST asks, so on the founder's pod (about 262 owed) the headline read 1
 * while 112 needed the person.
 *
 * Read in three steps over ONE population (`owedSessionConditions`, the
 * page's own): the sessions that owe (ids only, no cap), whether each holds
 * an open PR (one read, the caller's shared one when given), then one grouped
 * pass that classifies every owed slot with the page's event clocks over
 * those sessions. A draft counts only the slots that ask (`SLOT_HAS_ASK_SQL`,
 * the twin of the page's filter). Returns the counts in the rule's folds
 * (`changesToReview` 0: proposals are not slots), the HEADLINE slots (the
 * page's `leadSlotKeys`) and the open-PR sessions (the page's PR fact, so it
 * is never read twice). A failed read THROWS: never zero.
 */
export interface NeedsYouOwedCounts {
  /** Owed asks by the rule's class; `needsYou` = the headline asks. */
  folds: NeedsYouFoldCounts;
  /** Every owed ask the lens counts, whatever its class. */
  total: number;
  /** The headline asks, keyed by {@link owedSlotKey}. */
  headline: ReadonlySet<string>;
  /** Owing sessions that hold an open PR (the rule's `blocksOpenPr`). */
  openPrSessionIds: ReadonlySet<string>;
}

export async function countNeedsYouOwed(
  params: Omit<
    ListOwedSlotsParams,
    "limit" | "excludeDrafts" | "onlyDrafts" | "needsYouLens" | "leadSlotKeys"
  >
): Promise<NeedsYouOwedCounts> {
  const conditions = owedSessionConditions({ ...params, needsYouLens: true });
  const now = params.now ?? new Date();
  const empty = (): NeedsYouOwedCounts => ({
    folds: {
      needsYou: 0,
      working: 0,
      stopped: 0,
      stoppedSessions: 0,
      reviewLater: 0,
      fromSystem: 0,
      changesToReview: 0,
    },
    total: 0,
    headline: new Set(),
    openPrSessionIds: new Set(),
  });
  const owing = await db
    .select({ id: focusSessions.id })
    .from(focusSessions)
    .where(and(...conditions));
  const ids = owing.map((r) => r.id);
  if (ids.length === 0) return empty();
  const blocking = params.withoutOpenPrFact
    ? new Set<string>()
    : params.openPrRead
      ? await params.openPrRead(ids)
      : await readBlockingOpenPr(params.userId, ids);
  const blockingIds = ids.filter((id) => blocking.has(id));
  const blocksOpenPr =
    blockingIds.length > 0
      ? drizzleSql`focus_sessions.id = ANY(${uuidArrayParam(blockingIds)})`
      : drizzleSql`false`;
  // The owing ids are bound ONCE (`ny_owing`), read by the clocks and the
  // slot pass. The clocks count agent events and room posts only since the
  // stopped clock: the class compares them with nothing older, so it never
  // moves (`sessionAgentEventClocks` `since`).
  const clocks = sessionAgentEventClocks(
    "focus_sessions",
    drizzleSql`SELECT ny_owing.id FROM ny_owing`,
    { since: new Date(now.getTime() - NEEDS_YOU_STOPPED_AFTER_MS) }
  );
  const cls = needsYouSlotClassSql("focus_sessions", now, blocksOpenPr, clocks);
  const rows = (await db.execute(drizzleSql`
    WITH ny_owing AS MATERIALIZED (
      SELECT unnest(${uuidArrayParam(ids)}) AS id
    )
    SELECT ny_slot.cls AS cls,
           count(*)::int AS n,
           count(DISTINCT ny_slot.session_id)::int AS sessions,
           coalesce(
             jsonb_agg(jsonb_build_array(ny_slot.session_id, ny_slot.label))
               FILTER (WHERE ny_slot.cls = 'needs_you'),
             '[]'::jsonb
           ) AS headline
      FROM (
        SELECT focus_sessions.id::text AS session_id,
               slot->'label' AS label,
               ${cls} AS cls
          FROM focus_sessions
          LEFT JOIN ${clocks.table} ON ${clocks.on}
          CROSS JOIN LATERAL jsonb_array_elements(
            CASE WHEN jsonb_typeof(focus_sessions.expected_outputs) = 'array'
                 THEN focus_sessions.expected_outputs ELSE '[]'::jsonb END
          ) AS slot
         WHERE focus_sessions.id IN (SELECT ny_owing.id FROM ny_owing)
           -- The page's draft rule: on a draft only a slot that asks (the
           -- page's isDraft is triagePendingWhere, whose exact complement
           -- this is, a NULL origin included).
           AND (${notTriagePendingWhere()} OR ${SLOT_HAS_ASK_SQL})
      ) ny_slot
     WHERE ny_slot.cls IS NOT NULL
     GROUP BY ny_slot.cls
  `)) as unknown as
    { rows: Array<Record<string, unknown>> } | Array<Record<string, unknown>>;
  const list = Array.isArray(rows) ? rows : rows.rows;
  const out = empty();
  const headline = new Set<string>();
  for (const r of list) {
    const n = Number(r.n);
    const sessions = Number(r.sessions);
    out.total += n;
    switch (r.cls as NeedsYouSlotClass) {
      case "needs_you":
        out.folds.needsYou += n;
        break;
      case "working":
        out.folds.working += n;
        break;
      case "stopped":
        out.folds.stopped += n;
        out.folds.stoppedSessions += sessions;
        break;
      case "review_later":
        out.folds.reviewLater += n;
        break;
      case "from_system":
        out.folds.fromSystem += n;
        break;
    }
    const keys = (
      typeof r.headline === "string" ? JSON.parse(r.headline) : r.headline
    ) as Array<[string, unknown]>;
    for (const [sessionId, label] of keys) {
      headline.add(owedSlotKey(sessionId, label));
    }
  }
  return { ...out, headline, openPrSessionIds: new Set(blockingIds) };
}

/**
 * What the owed page shows beside each slot, read once for the page: the
 * thing an ask holds up (plan e7f753db §9; one entity read under THIS
 * reader's floor, needs-you only), the askers' names, and "What I looked at"
 * (names through the reader's access floor). Each stamp maps the page one for
 * one and touches only its own field. Loaded lazily, so the access registry
 * stays out of this read's import graph on the common path (and out of every
 * suite that mocks `@synap/database` around it).
 */
async function stampOwedSlots(
  userId: string,
  slots: OwedSlot[],
  opts: { blockedThings: boolean }
): Promise<OwedSlot[]> {
  const placed = opts.blockedThings
    ? await (
        await import("./blocked-things.js")
      ).withBlockedThings(userId, slots)
    : slots;
  const named = await (
    await import("./looked-at.js")
  ).withReadableAnchors(userId, await withAskerNames(placed));
  // The hand-back's `show` is named by the same read (`looked-at.ts`).
  if (!named.some((s) => s.ask?.lookedAt?.length || s.ask?.show?.length)) {
    return named;
  }
  const { resolveLookedAtForReader } = await import("./looked-at.js");
  return resolveLookedAtForReader(userId, named);
}

/** One slot that holds up one or more of the asked things (plan e7f753db §9). */
export interface BlockingSlot {
  sessionId: string;
  /** The DECLARED label — the slot door's key; the ref's label. */
  label: string;
  /** `human`: owed to the person (a need-you card); `agent`: a runnable blocker. */
  owner: "human" | "agent";
  blockedReason?: ExpectedOutput["blockedReason"];
  blocks?: SlotBlocks;
  blockerKey?: string;
  clearedBy?: SlotClearedBy;
  /** The ASKED things it holds up (its `blocks.entityId`, else what its session is on). */
  thingIds: string[];
}

/**
 * SQL superset of "this session holds an agent slot that declares the thing
 * it blocks": any slot whose `blocks` is an object. A PREFILTER, like
 * {@link owedSlotPrefilter}; {@link isAgentBlockingSlot} decides per slot.
 */
function agentBlockerPrefilter(): SQL {
  return drizzleSql`${focusSessions.expectedOutputs} @> '[{"blocks": {}}]'::jsonb`;
}

/** SQL: some slot of the session names one of `ids` in `blocks.entityId`. */
function slotBlocksAnyWhere(ids: readonly string[]): SQL {
  return drizzleSql`EXISTS (
    SELECT 1 FROM jsonb_array_elements(
      CASE WHEN jsonb_typeof(${focusSessions.expectedOutputs}) = 'array'
           THEN ${focusSessions.expectedOutputs}
           ELSE '[]'::jsonb END
    ) AS slot
    WHERE slot->'blocks'->>'entityId' IN (${drizzleSql.join(
      ids.map((id) => drizzleSql`${id}`),
      drizzleSql`, `
    )})
  )`;
}

/**
 * An AGENT's slot holds a thing up only when it DECLARES what it blocks
 * (`blocks`), is still outstanding (the one deliverable floor), and its
 * session is open and accepted: an agent that stopped, or a draft nobody
 * accepted, runs nothing, so its slot blocks nothing. Pure.
 */
export function isAgentBlockingSlot(
  slot: ExpectedOutput,
  session: { status: string; isDraft: boolean }
): boolean {
  return (
    slot.owner !== "human" &&
    isPlainObject(slot.blocks) &&
    isDeliverableOutstanding(slot) &&
    !session.isDraft &&
    (OPEN_SESSION_STATUSES as readonly string[]).includes(session.status)
  );
}

/**
 * THE BATCHED BLOCKER READ (plan e7f753db §9): every slot that holds up one
 * of `thingIds`, in ONE query for the whole set — a board's cards, statusOf's
 * things, the watcher's chunk — each tagged with the asked things it blocks.
 *
 * A slot holds a thing up when it names it (`blocks.entityId`), or names none
 * and its session is ON the thing (`sessionSubjectWhere`: its subject, or a
 * worker session targeting it). Which slots:
 *   · a person's owed slot, under THE needs-you lens (a draft's ask-less slot
 *     waits on nobody) — the same population the waiting-on counted before;
 *   · an agent's slot only when it declares `blocks` ({@link isAgentBlockingSlot}).
 *
 * Floored like the owed read: the sessions the reader may read
 * (`sessionReadableWhere`, owner-only). Bounded by the ids, never paged: a
 * thing's blockers are all its blockers. THROWS on a failed read.
 */
export async function listBlockingSlots(params: {
  userId: string;
  thingIds: readonly string[];
}): Promise<BlockingSlot[]> {
  const asked = [...new Set(params.thingIds.filter(Boolean))];
  if (asked.length === 0) return [];
  const askedSet = new Set(asked);
  const idList = drizzleSql.join(
    asked.map((id) => drizzleSql`${id}`),
    drizzleSql`, `
  );
  const rows = await db
    .select({
      id: focusSessions.id,
      status: focusSessions.status,
      expectedOutputs: focusSessions.expectedOutputs,
      isDraft: drizzleSql<boolean>`(${triagePendingWhere()})`,
      // The asked things the session is ON (its subject, the things it
      // targets as a worker) — what a slot naming no thing blocks. The
      // session's id is spelled qualified: in this single-table select drizzle
      // prints `${focusSessions.id}` as a bare `"id"`, which inside the links
      // subquery is `bl.id` and matched no worker's targets link.
      onThings: drizzleSql<string[]>`ARRAY(
        SELECT x FROM unnest(ARRAY[${idList}]::text[]) AS x
        WHERE x = ${focusSessions.subjectEntityId}::text
           OR EXISTS (
             SELECT 1 FROM ${links} bl
             WHERE bl.from_type = 'session'
               AND bl.from_id = ${focusSessions}.${drizzleSql.identifier(focusSessions.id.name)}::text
               AND bl.to_type = 'entity'
               AND bl.link_type = 'targets'
               AND bl.metadata->>'role' = ${WORKER_TARGET_LINK_ROLE}
               AND bl.to_id = x))`,
    })
    .from(focusSessions)
    .where(
      and(
        sessionReadableWhere({ userId: params.userId }),
        or(
          sessionSubjectWhere({ kind: "entities", entityIds: asked }),
          slotBlocksAnyWhere(asked)
        ),
        or(
          and(
            owedSlotPrefilter(),
            owedSlotWhere(),
            or(
              notTriagePendingWhere(),
              and(triagePendingWhere(), draftAskPrefilter())
            )
          ),
          and(
            agentBlockerPrefilter(),
            inArray(focusSessions.status, [...OPEN_SESSION_STATUSES]),
            notTriagePendingWhere()
          )
        )
      )
    );

  const out: BlockingSlot[] = [];
  for (const row of rows) {
    const outputs: ExpectedOutput[] = Array.isArray(row.expectedOutputs)
      ? (row.expectedOutputs as ExpectedOutput[])
      : [];
    const isDraft = row.isDraft === true;
    const onThings = (Array.isArray(row.onThings) ? row.onThings : []).filter(
      (id) => askedSet.has(id)
    );
    for (const slot of outputs) {
      if (!isPlainObject(slot)) continue;
      const human =
        isOwedSlot(slot, outputs) &&
        (!isDraft || effectiveSlotAsk(slot) != null);
      const agent =
        !human && isAgentBlockingSlot(slot, { status: row.status, isDraft });
      if (!human && !agent) continue;
      const named = isPlainObject(slot.blocks)
        ? slot.blocks.entityId
        : undefined;
      const thingIds = named ? (askedSet.has(named) ? [named] : []) : onThings;
      if (thingIds.length === 0) continue;
      out.push({
        sessionId: row.id,
        label: slot.label,
        owner: human ? "human" : "agent",
        ...(slot.blockedReason !== undefined
          ? { blockedReason: slot.blockedReason }
          : {}),
        ...blockerOf(slot),
        thingIds,
      });
    }
  }
  return out;
}

/**
 * Stamp the retirement receipt on every still-owed slot (`which` narrows it).
 * Pure.
 *
 * Slots that are done, already retired, or agent-owned are untouched: this
 * records that the CLOSE is why the human no longer owes them, and that is
 * only true of the ones they still owed.
 */
export function stampRetired(
  outputs: ExpectedOutput[],
  reason: ExpectedOutput["retiredReason"],
  now: Date = new Date(),
  which: (slot: ExpectedOutput) => boolean = () => true
): ExpectedOutput[] {
  const at = now.toISOString();
  // The person's whole obligation, a grade still waiting on its output
  // included (`deliverableOwedBy`, the slot alone): a cancel ends it too.
  return outputs.map((o) =>
    o && typeof o === "object" && deliverableOwedBy(o) === "you" && which(o)
      ? { ...o, retiredAt: at, retiredReason: reason }
      : o
  );
}

/**
 * Does this owed slot end with its session? `askEndsWithSession`
 * (`@synap-core/types/ask`), the rule the card's fate mark reads too, through
 * `effectiveSlotAsk`: a `decision` slot stored with no ask IS a confirm. A
 * `confirm` or a `choose` is the AGENT's need, so it dies with the session
 * (founder, 2026-10-26); an `act`, a `provide` or a `form` is something the
 * person still has to do or hand over, and a slot with no ask is owed work.
 */
export function slotEndsWithSession(slot: ExpectedOutput): boolean {
  return askEndsWithSession(slot as AskCardSlot);
}

/**
 * WHAT A CLOSE DOES TO THE OWED SLOTS — the rule, pure, so "which terminal
 * status retires what" is testable without a database and cannot be
 * re-decided inline at the close door.
 *
 *  - `cancelled` ends the obligation: every owed slot is stamped
 *    `session_cancelled`.
 *  - `closed` / `failed` keep the person's deliverables owed (the work was
 *    declared, the session ended, somebody still has to do it) and retire the
 *    agent's own asks (`slotEndsWithSession`) as `session_ended`.
 *  - `stale` never reaches the close door at all — the reaper stamps it
 *    directly — so its slots survive, by design rather than by accident.
 *
 * `keep` names slots (by label, matched through `normalizeExpectedLabel`)
 * the closing agent explicitly left owed (`questionDispositions`
 * `keep_as_owed`): its word beats both rules, and the slot is stamped
 * `keptOwedAt` so its fate no longer says it ends with the session.
 *
 * Returns `null` when nothing changes.
 */
export function retirementForClose(
  outputs: ExpectedOutput[],
  terminalStatus: "closed" | "cancelled" | "failed",
  now: Date = new Date(),
  keep: ReadonlySet<string> = new Set()
): { outputs: ExpectedOutput[]; retiredSlots: number } | null {
  const keptLabels = new Set(
    [...keep].map((l) => normalizeExpectedLabel(l) ?? l)
  );
  // The slot alone, as `stampRetired` reads it: a grade waiting on its
  // output is still the person's obligation for a cancel.
  const owed = (o: ExpectedOutput): boolean =>
    !!o && typeof o === "object" && deliverableOwedBy(o) === "you";
  const kept = (o: ExpectedOutput): boolean =>
    keptLabels.has(normalizeExpectedLabel(o.label) ?? o.label);
  const which = (o: ExpectedOutput): boolean =>
    !kept(o) && (terminalStatus === "cancelled" || slotEndsWithSession(o));
  const retiredSlots = outputs.filter((o) => owed(o) && which(o)).length;
  const keeps = outputs.some((o) => owed(o) && kept(o) && !o.keptOwedAt);
  if (retiredSlots === 0 && !keeps) return null;
  const at = now.toISOString();
  return {
    outputs: stampRetired(
      outputs,
      terminalStatus === "cancelled" ? "session_cancelled" : "session_ended",
      now,
      which
    ).map((o) =>
      owed(o) && kept(o) && !o.keptOwedAt ? { ...o, keptOwedAt: at } : o
    ),
    retiredSlots,
  };
}
