/**
 * Tracks Router — a METHOD running inside a project (`project_tracks`, 0272).
 *
 * A thin door over `services/tracks`: every rule (visibility, the scope
 * refusal, the write floor, governance, the stage gate) lives in the service,
 * so this door, Hub REST `/api/hub/tracks` and the MCP track tools cannot
 * disagree. podProcedure: a project is a cross-cutting lens, reachable
 * pod-wide, exactly like `projects.get` — requiring an active workspace would
 * gate a read that does not use one.
 */

import { doorMeta } from "../access/door-rule.js";
import { rosterReadFor } from "../access/session-visibility.js";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { router, podProcedure } from "../trpc.js";
import {
  PROJECT_TRACK_STATUSES,
  PROJECT_TRACK_VERDICTS,
} from "@synap/database/schema";
import {
  advanceTrackStage,
  decodeTrackListCursor,
  getTrack,
  listTracks,
  listTracksPage,
  TRACK_LIST_PAGE_DEFAULT,
  TRACK_LIST_PAGE_MAX,
  loadTrackForWrite,
  loadTrackView,
  loadTrackViews,
  loadWrittenTrackView,
  setTrackParams,
  setTrackDirection,
  addTrackStage,
  trackKpiInputSchema,
  addTrackStageInputSchema,
  setTrackStatus,
  reopenTrack,
  startOperationFrom,
  acceptGoalCriterion,
  previewGoalHome,
  startStageSession,
  startTrack,
  type TrackActor,
} from "../services/tracks/tracks-service.js";
import {
  matchStartables,
  readStartables,
  startableGoalRow,
} from "../services/playbooks/startable.js";
import { loadVisibleProject } from "../services/projects/load-visible-project.js";
import { getDb } from "@synap/database";
import { readCriterionPlaybooks } from "../services/tracks/goal-criterion-playbooks.js";
import { listMemberWorkspaces } from "../utils/workspace-membership.js";
import { isSignedInPerson } from "../utils/signed-in-person.js";
import type { SessionHoldResult } from "../services/focus-sessions/object-hold.js";
import {
  compactPlaybookMatches,
  MATCH_PLAYBOOKS_MAX_LIMIT,
} from "./mcp/handlers/match-playbooks-compact.js";
import { readTrackHistory } from "../services/tracks/track-history.js";
import { previewGoalMove } from "../services/tracks/goal-move.js";
import {
  moveGoal,
  previewRequestedMove,
  previewUndoGoalMove,
  readGoalMoveState,
  rebuildWorkersOf,
  undoGoalMove,
} from "../services/tracks/goal-move-apply.js";
import { goalRunsOf } from "../services/playbooks/workers.js";
import type { GoalRunsRollup } from "@synap-core/types/workers/goal";
import {
  convertEntityToGoal,
  convertToGoalInputSchema,
} from "../services/tracks/convert-to-goal.js";
import { trackGoalInputSchema } from "../services/tracks/goal-content.js";
import { goalPlacementInputSchema } from "../services/tracks/goal-placement.js";
import { goalHomeChoiceSchema } from "../services/tracks/goal-home-input.js";
import { GOAL_ACCEPTANCE_DECISIONS } from "@synap-core/types/units";
import {
  changeTrackParticipants,
  trackParticipantChangeSchema,
} from "../services/tracks/track-participants.js";
import {
  moveHoldArgs,
  moveHoldInputShape,
} from "../services/lifecycle/hold-input.js";

function actorOf(
  ctx: { userId: string; agentUserId?: string | null; isHubProtocol?: boolean },
  reasoning?: string
): TrackActor {
  return {
    userId: ctx.userId,
    agentUserId: ctx.agentUserId ?? null,
    isHubProtocol: ctx.isHubProtocol,
    reasoning,
  };
}

/** Why — shown to the reviewer when the write lands as a proposal. */
const reasoning = z.string().max(2000).optional();
/** Answers to the method's declared params — validated by the service. */
const params = z.record(z.string(), z.unknown());

export const tracksRouter = router({
  /**
   * The project's tracks (non-archived unless asked), oldest first — or,
   * WITHOUT a `projectId`, every goal the caller can see, pod-wide, newest
   * first and paged (the Goals collection, W5). Same read, same visibility
   * (`listTracks`); each item carries the derived marks every track read
   * returns (`criteria[].mark`, `inReview`, `waitingOn`, `participants`).
   * `nextCursor` is null on the last page (and on an unpaged project read).
   * `include: ["runs"]` adds each goal's `runs` (`GoalRunsRollup`, rolled up
   * from the workers enabled on it: rhythm, health, last runs, approvals,
   * next run) for the whole page in a fixed number of reads — what the Goals
   * collection's attention groups read (`goalFilterQuery`).
   */
  list: podProcedure
    .meta(
      doorMeta({
        class: "read",
        target: { on: "row", table: "projects", field: "projectId" },
      })
    )
    .input(
      z.object({
        projectId: z.string().uuid().optional(),
        includeArchived: z.boolean().optional(),
        /** Page size; the pod-wide read is always paged (default 50). */
        limit: z.number().int().min(1).max(TRACK_LIST_PAGE_MAX).optional(),
        /** `nextCursor` from the previous page. */
        cursor: z.string().min(1).max(500).optional(),
        /** Extra parts per goal: `runs` = its workers' runs, rolled up. */
        include: z
          .array(z.enum(["runs"]))
          .max(1)
          .optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      const withRuns = async <T extends { id: string }>(
        items: T[]
      ): Promise<Array<T & { runs?: GoalRunsRollup | null }>> => {
        if (!input.include?.includes("runs")) return items;
        const runs = await goalRunsOf({
          userId: ctx.userId,
          trackIds: items.map((t) => t.id),
        });
        return items.map((t) => ({ ...t, runs: runs.get(t.id) ?? null }));
      };
      const cursor = decodeTrackListCursor(input.cursor);
      if (input.cursor && !cursor) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "cursor is not a cursor this read returned",
        });
      }
      const paged =
        !input.projectId || input.limit !== undefined || cursor !== null;
      if (!paged) {
        const rows = await listTracks({
          projectId: input.projectId,
          actor: actorOf(ctx),
          includeArchived: input.includeArchived,
        });
        if (!rows) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Project not found",
          });
        }
        return {
          items: await withRuns(await loadTrackViews(rows, ctx)),
          nextCursor: null,
        };
      }
      const page = await listTracksPage({
        projectId: input.projectId,
        actor: actorOf(ctx),
        includeArchived: input.includeArchived,
        limit: input.limit ?? TRACK_LIST_PAGE_DEFAULT,
        cursor,
      });
      if (!page) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Project not found",
        });
      }
      return {
        items: await withRuns(await loadTrackViews(page.rows, ctx)),
        nextCursor: page.nextCursor,
      };
    }),

  get: podProcedure
    .meta(
      doorMeta({
        class: "read",
        target: { on: "row", table: "project_tracks", field: "id" },
      })
    )
    .input(z.object({ id: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const track = await getTrack(input.id, actorOf(ctx));
      if (!track) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Goal not found" });
      }
      const { readGoalConversation } =
        await import("../services/focus-sessions/object-hold.js");
      // Optional for a client: an older pod does not say.
      const conversation: Partial<
        Awaited<ReturnType<typeof readGoalConversation>>
      > = await readGoalConversation(track.id, {
        userId: ctx.userId,
        roster: rosterReadFor(ctx),
      });
      return { ...(await loadTrackView(track, ctx)), ...conversation };
    }),

  /**
   * The goal of ONE of the caller's own sessions: where it is filed, with the
   * receipt to undo when the pod filed it, or the goals that name its playbook
   * to choose from (`run-goal-filing.ts`).
   */
  ofSession: podProcedure
    .meta(
      doorMeta({
        class: "read",
        target: { on: "own" },
      })
    )
    .input(z.object({ sessionId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const { readSessionGoalFiling } =
        await import("../services/playbooks/run-goal-filing.js");
      return readSessionGoalFiling({
        sessionId: input.sessionId,
        userId: ctx.userId,
      });
    }),

  /**
   * Which playbooks can move ONE criterion of a goal, and how each would start
   * from it (`goal-criterion-playbooks.ts`): what the goal or its template
   * declares, then what the ONE matcher finds for the criterion's words.
   * Suggestions only: the start is `playbooks.run` with `goalCriterionKeys`.
   */
  criterionPlaybooks: podProcedure
    .meta(
      doorMeta({
        class: "read",
        target: { on: "row", table: "project_tracks", field: "id" },
      })
    )
    .input(
      z.object({
        id: z.string().uuid(),
        criterionKey: z.string().min(1).max(80),
      })
    )
    .query(async ({ ctx, input }) => {
      const read = await readCriterionPlaybooks({
        trackId: input.id,
        criterionKey: input.criterionKey,
        actor: actorOf(ctx),
        match: async ({ intentText, workspaceId, projectId, subject }) => {
          // The lens the matcher asks for, as `playbooks.match` picks it.
          const space =
            workspaceId ?? (await listMemberWorkspaces(ctx.userId))[0]?.id;
          if (!space) return [];
          const { matchPlaybooks } = await import("./playbooks.js");
          return compactPlaybookMatches(
            await matchPlaybooks(
              { ...ctx, workspaceId: space },
              {
                intentText: intentText.slice(0, 2000),
                workspaceId: space,
                projectId,
                ...(subject
                  ? {
                      entityId: subject.entityId,
                      ...(subject.profileSlug
                        ? { profileSlug: subject.profileSlug }
                        : {}),
                    }
                  : {}),
              }
            ),
            MATCH_PLAYBOOKS_MAX_LIMIT
          );
        },
      });
      if (!read) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Goal not found" });
      }
      return read;
    }),

  /**
   * Everything that happened to ONE track, newest first, actors named by the
   * pod (`TrackHistoryWire`, @synap-core/types/units). Group it with
   * `trackHistoryGroups` — never on the surface's own rule.
   */
  history: podProcedure
    .meta(
      doorMeta({
        class: "read",
        target: { on: "row", table: "project_tracks", field: "id" },
      })
    )
    .input(z.object({ id: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const history = await readTrackHistory(input.id, actorOf(ctx));
      if (!history) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Goal not found" });
      }
      return history;
    }),

  /**
   * The sub-project a goal template would open, the homes that may already be
   * there and the spaces it cannot use: shown before the start. Reads only.
   */
  homePreview: podProcedure
    .input(
      z.object({
        projectId: z.string().uuid(),
        playbookId: z.string().uuid(),
        params: params.optional(),
      })
    )
    .query(({ ctx, input }) =>
      previewGoalHome({ ...input, actor: actorOf(ctx) })
    ),

  /**
   * The goal templates a person may start in this project: the SAME read the
   * agent doors name (`readStartables`), those whose words fit the project's
   * name first. A key that does not read playbooks is refused, never told
   * "none". Reads only.
   */
  readyTemplates: podProcedure
    .meta(
      doorMeta({
        class: "read",
        target: { on: "row", table: "projects", field: "projectId" },
      })
    )
    .input(z.object({ projectId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const found = await readStartables(actorOf(ctx));
      if (!found) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "This key does not read playbooks.",
        });
      }
      const project = await loadVisibleProject(
        await getDb(),
        input.projectId,
        ctx.userId
      );
      if (!project) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Project not found",
        });
      }
      const fits = matchStartables(found.goals, project.name);
      const seen = new Set(fits.map((g) => g.id));
      const ordered = [...fits, ...found.goals.filter((g) => !seen.has(g.id))];
      return { templates: ordered.map(startableGoalRow) };
    }),

  /**
   * What moving a goal to another project would change: the counts, what is
   * cut, what stands in the way. Reads only.
   */
  movePreview: podProcedure
    .input(z.object({ id: z.string().uuid(), toProjectId: z.string().uuid() }))
    .query(({ ctx, input }) =>
      previewGoalMove({
        trackId: input.id,
        toProjectId: input.toProjectId,
        actor: actorOf(ctx),
        keyWorkspaceId: ctx.keyWorkspaceId,
      })
    ),

  /**
   * Move a goal to another project, exactly as `movePreview` said:
   * `fingerprint` is the preview's, and a move that would touch anything else
   * is refused. An agent's is a request.
   */
  move: podProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        toProjectId: z.string().uuid(),
        fingerprint: z.string().min(1),
        reasoning,
      })
    )
    .mutation(({ ctx, input }) =>
      moveGoal({
        trackId: input.id,
        toProjectId: input.toProjectId,
        fingerprint: input.fingerprint,
        actor: actorOf(ctx, input.reasoning),
        keyWorkspaceId: ctx.keyWorkspaceId,
      })
    ),

  /** Whether the reader may undo the last move, and what it left paused. */
  moveState: podProcedure
    .meta(
      doorMeta({
        class: "read",
        target: { on: "row", table: "project_tracks", field: "id" },
      })
    )
    .input(z.object({ id: z.string().uuid() }))
    .query(({ ctx, input }) =>
      readGoalMoveState({ trackId: input.id, actor: actorOf(ctx) })
    ),

  /** What a yes to an agent's request to move a goal would do, as things are. */
  requestedMove: podProcedure
    .input(z.object({ proposalId: z.string().uuid() }))
    .query(({ ctx, input }) =>
      previewRequestedMove({
        proposalId: input.proposalId,
        actor: actorOf(ctx),
        keyWorkspaceId: ctx.keyWorkspaceId,
      })
    ),

  /** What undoing the goal's last move would take back. Reads only. */
  undoMovePreview: podProcedure
    .input(z.object({ id: z.string().uuid() }))
    .query(({ ctx, input }) =>
      previewUndoGoalMove({
        trackId: input.id,
        actor: actorOf(ctx),
        keyWorkspaceId: ctx.keyWorkspaceId,
      })
    ),

  /** Take the goal's last move back, as `undoMovePreview` said. */
  undoMove: podProcedure
    .meta(
      doorMeta({
        class: "person-only",
        act: "record.change",
        target: { on: "row", table: "project_tracks", field: "id" },
      })
    )
    .input(z.object({ id: z.string().uuid(), fingerprint: z.string().min(1) }))
    .mutation(({ ctx, input }) =>
      undoGoalMove({
        trackId: input.id,
        fingerprint: input.fingerprint,
        actor: actorOf(ctx),
        keyWorkspaceId: ctx.keyWorkspaceId,
      })
    ),

  /** Try again the workers a move left paused; returns those that stay so. */
  rebuildWorkers: podProcedure
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const { track } = await loadTrackForWrite(input.id, actorOf(ctx));
      return {
        pausedWorkers: await rebuildWorkersOf(track, ctx.userId),
      };
    }),

  /**
   * Start a track on a project — a goal; the method (a project-scoped
   * playbook) is optional (W1). Idempotent per live name.
   */
  start: podProcedure
    .meta(
      doorMeta({
        class: "governed",
        act: "record.change",
        target: { on: "row", table: "projects", field: "projectId" },
      })
    )
    .input(
      z
        .object({
          projectId: z.string().uuid(),
          playbookId: z.string().uuid().optional(),
          name: z.string().trim().min(1).max(200).optional(),
          params: params.optional(),
          /** Where the track is heading, one line (0302). */
          direction: z.string().max(280).optional(),
          /** The number it steers by (0302) — a whole KPI: label + target. */
          kpi: trackKpiInputSchema.optional(),
          /** The choice of home, for a template that opens a sub-project. */
          home: goalHomeChoiceSchema.optional(),
          reasoning,
        })
        // What the goal holds (0345): end state, criteria (none or 2–5),
        // drop conditions, kind of work, uncertainty. Refined by the service.
        .extend(trackGoalInputSchema.shape)
        // Where it sits: the goal it serves, the pillars it advances.
        .extend(goalPlacementInputSchema.shape)
    )
    .mutation(async ({ ctx, input }) => {
      const { reasoning: why, ...rest } = input;
      const result = await startTrack({ ...rest, actor: actorOf(ctx, why) });
      if (result.status === "proposed") return result;
      return {
        status: result.status,
        ...(result.home ? { home: result.home } : {}),
        track: await loadWrittenTrackView(result.track, ctx),
      };
    }),

  /**
   * "Make it a goal" (D2): a goal / objective / okr entity becomes a goal —
   * once, through the start door (`convertEntityToGoal` → `startTrack`). Its
   * fields are mapped (key results → measured criteria), its owner owns the
   * goal, the entity is linked `promoted_to` the goal and kept as it is; an
   * entity that had ended arrives closed (met) or dropped. `projectId` is
   * required when the entity is filed in no or several projects.
   */
  convertFromEntity: podProcedure
    .input(convertToGoalInputSchema)
    .mutation(async ({ ctx, input }) => {
      const { reasoning: why, ...rest } = input;
      const result = await convertEntityToGoal({
        ...rest,
        actor: actorOf(ctx, why),
      });
      if (result.status === "proposed") return result;
      return {
        status: result.status,
        track: await loadWrittenTrackView(result.track, ctx),
        entityId: result.entityId,
        notCarried: result.notCarried,
      };
    }),

  /** Move to ANY declared stage of the pinned method (re-enterable). */
  advance: podProcedure
    .meta(
      doorMeta({
        class: "governed",
        act: "record.change",
        target: { on: "row", table: "project_tracks", field: "id" },
      })
    )
    .input(
      z.object({
        id: z.string().uuid(),
        toStage: z.string().min(1).max(120),
        reasoning,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const result = await advanceTrackStage({
        trackId: input.id,
        toStage: input.toStage,
        actor: actorOf(ctx, input.reasoning),
      });
      if (result.status === "proposed") return result;
      return {
        ...result,
        track: await loadWrittenTrackView(result.track, ctx),
      };
    }),

  /**
   * Move the track through its system lifecycle (open · active · paused ·
   * done · lost). Closing (`completed`) or dropping (`archived`) carries a
   * `verdict` — refused without one; `impossible` / `replaced` also a
   * `verdictReason`. Both are final; an agent's close is always a proposal.
   */
  setStatus: podProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        status: z.enum(PROJECT_TRACK_STATUSES),
        verdict: z.enum(PROJECT_TRACK_VERDICTS).optional(),
        verdictReason: z.string().trim().max(2000).optional(),
        /** The status the caller read — an agent sends it (D1 step 1 warns without it); CONFLICT when stale. */
        expectedStatus: z.enum(PROJECT_TRACK_STATUSES).optional(),
        reasoning,
        /** With a pause: what it waits on, and when the move happened (W4). */
        ...moveHoldInputShape,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const result = await setTrackStatus({
        trackId: input.id,
        status: input.status,
        verdict: input.verdict,
        verdictReason: input.verdictReason,
        expectedStatus: input.expectedStatus,
        actor: actorOf(ctx, input.reasoning),
        ...moveHoldArgs(input),
      });
      if (result.status === "proposed") return result;
      return {
        status: result.status,
        track: await loadWrittenTrackView(result.track, ctx),
      };
    }),

  /**
   * Put a session in charge of the goal's conversation (`lead: true`), or
   * release it (`lead: false`): a PERSON's door, as `sendLine.send` is (an
   * agent's key and a connected app's sign-in are refused the same way; an
   * agent takes charge through `synap_update_session`). The one write is
   * `setSessionHold`, whose result comes back as it is: held, released,
   * proposed or refused (a live lead is never replaced). Releasing names the
   * session the page read as the lead: if it no longer is, nothing is
   * released, so a stale page cannot free what the session holds elsewhere.
   */
  setLead: podProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        sessionId: z.string().uuid(),
        lead: z.boolean(),
      })
    )
    .mutation(async ({ ctx, input }): Promise<SessionHoldResult> => {
      // Loaded here: the send-line door pulls the channels router with it.
      const { assertPerson } =
        await import("../services/send-line/send-line.js");
      assertPerson(ctx);
      const { setSessionHold, readGoalConversation } =
        await import("../services/focus-sessions/object-hold.js");
      if (!input.lead) {
        const { lead } = await readGoalConversation(input.id, {
          userId: ctx.userId,
          roster: rosterReadFor(ctx),
        });
        if (lead?.sessionId !== input.sessionId) {
          return {
            status: "refused",
            error:
              "That session is not in charge of this goal. Nothing was changed.",
          };
        }
      }
      return setSessionHold({
        sessionId: input.sessionId,
        userId: ctx.userId,
        agentUserId: null,
        holds: input.lead ? { type: "track", id: input.id } : null,
      });
    }),

  /**
   * Reopen a closed or dropped goal as a NEW version (R8), linked
   * `new --replaces--> old`; the closed one stays closed. Governed like a
   * start (`track/create`).
   */
  reopen: podProcedure
    .meta(
      doorMeta({
        class: "governed",
        act: "record.change",
        target: { on: "row", table: "project_tracks", field: "id" },
      })
    )
    .input(
      z.object({
        id: z.string().uuid(),
        name: z.string().trim().min(1).max(200).optional(),
        reasoning,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const result = await reopenTrack({
        trackId: input.id,
        name: input.name,
        actor: actorOf(ctx, input.reasoning),
      });
      if (result.status === "proposed") return result;
      return {
        status: result.status,
        track: await loadWrittenTrackView(result.track, ctx),
      };
    }),

  /**
   * "Keep watching it" (R6): from a goal closed as MET, a new goal of kind
   * operation that keeps its result alive, linked `spawned_from` it. Governed
   * like a start (`track/create`); a live one already spawned comes back
   * `exists`.
   */
  startOperationFrom: podProcedure
    .meta(
      doorMeta({
        class: "governed",
        act: "record.change",
        target: { on: "row", table: "project_tracks", field: "id" },
      })
    )
    .input(
      z.object({
        id: z.string().uuid(),
        name: z.string().trim().min(1).max(200).optional(),
        reasoning,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const result = await startOperationFrom({
        trackId: input.id,
        name: input.name,
        actor: actorOf(ctx, input.reasoning),
      });
      if (result.status === "proposed") return result;
      return {
        status: result.status,
        track: await loadWrittenTrackView(result.track, ctx),
      };
    }),

  /**
   * Answer (some of) the method's params — merged onto the current answers;
   * `null` clears one. Governed `track/update`.
   */
  setParams: podProcedure
    .meta(
      doorMeta({
        class: "governed",
        act: "record.change",
        target: { on: "row", table: "project_tracks", field: "id" },
      })
    )
    .input(z.object({ id: z.string().uuid(), params, reasoning }))
    .mutation(async ({ ctx, input }) => {
      const result = await setTrackParams({
        trackId: input.id,
        params: input.params,
        actor: actorOf(ctx, input.reasoning),
      });
      if (result.status === "proposed") return result;
      return {
        status: result.status,
        track: await loadWrittenTrackView(result.track, ctx),
      };
    }),

  /**
   * Say where the track is heading and/or the number it steers by (0302).
   * `kpi` is a PATCH merged onto the stored KPI (`null` clears it); stating
   * `current` stamps when and by whom. Governed `track/update`. Reaching the
   * target nudges the person; a number reached never closes the goal (a
   * person closes it with a verdict).
   */
  setDirection: podProcedure
    .meta(
      doorMeta({
        class: "governed",
        act: "record.change",
        target: { on: "row", table: "project_tracks", field: "id" },
      })
    )
    .input(
      z
        .object({
          id: z.string().uuid(),
          direction: z.string().max(280).nullable().optional(),
          kpi: trackKpiInputSchema.nullable().optional(),
          reasoning,
        })
        // What the goal holds (0345) — each field whole, `null` clears;
        // `confirmKind` = the person confirms the AI's kind of work.
        .extend(trackGoalInputSchema.shape)
        // Where it sits: a parent goal, pillars (added; never removed here).
        .extend(goalPlacementInputSchema.shape)
    )
    .mutation(async ({ ctx, input }) => {
      const { id, reasoning: why, direction, kpi, ...goal } = input;
      const result = await setTrackDirection({
        trackId: id,
        ...(direction !== undefined ? { direction } : {}),
        ...(kpi !== undefined ? { kpi } : {}),
        ...goal,
        actor: actorOf(ctx, why),
      });
      if (result.status === "proposed") return result;
      return {
        status: result.status,
        track: await loadWrittenTrackView(result.track, ctx),
      };
    }),

  /**
   * The goal's JUDGE accepts a claimed criterion, sends it back
   * (`changes_asked`, with a note saying what to change) or rejects it (R2).
   * A person's act: an agent key is refused, and so is anyone but the judge.
   */
  acceptCriterion: podProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        criterionKey: z.string().min(1).max(80),
        decision: z.enum(GOAL_ACCEPTANCE_DECISIONS),
        note: z.string().trim().max(2000).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const result = await acceptGoalCriterion({
        trackId: input.id,
        criterionKey: input.criterionKey,
        decision: input.decision,
        note: input.note,
        // Their own check, with no run behind it, is answered in person.
        actor: { ...actorOf(ctx), signedIn: isSignedInPerson(ctx) },
      });
      return {
        status: result.status,
        track: await loadWrittenTrackView(result.track, ctx),
      };
    }),

  /**
   * Append an EMERGENT stage (0302) — work the method did not foresee.
   * Adding never enters it (advance does). Governed `track/update`.
   */
  addStage: podProcedure
    .meta(
      doorMeta({
        class: "governed",
        act: "record.change",
        target: { on: "row", table: "project_tracks", field: "id" },
      })
    )
    .input(
      z.object({
        id: z.string().uuid(),
        stage: addTrackStageInputSchema,
        reasoning,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const result = await addTrackStage({
        trackId: input.id,
        stage: input.stage,
        actor: actorOf(ctx, input.reasoning),
      });
      if (result.status === "proposed") return result;
      return {
        status: result.status,
        stageKey: result.stageKey,
        track: await loadWrittenTrackView(result.track, ctx),
      };
    }),

  /**
   * WHO IS ON A GOAL (W3): add a judge, a delegate (with a commitment) or an
   * integrator, remove someone (owner or judge only); a delegate answers their
   * own commitment (accept · counter · decline · report impossible); the owner
   * or judge acknowledges a report. Returns the goal's participants, or
   * `proposed` when governance holds it for review.
   */
  changeParticipants: podProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        change: trackParticipantChangeSchema,
        reasoning,
      })
    )
    .mutation(async ({ ctx, input }) =>
      changeTrackParticipants({
        trackId: input.id,
        change: input.change,
        actor: actorOf(ctx, input.reasoning),
      })
    ),

  /**
   * Start the session a stage OFFERS (M2) — the ONE door. Idempotent on an
   * open session already filed at that stage; an agent PROPOSES.
   */
  startStageSession: podProcedure
    .meta(
      doorMeta({
        class: "governed",
        act: "session.start",
        target: { on: "row", table: "project_tracks", field: "trackId" },
      })
    )
    .input(
      z.object({
        trackId: z.string().uuid(),
        stageKey: z.string().min(1).max(120).optional(),
        title: z.string().max(200).optional(),
        goal: z.string().max(5000).optional(),
      })
    )
    .mutation(async ({ ctx, input }) =>
      startStageSession({ ...input, actor: actorOf(ctx) })
    ),
});
