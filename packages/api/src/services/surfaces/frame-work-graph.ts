/**
 * The WORK GRAPH as a frame reads it (`work.graph`, frame contract
 * 21): the goals, the sessions and the links between them, for a
 * map of a project's goals or of one goal's sessions.
 *
 * ONE read behind it: `buildWorkGraph`, the graph `focusSessions.graph`, Hub
 * `GET /focus-sessions/graph` and `synap_get_work_graph` answer, asked as the
 * Hub door asks it (the viewer's floor, the calling key's binding and grant,
 * `workGraphReach`), then folded to what a map draws (`workGraphFrameAnswer`).
 * Nothing is derived here.
 *
 * The lens is the door's, never the frame's:
 *   - in a space: the sessions of that space;
 *   - on a project (the host's project lens): the project's sessions, read
 *     once, AND every goal of the project (at most
 *     `WORK_GRAPH_FRAME_MAX_GOALS`, oldest first), so a goal is drawn before
 *     its first session; the rest are counted in `window.goalsOmitted`;
 *   - `trackId` (a param: it only narrows, the pod floors it): that goal's
 *     sessions, settled ones of any age, and the goal itself.
 *
 * A failed read throws (the frame gets an error, never an empty graph); a
 * part the graph could not read is said in `sections`.
 */

import {
  and,
  asc,
  db,
  drizzleSql,
  eq,
  getRequestGrant,
  ne,
  projects,
  projectTracks,
} from "@synap/database";
import {
  WORK_GRAPH_FRAME_MAX_GOALS,
  WORK_GRAPH_FRAME_MAX_SESSIONS,
  workGraphFrameAnswer,
  type WorkGraphFrameAnswer,
} from "@synap-core/types/cell-bridge";
import { TRPCError } from "@trpc/server";
import { workGraphReach } from "../../access/grant-door-fence.js";
import { AccessContext, scopedDb } from "../../access/index.js";
import { rosterReadFor } from "../../access/session-visibility.js";
import type { Context } from "../../types/context.js";
import { buildWorkGraph } from "../focus-sessions/work-graph.js";

/**
 * A project's goals the viewer reads (the track floor: visible iff its
 * project is), archived ones left out as the goal lists do, oldest first,
 * bounded; and the project's main goal. Two reads, together.
 */
async function readProjectGoalIds(
  projectId: string,
  userId: string
): Promise<{ ids: string[]; omitted: number; mainGoalId: string | null }> {
  const access = scopedDb(AccessContext.from({ userId }));
  const where = and(
    eq(projectTracks.projectId, projectId),
    ne(projectTracks.status, "archived"),
    access.predicate(projectTracks)
  );
  const [rows, project] = await Promise.all([
    db
      .select({ id: projectTracks.id })
      .from(projectTracks)
      .where(where)
      .orderBy(asc(projectTracks.createdAt), asc(projectTracks.id))
      .limit(WORK_GRAPH_FRAME_MAX_GOALS + 1),
    db
      .select({ mainGoalId: projects.mainGoalId })
      .from(projects)
      .where(and(eq(projects.id, projectId), access.predicate(projects)))
      .limit(1),
  ]);
  let omitted = 0;
  if (rows.length > WORK_GRAPH_FRAME_MAX_GOALS) {
    const [counted] = await db
      .select({ n: drizzleSql<number>`count(*)::int` })
      .from(projectTracks)
      .where(where);
    omitted = Math.max(0, (counted?.n ?? 0) - WORK_GRAPH_FRAME_MAX_GOALS);
  }
  return {
    ids: rows.slice(0, WORK_GRAPH_FRAME_MAX_GOALS).map((r) => r.id),
    omitted,
    mainGoalId: project[0]?.mainGoalId ?? null,
  };
}

export async function readFrameWorkGraph(
  ctx: Context,
  lens: {
    /** The door's space; null = none (the viewer's floor, or a project). */
    workspaceId: string | null;
    /** The host's project lens; null = none. */
    projectId: string | null;
    /** One goal's sessions (the frame's `trackId`). */
    trackId?: string;
  }
): Promise<WorkGraphFrameAnswer> {
  if (!ctx.userId) {
    throw new TRPCError({ code: "UNAUTHORIZED", message: "Sign in." });
  }
  const userId = ctx.userId;
  // A key bound to a space reads that space only, whatever the lens asks
  // (the Hub door's clamp), its far ends included.
  const bound = ctx.keyWorkspaceId ?? undefined;
  const reach = workGraphReach(getRequestGrant());
  // The goals read past a narrowed grant unless it reads `track` unbounded:
  // then the graph says them withheld, and none is listed here either.
  const goalsReadable = reach.whole || reach.goals;
  const project =
    lens.projectId && !lens.trackId && goalsReadable
      ? await readProjectGoalIds(lens.projectId, userId)
      : null;
  const graph = await buildWorkGraph({
    userId,
    scope: {
      workspaceLens: bound ?? lens.workspaceId ?? undefined,
      projectLens: lens.projectId ?? undefined,
    },
    lens: "default",
    roster: rosterReadFor(ctx),
    boundWorkspaceId: bound,
    reach,
    focus: lens.trackId ? { trackId: lens.trackId } : undefined,
    goalIds: lens.trackId ? [lens.trackId] : (project?.ids ?? []),
    ceiling: WORK_GRAPH_FRAME_MAX_SESSIONS,
  });
  return workGraphFrameAnswer(graph, {
    mainGoalId: project?.mainGoalId ?? null,
    goalsOmitted: project?.omitted ?? 0,
  });
}
