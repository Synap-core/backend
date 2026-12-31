/**
 * THE ONE DOOR that writes `proposals.status`.
 *
 * Before this module the status had about 140 writers in 62 files, each with
 * its own `WHERE` (or none) and no shared rule for which move is allowed. That
 * is how an approved proposal could be relabelled `rejected` by a job, how the
 * reject door could overwrite an approval, and how an executor could report
 * success while the row stayed `pending` (#427). Every status write now goes
 * through {@link transitionProposal}, which adds the transition table's guard
 * to the caller's own predicate. Tripwire `proposal-status-one-door`
 * (packages/api/src/__tripwires__) fails when any other file writes the column.
 *
 * The table is the transitions the pod actually makes (read from every writer
 * on 2026-10-28), not an ideal: each row names its writer. A move it does not
 * list matches no row, so the write is a no-op — never an overwrite.
 *
 * Not here, on purpose: inserts. A new proposal is born with its status
 * (`pending`, or `auto_approved` for a receipt); that is not a transition.
 *
 * THE TRANSITION: every move also OWES a `proposal.transition.completed` (the
 * one transition shape, categories from `PROPOSAL_STATUS_DECLARATION`) in the
 * SAME STATEMENT as the write: the lock, the outbox insert and the UPDATE are
 * one `WITH … UPDATE`, atomic on any executor, with no transaction or savepoint
 * of its own (see {@link transitionProposal}). The call keeps the builder's
 * contract (await it, or chain `.returning(…)`), so its ~150 call sites are
 * unchanged. The sweeper delivers the transition.
 *
 * THE REVIEW FACT (durable events W-d, E-β2): a move INTO `approved` or
 * `rejected` also owes `proposal.approved.completed`
 * / `proposal.rejected.completed` in that same statement (an `event_outbox`
 * row, delivery `full`): the review and its fact commit together. Before, the
 * fact was a fire-and-forget emit in `emitProposalReviewed`, after the commit,
 * which a crash or a queue outage lost. `emitProposalReviewed` now only hands
 * the owed row to the delivery (`deliverOwedReview`); the outbox sweeper is
 * the floor. A self-move (`rejected → rejected`) owes nothing, as it moves
 * nothing. A pod-wide proposal owes one too, with no workspace (the
 * automation trigger hop takes only workspace events, so it skips it).
 */
import { and, inArray, is, sql, SQL } from "drizzle-orm";
import type { PgUpdateSetSource } from "drizzle-orm/pg-core";
import {
  PROPOSAL_STATUS_DECLARATION,
  canTransition,
  statusesThatMayBecome,
} from "@synap-core/types/units";
import { DOCUMENT_PATCH_PROPOSAL_TYPES } from "@synap-core/types/proposals/intent";
import { UNDECIDED_PROPOSAL_STATUSES as UNDECIDED_STATUS_VALUES } from "@synap-core/types/proposals/attention";
import {
  PROPOSAL_ENDED_KEY,
  PROPOSAL_KEPT_KEY,
  type ProposalEndedBy,
  type ProposalEndedInput,
  type ProposalEndedStamp,
} from "@synap-core/types/proposals/ended";
import type { TransitionCause } from "@synap-core/types/lifecycle";
// Type-only: the door runs on the executor it is handed, never on a pool it
// opens itself (a PGlite test or a transaction passes its own).
import type { db } from "../client-pg.js";
import { proposals, ProposalStatus } from "../schema/proposals.js";
import { lifecycleTransitionOutbox } from "../schema/lifecycle-transition-outbox.js";
import type { WorkUnitActor } from "../services/lifecycle/work-unit-transition.js";
import { transitionStamp } from "../services/lifecycle/transition-stamp.js";
import { eventOutbox } from "../schema/event-outbox.js";
import {
  getActingAgentUserId,
  isInsideAutomationRun,
  isProbeWriteContext,
} from "./request-write-context.js";
import { personalRequestSql } from "./personal-proposal-targets.js";
import { uuidFromTextSql } from "./uuid-from-text.js";

type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Anything that can run the move: the pod's db or a transaction. Typed as
 * narrowly as the callers declare it (some hand a "stamp db" typed with
 * `update` only); at runtime every caller hands a db or a transaction, whose
 * `$with` / `with` the door builds its one statement with.
 */
export type ProposalStatusWriter =
  Pick<typeof db, "update"> | Pick<DbTx, "update">;

/** Every column but the status (the door writes it) and the id (never moves). */
export type ProposalTransitionSet = Omit<
  PgUpdateSetSource<typeof proposals>,
  "status" | "id"
>;

const {
  PENDING,
  APPROVED,
  REJECTED,
  AUTO_APPROVED,
  REVERTED,
  APPROVAL_FAILED,
  WITHDRAWN,
  EXPIRED,
} = ProposalStatus;

/**
 * from → the statuses it may move to. A self-move (`approved → approved`) is a
 * re-stamp some doors make today (an executor with no already-approved guard,
 * a second reject); it is listed so those writes behave as before.
 */
export const PROPOSAL_TRANSITIONS: Readonly<
  Record<ProposalStatus, readonly ProposalStatus[]>
> = {
  // Approve (every executor, the shared approval tail), reject, withdraw (the
  // proposer), expire (the lapse scanners, goal end, cleanup packs, a landed
  // record), approval failed (the tail's failure write), auto-approved (an
  // agent's own revised graph capture re-decided under its rule,
  // `redecide-graph-revision.ts`, #512).
  [PENDING]: [
    APPROVED,
    REJECTED,
    WITHDRAWN,
    EXPIRED,
    APPROVAL_FAILED,
    AUTO_APPROVED,
  ],
  // A failed approval stays in the actionable queue: retried (approved, or
  // failed again) or rejected; or its author revises it, which reopens it
  // for review (`proposals-service.ts` revise, #512). It also ends with nobody
  // deciding, like a pending one (decision D2, plan 8032a127, founder 17 Nov
  // 2026: 44 failed rows could leave only through a person's reject, which
  // scores against the agent): withdrawn by its author or replaced by a newer
  // filing (`supersededBy`), expired when its moment passed or its record
  // landed. Neither is scored.
  [APPROVAL_FAILED]: [
    APPROVED,
    APPROVAL_FAILED,
    REJECTED,
    PENDING,
    WITHDRAWN,
    EXPIRED,
  ],
  // Re-stamp; revert; revert-and-reopen (`proposals.revert {reopen}`); a
  // library organise claim given back after a later step threw.
  [APPROVED]: [APPROVED, REVERTED, PENDING, APPROVAL_FAILED],
  // An applied receipt: re-approved (re-runs the executor today), reverted,
  // reopened by revert, or marked failed when its materialization threw
  // (`runMaterializationUnderReceipt`).
  [AUTO_APPROVED]: [APPROVED, REVERTED, PENDING, APPROVAL_FAILED],
  // Reopen puts it back in the queue; a second reject re-stamps it.
  [REJECTED]: [PENDING, REJECTED],
  // Reopen of a reverted proposal (`proposals.revert {reopen}`).
  [REVERTED]: [PENDING],
  // Final: the proposer took it back.
  [WITHDRAWN]: [],
  // Its moment passed: final too, but for ONE kind of expiry. A person may
  // undo a close the reconciler made (`data.ended.waitId`): the door adds
  // that condition itself ({@link MAY_LEAVE_EXPIRED}), so no caller, not even
  // one that omits `from`, can bring back any other expired row.
  [EXPIRED]: [PENDING],
};

/** May a proposal in `from` move to `to`? Pure; the door's guard is built from it. */
export function canTransitionProposal(
  from: ProposalStatus,
  to: ProposalStatus
): boolean {
  return canTransition(PROPOSAL_TRANSITIONS, from, to);
}

/** Every status the table lets reach `to`. */
export function proposalStatusesThatMayBecome(
  to: ProposalStatus
): ProposalStatus[] {
  return statusesThatMayBecome(PROPOSAL_TRANSITIONS, to);
}

/**
 * The statuses nobody has decided yet: waiting for a review, or a review whose
 * approval failed (it is retried, repaired or ended). The end helpers that
 * retire a request whose moment passed (a record landed, a hand-off became
 * moot, a lifetime ran out) take both, and re-assert them in their WHERE.
 * THE list is `@synap-core/types/proposals/attention`'s, which every surface
 * reads through `isProposalUndecided` (plan 8032a127 D6).
 */
export const UNDECIDED_PROPOSAL_STATUSES: readonly ProposalStatus[] =
  UNDECIDED_STATUS_VALUES;

/**
 * The columns an end with NO person writes (decision F2, plan 8032a127): a
 * FAILED row that a sweep or helper expires, or that its author or a newer
 * filing withdraws, names no reviewer and claims no review time, exactly like
 * a pending row that lapses (whose review columns are already empty). The
 * caller writes `updatedAt`, and readers date the end by
 * `coalesce(reviewedAt, updatedAt)` (tripwire history-lens-includes-expired:
 * never stamp a review nobody made). Every end helper spreads this into its
 * `set`, so "who ended it" has one rule.
 */
export function endedByNoPersonSet(): ProposalTransitionSet {
  const failed = sql`${proposals.status} = ${APPROVAL_FAILED}`;
  return {
    reviewedBy: sql`CASE WHEN ${failed} THEN NULL ELSE ${proposals.reviewedBy} END`,
    reviewedAt: sql`CASE WHEN ${failed} THEN NULL ELSE ${proposals.reviewedAt} END`,
  };
}

/**
 * Not a request that PARTLY applied. An item pack (many records removed at
 * once) whose approval stopped midway holds what it applied in
 * `data.outcomes`: it stays for a person to finish or undo. And not a connected
 * plan that partly applied: a failed plan whose undo left
 * steps in place (`planFailure.compensation.notCompensated`) stays failed, so
 * a person sees what landed; no sweep, helper or newer filing ends it (plan
 * 8032a127 Q6; the revise door refuses to reopen it the same way).
 */
export const NOT_PARTLY_APPLIED: SQL = sql`(CASE WHEN jsonb_typeof(${proposals.data} #> '{planFailure,compensation,notCompensated}') = 'array' THEN jsonb_array_length(${proposals.data} #> '{planFailure,compensation,notCompensated}') = 0 ELSE true END AND NOT COALESCE(jsonb_path_exists(${proposals.data}, '$.outcomes.* ? (@.outcome == "applied" && !(exists(@.lost)))'), false))`;

/**
 * The row is not expired, or the reconciler expired it (its stamp names the
 * Wait): AND-ed by the door to every move that could take a row out of
 * `expired`. TS twin: `reconciledWaitId` (`@synap-core/types/proposals/ended`).
 */
const MAY_LEAVE_EXPIRED: SQL = sql`(${proposals.status} <> ${EXPIRED} OR btrim(COALESCE(${proposals.data} -> ${PROPOSAL_ENDED_KEY}::text ->> 'waitId', '')) <> '')`;

/**
 * No person reopened this row after the reconciler closed it
 * (`data.keptByPerson`): every sweep and helper that ends a request because
 * nothing is left to decide leaves such a row to them. TS twin:
 * `isKeptByPerson`.
 */
export const NOT_KEPT_BY_A_PERSON: SQL = sql`(jsonb_typeof(${proposals.data} -> ${PROPOSAL_KEPT_KEY}::text) IS DISTINCT FROM 'object')`;

/** The statuses that mean "the approval applied". */
export const APPLIED_PROPOSAL_STATUSES: readonly ProposalStatus[] = [
  APPROVED,
  AUTO_APPROVED,
];

/** The CTE that locks the rows a move matches (the compare-and-set). */
const LOCKED_CTE = "proposal_transition_locked";
/** The CTE that owes their transitions (the outbox insert). */
const OWED_CTE = "proposal_transition_owed";
/** The CTE that owes a review's fact (`proposal.approved` / `.rejected`). */
const REVIEWED_CTE = "proposal_transition_reviewed";

/**
 * The moves that owe a review fact, and its action: the catalog types
 * `proposal.approved.completed` and `proposal.rejected.completed`
 * (`OperationalEventTypes.PROPOSAL_APPROVED` / `PROPOSAL_REJECTED`).
 */
export const PROPOSAL_REVIEW_FACT_ACTIONS: Readonly<
  Partial<Record<ProposalStatus, "approved" | "rejected">>
> = { [APPROVED]: "approved", [REJECTED]: "rejected" };

/** The catalog type a review fact is owed as. */
export function proposalReviewFactType(action: "approved" | "rejected") {
  return `proposal.${action}.completed` as const;
}

/** `CASE <expr> WHEN '<status>' THEN '<category>' … END`, from the declaration. */
function categoryCaseSql(expr: SQL): SQL {
  const whens = Object.entries(PROPOSAL_STATUS_DECLARATION)
    .map(([status, { category }]) => `WHEN '${status}' THEN '${category}'`)
    .join(" ");
  return sql`CASE ${expr} ${sql.raw(whens)} END`;
}

/**
 * The document section a `document/*` patch proposal addresses, as SQL over
 * the proposal row `p`: the document (its target) and the section ids its
 * ops name (the payload nested under `data` or flat, as the patch doors file
 * it). Null for any other proposal. A proposed section joins the door as its
 * proposal.
 */
function sectionSql(): SQL {
  const types = sql.raw(
    DOCUMENT_PATCH_PROPOSAL_TYPES.map((t) => `'${t}'`).join(", ")
  );
  return sql`CASE WHEN p.target_type = 'document' AND p.proposal_type IN (${types})
    THEN jsonb_build_object(
      'documentId', p.target_id,
      'sectionIds', COALESCE((
        SELECT jsonb_agg(DISTINCT s.v)
          FROM jsonb_path_query(
            CASE WHEN jsonb_typeof(p.data->'data') = 'object'
                  AND jsonb_typeof(p.data->'ops') IS DISTINCT FROM 'array'
                 THEN p.data->'data' ELSE p.data END,
            '$.ops[*].sectionId') AS s(v)
         WHERE jsonb_typeof(s.v) = 'string' AND s.v <> '""'::jsonb
      ), '[]'::jsonb))
    ELSE NULL END`;
}

/**
 * Move the matching proposals to `to` in ONE STATEMENT that also checks the
 * transition table and owes each move's transition: `status IN (from)` is
 * AND-ed to the caller's `where`, so a row in a status that may not become
 * `to` is left untouched.
 *
 *   WITH locked AS (SELECT … WHERE <where> AND status IN (from)
 *                   ORDER BY id FOR UPDATE),
 *        owed   AS (INSERT INTO lifecycle_transition_outbox
 *                   SELECT <the transition> FROM locked JOIN proposals …
 *                   WHERE prior status <> to)
 *   UPDATE proposals SET … WHERE <where> AND status IN (from)
 *                          AND id IN (SELECT id FROM locked)
 *
 * One statement is atomic on any executor — the pod's db, or a caller's open
 * transaction (no savepoint) — so the move and its debt can never part. The
 * locked CTE takes the rows in id order, so two bulk moves cannot deadlock.
 *
 * `from` narrows the guard to the statuses this caller moves (each must be
 * allowed by the table: a disallowed one throws, it is a programming error).
 * Omitted, every status the table lets reach `to` matches. Either way an
 * `expired` row moves only when the reconciler closed it, and the move clears
 * its end stamp.
 *
 * `actor` attributes the move; absent, it is the person named as reviewer in
 * `set.reviewedBy` (an approval, a rejection), else the request's acting
 * agent, else the system (a sweep, an expiry). The transition's person is the
 * actor's, else the proposal's (who filed it, whose principal authored it,
 * its author).
 *
 * Returns the UPDATE builder, so a caller chains `.returning(...)` exactly as
 * it would on `db.update(proposals)`; awaiting it runs the statement.
 */
export function transitionProposal(
  executor: ProposalStatusWriter,
  args: {
    to: ProposalStatus;
    where: SQL | undefined;
    from?: readonly ProposalStatus[];
    set?: ProposalTransitionSet;
    actor?: WorkUnitActor;
    reason?: string | null;
    /** The move that caused this one (a reaction). */
    cause?: TransitionCause | null;
    /**
     * WHY a move to `withdrawn` or `expired` ends it (`data.ended`, plan
     * 8032a127 D6). The door stamps every such move, adding who (`by`, from
     * the actor) and when: a caller that names no reason gets its status's
     * plain one (`author` for a withdrawal, `lapsed` for an expiry). Ignored
     * for any other move.
     */
    ended?: ProposalEndedInput;
  }
) {
  const from = args.from ?? proposalStatusesThatMayBecome(args.to);
  const refused = from.filter((s) => !canTransitionProposal(s, args.to));
  if (refused.length > 0) {
    throw new Error(
      `transitionProposal: ${refused.join(", ")} → ${args.to} is not in PROPOSAL_TRANSITIONS`
    );
  }
  if (from.length === 0) {
    throw new Error(`transitionProposal: nothing may become ${args.to}`);
  }
  const mayReopenExpired =
    from.includes(EXPIRED) && args.to !== ProposalStatus.EXPIRED;
  const guard = and(
    args.where,
    inArray(proposals.status, [...from]),
    ...(mayReopenExpired ? [MAY_LEAVE_EXPIRED] : [])
  );
  // One builder type: a transaction's `with` / `$with` build the same
  // statement (see `ProposalStatusWriter`).
  const ex = executor as unknown as typeof db;

  const locked = ex.$with(LOCKED_CTE, { id: sql<string>`id` }).as(
    sql`SELECT ${proposals.id} AS id, ${proposals.status} AS prior_status
            FROM ${proposals}
           WHERE ${guard}
           ORDER BY ${proposals.id}
             FOR UPDATE`
  );

  const actor = args.actor ?? defaultActor(args.set);
  const stamp = transitionStamp(actor.kind, null);
  const setReason = args.set?.rejectionReason;
  // A refusal's or a failure's sentence is its reason; never a stale one. A
  // personal request's stays on its row: the line of its move holds no words.
  const reason =
    args.reason ??
    ((args.to === ProposalStatus.REJECTED ||
      args.to === ProposalStatus.APPROVAL_FAILED) &&
    typeof setReason === "string"
      ? setReason
      : null);
  const toCategory = PROPOSAL_STATUS_DECLARATION[args.to].category;
  const owed = ex.$with(OWED_CTE, { id: sql<string>`transition_id` }).as(
    sql`INSERT INTO ${lifecycleTransitionOutbox} (transition_id, transition, emit_context)
        SELECT m.tid, jsonb_build_object(
          'transitionId', m.tid,
          'subjectType', 'proposal',
          'subjectId', p.id,
          'property', 'status',
          'from', m.prior_status,
          'to', ${args.to}::text,
          'fromCategory', ${categoryCaseSql(sql`m.prior_status`)},
          'category', ${toCategory}::text,
          'actorKind', ${actor.kind}::text,
          'actorClass', ${stamp.actorClass}::text,
          'appId', ${stamp.appId}::text,
          'userId', COALESCE(${actor.userId ?? null}::text, p.proposed_by_user_id,
                             p.subject_user_id, p.created_by, p.agent_user_id, 'system'),
          'agentUserId', ${actor.agentUserId ?? null}::text,
          'sessionId', p.session_id,
          'reason', CASE WHEN ${reason}::text IS NOT NULL AND NOT EXISTS (
            SELECT 1 FROM ${proposals} WHERE ${proposals.id} = p.id AND ${personalRequestSql()}
          ) THEN ${reason}::text END,
          'staleExpected', false,
          'proposalId', p.id,
          'workspaceId', p.workspace_id,
          'occurredAt', ${stamp.occurredAt}::text,
          'recordedAt', ${stamp.recordedAt}::text,
          'backdated', false,
          'hold', NULL::jsonb,
          'proposalType', p.proposal_type,
          'targetType', p.target_type,
          'targetId', p.target_id,
          'section', ${sectionSql()}
        )${
          args.cause
            ? sql` || jsonb_build_object('cause', ${JSON.stringify(args.cause)}::jsonb)`
            : sql``
        }, '{}'::jsonb
          FROM (SELECT l.id, l.prior_status, gen_random_uuid() AS tid
                  FROM ${sql.raw(LOCKED_CTE)} l
                 WHERE l.prior_status <> ${args.to}::text) m
          JOIN ${proposals} p ON p.id = m.id
        RETURNING transition_id`
  );

  // The review fact, owed in the same statement (see THE REVIEW FACT above):
  // the fan-out `emitProposalReviewed` used to emit, now one outbox row.
  const reviewAction = PROPOSAL_REVIEW_FACT_ACTIONS[args.to] ?? null;
  const workspaceUuid = uuidFromTextSql(sql`p.workspace_id`);
  const reviewed = reviewAction
    ? ex.$with(REVIEWED_CTE, { id: sql<string>`id` }).as(
        sql`INSERT INTO ${eventOutbox} (id, type, subject_key, payload, user_id, workspace_id, cause)
            SELECT gen_random_uuid(), ${proposalReviewFactType(reviewAction)}::text,
                   'proposal:' || p.id::text,
                   jsonb_build_object(
                     'subjectType', 'proposal',
                     'subjectId', p.id::text,
                     'action', ${reviewAction}::text,
                     'data', jsonb_build_object('proposalStatus', ${reviewAction}::text),
                     'agentUserId', ${actor.agentUserId ?? getActingAgentUserId() ?? null}::text,
                     'sessionId', p.session_id,
                     'source', NULL::text,
                     'delivery', 'full'
                   ) || ${JSON.stringify({
                     ...(isProbeWriteContext() ? { probe: true } : {}),
                     ...(isInsideAutomationRun()
                       ? { automationRun: true }
                       : {}),
                   })}::jsonb,
                   COALESCE(${actor.userId ?? null}::text, p.proposed_by_user_id,
                            p.subject_user_id, p.created_by, p.agent_user_id, 'system'),
                   ${workspaceUuid},
                   ${args.cause ? JSON.stringify(args.cause) : null}::jsonb
              FROM ${sql.raw(LOCKED_CTE)} l
              JOIN ${proposals} p ON p.id = l.id
             WHERE l.prior_status <> ${args.to}::text
            RETURNING id`
      )
    : null;

  const endedData = END_STATUSES.has(args.to)
    ? endedDataSql(args.set?.data, {
        ...(args.ended ?? {
          reason: args.to === ProposalStatus.WITHDRAWN ? "author" : "lapsed",
        }),
        by: endedBy(actor.kind),
        at: stamp.occurredAt,
      })
    : mayReopenExpired
      ? withoutEndedDataSql(args.set?.data)
      : null;

  return ex
    .with(locked, owed, ...(reviewed ? [reviewed] : []))
    .update(proposals)
    .set({
      ...(args.set ?? {}),
      ...(endedData ? { data: endedData } : {}),
      status: args.to,
    })
    .where(
      and(
        guard,
        sql`${proposals.id} IN (SELECT id FROM ${sql.raw(LOCKED_CTE)})`
      )
    );
}

/** The moves that end a proposal with nobody deciding it: they carry `data.ended`. */
const END_STATUSES: ReadonlySet<ProposalStatus> = new Set([WITHDRAWN, EXPIRED]);

function endedBy(kind: WorkUnitActor["kind"]): ProposalEndedBy {
  return kind === "human" ? "person" : kind === "agent" ? "agent" : "system";
}

/**
 * The caller's `data` (its own keys: a SQL merge, a whole object, or none,
 * which keeps the row's) with the one end stamp merged on top, as one jsonb
 * expression.
 */
function endedDataSql(
  data: ProposalTransitionSet["data"],
  ended: ProposalEndedStamp
): SQL {
  return sql`${dataObjectSql(data)} || jsonb_build_object(${PROPOSAL_ENDED_KEY}::text, ${JSON.stringify(ended)}::jsonb)`;
}

/**
 * The caller's `data` (or the row's) without the end stamp, on a row that was
 * expired: a reopened request has not ended. Any other row keeps it as is.
 */
function withoutEndedDataSql(data: ProposalTransitionSet["data"]): SQL {
  const base = dataObjectSql(data);
  return sql`CASE WHEN ${proposals.status} = ${EXPIRED} THEN ${base} - ${PROPOSAL_ENDED_KEY}::text ELSE ${data === undefined ? proposals.data : base} END`;
}

/** The caller's `data` in any shape it writes it, else the row's: one jsonb object. */
function dataObjectSql(data: ProposalTransitionSet["data"]): SQL {
  return data === undefined
    ? sql`COALESCE(${proposals.data}, '{}'::jsonb)`
    : is(data, SQL)
      ? sql`COALESCE((${data}), '{}'::jsonb)`
      : data === null
        ? sql`'{}'::jsonb`
        : sql`${JSON.stringify(data)}::jsonb`;
}

/** Who made a move nobody named: the reviewer, the acting agent, the system. */
function defaultActor(set: ProposalTransitionSet | undefined): WorkUnitActor {
  const reviewer = set?.reviewedBy;
  if (typeof reviewer === "string" && reviewer.length > 0) {
    return { kind: "human", userId: reviewer };
  }
  const agent = getActingAgentUserId();
  return agent ? { kind: "agent", agentUserId: agent } : { kind: "system" };
}
