/**
 * Shared scope-predicate builder for `proposals.list` and `proposals.groups`.
 *
 * Both procedures need the SAME set of filter predicates (workspace three-state,
 * targetType, threadId, sessionId, projectId, agentUserId/agentOnly) so that a
 * container package's COUNT (`groups`) can never disagree with its ROWS
 * (`list`) for the same scope. Before this file the two procedures hand-rolled
 * the predicate twice — this is the ONE builder both call; do not add a second.
 *
 * The no-lens (`workspaceId: undefined`) branch is the USER FLOOR, and that
 * floor is LENS ∪ OWNERSHIP — see `proposalUserFloor` below.
 *
 * `automationId` is resolved separately (`resolveAutomationStepRunIds`, async —
 * a join, not a column) because `proposals` carries no `automationId` column,
 * only `stepRunId`; the automation is reached through `automation_step_runs`.
 */

import { z } from "zod";
import { grantReadPredicate } from "../../access/grant-read.js";
import {
  eq,
  or,
  inArray,
  and,
  isNull,
  isNotNull,
  drizzleSql,
  proposals,
  focusSessions,
  automationStepRuns,
  automationRuns,
  db,
} from "@synap/database";
import type { SQL } from "drizzle-orm";
import { userVisibleWhere } from "../../utils/user-visible-where.js";
import {
  proposalOnThingsWhere,
  type ThingsLens,
} from "../../services/focus-sessions/session-subject-where.js";
import {
  recordOwnerDecidesWhere,
  waitsWithNoOwnerForAdminWhere,
} from "../../services/proposals/record-gate.js";
import { authoredByUser } from "../../services/agent-identity-service.js";
import { PERSONAL_TARGET_TYPES } from "@synap/database";

/**
 * The DEFAULT population of the proposal review queue: **LENS ∪ OWNERSHIP**.
 *
 * `userVisibleWhere` alone is a workspace-MEMBERSHIP predicate, and
 * `proposals.workspace_id` is `text` with NO foreign key — so a row whose
 * workspace is orphaned or unjoinable falls out of the lens entirely even when
 * the caller AUTHORED it. That is the measured cause of the long-standing
 * "orient says 16-17 pending, the queue says 12" split: `orient`/`diagnose`
 * already count on the union (`services/diagnose/global.ts`,
 * `services/diagnose/index.ts`, `services/proposals/pending-rules.ts`,
 * `services/runs/index.ts`, `services/diagnose/agent-scorecard.ts` all read
 * `or(userVisibleWhere(...), authoredByUser(...))`), while `proposals.list` /
 * `proposals.groups` and Hub `GET /api/hub/proposals` were the remaining
 * bare-lens doors — the ones this builder now floors.
 *
 * NOT yet on the union, deliberately: `getSignalSummary`'s "awaiting my
 * decision" metric (`services/signal/index.ts`) is still a bare lens. It was
 * classified as an open question, not a defect, and changing it would
 * desynchronize it from the run-side predicates floored beside it in the same
 * query. Do not "finish the job" here without deciding that separately.
 *
 * UNION, not ownership-replacing-lens. A workspace admin can approve a
 * TEAMMATE's proposal on membership grounds alone (`canReviewProposal` in
 * `routers/proposals/review-authority.ts` clears `admin`/`owner` regardless of
 * authorship), so dropping the lens term would delete real review coverage.
 * The union keeps every row the lens showed and ADDS the caller's own.
 *
 * `authoredByUser` carries NO membership term — its three branches are floored
 * on `createdBy = me` and on `users.createdByUserId = me AND userType='agent'`
 * (`services/agent-identity-service.ts`), so it can never admit another human's
 * rows or another human's agents'. This widens WHAT YOU SEE, never WHAT YOU MAY
 * DO: `assertProposalVisibleTo` still gates `get`/`source` and
 * `canReviewProposal` still gates approve/reject, so an own-authored row in a
 * workspace the caller cannot review lists with `viewerCanReview: false`.
 *
 * `activity.list` floors on its own, STRICTER `proposalFloor`
 * (services/activity/list-activity.ts): personal proposals owner-gated there.
 */
export function proposalUserFloor(userId: string): SQL {
  const floor = and(
    or(
      userVisibleWhere(proposals.workspaceId, userId),
      authoredByUser(userId),
      // A request about THEIR record, filed in a space that does not hold it:
      // theirs to decide, so theirs to see (`record-gate.ts`).
      recordOwnerDecidesWhere(userId),
      // One its owner cannot decide: a pod admin sees THAT it waits.
      waitsWithNoOwnerForAdminWhere(userId)
    ),
    ownLibraryProposalWhere(userId)
  ) as SQL;
  // W1 — the calling key's grant (`proposal` subject), narrow-only.
  const grant = grantReadPredicate(proposals);
  return grant ? (and(floor, grant) as SQL) : floor;
}

/**
 * SQL twin of `isForeignLibraryProposal` (`utils/proposal-visibility.ts`): a
 * Library proposal (`library/organize`), or a message waiting to go out
 * (`messaging`), is visible to its subject only — every other proposal passes.
 * In the user floor, so every list door built on
 * it (tRPC list/groups, Hub `listProposals`) carries it.
 */
export function ownLibraryProposalWhere(userId: string): SQL {
  return drizzleSql`(coalesce(${proposals.targetType}, '') NOT IN (${drizzleSql.join(
    PERSONAL_TARGET_TYPES.map((t) => drizzleSql`${t}`),
    drizzleSql`, `
  )}) OR ${proposals.subjectUserId} = ${userId})`;
}

/** The subset of `list`/`groups` input both procedures scope identically on. */
export interface ProposalScopeInput {
  /** Three-state: string = that workspace, null = pod-wide only, undefined = user floor. */
  workspaceId?: string | null;
  targetType?: string;
  threadId?: string;
  sessionId?: string;
  projectId?: string;
  /**
   * Only proposals filed into one of this TRACK's sessions. `proposals` has no
   * track column; a track is reached through `proposals.session_id` →
   * `focus_sessions.track_id` — the same walk `activity.list` makes
   * (`proposalInTrack`). A proposal filed on the track's project with no
   * session belongs to the project, not to any track.
   */
  trackId?: string;
  agentUserId?: string;
  agentOnly?: boolean;
  /**
   * Only proposals ON the things of a kind/role (`proposalOnThingsWhere`):
   * targeting one, creating one / attaching the role, or filed in a session
   * on one. Resolved by the door from its `profileSlug` input (async).
   */
  onThings?: ThingsLens;
}

/**
 * Build the shared scope conditions (everything EXCEPT `status`, which each
 * caller applies with its own semantics, and the workspace editor+ gate, which
 * is a side-effecting check rather than a predicate).
 */
export function buildProposalScopeConditions(
  input: ProposalScopeInput,
  userId: string
): SQL[] {
  const conditions: SQL[] = [];

  // A Library is ONE person's: an agent's proposal to organise it
  // (`library/organize`, pod-wide — no workspace) names their groups and
  // items, so it lists for the person it was filed for only, whatever lens.
  // Folded into the lens condition (one condition per filter stays true).
  const ownLibrary = ownLibraryProposalWhere(userId);
  // A space's lens REPLACES the floor (the door's editor+ gate stands in for it), so
  // it keeps the calling key's grant clause itself (`proposal` subject),
  // narrow-only, as the floor does: naming a space a key's grant does not
  // read proposals in must not hand it that space's queue (a pod app's
  // needs-you read, backend `GET /needs-you`). No grant: undefined, ignored.
  const grant = grantReadPredicate(proposals);
  if (input.workspaceId === null) {
    // No space to be an editor of: the user floor itself decides.
    conditions.push(
      and(isNull(proposals.workspaceId), proposalUserFloor(userId)) as SQL
    );
  } else if (typeof input.workspaceId === "string") {
    conditions.push(
      and(
        eq(proposals.workspaceId, input.workspaceId),
        ownLibrary,
        grant
      ) as SQL
    );
  } else {
    // The user floor already carries it.
    conditions.push(proposalUserFloor(userId));
  }

  if (input.targetType) {
    conditions.push(eq(proposals.targetType, input.targetType));
  }

  if (input.threadId) {
    conditions.push(eq(proposals.threadId, input.threadId));
  }

  if (input.sessionId) {
    conditions.push(eq(proposals.sessionId, input.sessionId));
  }

  if (input.projectId) {
    conditions.push(eq(proposals.projectId, input.projectId));
  }

  if (input.trackId) {
    conditions.push(
      drizzleSql`exists (select 1 from ${focusSessions} where ${focusSessions.id} = ${proposals.sessionId} and ${focusSessions.trackId} = ${input.trackId})`
    );
  }

  if (input.agentUserId) {
    conditions.push(eq(proposals.agentUserId, input.agentUserId));
  }

  if (input.agentOnly) {
    conditions.push(isNotNull(proposals.agentUserId));
  }

  if (input.onThings) {
    conditions.push(proposalOnThingsWhere(input.onThings));
  }

  return conditions;
}

/**
 * Resolve an automation to the `stepRunId`s its runs produced, so a caller can
 * filter `proposals.stepRunId` by `inArray(...)`. Returns an empty array when
 * the automation has no step runs (or doesn't exist) — `inArray` with an empty
 * array compiles to `sql\`false\``, so the caller gets an honest empty result
 * set rather than an unfiltered one.
 */
export async function resolveAutomationStepRunIds(
  automationId: string
): Promise<string[]> {
  const rows = await db
    .select({ stepRunId: automationStepRuns.id })
    .from(automationStepRuns)
    .innerJoin(automationRuns, eq(automationRuns.id, automationStepRuns.runId))
    .where(eq(automationRuns.automationId, automationId));
  return rows.map((r) => r.stepRunId);
}

/**
 * Most proposal ids one `proposalIds` filter may name. Shared by every list
 * door that takes the filter (tRPC `proposals.list`, Hub `listProposals` and
 * its REST `GET /proposals`), so they can never disagree on the bound.
 */
export const PROPOSAL_IDS_FILTER_MAX = 100;

/**
 * The `proposalIds` filter: a bounded, de-duplicated batch of uuids. A FILTER
 * only — it adds no reach. Every door that takes it ANDs `proposalIdsWhere`
 * onto its own visibility floor, so naming an id the caller cannot see in the
 * list simply omits that row. An explicitly empty batch matches nothing (it is
 * never read as "no filter").
 */
export const proposalIdsFilterSchema = z
  .array(z.string().uuid())
  .max(PROPOSAL_IDS_FILTER_MAX)
  .transform((ids) => [...new Set(ids)]);

/** The `proposalIds` predicate — ANDed onto a door's floor, never instead of it. */
export function proposalIdsWhere(ids: readonly string[]): SQL {
  return inArray(proposals.id, [...ids]);
}

/**
 * The `recipient` filter: only the intent actions sent to this person or
 * company, i.e. a proposal whose `intentRequest` (what the run door recorded
 * of an app's or an agent's ask, `services/capabilities/intent-actions.ts`)
 * names them as its recipient. "Sends waiting for your approval" on a lead
 * (CRM consolidation, Lane 2). A FILTER only: ANDed onto a door's floor,
 * never instead of it.
 */
export function proposalRecipientWhere(entityId: string): SQL {
  return drizzleSql`${proposals.data}->'intentRequest'->'recipient'->>'id' = ${entityId}`;
}
