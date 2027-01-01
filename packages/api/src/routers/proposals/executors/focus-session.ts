import { personInRequestSpace } from "../../../services/proposals/approved-request.js";
import { seatsWithoutRow } from "../../../services/proposals/space-seat.js";
import { projectMembershipWhere } from "../../../utils/project-scope.js";
import { TRPCError } from "@trpc/server";
import { bornAsksFirst } from "../../../utils/session-governance.js";
import {
  collectPlaybookCriteria,
  criteriaOverflow,
  describeParamTypeError,
  mergeCriteria,
  readPlaybookParams,
  validatePlaybookParams,
  type ExpectedOutput,
  type SessionCriterion,
} from "@synap/playbooks";
import {
  db,
  proposals,
  eq,
  focusSessions,
  normalizeGoal,
  recordSessionSpawn,
  drizzleSql,
  and,
  ne,
  playbooks,
  projects,
  projectTracks,
  workUnitActorOf,
  writeSessionPatch,
  transitionProposal,
  appendSessionStageHistory,
  startedByAgentPatch,
  handedRolePatch,
  insertFocusSessionRow,
  workspacePlacementPatchFromProposal,
  getRequestGrant,
  usableInSpaceWhere,
} from "@synap/database";
import { bornOpenReceipt } from "../../../services/focus-sessions/born-open.js";
import { ProposalStatus } from "@synap/database/schema";
import { createLogger } from "@synap-core/core";
import {
  STEP_DUE_BY_KEY,
  STEP_PLANNED_FOR_KEY,
  isStepDate,
  isTrackClosed,
  nameSharedKeyOutputs,
  stepBirthStatus,
} from "@synap-core/types/units";
import { resolveTrackStatusLabel } from "@synap-core/types/vocabulary";
import {
  registerProposalExecutor,
  type ProposalEffect,
  type ProposalExecutorArgs,
} from "../execution-registry.js";
import { assertMayChangeSession } from "../written-space.js";
import { reportApproved } from "./shared.js";
import {
  closedRunRefusal,
  isTerminalSessionStatus,
  type TerminalSessionStatus,
} from "../../../services/focus-sessions/session-statuses.js";
import {
  applyOutputMutations,
  addOutputWireSchema,
  expectedOutputWireSchema,
  mergeSessionMetadataSql,
  sanitizeDeclaredOutputs,
  stampAskLife,
  withEvidenceVerdict,
  type CompleteOutputOutcome,
  type RetireOutputOutcome,
} from "../../../services/focus-sessions/update-session.js";
import {
  AskResolvedBySchema,
  AskResolvesWhenSchema,
} from "@synap-core/types/ask";
import { updateExpectedOutputsLocked } from "../../../services/focus-sessions/delegate-output.js";
import { dispatchOwed, type OwedEvent } from "@synap/events";
import {
  askerOnSlot,
  oweSlotsAsked,
} from "../../../services/focus-sessions/slot-asked-event.js";
import { projectRoomAsksNow } from "../../../services/focus-sessions/room-projector.js";
import { addCreateTimeBlockers } from "../../../services/focus-sessions/session-blocked-by.js";
import { resolveSpawnTarget } from "../../../services/focus-sessions/lane-rollup.js";
import { applyUnitBlockerEdits } from "../../../services/links/unit-blockers.js";
import {
  findOpenSessionTwin,
  sessionTwinLockKey,
} from "../../../services/focus-sessions/find-open-session-twin.js";
import { objectRoomOf } from "../../../services/focus-sessions/session-room.js";
import { ORIGIN_CHANNEL_META_KEY } from "../../../services/focus-sessions/session-metadata.js";
import { loadVisibleProject } from "../../../services/projects/load-visible-project.js";
import { assertWorkspaceWrite } from "../../../utils/workspace-write-access.js";
import { grantWriteDenial } from "../../../utils/grant-write-check.js";
import { approvedSessionGoal } from "../../../services/focus-sessions/session-update-goal.js";
import { isUndoableSessionPatch } from "../../../services/focus-sessions/session-undo.js";
import {
  readSessionUndoSnapshot,
  stampSessionUpdate,
} from "../../../services/proposals/stamp-materialized.js";
import {
  SESSION_STATUSES,
  normalizeSessionTitle,
  SESSION_TITLE_MAX,
  type SessionTitleSource,
} from "@synap-core/types/focus-sessions";
import {
  instantiateSessionRow,
  resolveRunnablePlaybook,
  RUN_PARAMS_METADATA_KEY,
} from "../../../services/playbooks/playbook-lifecycle.js";
import { resolveFilingStage } from "../../../services/tracks/tracks-service.js";
import { paramOwedSlots } from "../../../services/focus-sessions/param-slots.js";
import { fileAskList } from "../../../services/focus-sessions/file-ask-list.js";
import { z } from "zod";
import {
  sessionCriteriaSchema,
  storedSessionCriteriaSchema,
} from "../../../schemas/session-criteria.js";
import type { Hold } from "@synap-core/types/lifecycle";

/**
 * A title from a stored payload: one line, blank ⇒ null, over the column bound
 * ⇒ null (the payload predates a door that would have refused it; writing it
 * would throw on the varchar, and a clipped name is a claim nobody made).
 */
/**
 * Approving an agent's removal of ANOTHER agent (`gateAgentRemoval`): the
 * named agent is detached through the ONE detach door, floored on the
 * session's own owner. No route question: taking work away needs no fit.
 */
async function approveAgentRemoval({
  proposal,
  userId,
  input,
  deps,
}: Pick<ProposalExecutorArgs, "proposal" | "userId" | "input" | "deps">) {
  const innerData = ((proposal.data as Record<string, unknown>)?.data ??
    {}) as Record<string, unknown>;
  const sessionId = proposal.targetId;
  const agentId =
    typeof innerData.removeAgentId === "string" ? innerData.removeAgentId : "";
  if (agentId.trim() === "") {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `Removal proposal ${input.proposalId} names no agent`,
    });
  }
  const [owner] = await db
    .select({
      userId: focusSessions.userId,
      workspaceId: focusSessions.workspaceId,
      projectId: focusSessions.projectId,
    })
    .from(focusSessions)
    .where(eq(focusSessions.id, sessionId))
    .limit(1);
  if (owner) await assertMayChangeSession(proposal, userId, owner);
  const { detachSessionAgent } =
    await import("../../../services/focus-sessions/attach-session-agent.js");
  const { removalCause, REMOVE_AS } =
    await import("../../../services/focus-sessions/child-run-acts.js");
  // What the removal is (a child act the agent asked for), as filed.
  const removeAs = (REMOVE_AS as readonly unknown[]).includes(
    innerData.removeAs
  )
    ? (innerData.removeAs as (typeof REMOVE_AS)[number])
    : undefined;
  const detached = owner
    ? await detachSessionAgent({
        sessionId,
        agentId,
        userId: owner.userId,
        // The person who approved it, and the agent that asked (0538).
        fence: {
          cause: removalCause({ removeAs }),
          actor: { userId, agentUserId: proposal.agentUserId ?? null },
          lineByUserId: userId,
          key: input.proposalId,
        },
      })
    : ({ status: "not_found" } as const);
  if (detached.status === "not_found") {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `Focus session ${sessionId} not found`,
    });
  }
  reportApproved(deps, proposal, input.proposalId);
  deps.emitProposalReviewed(
    input.proposalId,
    proposal.workspaceId,
    "approved",
    userId
  );
  return { success: true, agentIds: detached.agentIds };
}

function storedTitle(value: unknown): string | null {
  const title = normalizeSessionTitle(typeof value === "string" ? value : null);
  return title && title.length <= SESSION_TITLE_MAX ? title : null;
}

const logger = createLogger({
  module: "proposal-approve-executors-focus-session",
});

/** A person opens a project through its space, or as one of its members. */
async function mayOpenProject(
  projectId: string,
  personId: string
): Promise<boolean> {
  if (await loadVisibleProject(db, projectId, personId)) return true;
  const [own] = await db
    .select({ id: projects.id })
    .from(projects)
    .where(
      and(
        eq(projects.id, projectId),
        projectMembershipWhere(projects.id, personId)
      )
    )
    .limit(1);
  return !!own;
}

/** Register the focus_session/* approve executors. */
export function registerFocusSessionExecutors(): void {
  // ── focus_session / create ──────────────────────────────────────────────────
  // A gated createFocusSession (AI caller in a review-required workspace) lands
  // here on approval. Without this executor the `*/*` catch-all flipped the
  // proposal APPROVED but NEVER inserted the session row — approving a
  // focus-session proposal materialized NOTHING, and update/list/complete (which
  // scope by the operator userId) could never find it. Structure mirrors
  // entity/create; the insert mirrors services/focus-sessions/create-session.ts.
  //
  // Gate data may include subjectEntityId / channelId / expectedOutputs / agentIds
  // (create-session.ts). workspaceId / projectId come from the proposal row.
  // After insert, ensureSessionChannel mints a room if channelId is still null.
  registerProposalExecutor({
    key: "focus_session/create",
    async execute({ proposal, userId, input, deps }) {
      const innerData = ((proposal.data as Record<string, unknown>)?.data ??
        {}) as Record<string, unknown>;
      const goal = innerData.goal as string | undefined;
      if (!goal) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Focus session proposal is missing goal",
        });
      }

      // Idempotency: approve is not status-guarded before dispatch and the row
      // uses a fixed id, so skip if this proposal was already materialized.
      const [alreadyDone] = await db
        .select({ status: proposals.status })
        .from(proposals)
        .where(eq(proposals.id, input.proposalId));
      if (alreadyDone?.status === ProposalStatus.APPROVED) {
        return {
          success: true,
          alreadyApproved: true,
          effect: {
            applied: "none",
            reason:
              "Already approved — this proposal's session row was materialized " +
              "by the winning attempt; a re-approve writes nothing by design.",
          },
        };
      }

      // The session is its person's, who is in the space and may open the
      // project; the right to start it is the approver's.
      const ownerId = await personInRequestSpace(proposal, userId);
      // Whoever writes in the project it is filed into may start it there too.
      const startsInProject =
        !!proposal.projectId &&
        (await seatsWithoutRow([proposal], userId))(proposal);
      if (proposal.workspaceId && !startsInProject) {
        await assertWorkspaceWrite(db, userId, {
          workspaceId: proposal.workspaceId,
        });
      }
      if (
        proposal.projectId &&
        !(await mayOpenProject(proposal.projectId, ownerId))
      ) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "The person this request is for cannot open its project, so nothing was started.",
        });
      }

      // TRACK — re-checked at approval: the proposal sat in the queue, and the
      // track may since have been archived or deleted. A track that no longer
      // takes work is dropped and REPORTED on `refusals`; the session itself
      // still lands in the project (the reviewer approved the work, not the
      // lane). The FK would otherwise turn a deleted track into a failed
      // approval. Decided BEFORE the twin question: the twin scope includes
      // the track stage (M3).
      const criteriaRefusals: string[] = [];
      let approvedTrackId: string | null = null;
      let approvedTrackStage: string | null = null;
      let approvedTrack:
        | Pick<
            typeof projectTracks.$inferSelect,
            "id" | "name" | "currentStage" | "definitionSnapshot"
          >
        | undefined;
      if (typeof innerData.trackId === "string") {
        const [found] = await db
          .select({
            id: projectTracks.id,
            name: projectTracks.name,
            status: projectTracks.status,
            currentStage: projectTracks.currentStage,
            definitionSnapshot: projectTracks.definitionSnapshot,
          })
          .from(projectTracks)
          .where(
            and(
              eq(projectTracks.id, innerData.trackId),
              ...(proposal.projectId
                ? [eq(projectTracks.projectId, proposal.projectId)]
                : []),
              ne(projectTracks.status, "archived")
            )
          )
          .limit(1);
        // A goal CLOSED since the proposal was filed takes no new work — the
        // direct door's rule (`resolveTrackFiling`, `isTrackClosed`), applied
        // at approval too (plan.md): the run is not filed into it.
        const track = found && !isTrackClosed(found) ? found : undefined;
        if (found && !track) {
          criteriaRefusals.push(
            `Goal "${found.name}" was not applied: it is ${resolveTrackStatusLabel(found.status).toLowerCase()} and takes no new work.`
          );
        }
        if (track) {
          approvedTrackId = track.id;
          approvedTrack = track;
          // The stage (M1), re-validated against the PINNED stages by the SAME
          // rule the direct door used. A stage the track does not declare is
          // dropped and reported — never swapped for a guessed one.
          try {
            approvedTrackStage = resolveFilingStage(
              track,
              typeof innerData.trackStage === "string"
                ? innerData.trackStage
                : null
            );
          } catch (err) {
            criteriaRefusals.push(
              `Goal step "${String(innerData.trackStage)}" was not applied: ${err instanceof Error ? err.message : String(err)}`
            );
          }
        } else if (!found) {
          criteriaRefusals.push(
            `Track ${innerData.trackId} was not applied: it no longer takes work in this project (archived, moved or deleted).`
          );
        }
      }

      // CRITERIA, parsed like the update path (a bad list is dropped and
      // reported on `refusals`), then merged with a template's own exactly as
      // the direct create does (`mergeCriteria`: the proposer's first, a
      // template criterion only under a new key).
      const ownCriteria = parseProposedCriteria(
        innerData.criteria,
        proposal.targetId,
        criteriaRefusals,
        // Its own list plus the goal's copies: more than one declared list.
        storedSessionCriteriaSchema
      );

      // TRACK PARAMS (0274) — the answers the proposer's door resolved, re-
      // validated against the track's PINNED params at approval; a required
      // one still missing is owed on this session, exactly as on the direct
      // path (`paramOwedSlots`). A mistyped answer (the method moved under the
      // proposal) is dropped and reported, never written.
      let trackParamSlots: ExpectedOutput[] = [];
      let trackParamValues: Record<string, unknown> | null = null;
      if (
        approvedTrack &&
        innerData.trackParams &&
        typeof innerData.trackParams === "object"
      ) {
        const resolution = validatePlaybookParams(
          readPlaybookParams(approvedTrack.definitionSnapshot?.params),
          innerData.trackParams as Record<string, unknown>
        );
        if (resolution.typeErrors.length > 0) {
          criteriaRefusals.push(
            `Track params were not applied: ${resolution.typeErrors.map(describeParamTypeError).join(" ")}`
          );
        } else {
          trackParamValues = resolution.declaredValues;
          trackParamSlots = paramOwedSlots(
            resolution.missingRequired,
            approvedTrack.name,
            new Date().toISOString()
          );
        }
      }

      // Born under a session that asks first, it asks first too: its parent,
      // or the session the proposing agent filed the start in (one
      // derivation, `bornAsksFirst`). The approval is the person's yes to
      // the start, never to lifting the rule.
      const bornForced = await bornAsksFirst({
        parentSessionId:
          typeof innerData.parentSessionId === "string"
            ? innerData.parentSessionId
            : null,
        fromSessionIds: proposal.agentUserId ? [proposal.sessionId] : [],
      });
      const bornGovernance = bornForced
        ? { governance: { forceProposeWrites: true } }
        : {};
      // Read BEFORE the claim transaction below: every statement inside it
      // runs on the transaction's own connection.
      const plainCriteria =
        typeof innerData.playbookId === "string"
          ? []
          : mergeWithinCap(
              ownCriteria,
              await visibleTemplateCriteria(
                innerData.templateId,
                proposal.workspaceId
              ),
              criteriaRefusals
            );
      // The role the proposed start hands its agents in (`hand-role.ts`),
      // re-checked at approval: one archived since is dropped and said back,
      // the agents still handed.
      const proposedRoster = (
        Array.isArray(innerData.agentIds) ? innerData.agentIds : []
      ).filter(
        (id): id is string =>
          typeof id === "string" && id !== proposal.agentUserId
      );
      const approvedRole =
        proposedRoster.length > 0
          ? await (
              await import("../../../services/focus-sessions/hand-role.js")
            ).roleAtApproval(ownerId, innerData, criteriaRefusals)
          : null;
      // The start's room, by the direct door's rule (`session-room.ts`).
      const proposedRoom = await proposedSessionRoom(innerData.channelId);
      let asked: OwedEvent[] = [];
      const insertProposedSession = async (
        database: typeof db,
        correlationHolder: unknown
      ) => {
        const title = storedTitle(innerData.title);
        const criteria = plainCriteria;
        const metadata: Record<string, unknown> = {
          // A playbook-instantiate proposal (routers/playbooks.ts) carries the
          // rendered goalTemplate as `prompt` alongside the title in `goal` —
          // the same split instantiateSession writes directly. Stamp it so the
          // approved path does not silently drop the agent's instruction.
          ...(typeof innerData.prompt === "string" && innerData.prompt.trim()
            ? { prompt: innerData.prompt }
            : {}),
          // A title on a create proposal was chosen by the proposing agent —
          // automation never renames it.
          ...(title
            ? { titleSource: "agent" satisfies SessionTitleSource }
            : {}),
          // What this session was given — same key as the direct door.
          ...(trackParamValues
            ? { [RUN_PARAMS_METADATA_KEY]: trackParamValues }
            : {}),
          ...proposedRoom.origin,
          // The proposing agent started it (orient's `handedToYou` leaves it out).
          ...startedByAgentPatch(proposal.agentUserId),
          ...bornGovernance,
          // The role the agents it is handed to wear (`handedRole`).
          ...handedRolePatch(proposedRoster, approvedRole),
          // The rung that placed it in its space, as the direct insert stamps it.
          ...workspacePlacementPatchFromProposal(
            innerData.workspacePlacement,
            proposal.workspaceId
          ),
          // The step's window and deadline (B5), as the direct start stores them.
          ...approvedStepBirth(innerData).time,
          // An agent's session is born open (`born-open.ts`): the approval is
          // the person's yes. A start that asked to stay a draft stays one.
          ...bornOpenReceipt({
            acceptedBy: userId,
            agentStarted: true,
            draft: innerData.draft === true,
          }),
        };
        // THE ONE row writer (`insert-focus-session.ts`). The fixed id is
        // conflict-safe: a row already at it writes nothing (zero rows).
        const row = await insertFocusSessionRow(
          database,
          {
            // id = proposal.targetId so any link built at propose time resolves.
            id: proposal.targetId,
            // P4: born planned exactly as the direct start would have been.
            status: approvedStepBirth(innerData).status,
            // The proposal's chain id, so a later create on the same chain finds
            // this row through the correlation idempotency instead of minting a
            // twin (the create-session door has always stamped its own).
            correlationId: correlationHolder ? null : correlationId,
            workspaceId: proposal.workspaceId,
            projectId: proposal.projectId,
            trackId: approvedTrackId,
            trackStage: approvedTrackStage,
            subjectEntityId:
              (innerData.subjectEntityId as string | undefined) ?? null,
            // Its person, so their update/list/complete (scoped by user) and
            // their agent's resolve this session.
            userId: ownerId,
            title,
            goal,
            templateId: (innerData.templateId as string | undefined) ?? null,
            // Typed origin (migration 0240). Unlike create-session.ts this door
            // does not resolve templateId against the playbooks table, so it
            // cannot know whether the session is a playbook run — but it CAN know
            // it is never an automation run (automation sessions come from
            // openRunSession and never propose). "agent" is what the sniff also
            // returns for these rows (no playbookId, no automation metadata).
            origin: "agent",
            // THE FLOOR, on the door an AI caller actually takes.
            //
            // `create-session.ts` sanitizes its DIRECT insert, but an AI caller
            // is precisely the one routed through a proposal — so for a while
            // this branch inserted the caller's array verbatim, and every receipt
            // the floor exists to refuse (`attestedBy` naming a human who never
            // looked, `retiredAt` making the slot invisible to `owedSlotWhere`
            // from birth, `status: "done"`) landed here one approval later. The
            // `owedSince` invariant was lost too: an `owner: 'human'` slot
            // inserted with no clock for the owed board to age it by.
            //
            // Sanitizing HERE and not only at the propose site is deliberate:
            // this is the write, and a payload can sit in the proposals table for
            // weeks between the two. `now` is approval time, which is the moment
            // the slot actually becomes owed.
            // Track param slots are server-minted and appended AFTER the floor
            // (see create-session.ts) — never run through it.
            // A slot the proposing agent hands the person, it asked (the
            // direct door's stamp). The param slots are the track's: passed
            // as already there, so they are never stamped as the agent's.
            expectedOutputs: fileAskList(
              trackParamSlots,
              sanitizeDeclaredOutputs(
                (innerData.expectedOutputs as ExpectedOutput[] | undefined) ??
                  []
              ).concat(trackParamSlots),
              {
                door: "proposal_start",
                provenance: { askedBy: proposal.agentUserId },
              }
            ),
            channelId: proposedRoom.channelId,
            agentIds: (innerData.agentIds as string[] | undefined) ?? [],
            criteria,
            metadata,
          },
          { onConflict: "nothing" }
        );
        // Each ask born on the row, recorded in the claim's transaction.
        if (row) {
          asked = await oweSlotsAsked(database, {
            userId: ownerId,
            sessionId: row.id,
            before: [],
            after: (row.expectedOutputs ?? []) as ExpectedOutput[],
            askerOf: askerOnSlot,
          });
        }
        return row ? [row] : [];
      };

      // ── THE CLAIM (X1) ─────────────────────────────────────────────────
      // Live (2026-09-13): ONE approved start-session proposal left two
      // sessions 214ms apart — the executor's row and a direct create of the
      // same goal. Both doors asked the twin question, but only the direct door
      // asked it under a lock, so the approval could pass its check while the
      // other insert was in flight. Now, in ONE transaction:
      //   1. a claim on the PROPOSAL ID — a second apply of this proposal waits
      //      here, then finds the first apply's row at `targetId` and links to
      //      it instead of reporting a zero-row "write";
      //   2. the SAME twin lock the direct door takes (`sessionTwinLockKey`),
      //      so an approval and a direct create of the same work serialize and
      //      the second one sees the first one's row;
      //   3. the twin question and the insert, on the transaction.
      // Template / playbook runs are never twins (the matcher returns none for
      // them), so they take the claim but not the twin lock — same rule as the
      // direct door's `lockTwins`.
      const correlationId = proposal.correlationId ?? null;
      const isPlaybookRun = typeof innerData.playbookId === "string";
      const claimed = await db.transaction(async (tx) => {
        const t = tx as unknown as typeof db;
        await tx.execute(
          drizzleSql`select pg_advisory_xact_lock(hashtext(${`proposal-apply|${input.proposalId}`}))`
        );
        const [atTarget] = await t
          .select()
          .from(focusSessions)
          .where(eq(focusSessions.id, proposal.targetId))
          .limit(1);
        if (atTarget) {
          return { twin: atTarget, correlationHolder: undefined, rows: [] };
        }
        if (!isPlaybookRun && typeof innerData.templateId !== "string") {
          await tx.execute(
            drizzleSql`select pg_advisory_xact_lock(hashtext(${sessionTwinLockKey(
              {
                userId: ownerId,
                goal,
                workspaceId: proposal.workspaceId,
                projectId: proposal.projectId,
                parentSessionId:
                  typeof innerData.parentSessionId === "string"
                    ? innerData.parentSessionId
                    : null,
                trackId: approvedTrackId,
                trackStage: approvedTrackStage,
              }
            )}))`
          );
        }
        // THE SAME TWIN QUESTION the direct door asks (`createFocusSession`),
        // before this door inserts. Live, every duplicate pair was THIS insert
        // plus a direct create of the same goal ms later: two doors, no shared
        // answer. The proposal's correlation id is asked first (a retry of the
        // same chain), then the open same-goal + same-scope twin. A hit LINKS the
        // approval to the existing row — nothing is inserted, no edge or channel
        // is written, and the receipt names the linked id (`primaryId`).
        //
        // A proposal's correlation id groups a whole request CHAIN, which can file
        // several sessions. So the holder of that id is a twin only when it is
        // the same user AND the same goal — a sibling on the chain is not a retry.
        // `focus_sessions.correlation_id` is unique, so a sibling's id is not
        // stamped again (the insert would hit the index and write nothing).
        const correlationHolder = correlationId
          ? await t.query.focusSessions.findFirst({
              where: eq(focusSessions.correlationId, correlationId),
            })
          : undefined;
        const retryOfThisChain =
          correlationHolder &&
          correlationHolder.userId === ownerId &&
          normalizeGoal(correlationHolder.goal) === normalizeGoal(goal)
            ? correlationHolder
            : undefined;
        const twin =
          retryOfThisChain ??
          (
            await findOpenSessionTwin({
              database: t,
              userId: ownerId,
              goal,
              workspaceId: proposal.workspaceId,
              projectId: proposal.projectId,
              parentSessionId:
                typeof innerData.parentSessionId === "string"
                  ? innerData.parentSessionId
                  : null,
              templateId:
                typeof innerData.templateId === "string"
                  ? innerData.templateId
                  : null,
              ...(approvedTrackId
                ? {
                    track: {
                      trackId: approvedTrackId,
                      trackStage: approvedTrackStage,
                    },
                  }
                : {}),
            })
          ).exact;
        if (twin) return { twin, correlationHolder, rows: [] };
        return {
          twin: undefined,
          correlationHolder,
          rows: isPlaybookRun
            ? []
            : await insertProposedSession(t, correlationHolder),
        };
      });
      const twin = claimed.twin;
      if (twin) {
        await transitionProposal(db, {
          to: ProposalStatus.APPROVED,
          set: {
            reviewedBy: userId,
            reviewedAt: new Date(),
            updatedAt: new Date(),
          },
          where: eq(proposals.id, input.proposalId),
        });
        reportApproved(deps, proposal, input.proposalId);
        deps.emitProposalReviewed(
          input.proposalId,
          proposal.workspaceId,
          "approved",
          userId
        );
        return {
          success: true,
          primaryId: twin.id,
          linked: 1,
          effect: {
            applied: "none",
            reason:
              `An open session with the same goal and scope already exists ` +
              `(${twin.id}); the approval linked to it instead of inserting a second.`,
          },
        };
      }

      // A PLAYBOOK INSTANTIATE (routers/playbooks.ts `instantiate`, proposed
      // path) materializes through the direct path's own body — playbookId,
      // first stage, the playbook's outputs, the subject, the derived title and
      // the `instantiated_from` edge — at the prospective id. The plain insert
      // knew none of that, so an approved instantiate landed as an
      // untemplated ad-hoc session.
      //
      // It runs AFTER the claim (its body reads and writes on its own
      // connection); its fixed id (`proposal.targetId`) already makes a second
      // apply write nothing.
      const insertedSessions = isPlaybookRun
        ? await instantiateApprovedPlaybook({
            playbookId: innerData.playbookId as string,
            sessionId: proposal.targetId,
            correlationId: claimed.correlationHolder ? null : correlationId,
            workspaceId: proposal.workspaceId,
            projectId: proposal.projectId,
            trackId: approvedTrackId,
            trackStage: approvedTrackStage,
            userId: ownerId,
            innerData,
            ownCriteria,
            criteriaRefusals,
            startedByAgentId: proposal.agentUserId ?? null,
            handedRole: handedRolePatch(proposedRoster, approvedRole),
            bornGovernance,
            holdAsked: (owed) => {
              asked = [...asked, ...owed];
            },
          })
        : claimed.rows;

      // ── THE EFFECT RECEIPT (reference conversion — template for the rest) ──
      // `insertedSessions` is what POSTGRES returned for THIS statement, not a
      // service-layer boolean and not "we reached this line". `onConflictDoNothing`
      // makes ZERO rows a real, reachable outcome (double-approve, or a session
      // row already at `proposal.targetId`), and until now that case still
      // returned a bare `{ success: true }` — an approval reporting a write it
      // did not perform, which is the exact defect this receipt closes.
      // Convert the other executors by doing the same thing: name the statement's
      // own `.returning()` / affected-row count as the evidence, never re-derive
      // it from the code path that decided to write.
      const created = insertedSessions[0];
      // GRADES DECLARED UP FRONT (W5), as the direct create files them: after
      // the commit, never thrown over the session that exists.
      if (created) {
        const { fileDeclaredGradeSlots } =
          await import("../../../services/focus-sessions/evaluations/record.js");
        const grades = await fileDeclaredGradeSlots(created.id, {
          asked: { userId: ownerId, agentUserId: null },
        });
        asked = [...asked, ...grades.askedOwed];
      }
      const effect: ProposalEffect = {
        applied: "verified",
        rows: insertedSessions.length,
        ids: insertedSessions.map((row) => row.id),
        subject: "focus_session",
      };

      // Detour lineage carried through the proposal (parity with
      // createFocusSession's post-insert step). WHOSE FLOOR: the principal the
      // proposal was filed for (`subjectUserId`), never the approver — the
      // parent id in `data` was authored by the proposer, and flooring on an
      // approving admin let the edge name the ADMIN's own session. Same rule
      // as the blockers below and `applyApprovedBlockedBy`.
      // Best-effort by CONTRACT (founder decision, 2026-09-07): this runs AFTER
      // the session row is already committed above, so a lineage-edge failure
      // must never fail the approval — the session exists either way. Without
      // this catch, an unexpected `recordSessionSpawn` throw (a transport blip,
      // a malformed handle) would propagate to `dispatchProposalApproval`,
      // which records the whole approval as a TERMINAL FAILURE and re-throws,
      // even though the session was successfully created.
      // Best-effort is not SILENT: a missed edge lands on `refusals`, the
      // result's documented partial-application channel.
      const lineageRefusals: string[] = [...criteriaRefusals];
      if (
        created &&
        typeof innerData.parentSessionId === "string" &&
        !proposal.subjectUserId
      ) {
        lineageRefusals.push(
          `Parent session ${innerData.parentSessionId} was not linked: the proposal records no owner (subject_user_id).`
        );
      } else if (created && typeof innerData.parentSessionId === "string") {
        try {
          // The output this child is spawned FOR (W7): the same check as the
          // direct path, on the agent that proposed the start.
          const target =
            typeof innerData.forOutput === "string" &&
            innerData.forOutput.trim()
              ? await resolveSpawnTarget({
                  parentSessionId: innerData.parentSessionId,
                  userId: proposal.subjectUserId as string,
                  agentUserId: proposal.agentUserId ?? null,
                  forOutput: innerData.forOutput,
                })
              : undefined;
          if (target?.status === "refused") {
            lineageRefusals.push(
              `This session's target output "${target.key}" was not recorded (${target.reason}).`
            );
          }
          const spawn = await recordSessionSpawn({
            childSessionId: created.id,
            parentSessionId: innerData.parentSessionId,
            userId: proposal.subjectUserId as string,
            workspaceId: created.workspaceId,
            suspendedIntent:
              typeof innerData.suspendedIntent === "string"
                ? innerData.suspendedIntent
                : null,
            forOutput: target?.status === "recorded" ? target.key : null,
          });
          if (!spawn.linked) {
            lineageRefusals.push(
              `Parent session ${innerData.parentSessionId} was not linked (${spawn.reason}): it must exist and belong to the session's owner.`
            );
          } else if (
            typeof innerData.suspendedIntent === "string" &&
            innerData.suspendedIntent.trim()
          ) {
            // Detour: the parent waits on this child. Direct write — this
            // approval is the human decision, same as create-time blockers.
            const reports = await addCreateTimeBlockers({
              sessionId: innerData.parentSessionId,
              blockerSessionIds: [created.id],
              userId: proposal.subjectUserId as string,
            });
            for (const r of reports) {
              if (r.status === "failed") {
                lineageRefusals.push(
                  `Parent was not blocked by this session (${r.reason})${r.message ? `: ${r.message}` : ""}.`
                );
              }
            }
          }
        } catch (err) {
          logger.warn(
            {
              err,
              sessionId: created.id,
              parentSessionId: innerData.parentSessionId,
            },
            "recordSessionSpawn failed — session kept, spawned_from edge not written"
          );
          lineageRefusals.push(
            `Parent session ${innerData.parentSessionId} was not linked: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      }

      // Create-time blockers carried through the proposal, written through the
      // SAME door as the direct path. No `agentUserId`: this approval IS the
      // human decision. WHOSE FLOOR: the principal the proposal was filed for
      // (`subjectUserId`), never the approver — the ids in `data` were authored
      // by the proposer, and flooring on an approving admin would let them name
      // the admin's sessions (see `applyApprovedBlockedBy`). The new row is the
      // approver's, so an approver who is not that principal floors out and is
      // told so, rather than linking across owners.
      const blockedByIds = Array.isArray(innerData.blockedBySessionIds)
        ? innerData.blockedBySessionIds.filter(
            (id): id is string => typeof id === "string"
          )
        : [];
      if (created && blockedByIds.length > 0) {
        const floorUserId = proposal.subjectUserId;
        if (!floorUserId) {
          lineageRefusals.push(
            `Blockers ${blockedByIds.join(", ")} were not linked: the proposal records no owner (subject_user_id).`
          );
        } else {
          const reports = await addCreateTimeBlockers({
            sessionId: created.id,
            blockerSessionIds: blockedByIds,
            userId: floorUserId,
          });
          for (const r of reports) {
            if (r.status === "failed") {
              lineageRefusals.push(
                `Blocker session ${r.blockerSessionId} was not linked (${r.reason})${r.message ? `: ${r.message}` : ""}.`
              );
            }
          }
        }
      }

      // A decision (entity) or a goal it waits on, carried the same way and
      // floored on the same principal: THE governed dependency door, applied
      // as this approval (no second gate).
      const idsOf = (v: unknown) =>
        Array.isArray(v)
          ? v.filter((id): id is string => typeof id === "string")
          : [];
      const unitAdd = {
        entity: idsOf(innerData.blockedByEntityIds),
        track: idsOf(innerData.blockedByTrackIds),
      };
      if (created && unitAdd.entity.length + unitAdd.track.length > 0) {
        const floorUserId = proposal.subjectUserId;
        if (!floorUserId) {
          lineageRefusals.push(
            `Blockers ${[...unitAdd.entity, ...unitAdd.track].join(", ")} were not linked: the proposal records no owner (subject_user_id).`
          );
        } else {
          const { links } = await applyUnitBlockerEdits({
            from: { type: "session", id: created.id },
            add: unitAdd,
            remove: { entity: [], track: [] },
            userId: floorUserId,
            sessionId: created.id,
            approvedProposalId: input.proposalId,
            door: "focus_session/create approval",
          });
          for (const r of links) {
            if (r.status === "failed") {
              lineageRefusals.push(
                `Blocker ${r.blockerEntityId ?? r.blockerTrackId} was not linked (${r.reason})${r.message ? `: ${r.message}` : ""}.`
              );
            }
          }
        }
      }

      // Create-time TARGETS carried through the proposal, written through THE
      // writer the direct path uses. Re-floored on the principal the proposal
      // was filed for (the ids were authored by the proposer, as the blockers
      // above): an entity that principal can no longer see is refused and
      // said, never linked.
      const targetIds = readProposedTargets(innerData.targets);
      if (created && targetIds.length > 0) {
        const refusal = await applyProposedTargets({
          sessionId: created.id,
          workspaceId: created.workspaceId ?? null,
          floorUserId: proposal.subjectUserId ?? null,
          targets: targetIds,
        });
        if (refusal) lineageRefusals.push(refusal);
      }

      // Gate 2: mint work channel if none (parity with createFocusSession).
      if (created && !created.channelId) {
        const { ensureSessionChannel } =
          await import("../../../services/focus-sessions/ensure-session-channel.js");
        await ensureSessionChannel({
          sessionId: created.id,
          userId: ownerId,
          workspaceId: created.workspaceId,
          goal: created.goal,
        });
      }

      // The ask facts go out once the room exists: the room projector writes
      // the cards off them, and a session with no room gets none.
      await dispatchOwed(asked);
      if (created) await projectRoomAsksNow(created.id);

      await transitionProposal(db, {
        to: ProposalStatus.APPROVED,
        set: {
          reviewedBy: userId,
          reviewedAt: new Date(),
          updatedAt: new Date(),
        },
        where: eq(proposals.id, input.proposalId),
      });

      // Report to IS telemetry (fire-and-forget — never blocks)
      reportApproved(deps, proposal, input.proposalId);

      deps.emitProposalReviewed(
        input.proposalId,
        proposal.workspaceId,
        "approved",
        userId
      );
      return {
        success: true,
        // The inserted session's id, so the approve response can name the
        // session instead of leaving the caller to guess (and re-create) it.
        ...(created ? { primaryId: created.id } : {}),
        effect,
        ...(lineageRefusals.length > 0 ? { refusals: lineageRefusals } : {}),
      };
    },
  });

  // ── focus_session / update ──────────────────────────────────────────────────
  // A gated updateFocusSession / completeFocusSession / Hub PATCH lands here on
  // approval. Without this executor the `*/*` catch-all flipped APPROVED but
  // never applied the patch or closed the session. EVERY terminal status
  // (closed | cancelled | failed) reuses completeFocusSession
  // (human authority — no agentUserId) so playbook_run + verificationReport stay
  // consistent with the direct complete door. Non-close applies defined fields
  // via direct db.update (the 0277 row trigger pushes the live update).
  registerProposalExecutor({
    key: "focus_session/update",
    async execute({ proposal, userId, input, deps }) {
      // Idempotency: approve is not status-guarded before dispatch.
      const [alreadyDone] = await db
        .select({ status: proposals.status })
        .from(proposals)
        .where(eq(proposals.id, input.proposalId));
      if (alreadyDone?.status === ProposalStatus.APPROVED) {
        return { success: true, alreadyApproved: true };
      }

      const innerData = ((proposal.data as Record<string, unknown>)?.data ??
        {}) as Record<string, unknown>;
      const sessionId = proposal.targetId;

      const session = await db.query.focusSessions.findFirst({
        where: eq(focusSessions.id, sessionId),
      });
      if (!session) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `Focus session ${sessionId} not found`,
        });
      }
      await assertMayChangeSession(proposal, userId, session);

      // Taking charge of an object, or releasing it: its own proposal, its own
      // door, checked again as the session's person.
      if (innerData.holds !== undefined) {
        const { setSessionHold } =
          await import("../../../services/focus-sessions/object-hold.js");
        const result = await setSessionHold({
          sessionId,
          userId: session.userId,
          holds: innerData.holds as Parameters<
            typeof setSessionHold
          >[0]["holds"],
          approvedProposalId: input.proposalId,
        });
        if (result.status === "refused") {
          throw new TRPCError({ code: "CONFLICT", message: result.error });
        }
        await transitionProposal(db, {
          to: ProposalStatus.APPROVED,
          set: {
            reviewedBy: userId,
            reviewedAt: new Date(),
            updatedAt: new Date(),
          },
          where: eq(proposals.id, input.proposalId),
        });
        reportApproved(deps, proposal, input.proposalId);
        deps.emitProposalReviewed(
          input.proposalId,
          proposal.workspaceId,
          "approved",
          userId
        );
        return { success: true };
      }

      // Parts of the approved patch the pod DECLINED to apply. Reported on the
      // result rather than thrown: the rest of the update legitimately landed,
      // and failing the whole approval would leave the proposal pending after a
      // partial write.
      let outputRefusals: string[] = [];

      // EVERY terminal status routes to the one door, not just the "closed"
      // literal. `cancelled` and `failed` are equally proposable (both doors
      // derive their zod enum from UPDATABLE_SESSION_STATUSES), and gating on
      // one of the three meant approving a "cancel this session" proposal
      // stamped the row raw — no review pack, no running-run close, no
      // session-bound ephemeral expiry, no close event. Derive the branch from
      // the vocabulary so a fourth terminal status can never miss the door.
      // `innerData` is Record<string, unknown>; the guard takes a string.
      const requestedStatus =
        typeof innerData.status === "string" ? innerData.status : undefined;
      if (isTerminalSessionStatus(requestedStatus)) {
        const terminalStatus: TerminalSessionStatus = requestedStatus;
        // Terminal path: human approve executes complete without re-entering
        // agent governance (no agentUserId from the original proposal). The
        // closing agent's word on its own questions rides on the proposal and
        // is applied (`approvedCloseOf`), never dropped.
        try {
          const { completeFocusSession } =
            await import("../../../services/focus-sessions/complete-session.js");
          const { readCloseQuestionDispositions } =
            await import("../../../services/messaging/room-post-kind.js");
          const dispositions = readCloseQuestionDispositions(
            innerData.questionDispositions
          );
          const result = await completeFocusSession({
            sessionId,
            // Scope by session owner so the service's userId floor resolves.
            userId: session.userId,
            terminalStatus,
            ...(proposal.agentUserId
              ? {
                  approvedCloseOf: proposal.agentUserId,
                  questionDispositions: dispositions,
                }
              : {}),
            summary:
              typeof innerData.sessionSummary === "string"
                ? innerData.sessionSummary
                : undefined,
            verificationReport:
              innerData.verificationReport != null &&
              typeof innerData.verificationReport === "object" &&
              !Array.isArray(innerData.verificationReport)
                ? (innerData.verificationReport as Record<string, unknown>)
                : undefined,
          });
          if (!result) {
            // complete returned null (ownership miss / gone) — only OK if
            // the session is already closed (idempotent re-approve).
            // ANY terminal state satisfies this, not just the one requested:
            // a session another path already `failed` must not error here just
            // because this proposal asked for `cancelled`. The lifecycle has
            // exited, which is what the approval was asking for.
            if (!isTerminalSessionStatus(session.status)) {
              const again = await db.query.focusSessions.findFirst({
                where: eq(focusSessions.id, sessionId),
                columns: { status: true },
              });
              if (!isTerminalSessionStatus(again?.status)) {
                throw new TRPCError({
                  code: "BAD_REQUEST",
                  message: `Focus session ${sessionId} could not be completed`,
                });
              }
            }
          }
        } catch (err) {
          if (err instanceof TRPCError) throw err;
          const e = err as {
            code?: string;
            proposalId?: string;
            message?: string;
          };
          // complete re-proposed under human authority — should not happen
          // (DEFAULT_AUTO_APPROVE + no agentUserId). Surface clearly.
          if (e.code === "FORBIDDEN" && e.proposalId) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message:
                "Focus session close was re-proposed during approve — unexpected for human authority. " +
                (e.message ?? "approval required"),
            });
          }
          throw err;
        }
      } else {
        // R8 — a closed run stays closed: a proposal filed while the run was
        // open and approved after it closed must not reopen it.
        const reopening = closedRunRefusal(session.status, requestedStatus);
        if (reopening) {
          throw new TRPCError({ code: "BAD_REQUEST", message: reopening });
        }
        // Non-close update: apply only defined scalar fields from gate data.
        const set: Omit<
          Partial<typeof focusSessions.$inferInsert>,
          "stageHistory"
        > & { stageHistory?: ReturnType<typeof appendSessionStageHistory> } = {
          updatedAt: new Date(),
        };
        if (typeof innerData.status === "string") {
          set.status = innerData.status as NonNullable<
            typeof focusSessions.$inferInsert.status
          >;
        }
        if (typeof innerData.progress === "number") {
          set.progress = innerData.progress;
        }
        // GOAL — written only for a real, still-current change: a payload's
        // `goal` is never re-applied over a goal the session changed since
        // the filing (`session-update-goal.ts`). Never reads `sessionName`.
        const goalChange = approvedSessionGoal(innerData, session.goal);
        if (goalChange.goal !== undefined) set.goal = goalChange.goal;
        // `null` (or blank) is the CLEAR — same explicit arm as the subject.
        const metadataPatch: Record<string, unknown> = {};
        if (innerData.title === null || typeof innerData.title === "string") {
          set.title = storedTitle(innerData.title);
          // Provenance rides the rename: an agent's title is never replaced by
          // the background titler; a CLEAR hands the name back to it.
          const titleSource: SessionTitleSource = set.title
            ? "agent"
            : "derived";
          metadataPatch.titleSource = titleSource;
        }
        // The step's time (B5), re-checked: the payload sat in the queue. A
        // date that no longer reads is dropped, never stored; `null` clears.
        for (const key of [STEP_PLANNED_FOR_KEY, STEP_DUE_BY_KEY] as const) {
          const v = innerData[key];
          if (v === null || isStepDate(v)) metadataPatch[key] = v;
        }
        if (Object.keys(metadataPatch).length > 0) {
          set.metadata = mergeSessionMetadataSql(metadataPatch);
        }
        if (typeof innerData.currentStage === "string") {
          set.currentStage = innerData.currentStage;
          // The stage ledger (0382), in this same UPDATE: the approver moved
          // it (an agent proposed; a person decided). A no-op appends none.
          if (innerData.currentStage !== (session.currentStage ?? null)) {
            set.stageHistory = appendSessionStageHistory({
              fromStage: session.currentStage ?? null,
              toStage: innerData.currentStage,
              userId,
              via: "approval",
            });
          }
        }
        // SUBJECT anchor. Carried by both proposing doors; hand-listing the set
        // above is exactly how the deliverables half went unapplied for months,
        // so a field added to the gate payload is added HERE in the same hunk.
        // `null` is the CLEAR and must survive — hence the explicit null arm
        // rather than a `typeof === "string"` test that would silently drop it.
        if (
          innerData.subjectEntityId === null ||
          typeof innerData.subjectEntityId === "string"
        ) {
          set.subjectEntityId = innerData.subjectEntityId;
        }
        // DEFENCE IN DEPTH (the filing rule, W1 review N1): approving a
        // filing under a key's grant needs a write on the session where it
        // lives now, with no project (`filesIntoProject`). The decide fence
        // already refuses a project pin (`proposalIsFiling`).
        if (
          getRequestGrant() &&
          ("projectId" in innerData || "trackId" in innerData)
        ) {
          const denial = await grantWriteDenial({
            subjectType: "focus_session",
            action: "update",
            workspaceId: session.workspaceId ?? null,
            data: { id: sessionId },
            filesIntoProject: true,
          });
          if (denial) {
            throw new TRPCError({ code: "FORBIDDEN", message: denial });
          }
        }
        // FILING. Carried by `updateFocusSession`'s gate payload in the same
        // hunk as this arm. The target is re-floored at approval: the project
        // could have been removed or unshared since the proposal was filed, and
        // approving must not write a session into a project nobody can see.
        if (innerData.projectId === null) {
          set.projectId = null;
        } else if (typeof innerData.projectId === "string") {
          const project = await loadVisibleProject(
            db,
            innerData.projectId,
            userId
          );
          if (!project) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: `Cannot file this session into project ${innerData.projectId}: it no longer exists or is not visible to you.`,
            });
          }
          set.projectId = innerData.projectId;
        }

        // SPACE MOVE. Carried by `updateFocusSession`'s gate payload; RE-FLOORED
        // here on the approver, BEFORE any write of this patch, through the same
        // check the direct write uses (the space or the room's roster may have
        // changed since the proposal was filed). `null` = make it personal.
        const moveWorkspaceId =
          innerData.workspaceId === null ||
          typeof innerData.workspaceId === "string"
            ? innerData.workspaceId
            : undefined;
        if (moveWorkspaceId !== undefined) {
          const { checkSessionWorkspaceMove } =
            await import("../../../services/focus-sessions/move-session-workspace.js");
          const move = await checkSessionWorkspaceMove({
            session,
            workspaceId: moveWorkspaceId,
            userId,
          });
          if (!move.ok) {
            throw new TRPCError({ code: "BAD_REQUEST", message: move.reason });
          }
        }

        // TRACK FILING (adopt into a step). Carried by `updateFocusSession`'s
        // gate payload; RE-RESOLVED here through the same door the direct
        // write uses, so a track archived, unshared or re-pinned since the
        // proposal is refused instead of written.
        let trackFiling:
          | Awaited<
              ReturnType<
                typeof import("../../../services/tracks/session-track-filing.js").resolveSessionTrackFiling
              >
            >
          | undefined;
        if ("trackId" in innerData || "trackStage" in innerData) {
          const { resolveSessionTrackFiling, trackFilingRefusal } =
            await import("../../../services/tracks/session-track-filing.js");
          const asPatch = (v: unknown) =>
            v === null ? null : typeof v === "string" ? v : undefined;
          try {
            trackFiling = await resolveSessionTrackFiling({
              session,
              patch: {
                trackId: asPatch(innerData.trackId),
                trackStage: asPatch(innerData.trackStage),
              },
              projectId: asPatch(innerData.projectId),
              actor: { userId },
            });
          } catch (err) {
            const reason = trackFilingRefusal(err);
            if (reason === null) throw err;
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: `Cannot file this session into the goal: ${reason}`,
            });
          }
          Object.assign(set, trackFiling.set);
        }

        // The role the add is handed in, THE approval rule (`roleAtApproval`):
        // one archived since it was proposed is dropped and said on
        // `refusals`; the agent is still added, the rest of the patch applied.
        const roleRefusals: string[] = [];
        const approvedHandRole =
          typeof innerData.addAgentId === "string"
            ? await (
                await import("../../../services/focus-sessions/hand-role.js")
              ).roleAtApproval(session.userId, innerData, roleRefusals)
            : null;

        // DELIVERABLES. Carried into the gate payload by both proposing doors
        // and, until 2026-09-08, applied by NEITHER: the field set above was
        // hand-listed as status/progress/goal/currentStage, so approving a
        // proposal that declared a blocker, appended a slot or marked one
        // complete returned SUCCESS and changed nothing — a receipt for a change
        // that never happened, which is worse than a refusal.
        //
        // Applied through `applyOutputMutations` — the SAME function the direct
        // write uses, so the merge (and therefore the no-erasure rule and the
        // `owner: 'human'` completion floor) cannot fork between the ungated and
        // the approved path — inside the SAME row lock the direct write takes.
        outputRefusals = await applyProposedOutputMutations(
          sessionId,
          innerData,
          session.userId,
          // An AGENT's list adds and updates, never deletes (C6): live,
          // approving an agent's `expectedOutputs: []` beside a rename deleted
          // every declared deliverable of session 9dc5da0c.
          {
            keepUnlisted: !!proposal.agentUserId,
            askedBy: proposal.agentUserId ?? null,
          },
          input.proposalId
        );
        if (goalChange.refusal) outputRefusals.push(goalChange.refusal);
        outputRefusals.push(...roleRefusals);

        // CRITERIA. Carried by the proposing doors and, until now, applied by
        // none — an approved criteria change returned success and changed
        // nothing. Parsed with the SAME strict schema the doors use, because
        // the payload may predate a schema change: a bad list is dropped and
        // REPORTED on `refusals`, never thrown over the rest of the patch.
        const criteriaRefusals: string[] = [];
        const sentCriteria =
          innerData.criteria !== undefined
            ? parseProposedCriteria(
                innerData.criteria,
                sessionId,
                criteriaRefusals,
                // An update sends the WHOLE stored list (its playbook's too).
                storedSessionCriteriaSchema
              )
            : undefined;
        outputRefusals.push(...criteriaRefusals);
        // A criterion sharing a slot's key names it (`outputKey`, W4), against
        // the slots as this patch left them: the criteria it sent, or the
        // stored ones when it changed only the slots.
        const [after] = await db
          .select({
            expectedOutputs: focusSessions.expectedOutputs,
            criteria: focusSessions.criteria,
          })
          .from(focusSessions)
          .where(eq(focusSessions.id, sessionId))
          .limit(1);
        if (sentCriteria && criteriaRefusals.length === 0) {
          set.criteria = [
            ...nameSharedKeyOutputs(sentCriteria, after?.expectedOutputs),
          ];
        } else if (after && Array.isArray(after.criteria)) {
          const stored = after.criteria as unknown[];
          const named = nameSharedKeyOutputs(stored, after.expectedOutputs);
          if (named !== stored)
            set.criteria = [...named] as typeof set.criteria;
        }

        // Roster append. Carried by BOTH proposing doors (`update-session.ts`
        // and the Hub PATCH) so the PROPOSED path is not a silent no-op —
        // approving a "staff this session" proposal that changed nothing is the
        // authoring↔runtime fork this codebase keeps paying for. Applied via
        // the ONE append door, floored on the session's OWN owner (the approver
        // may be a different human).
        if (typeof innerData.addAgentId === "string") {
          const { attachSessionAgent } =
            await import("../../../services/focus-sessions/attach-session-agent.js");
          await attachSessionAgent({
            sessionId,
            agentId: innerData.addAgentId,
            userId: session.userId,
            role: approvedHandRole,
          });
        }

        // TARGETS. Carried by both proposing doors (`update-session.ts`, the
        // Hub PATCH) in the same hunk as this arm; re-floored at approval on
        // the session's OWN owner (visible, session still in flight) and
        // written through THE writer every door uses.
        const proposedTargets = readProposedTargets(innerData.targets);
        if (proposedTargets.length > 0) {
          const refusal = await applyProposedTargets({
            sessionId,
            workspaceId: session.workspaceId ?? null,
            floorUserId: session.userId,
            sessionStatus: session.status,
            targets: proposedTargets,
          });
          if (refusal) outputRefusals.push(refusal);
        }

        // SPACE MOVE — floored above, applied here: the session, its room and
        // its artifacts move in ONE transaction.
        if (moveWorkspaceId !== undefined) {
          const { applySessionWorkspaceMove } =
            await import("../../../services/focus-sessions/move-session-workspace.js");
          await db.transaction((tx) =>
            applySessionWorkspaceMove(tx, {
              sessionId,
              channelId: session.channelId,
              workspaceId: moveWorkspaceId,
            })
          );
        }

        // UNDO RECORD — only for a patch every change of which undo can
        // restore (`session-undo.ts`); read right before the write.
        const undoBefore = isUndoableSessionPatch(innerData)
          ? await readSessionUndoSnapshot(db, sessionId)
          : null;
        // The proposing agent's move, approved (as `entity/transition`
        // credits it): the transition names the agent and the proposal.
        let [updated] = await writeSessionPatch(db, {
          sessionId,
          set,
          actor: workUnitActorOf(
            proposal.subjectUserId ?? userId,
            proposal.agentUserId
          ),
          proposalId: input.proposalId,
          appId: proposal.appId ?? null,
          // The pause's hold and the move's time, as filed (W4).
          hold:
            set.status && innerData.hold && typeof innerData.hold === "object"
              ? (innerData.hold as Hold)
              : null,
          occurredAt:
            set.status && typeof innerData.occurredAt === "string"
              ? new Date(innerData.occurredAt)
              : null,
          // The status the agent SAW when it filed the move: a session that
          // moved since is a conflict, never an overwrite (compare-and-set).
          expectedStatus:
            set.status &&
            (SESSION_STATUSES as readonly unknown[]).includes(
              innerData.expectedStatus
            )
              ? (innerData.expectedStatus as (typeof SESSION_STATUSES)[number])
              : null,
        });
        await stampSessionUpdate({
          proposalId: input.proposalId,
          sessionId,
          before: undoBefore,
          after: updated,
        });

        // GRADES DECLARED UP FRONT (W5): an approved criteria change keeps the
        // grade slots in step, as the direct door does. Never throws.
        if (set.criteria !== undefined && updated) {
          const { fileDeclaredGradeSlots } =
            await import("../../../services/focus-sessions/evaluations/record.js");
          await fileDeclaredGradeSlots(sessionId);
        }

        if (trackFiling && updated) {
          const { stampTrackFilingUses } =
            await import("../../../services/tracks/session-track-filing.js");
          await stampTrackFilingUses({
            filing: trackFiling,
            sessionWorkspaceId: updated.workspaceId ?? null,
            projectId: updated.projectId ?? null,
            userId,
            receiptId: undoBefore ? input.proposalId : undefined,
          });
        }

        // THE TREE (structural plan S5, Q7): the open sub-sessions the filing
        // carried land with it, compare-and-set on where they sat, and on
        // this proposal's record when the root's change is undoable — one
        // Undo for the batch (`session-tree-filing.ts`).
        const carried = Array.isArray(innerData.subSessionIds)
          ? innerData.subSessionIds.filter(
              (id): id is string => typeof id === "string"
            )
          : [];
        if (
          carried.length > 0 &&
          updated &&
          (typeof innerData.projectId === "string" ||
            !!trackFiling?.set.trackId)
        ) {
          const { fileFollowingSubSessions, findFollowingSubSessions } =
            await import("../../../services/focus-sessions/session-tree-filing.js");
          // Never the stored ids blindly: re-read the tree NOW (from where the
          // root sat before this write) and keep only those still open, still
          // under this root and still where it sat.
          const stillFollowing = new Set(
            await findFollowingSubSessions(session)
          );
          await fileFollowingSubSessions({
            ids: carried.filter((id) => stillFollowing.has(id)),
            userId: session.userId,
            from: {
              workspaceId: session.workspaceId ?? null,
              projectId: session.projectId ?? null,
              trackId: session.trackId ?? null,
            },
            set: {
              ...(typeof innerData.projectId === "string"
                ? { projectId: innerData.projectId }
                : {}),
              ...(trackFiling ? trackFiling.set : {}),
            },
            proposalId: undoBefore ? input.proposalId : undefined,
          });
        }

        // FOLLOW / RELEASE A PLAYBOOK. Carried into the gate payload by all
        // three proposing doors, so it is applied HERE in the same hunk — a
        // field added to the payload and not to this list is exactly how the
        // deliverables half went unapplied for months, returning success for a
        // change that never happened. Applied through the SAME `followPlaybook`
        // the direct write uses, so the merge, the stage refusal and the run
        // ledger cannot fork between the ungated and the approved path.
        //
        // `null` is the RELEASE and must survive, hence the explicit null arm.
        if (
          innerData.followPlaybookId === null ||
          typeof innerData.followPlaybookId === "string"
        ) {
          const { followPlaybook } =
            await import("../../../services/focus-sessions/follow-playbook.js");
          const followed = await followPlaybook({
            sessionId,
            // The session's OWN owner — the approver may be another human,
            // exactly as the roster append above is floored.
            userId: session.userId,
            // An agent's follow stays an agent's follow once approved: a
            // required param it left out is refused, not owed (E3, decision
            // a93a7086 Q4).
            requestedByAgentUserId: proposal.agentUserId ?? null,
            followPlaybookId: innerData.followPlaybookId,
            followStageKey:
              typeof innerData.followStageKey === "string"
                ? innerData.followStageKey
                : undefined,
            // Carried on the proposal so the approved follow stores the same
            // answers a direct follow would.
            ...(innerData.params && typeof innerData.params === "object"
              ? { params: innerData.params as Record<string, unknown> }
              : {}),
          });
          if (followed.status === "ok") {
            updated = followed.session as typeof updated;
          } else if (followed.status !== "not_found") {
            // REPORTED, never thrown, for the same reason the output refusals
            // are: the rest of the approved patch landed, and throwing would
            // leave the proposal pending after a partial write.
            outputRefusals.push(
              "reason" in followed ? followed.reason : "follow refused"
            );
          }
        }

        // GRADING an automation proposed (`post_evidence` /
        // `reevaluate_criterion`, plan v5 T2): applied through the SAME doors a
        // granted automation reaches (`dev-loop/session-outcome-door.ts`), on
        // the session's OWN owner — after the field write, so a criteria change
        // in the same patch is the one graded. A grading failure is REPORTED,
        // never thrown: the rest of the approved patch landed.
        const evidence =
          innerData.evidence && typeof innerData.evidence === "object"
            ? (innerData.evidence as Record<
                string,
                { passed: boolean; detail?: string }
              >)
            : undefined;
        const reevaluate = Array.isArray(innerData.reevaluateCriteria)
          ? innerData.reevaluateCriteria.filter(
              (k): k is string => typeof k === "string"
            )
          : [];
        if (evidence || reevaluate.length > 0) {
          const outcomeDoor =
            await import("../../../services/dev-loop/session-outcome-door.js");
          try {
            if (evidence) {
              await outcomeDoor.postEvidence({
                sessionId,
                userId: session.userId,
                agentUserId: proposal.agentUserId ?? null,
                evidence,
              });
            }
            if (reevaluate.length > 0) {
              await outcomeDoor.reevaluateCriteria({
                sessionId,
                userId: session.userId,
                agentUserId: proposal.agentUserId ?? null,
                criterionKeys: reevaluate,
              });
            }
          } catch (err) {
            outputRefusals.push(
              `The criteria could not be graded: ${err instanceof Error ? err.message : String(err)}`
            );
          }
        }
      }

      await transitionProposal(db, {
        to: ProposalStatus.APPROVED,
        set: {
          reviewedBy: userId,
          reviewedAt: new Date(),
          updatedAt: new Date(),
        },
        where: eq(proposals.id, input.proposalId),
      });

      reportApproved(deps, proposal, input.proposalId);

      deps.emitProposalReviewed(
        input.proposalId,
        proposal.workspaceId,
        "approved",
        userId
      );
      return {
        success: true,
        ...(outputRefusals.length > 0 ? { refusals: outputRefusals } : {}),
      };
    },
  });

  // ── focus_session / remove_agent ────────────────────────────────────────────
  // The other half of the roster (`gateAgentRemoval`): an agent taking ANOTHER
  // agent off the session, approved by a person. Its own door, so a rule that
  // lets an agent hand work on never lets it take work away.
  registerProposalExecutor({
    key: "focus_session/remove_agent",
    async execute(ctx) {
      const [alreadyDone] = await db
        .select({ status: proposals.status })
        .from(proposals)
        .where(eq(proposals.id, ctx.input.proposalId));
      if (alreadyDone?.status === ProposalStatus.APPROVED) {
        return { success: true, alreadyApproved: true };
      }
      return approveAgentRemoval(ctx);
    },
  });

  // ── focus_session / assign_agent ────────────────────────────────────────────
  // An agent handing a session to ANOTHER agent (`agent-hand-off.ts`) lands here
  // once a person approves it: the named agent is appended through the ONE
  // roster door, floored on the session's OWN owner (the approver may be a
  // different human). A hand-off that carries a slot (`delegateExpectedOutput`)
  // is then finished by that same door: the slot is delegated, the ask posted
  // and the turn started. Idempotent — the doors are, and an already-approved
  // proposal returns before it.
  registerProposalExecutor({
    key: "focus_session/assign_agent",
    async execute({ proposal, userId, input, deps }) {
      const [alreadyDone] = await db
        .select({ status: proposals.status })
        .from(proposals)
        .where(eq(proposals.id, input.proposalId));
      if (alreadyDone?.status === ProposalStatus.APPROVED) {
        return { success: true, alreadyApproved: true };
      }

      const innerData = ((proposal.data as Record<string, unknown>)?.data ??
        {}) as Record<string, unknown>;
      const sessionId = proposal.targetId;

      // A removal filed under this door before it had its own
      // (`focus_session/remove_agent`): approved the same way. A REASSIGN
      // carries both halves (`addAgentId` too) and is applied below.
      const reassignFrom =
        typeof innerData.removeAgentId === "string" &&
        typeof innerData.addAgentId === "string"
          ? innerData.removeAgentId
          : null;
      if (typeof innerData.removeAgentId === "string" && !reassignFrom) {
        return approveAgentRemoval({ proposal, userId, input, deps });
      }

      const agentId =
        typeof innerData.addAgentId === "string" ? innerData.addAgentId : "";
      if (agentId.trim() === "") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `Hand-off proposal ${input.proposalId} names no agent`,
        });
      }

      const session = await db.query.focusSessions.findFirst({
        where: eq(focusSessions.id, sessionId),
        columns: { userId: true, workspaceId: true, projectId: true },
      });
      if (!session) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `Focus session ${sessionId} not found`,
        });
      }
      await assertMayChangeSession(proposal, userId, session);

      // THE route again, at approval: the agent may have been paused (or
      // lost its link to the owner) since the hand-off was proposed, or its
      // computer may no longer take this session's work.
      const { handOffRefusal, requeueRunForHandOff } =
        await import("../../../services/focus-sessions/agent-hand-off.js");
      const { readSessionWorkShape } =
        await import("../../../services/agent-dispatch/work-fit.js");
      const refused = await handOffRefusal({
        ownerId: session.userId,
        agentId,
        agentName:
          typeof innerData.agentName === "string" ? innerData.agentName : null,
        session: await readSessionWorkShape(sessionId),
        // A session's roster hand-off refuses a pod agent (1342696f); a
        // delegated slot admits it (the pod starts its turn).
        refusePodAgent: typeof innerData.expectedLabel !== "string",
      });
      if (refused) {
        throw new TRPCError({ code: "BAD_REQUEST", message: refused });
      }
      // The role it is handed in, THE approval rule (`roleAtApproval`): one
      // archived since the hand-off was proposed is dropped and said on
      // `refusals`; the agent is still handed.
      const refusals: string[] = [];
      const { roleAtApproval } =
        await import("../../../services/focus-sessions/hand-role.js");
      const role = await roleAtApproval(session.userId, innerData, refusals);

      const { attachSessionAgent, reassignSessionAgent } =
        await import("../../../services/focus-sessions/attach-session-agent.js");
      // A REASSIGN (plan 50e1ee8e W2): the new agent on and the old one off
      // in ONE transaction, the old run fenced `reassign`, the person who
      // approved and the agent that asked recorded (0538).
      const reassigned = reassignFrom
        ? await reassignSessionAgent({
            sessionId,
            agentId,
            removeAgentId: reassignFrom,
            userId: session.userId,
            viaProposalId: input.proposalId,
            role,
            actor: { userId, agentUserId: proposal.agentUserId ?? null },
          })
        : null;
      const attached = reassigned
        ? reassigned.attached
        : await attachSessionAgent({
            sessionId,
            agentId,
            userId: session.userId,
            viaProposalId: input.proposalId,
            role,
          });
      if (attached.status === "not_found") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `Focus session ${sessionId} not found`,
        });
      }
      if (typeof innerData.expectedLabel === "string") {
        const { delegateExpectedOutput } =
          await import("../../../services/focus-sessions/delegate-output.js");
        const delegated = await delegateExpectedOutput({
          sessionId,
          userId: session.userId,
          expectedLabel: innerData.expectedLabel,
          agentType:
            typeof innerData.agentType === "string"
              ? innerData.agentType
              : null,
          actingAgentUserId: proposal.agentUserId ?? null,
          approvedHandOff: { proposalId: input.proposalId, agentId },
        });
        if (delegated.status !== "delegated") {
          refusals.push(
            `The agent is on the session, but "${innerData.expectedLabel}" was not handed to it (${delegated.status}).`
          );
        }
      }

      // Last: the run waits for the agent only once the hand-off landed.
      await requeueRunForHandOff({
        sessionId,
        ownerId: session.userId,
        agentId,
        proposalId: input.proposalId,
      });

      reportApproved(deps, proposal, input.proposalId);
      deps.emitProposalReviewed(
        input.proposalId,
        proposal.workspaceId,
        "approved",
        userId
      );
      return {
        success: true,
        agentIds:
          reassigned?.detached.status === "detached"
            ? reassigned.detached.agentIds
            : attached.agentIds,
        ...(refusals.length > 0 ? { refusals } : {}),
      };
    },
  });
}

/**
 * A proposal's `criteria`, parsed with the doors' strict schema. Absent ⇒ [].
 * Invalid ⇒ [] plus a refusal line (and a log): the payload may predate a
 * schema change, and one bad list must never fail the rest of the approval.
 */
function parseProposedCriteria(
  raw: unknown,
  sessionId: string,
  refusals: string[],
  schema:
    | typeof sessionCriteriaSchema
    | typeof storedSessionCriteriaSchema = sessionCriteriaSchema
): SessionCriterion[] {
  if (raw === undefined) return [];
  const parsed = schema.safeParse(raw);
  if (parsed.success) return parsed.data as SessionCriterion[];
  logger.warn(
    { sessionId, issues: parsed.error.issues },
    "focus_session: approved criteria failed validation — not applied"
  );
  refusals.push(
    `The criteria were not changed: ${parsed.error.issues[0]?.message ?? "invalid criteria"}.`
  );
  return [];
}

/**
 * A start's criteria once its playbook's join (`mergeCriteria`), within what a
 * session stores. The start door refused an overflowing list when the
 * proposal was filed; a playbook that grew in the queue makes the proposer's
 * own criteria drop here, REPORTED on `refusals`, never cut by a reader.
 */
function mergeWithinCap(
  own: SessionCriterion[],
  fromPlaybook: SessionCriterion[],
  refusals: string[]
): SessionCriterion[] {
  const overflow = criteriaOverflow(own, fromPlaybook);
  if (!overflow) return mergeCriteria(own, fromPlaybook);
  // The playbook alone is past the cap: nothing the proposer sent can make
  // room, and storing it would hand a reader a list to cut. Refused whole.
  const playbookAlone = criteriaOverflow([], fromPlaybook);
  if (playbookAlone) {
    throw new TRPCError({ code: "BAD_REQUEST", message: playbookAlone });
  }
  refusals.push(
    `The session's own criteria were not applied, only its playbook's: ${overflow}`
  );
  return mergeCriteria([], fromPlaybook);
}

/**
 * The criteria of the template a proposed start names (`templateId` = a
 * playbook id), when that playbook is visible in the proposal's workspace
 * (pod-wide or the same workspace). A free-text / missing / foreign template
 * contributes nothing — the same "not a playbook ⇒ legacy" reading the direct
 * create door applies.
 */
async function visibleTemplateCriteria(
  templateId: unknown,
  workspaceId: string | null
): Promise<SessionCriterion[]> {
  if (!z.string().uuid().safeParse(templateId).success) return [];
  const [playbook] = await db
    .select({ criteria: playbooks.criteria, stages: playbooks.stages })
    .from(playbooks)
    .where(
      and(
        eq(playbooks.id, templateId as string),
        usableInSpaceWhere(playbooks.workspaceId, workspaceId, {
          type: "playbook",
          id: playbooks.id,
        })
      )
    )
    .limit(1);
  return playbook ? collectPlaybookCriteria(playbook) : [];
}

/**
 * Materialize an approved playbook-instantiate proposal through the direct
 * path's own body (`instantiateSessionRow`), so the approved row and a direct
 * `instantiate` cannot differ. The playbook is re-resolved against the
 * proposal's workspace first: the id in `data` sat in the queue and must still
 * name a playbook this workspace may run (the same guard every scheduled door
 * uses). Returns the inserted rows — empty when the prospective id already
 * exists (a re-approve), which is the receipt's zero.
 */
async function instantiateApprovedPlaybook(args: {
  playbookId: string;
  sessionId: string;
  correlationId: string | null;
  workspaceId: string | null;
  projectId: string | null;
  trackId: string | null;
  trackStage: string | null;
  userId: string;
  innerData: Record<string, unknown>;
  /** The proposer's own criteria (already parsed); the playbook's join after. */
  ownCriteria: SessionCriterion[];
  /** Where an own list the playbook leaves no room for is reported. */
  criteriaRefusals: string[];
  /** The proposing agent: it started the session (`startedByAgentPatch`). */
  startedByAgentId: string | null;
  /** `{governance}` when it is born under a session that asks first. */
  bornGovernance: Record<string, unknown>;
  /** The role its handed agents wear (`handedRolePatch`), checked at approval. */
  handedRole: Record<string, Record<string, string>>;
  /** The born asks' facts, delivered by the caller once the room exists. */
  holdAsked: (owed: OwedEvent[]) => void;
}) {
  const { innerData } = args;
  if (!args.workspaceId) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Playbook instantiate proposal has no workspace",
    });
  }
  const playbook = await resolveRunnablePlaybook({
    playbookId: args.playbookId,
    workspaceId: args.workspaceId,
  });
  const room = await proposedSessionRoom(innerData.channelId);
  const row = await instantiateSessionRow({
    id: args.sessionId,
    holdAsked: args.holdAsked,
    criteria: mergeWithinCap(
      args.ownCriteria,
      collectPlaybookCriteria(playbook),
      args.criteriaRefusals
    ),
    correlationId: args.correlationId,
    playbookId: playbook.id,
    workspaceId: args.workspaceId,
    projectId: args.projectId,
    trackId: args.trackId,
    trackStage: args.trackStage,
    userId: args.userId,
    subjectId:
      typeof innerData.subjectEntityId === "string"
        ? innerData.subjectEntityId
        : null,
    channelId: room.channelId,
    agentIds: Array.isArray(innerData.agentIds)
      ? innerData.agentIds.filter((id): id is string => typeof id === "string")
      : [],
    // The prompt was rendered against the caller's RESOLVED params at propose
    // time and rides here, so the approved row dispatches exactly what the
    // reviewer read. The params themselves ride too (`data.params`, written by
    // the since-retired `playbooks.instantiate`; still-pending proposals it
    // filed carry them) so the session STORES what it was given —
    // without them `metadata.params` would be `{}` on the approved path alone,
    // which is the two-paths-disagree shape.
    ...(innerData.params && typeof innerData.params === "object"
      ? { params: innerData.params as Record<string, unknown> }
      : {}),
    // An APPROVED proposal must not fail to apply over an unanswered question:
    // a person already said yes, and refusing here would leave an approved row
    // that never materialized. The question becomes an owed slot instead.
    onMissingRequired: "owe",
    // The proposer's own words, as the direct door stores them.
    ownTitle: storedTitle(innerData.title),
    ownGoal: typeof innerData.goal === "string" ? innerData.goal : null,
    ...(typeof innerData.prompt === "string" && innerData.prompt.trim()
      ? { goalOverride: innerData.prompt }
      : {}),
    // P4 / B5: born planned with its time, as the direct start.
    status: approvedStepBirth(innerData).status,
    metadata: {
      ...room.origin,
      ...startedByAgentPatch(args.startedByAgentId),
      ...args.bornGovernance,
      ...args.handedRole,
      ...workspacePlacementPatchFromProposal(
        innerData.workspacePlacement,
        args.workspaceId
      ),
      ...approvedStepBirth(innerData).time,
    },
  });
  return row ? [row] : [];
}

/** The room a proposed start asked for, as the approval applies it. */
async function proposedSessionRoom(asked: unknown) {
  const channelId = typeof asked === "string" ? asked : null;
  const objectRoom = channelId ? await objectRoomOf(db, channelId) : null;
  return objectRoom
    ? { channelId: null, origin: { [ORIGIN_CHANNEL_META_KEY]: channelId } }
    : { channelId, origin: {} };
}

/**
 * The birth status and time an approved start carries (P4, B5): THE rule
 * (`stepBirthStatus`) over what rode the proposal — `startNow`,
 * `awaitsBlockers`, any `blockedBy*Ids`, and the dates the start door already
 * validated (re-checked here: the payload sat in the queue). A date that no
 * longer reads is dropped, never stored.
 */
function approvedStepBirth(innerData: Record<string, unknown>): {
  status: "active" | "forming";
  time: Record<string, string>;
} {
  const time: Record<string, string> = {};
  for (const key of [STEP_PLANNED_FOR_KEY, STEP_DUE_BY_KEY] as const) {
    const v = innerData[key];
    if (isStepDate(v)) time[key] = v;
  }
  const count = (v: unknown) => (Array.isArray(v) ? v.length : 0);
  return {
    status: stepBirthStatus({
      startNow: innerData.startNow === true,
      hasBlockers:
        innerData.awaitsBlockers === true ||
        count(innerData.blockedBySessionIds) +
          count(innerData.blockedByEntityIds) +
          count(innerData.blockedByTrackIds) >
          0,
      plannedFor: time[STEP_PLANNED_FOR_KEY] ?? null,
    }),
    time,
  };
}

/**
 * Re-apply the deliverable half of an approved `focus_session/update`.
 *
 * The gate payload is untyped JSONB by the time it reaches here, so each field
 * is PARSED with the same wire schema the proposing door parsed it with rather
 * than cast — a payload that has been sitting in the queue since before a schema
 * change must fail closed on its bad half, not write it.
 *
 * No-op (and no lock taken) when the proposal carried no output mutation at all.
 *
 * Returns the human-readable refusals the shared applier reported, so approving
 * a proposal whose `completeOutput` the governance floor declined does not hand
 * the reviewer a bare success for a change that did not happen. The rest of the
 * patch still lands — a wholesale update must not be lost because one slot was
 * the human's.
 */
async function applyProposedOutputMutations(
  sessionId: string,
  innerData: Record<string, unknown>,
  ownerUserId: string,
  opts: { keepUnlisted: boolean; askedBy: string | null },
  /** Named on the slot moves, so a move never retires its own proposal. */
  proposalId: string
): Promise<string[]> {
  const expectedOutputs = z
    .array(expectedOutputWireSchema)
    .safeParse(innerData.expectedOutputs);
  const addOutput = AddOutputSchema.safeParse(innerData.addOutput);
  const completeOutput =
    typeof innerData.completeOutput === "string"
      ? innerData.completeOutput
      : undefined;
  const retireOutput =
    typeof innerData.retireOutput === "string"
      ? innerData.retireOutput
      : undefined;

  // The question lives the door vetted when it filed the patch: stamped
  // after the merge, as on the direct path (`stampAskLife`). Parsed, never
  // cast: a malformed one stamps nothing.
  const askLife = z
    .array(
      z.object({
        label: z.string().min(1),
        resolvesWhen: AskResolvesWhenSchema,
        resolvedBy: AskResolvedBySchema.optional(),
      })
    )
    .safeParse(innerData.askLife);
  const patch = {
    ...(expectedOutputs.success
      ? { expectedOutputs: expectedOutputs.data }
      : {}),
    ...(addOutput.success ? { addOutput: addOutput.data } : {}),
    ...(completeOutput !== undefined ? { completeOutput } : {}),
    ...(retireOutput !== undefined ? { retireOutput } : {}),
  };
  if (Object.keys(patch).length === 0) return [];

  const refusals: string[] = [];
  let report: CompleteOutputOutcome | undefined;
  let retired: RetireOutputOutcome | undefined;
  await updateExpectedOutputsLocked(
    sessionId,
    (current) => {
      const applied = applyOutputMutations(current, patch, opts);
      report = applied.completeOutput;
      retired = applied.retireOutput;
      return askLife.success
        ? stampAskLife(applied.outputs, askLife.data)
        : applied.outputs;
    },
    { proposalId }
  );
  await projectRoomAsksNow(sessionId);
  // A withdrawal that matched nothing, or a delivered slot, changed nothing.
  const retiredReport = retired as RetireOutputOutcome | undefined;
  if (retiredReport && retiredReport.result !== "retired") {
    refusals.push(
      retiredReport.message ?? `"${retiredReport.label}" was not withdrawn.`
    );
  }
  // The approved patch's `completeOutput` is still the agent's CLAIM — the
  // same evidence verdict the direct door runs decides (A3). Approving the
  // proposal approved the patch, not the deliverable's evidence.
  if (report?.result === "claimed") {
    try {
      const { satisfyClaimsByEvidence } =
        await import("../../../services/focus-sessions/satisfy-expected-output.js");
      const verdict = await satisfyClaimsByEvidence({
        sessionId,
        userId: ownerUserId,
      });
      report = withEvidenceVerdict(report, verdict.satisfied, verdict.held);
    } catch {
      // The claim stands, unverified — reported below like any open claim.
    }
  }
  // A recorded claim is not a refusal; a REFUSED or unmatched one is.
  if (report && (report.result === "refused" || report.result === "no_match")) {
    refusals.push(report.message ?? `"${report.label}" was not marked done.`);
  }
  return refusals;
}

/**
 * `addOutput`'s wire shape — the ONE derived declarable slice
 * (`addOutputWireSchema`, from `CLIENT_DECLARABLE_OUTPUT_FIELDS`). A hand
 * `pick` here once listed six fields and dropped `ref`: a governed addOutput
 * lost its pointer on approval. Everything server-owned stays refused.
 */
const AddOutputSchema = addOutputWireSchema;

/** The `targets` a proposal carried: entity ids, as the doors floored them. */
function readProposedTargets(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((id): id is string => typeof id === "string")
    : [];
}

/**
 * Write an approved proposal's TARGETS through THE writer the direct doors
 * use (`session-targets.ts`), after the same floors again: weeks may pass
 * between filing and approval. Returns the refusal to report, or null.
 */
async function applyProposedTargets(args: {
  sessionId: string;
  workspaceId: string | null;
  floorUserId: string | null;
  sessionStatus?: string;
  targets: string[];
}): Promise<string | null> {
  if (!args.floorUserId) {
    return `Targets ${args.targets.join(", ")} were not added: the proposal records no owner (subject_user_id).`;
  }
  const { checkSessionTargets, writeSessionTargets } =
    await import("../../../services/focus-sessions/session-targets.js");
  const refusal = await checkSessionTargets({
    userId: args.floorUserId,
    targets: args.targets,
    ...(args.sessionStatus !== undefined
      ? { sessionStatus: args.sessionStatus }
      : {}),
  });
  if (refusal) return `Targets were not added: ${refusal.message}`;
  await writeSessionTargets({
    sessionId: args.sessionId,
    workspaceId: args.workspaceId,
    entityIds: args.targets,
  });
  return null;
}
