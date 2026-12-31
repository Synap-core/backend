/**
 * plan-callers — the ONE place that builds the composite materializer's
 * connected-plan callers (`PlanCallers`): projects, sessions, session edges,
 * documents, and the compensation that undoes a plan which did not apply.
 *
 * Mirrors `rule-loop-callers.ts`: every caller routes to the EXISTING door for
 * its object, lazily imported (the routers import back into proposals), and
 * every caller THROWS on anything but a clean apply — inside a plan a skipped
 * step is a failed plan.
 *
 *   project  → `createProjectGoverned` / `projectsRouter.update` (as the approver, exactly
 *              like the `project/create` executor — the approval IS the human
 *              decision, so the agent gravity gate does not re-run here; it
 *              was surfaced to the reviewer at propose time instead)
 *   session  → `createFocusSession` (no agentUserId: the approval is the human
 *              decision), with the parent passed at create when it exists
 *   goal     → `startTrack` as the plan's owner (the approval is the human
 *              decision, so no agent rides it), then goal → goal
 *              `blocked_by` through THE governed dependency door
 *              (`addUnitBlockers`, approved by this proposal)
 *   edge     → `addSessionBlocker` (`blocked_by`) / `recordSessionSpawn`
 *              (`spawned_from`) — the same producers `POST /links` and the
 *              create doors use, floored on the plan's session OWNER
 *   document → `materializeApprovedDocument` (the `document/create` executor's
 *              writer), attached through the governed `entities.update`, and
 *              recorded on a session through `recordSessionArtifact`
 *   undo     → sessions through the ONE close door (`cancelSession` →
 *              `completeFocusSession`, so the close event, run close and
 *              unblock reactor fire as for any cancel), goals dropped through
 *              THE goal status door (`setTrackStatus`, verdict `mistake`),
 *              then
 *              `revertProposalCreations` (the one undo engine) for the rest,
 *              then the governed document delete door
 *
 * WHOSE ROWS. Sessions belong to — and every session edge floors on — the
 * proposal's SUBJECT user (`sessionOwnerUserId`), never an approving admin:
 * the session ids in a plan were authored for that principal, and flooring on
 * the approver would let a plan name the approver's own sessions (the E1
 * blocker rule, `applyApprovedBlockedBy`). Projects and documents are written
 * as the applying principal, exactly like their single-object executors.
 */

import { randomUUID } from "crypto";
import {
  and,
  eq,
  focusSessions,
  links,
  liveLinkWhere,
  workspaces,
  type db,
} from "@synap/database";
import type { LinkEndpointType } from "@synap/database/schema";
import type { Context } from "../context.js";
import {
  linkRemovalId,
  type MaterializeResult,
  type PlanCallers,
  type PlanCompensationReport,
} from "./materialize-composite.js";

/** Why a re-plan releases a blocker it no longer lists (L5). */
const PLAN_DROPPED_BLOCKER = "Dropped by a re-plan";

export interface PlanCallerContext {
  database: typeof db;
  /** The applying principal (approver, or the capturing human on auto-apply). */
  userId: string;
  /** Owner of the plan's sessions and the floor for every session edge. */
  sessionOwnerUserId: string;
  /** The proposal's workspace (null = pod-personal). */
  workspaceId: string | null;
  workspaceRole?: string;
  /** The SAME governed entity caller the apply uses (document → entity body). */
  entityCaller: { update: (input: any) => Promise<any> };
  /**
   * The proposal being applied — lineage for created rows and the undo.
   * `agentUserId`: the agent that wrote it (whose words a document step
   * stores), read by the create door's unfiled-question guard.
   */
  proposal: {
    id: string | null;
    sessionId: string | null;
    agentUserId: string | null;
    /** Set when the request is personal: kept on the files it makes. */
    requestId?: string;
  };
}

/** The `links` row id of an edge, by its unique key. */
async function linkIdFor(
  database: typeof db,
  edge: { fromId: string; toId: string; type: "blocked_by" | "spawned_from" }
): Promise<string | null> {
  const [row] = await database
    .select({ id: links.id })
    .from(links)
    .where(
      and(
        liveLinkWhere(),
        eq(links.fromType, "session"),
        eq(links.fromId, edge.fromId),
        eq(links.toType, "session"),
        eq(links.toId, edge.toId),
        eq(links.linkType, edge.type)
      )
    )
    .limit(1);
  return row?.id ?? null;
}

/** The `blocked_by` row id of a cross-kind dependency edge. */
async function dependencyLinkIdFor(
  database: typeof db,
  edge: {
    fromType: LinkEndpointType;
    fromId: string;
    toType: LinkEndpointType;
    toId: string;
  }
): Promise<string | null> {
  const [row] = await database
    .select({ id: links.id })
    .from(links)
    .where(
      and(
        liveLinkWhere(),
        eq(links.fromType, edge.fromType),
        eq(links.fromId, edge.fromId),
        eq(links.toType, edge.toType),
        eq(links.toId, edge.toId),
        eq(links.linkType, "blocked_by")
      )
    )
    .limit(1);
  return row?.id ?? null;
}

export function buildPlanCallers(ctx: PlanCallerContext): PlanCallers {
  const { database, userId, sessionOwnerUserId, workspaceId } = ctx;
  // `child>parent` of each `spawned_from` edge the session door wrote AT
  // create in this run. P2 then meets the edge already there; it is still this
  // run's row (the child did not exist before), so it is reported as created
  // and plan undo removes it.
  const spawnedAtCreate = new Set<string>();

  const routerCtx = (): Context =>
    ({
      db: database,
      authenticated: true as const,
      userId,
      workspaceId: workspaceId ?? undefined,
      workspaceRole: ctx.workspaceRole,
    }) as unknown as Context;

  return {
    projectCaller: {
      create: async ({ name, description, evidenceEntityIds }) => {
        const { createProjectGoverned } =
          await import("../services/projects/create-project.js");
        const out = await createProjectGoverned({
          userId,
          workspaceId,
          door: "trpc",
          name,
          ...(description ? { description } : {}),
          ...(evidenceEntityIds ? { evidenceEntityIds } : {}),
          // Who asked stays on the project; the approval already decided.
          askedByAgentUserId: ctx.proposal.agentUserId,
        });
        if (out.status === "created") {
          return { id: out.projectId, linked: false };
        }
        // The door reuses an ACTIVE project of the exact same name. Not this
        // run's row: it is reported `linked` and never compensated.
        if (out.status === "deduped") {
          return { id: out.projectId, linked: true };
        }
        throw new Error(`project "${name}" did not apply (${out.status})`);
      },
      setSubject: async ({ projectId, subjectEntityId }) => {
        const { projectsRouter } = await import("../routers/projects.js");
        const out = (await projectsRouter.createCaller(routerCtx()).update({
          id: projectId,
          subjectEntityId,
        })) as { status?: string; subjectBound?: boolean };
        if (out.status === "proposed" || out.subjectBound === false) {
          throw new Error(
            `the project's subject ${subjectEntityId} was not bound (${out.status ?? "subjectBound: false"})`
          );
        }
      },
    },

    sessionCaller: {
      create: async (input) => {
        const { createFocusSession } =
          await import("../services/focus-sessions/create-session.js");
        const out = await createFocusSession({
          userId: sessionOwnerUserId,
          workspaceId,
          projectId: input.projectId,
          subjectEntityId: input.subjectEntityId,
          // The parent AT create, as a direct start passes it: the door derives
          // the project, goal and space from it and writes `spawned_from`.
          ...(input.parentSessionId
            ? { parentSessionId: input.parentSessionId }
            : {}),
          // P4 / B5: born planned when it waits; its window and deadline.
          ...(input.startNow ? { startNow: true } : {}),
          ...(input.awaitsBlockers ? { awaitsBlockers: true } : {}),
          ...(input.plannedFor ? { plannedFor: input.plannedFor } : {}),
          ...(input.dueBy ? { dueBy: input.dueBy } : {}),
          // The goal AT create, as `start_session` + `trackId`: the door files
          // the session in it and derives its project.
          ...(input.trackId ? { trackId: input.trackId } : {}),
          title: input.title,
          goal: input.goal,
          ...(input.expectedOutputs.length > 0
            ? {
                expectedOutputs:
                  input.expectedOutputs as unknown as NonNullable<
                    Parameters<typeof createFocusSession>[0]["expectedOutputs"]
                  >,
              }
            : {}),
          // Criteria the plan proposed. The door validates them with the same
          // schema every other session door uses, so a malformed list is
          // refused here rather than reaching a person as a broken contract.
          ...(input.criteria.length > 0
            ? {
                criteria: input.criteria as unknown as NonNullable<
                  Parameters<typeof createFocusSession>[0]["criteria"]
                >,
              }
            : {}),
        });
        if (out.status === "created") {
          if (out.parentLink?.status === "linked") {
            spawnedAtCreate.add(
              `${out.session.id}>${out.parentLink.parentSessionId}`
            );
          }
          return { id: out.session.id, linked: false };
        }
        // The door reuses an OPEN session of the same goal and scope. Not this
        // run's row: it is reported `linked` and never compensated — the same
        // contract as the project step above.
        if (out.status === "deduped") {
          return { id: out.session.id, linked: true };
        }
        throw new Error(
          `session "${input.title ?? input.goal}" was routed to a proposal instead of being created`
        );
      },
      update: async ({ sessionId, patch }) => {
        // The step as it is now: what a failed plan puts back.
        const read = async () => {
          const [row] = await database
            .select({
              title: focusSessions.title,
              goal: focusSessions.goal,
              status: focusSessions.status,
            })
            .from(focusSessions)
            .where(
              and(
                eq(focusSessions.id, sessionId),
                eq(focusSessions.userId, sessionOwnerUserId)
              )
            )
            .limit(1);
          return row
            ? { title: row.title ?? null, goal: row.goal, status: row.status }
            : null;
        };
        const before = await read();
        if (!before) {
          throw new Error(
            `session ${sessionId} was not found among the plan owner's sessions`
          );
        }
        const { updateFocusSession } =
          await import("../services/focus-sessions/update-session.js");
        // THE session update door, as the plan's owner: its move rules judge
        // a status change, and the move is compare-and-set on what was read.
        const out = await updateFocusSession({
          sessionId,
          userId: sessionOwnerUserId,
          ...(patch.title !== undefined ? { title: patch.title } : {}),
          ...(patch.goal !== undefined ? { goal: patch.goal } : {}),
          ...(patch.status !== undefined
            ? {
                status: patch.status,
                expectedStatus: before.status as Parameters<
                  typeof updateFocusSession
                >[0]["expectedStatus"],
              }
            : {}),
        });
        if (out.status !== "updated") {
          throw new Error(
            `session ${sessionId} was not changed (${out.status}${"reason" in out && out.reason ? `: ${out.reason}` : ""})`
          );
        }
        const after = await read();
        return { before, after: after ?? before };
      },
    },

    trackCaller: {
      create: async (input) => {
        const { startTrack } =
          await import("../services/tracks/tracks-service.js");
        // Unreadable is refused, never started as a goal written by hand.
        const { readGoalOrigin } =
          await import("../services/tracks/goal-template.js");
        const goalOrigin = readGoalOrigin(input.goalOrigin);
        if (input.goalOrigin && !goalOrigin)
          throw new Error(
            `goal "${input.name}" names a template that cannot be read`
          );
        const out = await startTrack({
          projectId: input.projectId,
          name: input.name,
          ...(goalOrigin
            ? { goalOrigin, id: input.id, params: input.params }
            : {}),
          ...(input.direction ? { direction: input.direction } : {}),
          ...(input.kpi ? { kpi: input.kpi } : {}),
          ...(input.criteria ? { criteria: input.criteria } : {}),
          ...(input.workKind ? { workKind: input.workKind } : {}),
          ...(input.uncertainty ? { uncertainty: input.uncertainty } : {}),
          ...(input.dropConditions
            ? { dropConditions: input.dropConditions }
            : {}),
          ...(input.endState ? { endState: input.endState } : {}),
          ...(input.parentGoalId ? { parentGoalId: input.parentGoalId } : {}),
          // The plan's owner starts it, as a person: the approval (or a
          // person's own capture) is the human decision.
          actor: {
            userId: sessionOwnerUserId,
            agentUserId: null,
            sessionId: ctx.proposal.sessionId,
            source: "plan",
          },
        });
        if (out.status === "started")
          return { id: out.track.id, linked: false };
        // A LIVE goal of the same name on the project: not this run's row,
        // reported `linked` and never compensated (as a reused project).
        if (out.status === "exists") return { id: out.track.id, linked: true };
        throw new Error(
          `goal "${input.name}" was routed to a proposal instead of being started`
        );
      },
      addBlockers: async ({ trackId, blockerTrackIds }) => {
        const { addUnitBlockers } =
          await import("../services/links/unit-blockers.js");
        const reports = await addUnitBlockers({
          from: { type: "track", id: trackId },
          kind: "track",
          ids: blockerTrackIds,
          userId: sessionOwnerUserId,
          approvedProposalId: ctx.proposal.id,
          sessionId: ctx.proposal.sessionId,
          door: "capture plan",
        });
        const refused = reports.filter((r) => r.status !== "linked");
        if (refused.length > 0) {
          throw new Error(
            refused
              .map(
                (r) =>
                  `goal ${trackId} could not wait on goal ${r.blockerTrackId} (${r.status === "failed" ? `${r.reason}${r.message ? `: ${r.message}` : ""}` : r.status})`
              )
              .join("; ")
          );
        }
        const linkIds: string[] = [];
        for (const r of reports) {
          if (r.status !== "linked" || r.inserted === 0) continue;
          const id = await dependencyLinkIdFor(database, {
            fromType: "track",
            fromId: trackId,
            toType: "track",
            toId: r.blockerTrackId as string,
          });
          if (id) linkIds.push(id);
        }
        return { linkIds };
      },
    },

    linkCaller: {
      create: async ({ type, fromSessionId, toSessionId }) => {
        if (type === "blocked_by") {
          const { addSessionBlocker } =
            await import("../services/focus-sessions/session-blocked-by.js");
          const out = await addSessionBlocker({
            sessionId: fromSessionId,
            blockerSessionId: toSessionId,
            userId: sessionOwnerUserId,
          });
          if (!out.linked) {
            throw new Error(
              `blocked_by ${fromSessionId} → ${toSessionId} was refused (${out.reason}): both sessions must exist and belong to the plan's owner`
            );
          }
          return {
            linkId: await linkIdFor(database, {
              fromId: fromSessionId,
              toId: toSessionId,
              type,
            }),
            preExisting: out.inserted === 0,
          };
        }
        const { recordSessionSpawn } = await import("@synap/database");
        const existedBefore = await linkIdFor(database, {
          fromId: fromSessionId,
          toId: toSessionId,
          type,
        });
        const out = await recordSessionSpawn({
          childSessionId: fromSessionId,
          parentSessionId: toSessionId,
          userId: sessionOwnerUserId,
          workspaceId,
        });
        if (!out.linked) {
          throw new Error(
            `spawned_from ${fromSessionId} → ${toSessionId} was refused (${out.reason}): the parent must exist and belong to the plan's owner`
          );
        }
        return {
          linkId:
            existedBefore ??
            (await linkIdFor(database, {
              fromId: fromSessionId,
              toId: toSessionId,
              type,
            })),
          preExisting:
            existedBefore !== null &&
            !spawnedAtCreate.has(`${fromSessionId}>${toSessionId}`),
        };
      },
      createCrossKind: async ({ fromSessionId, toKind, toId, option }) => {
        const { addUnitBlockers } =
          await import("../services/links/unit-blockers.js");
        const [report] = await addUnitBlockers({
          from: { type: "session", id: fromSessionId },
          kind: toKind,
          // An arm rides the entity ref (`<decision id>:<option>`): the door
          // stamps `links.metadata.option` and refuses an unlisted option.
          ids: [option && toKind === "entity" ? `${toId}:${option}` : toId],
          userId: sessionOwnerUserId,
          approvedProposalId: ctx.proposal.id,
          sessionId: fromSessionId,
          door: "capture plan",
        });
        if (!report || report.status !== "linked") {
          throw new Error(
            `session ${fromSessionId} could not wait on ${toKind === "entity" ? "decision" : "goal"} ${toId} (${report?.status === "failed" ? `${report.reason}${report.message ? `: ${report.message}` : ""}` : (report?.status ?? "no answer")})`
          );
        }
        return {
          linkId: await dependencyLinkIdFor(database, {
            fromType: "session",
            fromId: fromSessionId,
            toType: toKind,
            toId,
          }),
          preExisting: report.inserted === 0,
        };
      },
      remove: async ({ fromSessionId, toKind, toId }) => {
        if (toKind === "session") {
          const { removeSessionBlocker } =
            await import("../services/focus-sessions/session-blocked-by.js");
          const out = await removeSessionBlocker({
            sessionId: fromSessionId,
            blockerSessionId: toId,
            userId: sessionOwnerUserId,
            reason: PLAN_DROPPED_BLOCKER,
          });
          if (out.removed) return { removed: true };
          if (out.reason === "no_edge") return { removed: false };
          throw new Error(
            `blocked_by ${fromSessionId} → ${toId} was not removed (${out.reason}): both sessions must belong to the plan's owner`
          );
        }
        const { removeUnitBlockers } =
          await import("../services/links/unit-blockers.js");
        const [report] = await removeUnitBlockers({
          from: { type: "session", id: fromSessionId },
          kind: toKind,
          ids: [toId],
          userId: sessionOwnerUserId,
          approvedProposalId: ctx.proposal.id,
          sessionId: fromSessionId,
          reason: PLAN_DROPPED_BLOCKER,
          door: "capture plan",
        });
        if (report?.status === "removed") return { removed: true };
        if (report?.status === "absent") return { removed: false };
        throw new Error(
          `session ${fromSessionId} still waits on ${toKind} ${toId} (${report?.status === "failed" ? `${report.reason}${report.message ? `: ${report.message}` : ""}` : (report?.status ?? "no answer")})`
        );
      },
    },

    documentCaller: {
      create: async ({
        title,
        content,
        entityId,
        sessionId,
        expectedLabel,
        home,
      }) => {
        // What the card said, while the person may still write there and no
        // more people read that space than the card said; else kept for the
        // person alone.
        const { canWrite, userPrincipal } = await import("../access/door.js");
        const { isPodReadableWorkspace } =
          await import("../routers/workspaces/helpers.js");
        const placed = !workspaceId && !entityId ? home?.workspaceId : null;
        const asShown = async (id: string) => {
          const [space] = await database
            .select({ settings: workspaces.settings })
            .from(workspaces)
            .where(eq(workspaces.id, id))
            .limit(1);
          return (
            !!space &&
            (home?.openToPod === true ||
              !isPodReadableWorkspace(space.settings))
          );
        };
        const storedIn =
          placed &&
          (await canWrite(userPrincipal(userId), { workspace: placed })) &&
          (await asShown(placed))
            ? placed
            : workspaceId;
        const { draftingAgentOf, materializeApprovedDocument } =
          await import("../services/proposals/materialize-approved-document.js");
        const { id } = await materializeApprovedDocument({
          documentId: randomUUID(),
          title,
          content,
          userId,
          workspaceId: storedIn,
          sessionId: sessionId ?? ctx.proposal.sessionId ?? null,
          sourceProposalId: ctx.proposal.id,
          // The plan's author: a plan filed before `submitCaptureGraph`
          // refused question definitions is refused here, not stored raw.
          draftedByAgentUserId: draftingAgentOf(
            ctx.proposal.agentUserId,
            sessionOwnerUserId
          ),
        });
        if (entityId) {
          const attached = (await ctx.entityCaller.update({
            id: entityId,
            documentId: id,
            reasoning: "Attach the plan's document as this entity's body",
          })) as { status?: string } | undefined;
          if (attached?.status === "proposed") {
            throw new Error(
              `attaching document "${title}" to entity ${entityId} was routed to a proposal instead of applying`
            );
          }
        }
        if (sessionId) {
          const { recordSessionArtifact } =
            await import("../services/focus-sessions/record-session-artifact.js");
          const artifactId = await recordSessionArtifact({
            sessionId,
            workspaceId: storedIn,
            userId,
            kind: "document",
            refId: id,
            title,
            requestId: ctx.proposal.requestId,
            // The slot claim, when the plan step named one; otherwise nothing
            // to claim — forwarded explicitly either way.
            expectedLabel: expectedLabel ?? undefined,
          });
          if (!artifactId) {
            throw new Error(
              `document "${title}" could not be recorded as an output of session ${sessionId}`
            );
          }
        }
        return { id };
      },
    },

    compensate: async (
      applied: MaterializeResult
    ): Promise<PlanCompensationReport> => {
      const { buildMaterializedRecord } =
        await import("../services/proposals/stamp-materialized.js");
      const { creationsPlanFromRecord } =
        await import("../routers/proposals/revert.js");
      const { revertProposalCreations, revertSkipView } =
        await import("../services/proposals/revert-creations.js");

      const record = buildMaterializedRecord(applied);
      const plan = creationsPlanFromRecord(record);
      const notCompensated: PlanCompensationReport["notCompensated"] = [];

      // RE-PLAN EDITS first, newest first: each existing step gets back the
      // fields it had, through the same door, and each dropped edge comes
      // back through the door that owns it. A step changed by someone since
      // is still put back (the plan failed seconds ago): reported if refused.
      const restoredSessionIds: string[] = [];
      for (const u of [...(applied.sessionUpdates ?? [])].reverse()) {
        try {
          const { updateFocusSession } =
            await import("../services/focus-sessions/update-session.js");
          const out = await updateFocusSession({
            sessionId: u.sessionId,
            userId: sessionOwnerUserId,
            title: u.before.title,
            goal: u.before.goal,
            ...(u.before.status !== u.after.status &&
            (u.before.status === "active" || u.before.status === "paused")
              ? { status: u.before.status }
              : {}),
          });
          // A status the update door cannot move back to (it moves to active
          // or paused only) is named, never silently left.
          if (
            u.before.status !== u.after.status &&
            u.before.status !== "active" &&
            u.before.status !== "paused"
          ) {
            notCompensated.push({
              kind: "session_update",
              id: u.sessionId,
              reason: `its status was ${u.before.status} and cannot be put back through the update door`,
            });
          }
          if (out.status === "updated") restoredSessionIds.push(u.sessionId);
          else
            notCompensated.push({
              kind: "session_update",
              id: u.sessionId,
              reason: `the step could not be put back (${out.status})`,
            });
        } catch (err) {
          notCompensated.push({
            kind: "session_update",
            id: u.sessionId,
            reason: err instanceof Error ? err.message : String(err),
          });
        }
      }
      const restoredLinks: string[] = [];
      for (const r of applied.linkRemovals ?? []) {
        if (!r.removed) continue;
        const key = linkRemovalId(r);
        try {
          if (r.toKind === "session") {
            const { addSessionBlocker } =
              await import("../services/focus-sessions/session-blocked-by.js");
            const out = await addSessionBlocker({
              sessionId: r.fromSessionId,
              blockerSessionId: r.toId,
              userId: sessionOwnerUserId,
            });
            if (!out.linked) throw new Error(out.reason);
          } else {
            const { addUnitBlockers } =
              await import("../services/links/unit-blockers.js");
            const [report] = await addUnitBlockers({
              from: { type: "session", id: r.fromSessionId },
              kind: r.toKind,
              ids: [r.toId],
              userId: sessionOwnerUserId,
              approvedProposalId: ctx.proposal.id,
              sessionId: r.fromSessionId,
              door: "capture plan undo",
            });
            if (report?.status !== "linked")
              throw new Error(report?.status ?? "no answer");
          }
          restoredLinks.push(key);
        } catch (err) {
          notCompensated.push({
            kind: "link_removal",
            id: key,
            reason: `the edge could not be put back: ${err instanceof Error ? err.message : String(err)}`,
          });
        }
      }

      // SESSIONS FIRST, through the ONE close door. A session's terminal status
      // is owned by `completeFocusSession` (the `session-terminal-one-door`
      // tripwire): cancelling there emits the close event the live mirrors
      // read and runs the same close side effects every other cancel runs —
      // a raw status stamp inside the undo transaction would leave a browser
      // showing an active session the database calls cancelled.
      const cancelledSessionIds: string[] = [];
      if ((record.sessionIds ?? []).length > 0) {
        const { cancelSession } =
          await import("../services/focus-sessions/cancel-session.js");
        for (const sessionId of record.sessionIds ?? []) {
          try {
            const out = await cancelSession({
              sessionId,
              userId: sessionOwnerUserId,
              reason:
                "The plan that created this session did not apply as a whole, so it was rolled back.",
            });
            if (out?.session.status === "cancelled") {
              cancelledSessionIds.push(sessionId);
            } else {
              notCompensated.push({
                kind: "session",
                id: sessionId,
                reason: out
                  ? `the session is already ${out.session.status}`
                  : "the session was not found for its owner",
              });
            }
          } catch (err) {
            notCompensated.push({
              kind: "session",
              id: sessionId,
              reason: err instanceof Error ? err.message : String(err),
            });
          }
        }
      }

      // GOALS the plan started: dropped through THE goal status door (the
      // row stays, as a cancelled session does; a dropped goal holds no name,
      // so a corrected plan can start it again). After the sessions, so none
      // is still filed in a live goal.
      const droppedTrackIds: string[] = [];
      if ((record.trackIds ?? []).length > 0) {
        const { setTrackStatus } =
          await import("../services/tracks/tracks-service.js");
        for (const trackId of record.trackIds ?? []) {
          try {
            await setTrackStatus({
              trackId,
              status: "archived",
              verdict: "mistake",
              actor: { userId: sessionOwnerUserId, agentUserId: null },
            });
            droppedTrackIds.push(trackId);
          } catch (err) {
            notCompensated.push({
              kind: "track",
              id: trackId,
              reason: err instanceof Error ? err.message : String(err),
            });
          }
        }
      }

      // `data.materialized` carries no `stampedAt`: edit detection is OFF, so
      // nothing is skipped as "edited since" — these rows were created
      // seconds ago by this same apply. Lineage still refuses a row naming a
      // DIFFERENT proposal.
      const creations = await revertProposalCreations({
        proposal: {
          id: ctx.proposal.id ?? "",
          workspaceId,
          sessionId: ctx.proposal.sessionId,
          data: { materialized: record },
        },
        plan,
        userId,
        database,
        // Only the sessions that really are cancelled stop counting as a use
        // of the project: one that could not be cancelled keeps it "in use",
        // and the project is reported, not archived under a live session.
        ownSessionIds: cancelledSessionIds,
      });

      // A domain's space, kinds and lifecycles have no undo here: kept, and
      // named, so the reviewer retires them from their pages.
      for (const w of applied.workspaces ?? []) {
        if (!w.linked)
          notCompensated.push({
            kind: "workspace",
            id: w.workspaceId,
            reason: "a space is kept: archive it from its page",
          });
      }
      for (const k of applied.kinds ?? []) {
        if (!k.linked)
          notCompensated.push({
            kind: "profile",
            id: k.profileId,
            reason: "a kind is kept: retire it from its page",
          });
      }
      for (const l of applied.lifecycles ?? []) {
        notCompensated.push({
          kind: "lifecycle",
          id: l.propertyDefId,
          reason:
            "a declared lifecycle is kept: change it with the lifecycle door",
        });
      }

      for (const s of creations.skipped) {
        if (s.reason === "already_reverted") continue;
        const view = revertSkipView(s);
        notCompensated.push({
          kind: view.kind,
          id: view.id,
          reason: view.detail,
        });
      }

      // Plan documents have no soft delete: the governed document door
      // deletes them (row + storage), exactly as a proposal revert does.
      const deletedDocumentIds: string[] = [];
      if (plan.documentIds.length > 0) {
        const { documentsRouter } = await import("../routers/documents.js");
        const documentCaller = documentsRouter.createCaller(routerCtx());
        for (const documentId of plan.documentIds) {
          try {
            await documentCaller.delete({ documentId });
            deletedDocumentIds.push(documentId);
          } catch (err) {
            notCompensated.push({
              kind: "document",
              id: documentId,
              reason: err instanceof Error ? err.message : String(err),
            });
          }
        }
      }

      const undone = creations.undone;
      return {
        undone: Object.fromEntries(
          Object.entries({
            entity: undone.entityIds ?? [],
            relation: undone.relationIds ?? [],
            facet: undone.facetIds ?? [],
            skill: undone.skillIds ?? [],
            automation: undone.automationIds ?? [],
            rule: undone.ruleIds ?? [],
            session: cancelledSessionIds,
            project: undone.projectIds ?? [],
            link: undone.linkIds ?? [],
            document: deletedDocumentIds,
            track: droppedTrackIds,
            session_update: restoredSessionIds,
            link_removal: restoredLinks,
          }).filter(([, ids]) => ids.length > 0)
        ),
        notCompensated,
      };
    },
  };
}
