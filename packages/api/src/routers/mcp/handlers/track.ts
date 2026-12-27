/**
 * MCP tool handlers — TRACKS (a method running inside a project, 0272).
 *
 * ROUTING. Straight to `services/tracks` — the SAME service the tRPC `tracks`
 * router and Hub REST `/api/hub/tracks` call — so visibility, the scope
 * refusal, the write floor, governance and the stage gate have one authority.
 * The service (not the tRPC router) because the proposal's provenance must
 * say `mcp`, and a client-settable `source` on the tRPC input would let any
 * caller claim any door. Refusals come back as `{ error }` text an agent can
 * act on, never a throw.
 */

import { z } from "zod";
import {
  advanceTrackStage,
  getTrack,
  listTracks,
  loadTrackViews,
  loadWrittenTrackView,
  setTrackParams,
  setTrackStatus,
  reopenTrack,
  setTrackDirection,
  addTrackStage,
  startStageSession,
  startTrack,
  type SetTrackStatusResult,
  type TrackActor,
  type TrackView,
} from "../../../services/tracks/tracks-service.js";
import { createLogger } from "@synap-core/core";
import { db } from "@synap/database";
import {
  matchStartables,
  readStartables,
  startableRow,
} from "../../../services/playbooks/startable.js";
import { STARTABLES_UNREAD } from "../../../services/playbooks/start-rule.js";
import {
  parseTrackGoalInput,
  pickTrackGoalInput,
} from "../../../services/tracks/goal-content.js";
import { goalHomeChoiceSchema } from "../../../services/tracks/goal-home-input.js";
import { goalStartedFrom } from "../../../services/tracks/goal-template.js";
import type { ProjectTrack } from "@synap/database/schema";
import { openGoalCriteriaLine } from "../../../services/tracks/goal-run-criteria.js";
import {
  pickGoalPlacementInput,
  readGoalPlacements,
} from "../../../services/tracks/goal-placement.js";
import { lifecycleConflictOf } from "../../../services/lifecycle/conflict.js";
import { convertEntityToGoal } from "../../../services/tracks/convert-to-goal.js";
import {
  missingStageDomainsNote,
  stageDomainFallbackNote,
} from "../../../services/tracks/stage-domain.js";
import {
  ok,
  requireScope,
  pageSlice,
  readReasoning,
  listMemberWorkspacesForAgent,
  LIST_PAGE_DEFAULT,
  LIST_PAGE_MAX,
  type McpToolContext,
  type CallToolResult,
  type McpHandlerMap,
} from "./shared.js";
import { proposedGoalLine } from "../../../services/tracks/goal-next-steps.js";
import { goalStepsField } from "../goal-steps.js";
import { moveHoldToolArgs } from "../../../services/lifecycle/hold-input.js";
import { hasBlockerEdits, parseBlockerEdits } from "./blocker-args.js";

const Uuid = z.string().uuid();

/**
 * A goal was written by hand while the pod has ready ones: name them, the
 * ones its words match first. A hint in the reply, never a refusal; a failed
 * read says so and never costs the goal.
 */
async function readyGoalTemplates(ctx: McpToolContext) {
  try {
    const goals = (await readStartables(ctx))?.goals ?? [];
    if (goals.length === 0) return undefined;
    const words = [ctx.args.name, ctx.args.endState, ctx.args.direction]
      .filter((w) => typeof w === "string")
      .join(" ");
    const fits = matchStartables(goals, words).slice(0, READY_FITS);
    return {
      note: "You wrote this goal by hand. If one of these is the same goal, use it: its checks are ready. Start it with playbookId, and take this one back.",
      ...(fits.length > 0
        ? { mayFit: fits.map((g) => startableRow(g)) }
        : { goals: goals.slice(0, READY_NAMED).map((g) => g.name) }),
    };
  } catch (err) {
    logger.warn({ err }, "start_track: goal templates NOT read");
    return STARTABLES_UNREAD;
  }
}
const logger = createLogger({ module: "mcp-track" });
const READY_FITS = 3;
const READY_NAMED = 24;

function actorOf(ctx: McpToolContext): TrackActor {
  return {
    userId: ctx.userId,
    agentUserId: ctx.agentUserId ?? null,
    isHubProtocol: true,
    sessionId: ctx.sessionId ?? null,
    source: "mcp",
    reasoning: str(ctx.args.reasoning),
  };
}

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() !== "" ? v.trim() : undefined;
}

/** A uuid arg, or `undefined` — a malformed id is refused, never sent to SQL. */
function uuid(v: unknown): string | undefined {
  const s = str(v);
  return s && Uuid.safeParse(s).success ? s : undefined;
}

/** The list row an agent scans to pick a goal (`detail: 'lean'`). */
function leanTrackRow(view: TrackView) {
  return {
    id: view.id,
    name: view.name,
    status: view.status,
    pausedBy: view.pausedBy,
    verdict: view.verdict,
    direction: view.direction,
    kpi: view.kpi,
    updatedAt: view.updatedAt,
  };
}

/**
 * "That worked, now five more": the goals of this page that were reached and
 * came from a template, each with what starts it again and the answers it had.
 */
function startAgain(rows: readonly ProjectTrack[]) {
  const reached = rows.flatMap((r) => {
    const playbookId = r.status === "completed" ? goalStartedFrom(r) : null;
    return playbookId ? [{ name: r.name, playbookId, params: r.params }] : [];
  });
  return reached.length > 0
    ? {
        note: "Reached. For more of the same, start a new goal: synap_start_track with this playbookId and new params.",
        goals: reached,
      }
    : undefined;
}

/**
 * Each row with where its goal sits (ticket 3fb0e2c3): `parentGoalId` and
 * `pillars` (the space ids it advances, primary first), each only when set,
 * so a page of root goals costs nothing more. ONE read for the page.
 */
async function withPlacement<T extends { id: string }>(
  rows: T[]
): Promise<Array<T & { parentGoalId?: string; pillars?: string[] }>> {
  const placed = await readGoalPlacements(rows.map((r) => r.id));
  return rows.map((r) => {
    const p = placed.get(r.id);
    return {
      ...r,
      ...(p?.parentGoalId ? { parentGoalId: p.parentGoalId } : {}),
      ...(p?.pillars.length ? { pillars: p.pillars } : {}),
    };
  });
}

async function run(fn: () => Promise<unknown>): Promise<CallToolResult> {
  try {
    return ok(await fn());
  } catch (err) {
    return ok({ error: err instanceof Error ? err.message : String(err) });
  }
}

/** What {@link startGoalInNewProject} carries (or reads as the call's own). */
const NEW_PROJECT_TAKES: ReadonlySet<string> = new Set([
  "newProject",
  "playbookId",
  "name",
  "params",
  "direction",
  "kpi",
  "endState",
  "criteria",
  "dropConditions",
  "workKind",
  "uncertainty",
  "reasoning",
  "sessionId",
  "workspaceId",
]);

/**
 * A goal whose project does not exist yet: both filed as ONE plan, so the
 * person says yes once and the goal does not wait for a second call after the
 * project is approved. The same door as `synap_capture` `projects` + `tracks`.
 */
async function startGoalInNewProject(ctx: McpToolContext) {
  const { args } = ctx;
  const name = str(args.newProject?.name);
  if (!name) return { error: "newProject needs a name." };
  // A space the caller is not a member of is refused before anything is
  // staged in it, as `synap_capture` does with the same verdict.
  if (ctx.requestedWorkspaceId && !ctx.workspaceAccessible)
    return {
      error: `Forbidden: no access to workspace ${ctx.requestedWorkspaceId}`,
      availableWorkspaces: await listMemberWorkspacesForAgent(ctx.userId),
    };
  const playbookId = uuid(args.playbookId);
  if (args.playbookId != null && !playbookId)
    return { error: "playbookId must be a uuid (a goal template)." };
  if (!playbookId && !str(args.name))
    return { error: "Name the goal, or pass the playbookId of a template." };
  if (args.home != null)
    return {
      error:
        "home is for a goal in a project that exists: leave it out with newProject.",
    };
  // Refused here, to its author, never at the person's approval.
  const goal = parseTrackGoalInput(
    Object.fromEntries(
      Object.entries(pickTrackGoalInput(args)).filter(([k]) =>
        NEW_PROJECT_TAKES.has(k)
      )
    )
  );
  // Everything else that was sent is NAMED in the reply, by subtraction: a
  // field added to the tool later cannot vanish here.
  const notTaken = Object.keys(args).filter(
    (k) =>
      (args as Record<string, unknown>)[k] != null && !NEW_PROJECT_TAKES.has(k)
  );
  // The person's words are kept before anything is filed, as every capture
  // door does; what could not be kept is said in the reply.
  const why = readReasoning(args);
  const { stageCaptureSources } =
    await import("../../../services/intake/record-structure-intake.js");
  const raw = await stageCaptureSources({
    database: db,
    userId: ctx.userId,
    workspaceId: ctx.requestedWorkspaceId ?? null,
    sessionId: ctx.sessionId ?? null,
    door: "start_track",
    source: why ? { text: why } : {},
  });
  const { submitCaptureGraph } =
    await import("../../../services/capture-agent/submit-capture-graph.js");
  const result = await submitCaptureGraph({
    ...(raw.sourceDocumentIds.length > 0
      ? { sourceDocumentIds: raw.sourceDocumentIds }
      : {}),
    userId: ctx.userId,
    ...(ctx.agentUserId ? { agentUserId: ctx.agentUserId } : {}),
    workspaceId: ctx.requestedWorkspaceId ?? null,
    source: "agent",
    ...(ctx.sessionId ? { sessionId: ctx.sessionId } : {}),
    entities: [],
    relations: [],
    plan: {
      projects: [
        {
          ref: "project",
          name,
          ...(str(args.newProject?.description)
            ? { description: str(args.newProject?.description) }
            : {}),
        },
      ],
      tracks: [
        {
          ref: "goal",
          projectRef: "project",
          name: str(args.name) ?? "",
          ...(playbookId ? { playbookId } : {}),
          ...(args.params ? { params: args.params } : {}),
          ...(str(args.direction) ? { direction: str(args.direction) } : {}),
          ...(args.kpi ? { kpi: args.kpi } : {}),
          ...goal,
        },
      ],
    } as unknown as NonNullable<
      Parameters<typeof submitCaptureGraph>[0]["plan"]
    >,
    // A plan's reviewer reads its summary: the reason, when one was given.
    summary: why ?? `Start the project "${name}" with its goal`,
  });
  const ready = playbookId ? undefined : await readyGoalTemplates(ctx);
  return {
    status: result.writeReceipt.state === "pending" ? "proposed" : "started",
    ...result,
    message:
      result.writeReceipt.state === "pending"
        ? "The project and its goal wait for one review. Hand over reviewUrl; do not retry."
        : "The project and its goal are started.",
    ...(result.writeReceipt.state === "pending"
      ? { afterYes: proposedGoalLine("in a new project") }
      : {
          next: "Read the goal's next step before you start anything: the project's id from synap_list_projects, then synap_list_tracks with it (`nextSteps`).",
        }),
    ...(raw.errors.length > 0 ? { sourceErrors: raw.errors } : {}),
    ...(notTaken.length > 0
      ? {
          notTaken: {
            fields: notTaken,
            note: "Not set: they need a goal that exists. Once it is approved, set them with synap_update_track.",
          },
        }
      : {}),
    ...(ready ? { readyTemplates: ready } : {}),
  };
}

export const trackHandlers = {
  synap_list_tracks: async (ctx) => {
    requireScope(ctx.apiKeyScopes, "mcp.read", ctx.toolName);
    const projectId = uuid(ctx.args.projectId);
    // ONE goal: the same read and the same view as a list row, found by its id
    // (ticket 635fbe22 — an agent holding a track id had to list a whole
    // project and filter). A malformed id is refused, never read as "absent".
    if (ctx.args.trackId != null) {
      const trackId = uuid(ctx.args.trackId);
      if (!trackId) {
        return ok({
          error:
            "trackId must be a goal (track) uuid — synap_list_tracks lists a project's goals.",
        });
      }
      return run(async () => {
        const row = await getTrack(trackId, actorOf(ctx));
        // The floor is the project's visibility, so "no such goal" and "a goal
        // you cannot see" read the same; a stated projectId must match.
        if (!row || (projectId && row.projectId !== projectId)) {
          return { error: "Track not found" };
        }
        const views = await loadTrackViews([row], ctx);
        return {
          items: await withPlacement(views),
          ...(await goalStepsField(ctx, views[0]!)),
        };
      });
    }
    if (!projectId) {
      return ok({
        error:
          "projectId (uuid) is required — find it with synap_list_projects. Or pass trackId to read one goal.",
      });
    }
    // `detail` (tickets c3d00d79, 9753144a): a full row carries criteria,
    // stages, participants and the loop, so one default page of a busy
    // project was ~80k chars, cut by the reply cap before the goal a caller
    // looked for. `lean` (default) is the row an agent scans to pick a goal,
    // as synap_list_sessions does; `full` (or `trackId`) reads it whole.
    const detail = ctx.args.detail ?? "lean";
    const name = str(ctx.args.name)?.toLowerCase();
    return run(async () => {
      const rows = await listTracks({
        projectId,
        actor: actorOf(ctx),
        includeArchived: ctx.args.includeArchived === true,
      });
      if (!rows) return { error: "Project not found" };
      // `name`: a routine finds its own goal by name, before the page is cut.
      const named = name
        ? rows.filter((r) => r.name.toLowerCase().includes(name))
        : rows;
      const { page, paging } = pageSlice(
        named,
        ctx.args,
        LIST_PAGE_DEFAULT,
        LIST_PAGE_MAX
      );
      const views = await loadTrackViews(page, ctx);
      // An agent that lists the one open goal of a project works in it next.
      const active = views.filter((v) => v.status === "active");
      const again = startAgain(page);
      return {
        items: await withPlacement(
          detail === "full" ? views : views.map(leanTrackRow)
        ),
        ...(active.length === 1 ? await goalStepsField(ctx, active[0]!) : {}),
        ...(again ? { startAgain: again } : {}),
        ...paging,
      };
    });
  },

  synap_start_track: async (ctx) => {
    requireScope(ctx.apiKeyScopes, "mcp.write", ctx.toolName);
    if (ctx.args.newProject) {
      return ctx.args.projectId
        ? ok({ error: "Pass projectId or newProject, not both." })
        : run(() => startGoalInNewProject(ctx));
    }
    const projectId = uuid(ctx.args.projectId);
    if (!projectId) {
      return ok({
        error:
          "projectId (uuid) is required — find it with synap_list_projects, or pass newProject when the person starts something new.",
      });
    }
    // OPTIONAL (W1): a track needs no method. A playbookId given but malformed
    // is refused, never silently dropped into a method-less start.
    const playbookId = uuid(ctx.args.playbookId);
    if (ctx.args.playbookId != null && !playbookId) {
      return ok({
        error:
          "playbookId must be a uuid (a project-scoped playbook) — or omit it to start a track with no method.",
      });
    }
    const home = goalHomeChoiceSchema.optional().safeParse(ctx.args.home);
    if (!home.success) {
      return ok({
        error:
          "home is { projectId } or { open: true, name? }, with withoutSpaces: true when the person accepts to start without a space.",
      });
    }
    return run(async () => {
      const result = await startTrack({
        projectId,
        ...(playbookId ? { playbookId } : {}),
        ...(str(ctx.args.name) ? { name: str(ctx.args.name) } : {}),
        ...(ctx.args.params ? { params: ctx.args.params } : {}),
        ...(str(ctx.args.direction)
          ? { direction: str(ctx.args.direction) }
          : {}),
        ...(ctx.args.kpi != null ? { kpi: ctx.args.kpi } : {}),
        ...(home.data ? { home: home.data } : {}),
        // What the goal holds (0345) — parsed (2–5 criteria, meanings) by
        // the service; a malformed one comes back as `{ error }` words.
        ...pickTrackGoalInput(ctx.args),
        // Where it sits (parentGoalId, pillars) — parsed by the service.
        ...pickGoalPlacementInput(ctx.args),
        actor: actorOf(ctx),
      });
      const domainsNote = missingStageDomainsNote(result.missingDomains);
      const ready =
        playbookId || result.status === "exists"
          ? undefined
          : await readyGoalTemplates(ctx);
      if (result.status === "proposed") {
        return {
          ...result,
          afterYes: proposedGoalLine({ trackId: result.pendingTrackId }),
          ...(domainsNote ? { domainsNote } : {}),
          ...(ready ? { readyTemplates: ready } : {}),
        };
      }
      const track = await loadWrittenTrackView(result.track, ctx);
      return {
        status: result.status,
        ...(ready ? { readyTemplates: ready } : {}),
        ...(result.home ? { home: result.home } : {}),
        ...(await goalStepsField(ctx, track)),
        track,
        missingDomains: result.missingDomains,
        ...(domainsNote ? { domainsNote } : {}),
      };
    });
  },

  synap_advance_track: async (ctx) => {
    requireScope(ctx.apiKeyScopes, "mcp.write", ctx.toolName);
    const trackId = uuid(ctx.args.trackId);
    const toStage = str(ctx.args.toStage);
    if (!trackId || !toStage) {
      return ok({
        error:
          "trackId (uuid) and toStage are required — synap_list_tracks lists each track's stage keys.",
      });
    }
    return run(async () => {
      const result = await advanceTrackStage({
        trackId,
        toStage,
        actor: actorOf(ctx),
      });
      if (result.status === "proposed") return result;
      return {
        ...result,
        track: await loadWrittenTrackView(result.track, ctx),
      };
    });
  },

  synap_set_track_status: async (ctx) => {
    requireScope(ctx.apiKeyScopes, "mcp.write", ctx.toolName);
    const trackId = uuid(ctx.args.trackId);
    // The id's uuid format is not in the schema: checked here.
    if (!trackId) {
      return ok({
        error:
          "trackId (uuid) is required — synap_list_tracks lists the project's tracks.",
      });
    }
    const { status, verdict, expectedStatus } = ctx.args;
    return run(async () => {
      // The verdict rule (closing needs one, impossible/replaced a reason)
      // and the expectedStatus rule are the service's, refused with words
      // before anything is filed.
      let result: SetTrackStatusResult;
      try {
        result = await setTrackStatus({
          trackId,
          status,
          verdict,
          verdictReason: str(ctx.args.verdictReason),
          ...(expectedStatus ? { expectedStatus } : {}),
          actor: actorOf(ctx),
          // A pause's hold and the move's time (W4), checked by the service.
          ...moveHoldToolArgs(ctx.args),
        });
      } catch (err) {
        // A stale status move is an answer the agent re-plans on, not a fault.
        const conflict = lifecycleConflictOf(err);
        if (conflict) return conflict;
        throw err;
      }
      // D1 step 1: a move without the agent's read still runs — say so, so
      // the agent sends it before it becomes a refusal.
      const warning =
        expectedStatus || !ctx.agentUserId
          ? {}
          : {
              warning:
                "Pass expectedStatus (the status you read the goal in): status moves without it will be refused.",
            };
      if (result.status === "proposed") return { ...result, ...warning };
      return {
        status: result.status,
        track: await loadWrittenTrackView(result.track, ctx),
        ...warning,
      };
    });
  },

  // R8 — the agent's door to "open a new version" of a closed goal: the SAME
  // service the Hub REST reopen route calls (`reopenTrack` → `startTrack`),
  // so an agent's reopen is governed exactly like an agent's start.
  synap_reopen_track: async (ctx) => {
    requireScope(ctx.apiKeyScopes, "mcp.write", ctx.toolName);
    const trackId = uuid(ctx.args.trackId);
    if (!trackId) {
      return ok({
        error:
          "trackId (uuid) is required — synap_list_tracks (includeArchived) lists the project's closed and dropped tracks.",
      });
    }
    return run(async () => {
      const result = await reopenTrack({
        trackId,
        ...(str(ctx.args.name) ? { name: str(ctx.args.name) } : {}),
        actor: actorOf(ctx),
      });
      const domainsNote = missingStageDomainsNote(result.missingDomains);
      if (result.status === "proposed") {
        return {
          ...result,
          afterYes: proposedGoalLine({ trackId: result.pendingTrackId }),
          ...(domainsNote ? { domainsNote } : {}),
        };
      }
      const track = await loadWrittenTrackView(result.track, ctx);
      return {
        status: result.status,
        ...(await goalStepsField(ctx, track)),
        track,
        missingDomains: result.missingDomains,
        ...(domainsNote ? { domainsNote } : {}),
      };
    });
  },

  // D2 — "Make it a goal": the SAME service the tRPC and Hub REST convert
  // doors call (`convertEntityToGoal` → `startTrack` with `fromEntity`), so an
  // agent's conversion is governed exactly like an agent's start.
  synap_convert_to_goal: async (ctx) => {
    requireScope(ctx.apiKeyScopes, "mcp.write", ctx.toolName);
    const entityId = uuid(ctx.args.entityId);
    if (!entityId) {
      return ok({
        error:
          "entityId (uuid) is required — the goal, objective or OKR entity to make a goal (synap_find lists them by kind).",
      });
    }
    const projectId = uuid(ctx.args.projectId);
    if (str(ctx.args.projectId) && !projectId) {
      return ok({ error: "projectId must be a project uuid." });
    }
    return run(async () => {
      const result = await convertEntityToGoal({
        entityId,
        ...(projectId ? { projectId } : {}),
        ...(str(ctx.args.name) ? { name: str(ctx.args.name) } : {}),
        actor: actorOf(ctx),
      });
      if (result.status === "proposed") {
        return {
          ...result,
          afterYes: proposedGoalLine({ trackId: result.pendingTrackId }),
        };
      }
      const track = await loadWrittenTrackView(result.track, ctx);
      return {
        status: result.status,
        track,
        entityId: result.entityId,
        notCarried: result.notCarried,
        ...(await goalStepsField(ctx, track)),
      };
    });
  },

  synap_set_track_params: async (ctx) => {
    requireScope(ctx.apiKeyScopes, "mcp.write", ctx.toolName);
    const trackId = uuid(ctx.args.trackId);
    // The id's uuid format is not in the schema: checked here.
    if (!trackId) {
      return ok({
        error:
          "trackId (uuid) is required — synap_list_tracks returns each track's declaredParams.",
      });
    }
    const params = ctx.args.params;
    return run(async () => {
      const result = await setTrackParams({
        trackId,
        params,
        actor: actorOf(ctx),
      });
      if (result.status === "proposed") return result;
      return {
        status: result.status,
        track: await loadWrittenTrackView(result.track, ctx),
      };
    });
  },

  synap_update_track: async (ctx) => {
    requireScope(ctx.apiKeyScopes, "mcp.write", ctx.toolName);
    const trackId = uuid(ctx.args.trackId);
    const hasDirection = "direction" in ctx.args;
    const hasKpi = "kpi" in ctx.args;
    const goal = pickTrackGoalInput(ctx.args);
    const placement = pickGoalPlacementInput(ctx.args);
    // The goals THIS goal waits on (`track --blocked_by--> track`).
    const blockers = parseBlockerEdits(ctx.args, ["track"]);
    if ("error" in blockers) return ok(blockers);
    const editsBlockers = hasBlockerEdits(blockers);
    const editsFields =
      hasDirection ||
      hasKpi ||
      Object.keys(goal).length > 0 ||
      Object.keys(placement).length > 0;
    if (!trackId || (!editsFields && !editsBlockers)) {
      return ok({
        error:
          "trackId (uuid) and something to change are required — direction, kpi, endState, criteria, dropConditions, workKind, uncertainty, loop, parentGoalId, pillars, addBlockedByTrackIds or removeBlockedByTrackIds. synap_list_tracks lists the project's tracks.",
      });
    }
    const direction = ctx.args.direction;
    if (hasDirection && direction !== null && typeof direction !== "string") {
      return ok({ error: "direction is one line of text, or null to clear." });
    }
    /** THE governed dependency door, per id (`unit-blockers.ts`). */
    const blockerReports = async () => {
      if (!editsBlockers) return {};
      const { applyUnitBlockerEdits } =
        await import("../../../services/links/unit-blockers.js");
      const r = await applyUnitBlockerEdits({
        from: { type: "track", id: trackId },
        add: { entity: [], track: blockers.track.add },
        remove: { entity: [], track: blockers.track.remove },
        userId: ctx.userId,
        agentUserId: ctx.agentUserId ?? null,
        sessionId: ctx.sessionId ?? null,
        door: "mcp:synap_update_track",
      });
      return {
        ...(r.links.length > 0 ? { blockerLinks: r.links } : {}),
        ...(r.removals.length > 0 ? { blockerRemovals: r.removals } : {}),
      };
    };
    if (!editsFields) {
      return run(async () => ({ trackId, ...(await blockerReports()) }));
    }
    return run(async () => {
      const result = await setTrackDirection({
        trackId,
        ...(hasDirection ? { direction: direction as string | null } : {}),
        ...(hasKpi ? { kpi: ctx.args.kpi } : {}),
        ...goal,
        ...placement,
        actor: actorOf(ctx),
      });
      // After the fields: a refused field edit writes no edge either.
      const edges = await blockerReports();
      if (result.status === "proposed") return { ...result, ...edges };
      return {
        status: result.status,
        track: await loadWrittenTrackView(result.track, ctx),
        ...edges,
      };
    });
  },

  synap_add_track_stage: async (ctx) => {
    requireScope(ctx.apiKeyScopes, "mcp.write", ctx.toolName);
    const trackId = uuid(ctx.args.trackId);
    const name = str(ctx.args.name);
    if (!trackId || !name) {
      return ok({
        error:
          "trackId (uuid) and name are required — synap_list_tracks lists each track and its stages.",
      });
    }
    return run(async () => {
      const result = await addTrackStage({
        trackId,
        stage: {
          name,
          ...(str(ctx.args.goal) ? { goal: str(ctx.args.goal) } : {}),
          ...(str(ctx.args.key) ? { key: str(ctx.args.key) } : {}),
        },
        actor: actorOf(ctx),
      });
      if (result.status === "proposed") return result;
      return {
        status: result.status,
        stageKey: result.stageKey,
        track: await loadWrittenTrackView(result.track, ctx),
      };
    });
  },

  synap_start_stage_session: async (ctx) => {
    requireScope(ctx.apiKeyScopes, "mcp.write", ctx.toolName);
    const trackId = uuid(ctx.args.trackId);
    if (!trackId) {
      return ok({
        error:
          "trackId (uuid) is required — synap_list_tracks lists each track and its stages.",
      });
    }
    return run(async () => {
      const result = await startStageSession({
        trackId,
        stageKey: str(ctx.args.stageKey) ?? null,
        title: str(ctx.args.title) ?? null,
        goal: str(ctx.args.goal) ?? null,
        actor: actorOf(ctx),
      });
      const domainNote = stageDomainFallbackNote(result.domainFallback);
      // This door names no goal criterion: the open ones are said, and how.
      const goal = await getTrack(trackId, actorOf(ctx)).catch(() => null);
      const open = await openGoalCriteriaLine(
        goal,
        "session" in result ? result.session?.criteria : undefined
      );
      return {
        ...result,
        ...(domainNote ? { domainNote } : {}),
        ...(open
          ? {
              goalCriteria: `This tool cannot name a goal criterion at the start. ${open}`,
            }
          : {}),
      };
    });
  },
} satisfies McpHandlerMap;
