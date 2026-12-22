/**
 * THE RECONCILER CLOSES A MOOT PROPOSAL (reconciler slice 3): a Wait on
 * `moot:<proposalId>` (the proposal has nothing left to decide) whose effect
 * is `close_proposal`, plus the bounded coverage pass that gives open
 * proposals that Wait.
 *
 * EVERY TYPE IS OFF UNTIL SWITCHED ON (`WAIT_COVERAGE`, `waitCoverageMode`):
 *   off     the pass makes no Wait; an effect that runs anyway logs and writes
 *           nothing (the Wait stays waiting).
 *   shadow  the pass makes Waits; an effect that would close records it (a
 *           log line and the Wait's end, outcome `shadow_would_close`) and
 *           closes NOTHING.
 *   on      the proposal expires through the one status door, stamped
 *           `data.ended` with this Wait's id so a person can undo it
 *           (`proposals.reopen`; the reopen carries `data.keptByPerson`).
 *
 * WHAT IT NEVER CLOSES, each re-asserted in the closing statement itself:
 *   - anything but an `objectWork` request: the short-lived classes keep their
 *     own lifetime sweep, which does not read `keptByPerson`, so a request a
 *     person reopened would be expired again; curatorial, governance, access
 *     and gates never age (`WAIT_COVERAGE`);
 *   - a request something waits on (a slot a job owes, a parked run, another
 *     Wait on it): closing it would wake or strand that waiter. Another waiting
 *     Wait and a parked run are in the closing statement; the owed slot reads
 *     the session's outcomes through a projection that has no SQL form
 *     (`resolveProposalWaits`), so it is read in the same row-locked
 *     transaction just before the statement. It covers a pending AND an
 *     approval_failed request (both are closed here);
 *   - a row a person touched (revised, commented, or reopened:
 *     `NOT_TOUCHED_BY_A_PERSON`), a connected plan that partly applied
 *     (`NOT_PARTLY_APPLIED`), a guest's submission (its own retention clock),
 *     a row that carries files (their cleanup belongs to the person's decision);
 *   - a decided row: the status door only moves undecided ones.
 * It deletes no staged file: nothing here calls the blob discard.
 *
 * The backfill never wakes anyone: the effect closes or logs, it posts no
 * message and wakes no session.
 */
import { createLogger } from "@synap-core/core";
import {
  and,
  db,
  createWait,
  drizzleSql,
  endedByNoPersonSet,
  eq,
  inArray,
  mootJudgeableSql,
  NOT_PARTLY_APPLIED,
  NOT_TOUCHED_BY_A_PERSON,
  notInArray,
  playbookRuns,
  proposalMootReason,
  proposals,
  ProposalStatus,
  transitionProposal,
  UNDECIDED_PROPOSAL_STATUSES,
  users,
  waits,
  type WaitsExecutor,
} from "@synap/database";
import { isUuid } from "@synap-core/types/property-render";
import { GATE_PROPOSAL_TYPES } from "@synap-core/types/proposals/fate";
import type { TransitionCause } from "@synap-core/types/lifecycle";
import {
  RECONCILER_WAIT_ORIGIN,
  waitCoverageMode,
  type OpenThingKind,
} from "@synap-core/types/waits";
import type {
  WaitEffectInTransaction,
  WaitEffectResult,
} from "@synap/jobs/workers/waits.js";
import { capabilityRunVerbId, classifyProposal } from "./proposal-class.js";
import { objectWorkProposalSql } from "./proposal-fate.js";
import { resolveProposalWaits } from "./proposal-waits.js";

const logger = createLogger({ module: "close-moot-proposal" });

/** The outcome a shadow pass ends its Wait with: it recorded, it closed nothing. */
export const SHADOW_WOULD_CLOSE = "shadow_would_close";

/** The one kind of open thing a `moot:` Wait covers. */
const MOOT_KIND: OpenThingKind = "proposal.objectWork";

/** The agent type of a form actor (a guest's submission; see expire-lapsed-proposals). */
const FORM_ACTOR_AGENT_TYPE = "form:%";

const NOT_A_GUEST_SUBMISSION = drizzleSql`NOT EXISTS (SELECT 1 FROM ${users} WHERE ${users.id} = ${proposals.agentUserId} AND ${users.agentType} LIKE ${FORM_ACTOR_AGENT_TYPE})`;

/** Keys under which a request carries a staged file. */
const FILE_KEYS = drizzleSql`ARRAY['sourceFile','files','fileIds','fileId','attachments']`;
const NOT_FILE_CARRYING = drizzleSql`(NOT (${proposals.data} ?| ${FILE_KEYS})
  AND NOT (CASE WHEN jsonb_typeof(${proposals.data} -> 'data') = 'object' THEN (${proposals.data} -> 'data') ?| ${FILE_KEYS} ELSE false END))`;

const OWNER = drizzleSql`COALESCE(${proposals.subjectUserId}, ${proposals.proposedByUserId}, ${proposals.createdBy})`;

type Mode = "off" | "shadow" | "on";

/** The mode of the one kind this covers, with a seam for tests. */
export interface MootWaitOptions {
  modeOf?: () => Mode;
}

const defaultMode = (): Mode => waitCoverageMode(MOOT_KIND);

/**
 * Every safety rule of the close, as one predicate: the closing statement and
 * the shadow's dry run read THIS, so shadow judges exactly what `on` would.
 * "No OTHER waiting Wait on it and no parked run" is in it too.
 */
function closeGuards(proposalId: string, ownWaitId: string) {
  return and(
    eq(proposals.id, proposalId),
    NOT_PARTLY_APPLIED,
    NOT_TOUCHED_BY_A_PERSON,
    objectWorkProposalSql(),
    notInArray(proposals.proposalType, [...GATE_PROPOSAL_TYPES]),
    NOT_A_GUEST_SUBMISSION,
    NOT_FILE_CARRYING,
    drizzleSql`NOT EXISTS (SELECT 1 FROM ${waits}
      WHERE ${waits.state} = 'waiting'
        AND ${waits.untilRef} = 'proposal:' || ${proposals.id}::text
        AND ${waits.id} <> ${ownWaitId})`,
    drizzleSql`NOT EXISTS (SELECT 1 FROM ${playbookRuns}
      WHERE ${playbookRuns.sessionId} = ${proposals.sessionId}
        AND ${playbookRuns.status} = 'waiting_on_you')`
  );
}

/**
 * Would the closing statement close this proposal? The same predicate, read
 * only (the shadow's answer): nothing is written.
 */
export async function wouldCloseMootProposal(
  executor: WaitsExecutor,
  input: { proposalId: string; waitId: string }
): Promise<boolean> {
  const rows = await (executor as typeof db)
    .select({ id: proposals.id })
    .from(proposals)
    .where(
      and(
        inArray(proposals.status, [...UNDECIDED_PROPOSAL_STATUSES]),
        closeGuards(input.proposalId, input.waitId)
      )
    )
    .limit(1);
  return rows.length > 0;
}

/**
 * Close one moot proposal through the status door, every safety rule in the
 * WHERE. True when this call closed it.
 */
export async function closeMootProposal(
  executor: WaitsExecutor,
  input: {
    proposalId: string;
    waitId: string;
    cause?: TransitionCause | null;
    now?: Date;
  }
): Promise<boolean> {
  const closed = await transitionProposal(executor as typeof db, {
    to: ProposalStatus.EXPIRED,
    from: UNDECIDED_PROPOSAL_STATUSES,
    ended: { reason: "reconciled", waitId: input.waitId },
    cause: input.cause ?? null,
    set: { ...endedByNoPersonSet(), updatedAt: input.now ?? new Date() },
    where: closeGuards(input.proposalId, input.waitId),
  }).returning({ id: proposals.id });
  return closed.length > 0;
}

/** The `close_proposal` effect, with its mode seam. */
export function makeCloseProposalWaitEffect(
  opts: MootWaitOptions = {}
): WaitEffectInTransaction {
  const modeOf = opts.modeOf ?? defaultMode;
  return {
    origins: [RECONCILER_WAIT_ORIGIN],
    async apply(tx, { wait, target, cause, now }): Promise<WaitEffectResult> {
      if (target.subjectType !== "proposal") {
        return { status: "lost", outcomeCode: "not_a_proposal" };
      }
      const proposalId = target.subjectId;
      const [row] = await (tx as typeof db)
        .select({
          id: proposals.id,
          status: proposals.status,
          proposalType: proposals.proposalType,
          targetType: proposals.targetType,
          sessionId: proposals.sessionId,
          verbId: drizzleSql<string | null>`${proposals.data} ->> 'verbId'`,
          // Only the keys a waiting job's slot is matched on.
          data: drizzleSql<unknown>`jsonb_build_object('expectedKey', ${proposals.data} -> 'expectedKey', 'expectedLabel', ${proposals.data} -> 'expectedLabel')`,
        })
        .from(proposals)
        .where(eq(proposals.id, proposalId))
        .limit(1)
        .for("update");
      if (
        !row ||
        !(UNDECIDED_PROPOSAL_STATUSES as readonly string[]).includes(row.status)
      ) {
        return { status: "lost", outcomeCode: "decided_first" };
      }
      // Only object work: see the header (the short-lived classes' sweep
      // ignores a person's keep, so a closed-then-reopened row would be lost).
      const cls = classifyProposal(
        row.proposalType,
        row.targetType,
        capabilityRunVerbId({ verbId: row.verbId })
      );
      if (
        cls !== "objectWork" ||
        (GATE_PROPOSAL_TYPES as readonly string[]).includes(row.proposalType)
      ) {
        return { status: "lost", outcomeCode: "not_closed_by_class" };
      }
      // The statement refused: a waiter that arrived since the read above is
      // transient (keep waiting); any other rule is for good.
      const refused = async (): Promise<WaitEffectResult> =>
        (await somethingWaitsOn(tx, row, wait.id))
          ? { status: "not_yet", outcomeCode: "awaited" }
          : { status: "lost", outcomeCode: "kept_for_a_person" };
      const mode = modeOf();
      if (mode === "off") {
        logger.info(
          { waitId: wait.id, proposalId },
          "reconciler is off for this type: nothing closed"
        );
        return { status: "not_yet", outcomeCode: "off" };
      }
      const moot = await proposalMootReason(proposalId, tx as typeof db, now);
      if (moot === "not_open") {
        return { status: "lost", outcomeCode: "decided_first" };
      }
      if (!moot) return { status: "not_yet", outcomeCode: "not_moot" };
      if (await somethingWaitsOn(tx, row, wait.id)) {
        return { status: "not_yet", outcomeCode: "awaited" };
      }
      if (mode === "shadow") {
        // The same guards as the close, read only.
        if (
          !(await wouldCloseMootProposal(tx, { proposalId, waitId: wait.id }))
        ) {
          return await refused();
        }
        logger.info(
          { waitId: wait.id, proposalId, reason: moot },
          "reconciler SHADOW: would close this proposal (nothing closed)"
        );
        return { status: "applied", outcomeCode: SHADOW_WOULD_CLOSE };
      }
      const closed = await closeMootProposal(tx, {
        proposalId,
        waitId: wait.id,
        cause,
        now,
      });
      // A safety rule in the statement held it back (a person touched it, it
      // carries files, it is a guest's...): it stays for a person, for good.
      return closed ? { status: "applied" } : await refused();
    },
  };
}

export const closeProposalWaitEffect = makeCloseProposalWaitEffect();

/**
 * Does a job, a parked run or another Wait stand on this request? Read first so
 * the Wait keeps WAITING (a transient hold), not ends. `resolveProposalWaits`
 * reads PENDING rows only, but this effect also closes `approval_failed` ones,
 * so it is asked as if pending for both. Another waiting Wait and a parked run
 * are ALSO in the closing statement (`closeGuards`), which closes the race
 * between this read and the write; the owed slot stays here only: it reads the
 * session's outcomes through a projection with no SQL form.
 */
async function somethingWaitsOn(
  tx: WaitsExecutor,
  row: {
    id: string;
    proposalType: string;
    sessionId: string | null;
    data: unknown;
  },
  ownWaitId: string
): Promise<boolean> {
  const verdict = (
    await resolveProposalWaits(
      [{ ...row, status: "pending" }],
      "pod",
      tx as typeof db
    )
  ).get(row.id);
  if (verdict?.waits) return true;
  const others = await (tx as typeof db)
    .select({ id: waits.id })
    .from(waits)
    .where(
      and(
        eq(waits.state, "waiting"),
        eq(waits.untilRef, `proposal:${row.id}`),
        drizzleSql`${waits.id} <> ${ownWaitId}`
      )
    )
    .limit(1);
  return others.length > 0;
}

/** How many open requests one pass covers at most. */
export const MOOT_COVERAGE_PAGE = 200;

export interface MootCoverageResult {
  mode: Mode;
  created: number;
  existed: number;
}

/**
 * THE COVERAGE PASS (the 5-minute tick's, bounded): each open `objectWork`
 * request that carries no safety rule's exclusion and has no waiting `moot:`
 * Wait gets one. Off = nothing. In SHADOW a request whose Wait already ended
 * as `shadow_would_close` is not covered again (it would log the same line
 * every tick).
 */
export async function coverMootWaits(
  now: Date = new Date(),
  opts: MootWaitOptions & { limit?: number } = {}
): Promise<MootCoverageResult> {
  const mode = (opts.modeOf ?? defaultMode)();
  if (mode === "off") return { mode, created: 0, existed: 0 };
  const uncovered = drizzleSql`NOT EXISTS (SELECT 1 FROM ${waits}
    WHERE ${waits.subjectType} = 'proposal'
      AND ${waits.subjectId} = ${proposals.id}::text
      AND ${waits.untilRef} = 'moot:' || ${proposals.id}::text
      AND (${waits.state} = 'waiting'
        ${mode === "shadow" ? drizzleSql`OR ${waits.outcomeCode} = ${SHADOW_WOULD_CLOSE}` : drizzleSql``}))`;
  const open = await db
    .select({
      id: proposals.id,
      workspaceId: proposals.workspaceId,
      owner: drizzleSql<string | null>`${OWNER}`,
    })
    .from(proposals)
    .where(
      and(
        inArray(proposals.status, [...UNDECIDED_PROPOSAL_STATUSES]),
        objectWorkProposalSql(),
        notInArray(proposals.proposalType, [...GATE_PROPOSAL_TYPES]),
        // Only what the `moot:` condition can judge, and only rows with an
        // owner (in SQL, so ownerless rows cannot fill the page).
        mootJudgeableSql(),
        drizzleSql`${OWNER} IS NOT NULL`,
        NOT_A_GUEST_SUBMISSION,
        NOT_FILE_CARRYING,
        NOT_TOUCHED_BY_A_PERSON,
        uncovered
      )
    )
    .orderBy(proposals.createdAt, proposals.id)
    .limit(opts.limit ?? MOOT_COVERAGE_PAGE);
  let created = 0;
  let existed = 0;
  for (const p of open) {
    if (!p.owner) continue;
    const made = await createWait(
      db,
      {
        userId: p.owner,
        workspaceId:
          p.workspaceId && isUuid(p.workspaceId) ? p.workspaceId : null,
        subjectType: "proposal",
        subjectId: p.id,
        until: { moves: `moot:${p.id}` },
        then: { kind: "close_proposal" },
        origin: RECONCILER_WAIT_ORIGIN,
      },
      now
    );
    if (made.status === "created") created++;
    else if (made.status === "exists") existed++;
    else logger.warn({ proposalId: p.id, made }, "moot Wait not stored");
  }
  return { mode, created, existed };
}
