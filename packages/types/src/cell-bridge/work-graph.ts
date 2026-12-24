/**
 * The WORK GRAPH as a frame reads it (`work.graph`): the goals, the sessions
 * and the links between them, sized for a map of goals or of one goal's
 * sessions. A fold over the pod's ONE work graph read (`buildWorkGraph`,
 * `focusSessions.graph`): the same window, floor, edges and sections, never a
 * second derivation.
 *
 * An ALLOWLIST, like the other map answers (`graph-maps.ts`): a field added
 * to a session row or a goal later reaches no frame until it is named here.
 * Of the graph's edge kinds only the three a map of goals and sessions draws
 * are kept ({@link WORK_GRAPH_FRAME_EDGE_KINDS}), and only between two ends
 * the answer holds: an edge is never a way to learn that a hidden session or
 * goal exists. A part that is not a list was not that read: the fold throws,
 * so the frame gets an error, never an empty graph.
 *
 * AN EMPTY RESULT AND A FAILED READ ARE DIFFERENT FACTS: each part's read
 * state is carried as the graph reports it (`sections`), so "no link" and
 * "could not look" never draw the same; `window` says when sessions or goals
 * were left out, and how many.
 */

import { resolveSessionTitle } from "../focus-sessions/title.js";
import { isSessionWorkingNow } from "../run-activity/live.js";

const recordOf = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
const idOrNull = (v: unknown): string | null =>
  typeof v === "string" && v.length > 0 ? v : null;
const countOr0 = (v: unknown): number =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0;
function listOf(value: unknown, what: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`${what} could not be read.`);
  return value;
}

/**
 * The most window sessions a `work.graph` answer carries (the read's
 * `ceiling`), open first; as many far ends at most. The rest are counted in
 * `window.omitted`.
 */
export const WORK_GRAPH_FRAME_MAX_SESSIONS = 300;
/**
 * The most goals of a project a `work.graph` answer lists beside the ones
 * its sessions point at, open first; the rest are counted in
 * `window.goalsOmitted`.
 */
export const WORK_GRAPH_FRAME_MAX_GOALS = 200;
/** A session's name is cut to this many characters. */
export const WORK_GRAPH_FRAME_TITLE_MAX = 160;

/** The edge kinds a map of goals and sessions draws, of the work graph's. */
export const WORK_GRAPH_FRAME_EDGE_KINDS = [
  "serves",
  "blocked_by",
  "spawned_from",
] as const;
export type WorkGraphFrameEdgeKind =
  (typeof WORK_GRAPH_FRAME_EDGE_KINDS)[number];

export interface WorkGraphFrameGoal {
  id: string;
  name: string;
  status: string;
  projectId: string;
  /**
   * The goal it sits under (its primary parent), when the viewer reads that
   * goal; null = a root, or a parent the viewer does not read. It may name a
   * goal that is not in `goals` (the read follows a goal's edges one hop).
   */
  parentGoalId: string | null;
  /** Present on the project's main goal, on a project read. */
  isMain?: true;
}

export interface WorkGraphFrameSession {
  id: string;
  /** Its name (`resolveSessionTitle`), cut short; "" when it has none. */
  title: string;
  status: string;
  /** The goal it is filed in; null = none. */
  goalId: string | null;
  /** Its parent session, when the viewer holds it in this answer; else null. */
  parentSessionId: string | null;
  /** False = not of the window, only the far end of an edge. */
  inWindow: boolean;
  /**
   * An agent is working in it now (`isSessionWorkingNow`, judged when the
   * pod answered); null = not read for this caller, never "not working".
   */
  live: boolean | null;
}

export interface WorkGraphFrameEdge {
  kind: WorkGraphFrameEdgeKind;
  /** `serves`: what is done for the goal `to`. `blocked_by`: the one waiting. `spawned_from`: the child. */
  from: string;
  to: string;
  /** Present when that end is a goal; absent = a session. */
  fromKind?: "track";
  toKind?: "track";
}

export type WorkGraphFrameSection =
  { status: "ok" } | { status: "unavailable"; reason: string };

/** The graph's own section keys a map of goals and sessions reads. */
export const WORK_GRAPH_FRAME_SECTIONS = [
  // Which sessions wait on which (session to session `blocked_by`).
  "blockedBy",
  // The sessions at the far end of an edge.
  "farEnds",
  // The goals, and where each sits.
  "goals",
  // What a session or goal waits on beside a session (a goal).
  "crossKind",
  // Which goals a session or goal serves.
  "serves",
] as const;
export type WorkGraphFrameSectionKey =
  (typeof WORK_GRAPH_FRAME_SECTIONS)[number];

export interface WorkGraphFrameWindow {
  /** Settled work from this instant on (ISO), unless `allSettled`. */
  since: string | null;
  hours: number;
  /** One goal's sessions: settled work of any age is kept. */
  allSettled: boolean;
  /** The most window sessions this read returns. */
  ceiling: number;
  /** True when sessions were left out: `omitted` says how many. */
  truncated: boolean;
  omitted: number;
  /** Of `omitted`, the ones the calling key's grant does not cover. */
  omittedByGrant: number;
  /** Goals of the project not listed (past `WORK_GRAPH_FRAME_MAX_GOALS`). */
  goalsOmitted: number;
}

export interface WorkGraphFrameAnswer {
  goals: WorkGraphFrameGoal[];
  /** Window sessions first, open first (the read's own order). */
  sessions: WorkGraphFrameSession[];
  /** Only between two ends this answer holds. */
  edges: WorkGraphFrameEdge[];
  /** Each part's read state, as the work graph reports it. */
  sections: Record<WorkGraphFrameSectionKey, WorkGraphFrameSection>;
  window: WorkGraphFrameWindow;
}

/** What the fold reads beside the graph itself. */
export interface WorkGraphFrameExtras {
  /** The project's main goal, on a project read. */
  mainGoalId?: string | null;
  /** How many of the project's goals the read did not list. */
  goalsOmitted?: number;
  /** "Now" for the working rule (tests). */
  now?: number;
}

function sectionOf(v: unknown): WorkGraphFrameSection {
  const s = recordOf(v);
  if (s.status === "ok") return { status: "ok" };
  return {
    status: "unavailable",
    reason:
      typeof s.reason === "string" && s.reason.length > 0
        ? s.reason.slice(0, 300)
        : "This part could not be read.",
  };
}

/**
 * The `work.graph` answer: the pod's work graph (`buildWorkGraph`) folded to
 * what a map draws. A node, goal or edge without its ids is dropped; an edge
 * is kept only when its kind is drawn and the answer holds both ends.
 */
export function workGraphFrameAnswer(
  graph: unknown,
  extras: WorkGraphFrameExtras = {}
): WorkGraphFrameAnswer {
  const read = recordOf(graph);
  const now = extras.now ?? Date.now();

  const goals: WorkGraphFrameGoal[] = [];
  for (const g of listOf(read.goals, "The goals").map(recordOf)) {
    const id = idOrNull(g.id);
    if (!id) continue;
    goals.push({
      id,
      name: typeof g.name === "string" ? g.name : "",
      status: typeof g.status === "string" ? g.status : "",
      projectId: typeof g.projectId === "string" ? g.projectId : "",
      parentGoalId: idOrNull(g.parentGoalId),
      ...(extras.mainGoalId && extras.mainGoalId === id
        ? { isMain: true as const }
        : {}),
    });
  }

  const nodes = listOf(read.nodes, "The sessions").map(recordOf);
  const sessionIds = new Set(
    nodes.flatMap((n) => (idOrNull(n.id) ? [n.id as string] : []))
  );
  const sessions: WorkGraphFrameSession[] = [];
  for (const n of nodes) {
    const id = idOrNull(n.id);
    if (!id) continue;
    const parent = idOrNull(n.parentSessionId);
    const live = n.live;
    sessions.push({
      id,
      title: resolveSessionTitle(
        {
          title: typeof n.title === "string" ? n.title : null,
          goal: typeof n.goal === "string" ? n.goal : null,
        },
        { maxLength: WORK_GRAPH_FRAME_TITLE_MAX }
      ).slice(0, WORK_GRAPH_FRAME_TITLE_MAX),
      status: typeof n.status === "string" ? n.status : "",
      goalId: idOrNull(n.trackId),
      parentSessionId: parent && sessionIds.has(parent) ? parent : null,
      inWindow: n.inWindow !== false,
      live:
        live && typeof live === "object"
          ? isSessionWorkingNow(live as never, now)
          : null,
    });
  }

  const goalIds = new Set(goals.map((g) => g.id));
  const drawn = new Set<string>(WORK_GRAPH_FRAME_EDGE_KINDS);
  const held = (id: string, kind: unknown): boolean =>
    kind === undefined
      ? sessionIds.has(id)
      : kind === "track"
        ? goalIds.has(id)
        : false;
  const edges: WorkGraphFrameEdge[] = [];
  for (const e of listOf(read.edges, "The links").map(recordOf)) {
    const from = idOrNull(e.from);
    const to = idOrNull(e.to);
    if (!from || !to || typeof e.kind !== "string" || !drawn.has(e.kind))
      continue;
    if (!held(from, e.fromKind) || !held(to, e.toKind)) continue;
    edges.push({
      kind: e.kind as WorkGraphFrameEdgeKind,
      from,
      to,
      ...(e.fromKind === "track" ? { fromKind: "track" as const } : {}),
      ...(e.toKind === "track" ? { toKind: "track" as const } : {}),
    });
  }

  const s = recordOf(read.sections);
  const w = recordOf(read.window);
  if (typeof w.ceiling !== "number") {
    throw new Error("The work graph's window could not be read.");
  }
  const goalsOmitted = countOr0(extras.goalsOmitted);
  return {
    goals,
    sessions,
    edges,
    sections: Object.fromEntries(
      WORK_GRAPH_FRAME_SECTIONS.map((key) => [key, sectionOf(s[key])])
    ) as Record<WorkGraphFrameSectionKey, WorkGraphFrameSection>,
    window: {
      since: typeof w.since === "string" ? w.since : null,
      hours: countOr0(w.hours),
      allSettled: w.allSettled === true,
      ceiling: countOr0(w.ceiling),
      truncated: w.truncated === true,
      omitted: countOr0(w.omitted),
      omittedByGrant: countOr0(w.omittedByGrant),
      goalsOmitted,
    },
  };
}
