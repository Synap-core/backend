/**
 * The projects Home (decision 22027855, mockup "Home D2", founder 9 Dec 2026):
 * what each section shows, PURE. `projects-home.tsx` reads and draws; every
 * rule (which projects, in which order, the caps, which agent is doing what,
 * the one stuck line, empty against failed) lives here and is tested at the
 * seam.
 *
 * An EMPTY section and a FAILED read are different facts everywhere below:
 * `sectionRead` never folds a failure into "none", and a count the pod could
 * not give is `unavailable`, never 0.
 */

import type { NavAudience } from "../../../lib/console-nav";
import {
  buildNeedsYou,
  type DiagnoseSection,
} from "../../(admin)/home/_lib/needs-you";
import {
  ARCHIVED_PROJECT_STATUS,
  type ProjectCardLike,
} from "../../(admin)/projects/_lib/projects-grid-model";

/** The most project cards the row draws; the rest are behind "Show all". */
export const PROJECT_ROW_CAP = 12;
/**
 * The most projects ONE count read is asked about (`signals.countByProject`
 * takes 50 ids): a project that needs the person reaches the row from
 * anywhere among these, not only from the newest `PROJECT_ROW_CAP`.
 */
export const PROJECT_COUNT_WINDOW = 50;
/** Where the Pod page lists each stuck run and failing flow (`pod/page.tsx`). */
export const POD_HEALTH_ANCHOR = "pod-health";
/** Rows of "Needs you" and of "Agents at work" (mockup: 3 each). */
export const HOME_REQUESTS_CAP = 3;
export const HOME_AGENTS_CAP = 3;
/** Rows under the pill before "Show all results". */
export const PILL_RESULTS_CAP = 6;

// ─── A section's read ───────────────────────────────────────────────────────

export type SectionRead = "loading" | "failed" | "ready";

/**
 * Where a section's read stands. Rows already read stay shown after a failed
 * refresh (`ready`): only a read that never answered is `failed`.
 */
export function sectionRead(q: {
  data: unknown;
  isError: boolean;
}): SectionRead {
  if (q.data !== undefined) return "ready";
  return q.isError ? "failed" : "loading";
}

// ─── Projects row ───────────────────────────────────────────────────────────

/** One project's row of `signals.countByProject`. */
export interface ProjectCountLike {
  projectId: string;
  status: "ok" | "unavailable";
  count?: { needsYou: number; truncated: boolean };
}

/** What a card knows about what needs the person on its project. */
export type ProjectNeeds =
  /** Not asked or not answered yet. */
  | { state: "pending" }
  /** The pod could not count it: never drawn as "nothing". */
  | { state: "unavailable" }
  | { state: "counted"; count: number; floor: boolean };

export interface ProjectRowCard<P extends ProjectCardLike = ProjectCardLike> {
  project: P;
  needs: ProjectNeeds;
}

export interface ProjectRow<P extends ProjectCardLike = ProjectCardLike> {
  cards: ProjectRowCard<P>[];
  /** Every live (not archived) project: what "Show all N" says. */
  total: number;
  /** Some shown card's count is `unavailable` (or the whole read failed). */
  needsFailed: boolean;
}

/**
 * The projects the row chooses among: live ones, in the read's order (newest
 * first), up to the count window. Their ids are what ONE
 * `signals.countByProject` call is asked for: one bounded list, never one
 * call per card.
 */
export function rowCandidates<P extends ProjectCardLike>(
  projects: readonly P[]
): P[] {
  return projects
    .filter((p) => p.status !== ARCHIVED_PROJECT_STATUS)
    .slice(0, PROJECT_COUNT_WINDOW);
}

/**
 * The row: of the candidates, the ones that need the person first (the others
 * keep the read's order), then capped. `counts` is the count read's rows, `"failed"` when
 * that read failed, `undefined` while it is in flight.
 */
export function projectRow<P extends ProjectCardLike>(
  projects: readonly P[],
  counts: readonly ProjectCountLike[] | "failed" | undefined
): ProjectRow<P> {
  const live = projects.filter((p) => p.status !== ARCHIVED_PROJECT_STATUS);
  const byProject = new Map(
    counts !== undefined && counts !== "failed"
      ? counts.map((c) => [c.projectId, c] as const)
      : []
  );
  const needsOf = (id: string): ProjectNeeds => {
    if (counts === "failed") return { state: "unavailable" };
    if (counts === undefined) return { state: "pending" };
    const c = byProject.get(id);
    if (!c || c.status !== "ok" || !c.count) return { state: "unavailable" };
    return {
      state: "counted",
      count: c.count.needsYou,
      floor: c.count.truncated,
    };
  };
  const candidates = rowCandidates(projects).map((project) => ({
    project,
    needs: needsOf(project.id),
  }));
  const waits = (c: ProjectRowCard<P>) =>
    c.needs.state === "counted" && c.needs.count > 0;
  // A stable partition: `sort` keeps equal cards in the read's order.
  candidates.sort((a, b) => Number(waits(b)) - Number(waits(a)));
  const cards = candidates.slice(0, PROJECT_ROW_CAP);
  return {
    cards,
    total: live.length,
    needsFailed: cards.some((c) => c.needs.state === "unavailable"),
  };
}

// ─── Agents at work ─────────────────────────────────────────────────────────

/** The slice of an `agentUsers.roster` agent the section reads. */
export interface RosterAgentLike {
  agentUserId: string;
  name: string | null;
  duty: { label: string; sentence: string | null } | null;
  computer: { name: string } | null;
  lastSeenOn: string | null;
  live: boolean;
  paused: boolean;
}

/** One line of open work (`lifecycle.moving`), as the section reads it. */
export interface MovingLineLike {
  label: string;
  /** The NAME of the agent on it: the door serves no id. */
  actor?: string;
  live: boolean;
}

export interface MovingLike {
  items: ReadonlyArray<{ work: readonly MovingLineLike[] }>;
  unattached: readonly MovingLineLike[];
}

export interface AgentRow {
  id: string;
  name: string | null;
  /** Its duty's name; null = none given ("No duty yet"). */
  duty: string | null;
  /** What that duty is, in one sentence, when the catalog has one. */
  dutySentence: string | null;
  /** The computer it runs on, else where its key was last seen. */
  where: { kind: "on" | "lastSeenOn"; name: string } | null;
  /** The work it is on, when one line can be told to be its own. */
  doing: string | null;
  state: "live" | "notLive" | "paused";
}

export interface AgentsAtWork {
  rows: AgentRow[];
  total: number;
  live: number;
}

/**
 * What each agent is on. `lifecycle.moving` names the agent on a line by NAME
 * only, so a line is given to an agent only when exactly ONE agent of the
 * roster holds that name: two agents called "Claude Code" each get none,
 * rather than one of them getting the other's work. A live line wins over an
 * idle one; else the read's first (its order is most urgent first).
 */
export function workByAgent(
  roster: readonly RosterAgentLike[],
  moving: MovingLike | null | undefined
): Map<string, string> {
  const out = new Map<string, string>();
  if (!moving) return out;
  const holders = new Map<string, string[]>();
  for (const a of roster) {
    if (!a.name) continue;
    holders.set(a.name, [...(holders.get(a.name) ?? []), a.agentUserId]);
  }
  const lines = [...moving.items.flatMap((i) => i.work), ...moving.unattached];
  const liveFirst = [
    ...lines.filter((l) => l.live),
    ...lines.filter((l) => !l.live),
  ];
  for (const line of liveFirst) {
    if (!line.actor) continue;
    const ids = holders.get(line.actor);
    if (!ids || ids.length !== 1) continue;
    const id = ids[0]!;
    if (!out.has(id)) out.set(id, line.label);
  }
  return out;
}

/**
 * The section's rows: agents with work first, then live ones, then the
 * roster's own order (ready first), capped. `moving` null or undefined (that
 * read failed, or is in flight) leaves every `doing` null: the rows still
 * draw.
 */
export function agentsAtWork(
  roster: readonly RosterAgentLike[],
  moving: MovingLike | null | undefined
): AgentsAtWork {
  const work = workByAgent(roster, moving);
  const rows = roster.map((a): AgentRow => ({
    id: a.agentUserId,
    name: a.name,
    duty: a.duty?.label ?? null,
    dutySentence: a.duty?.sentence ?? null,
    where: a.computer
      ? { kind: "on", name: a.computer.name }
      : a.lastSeenOn
        ? { kind: "lastSeenOn", name: a.lastSeenOn }
        : null,
    doing: work.get(a.agentUserId) ?? null,
    state: a.paused ? "paused" : a.live ? "live" : "notLive",
  }));
  const rank = (r: AgentRow) =>
    (r.doing !== null ? 0 : 2) + (r.state === "live" ? 0 : 1);
  const ordered = rows
    .map((row, i) => ({ row, i }))
    .sort((a, b) => rank(a.row) - rank(b.row) || a.i - b.i)
    .map((x) => x.row);
  return {
    rows: ordered.slice(0, HOME_AGENTS_CAP),
    total: roster.length,
    live: rows.filter((r) => r.state === "live").length,
  };
}

// ─── The one stuck line ─────────────────────────────────────────────────────

/** The health checks that say WORK is stuck (the rest are the pod's own). */
export const STUCK_WORK_SECTIONS: readonly string[] = [
  "failed_flows",
  "stuck_runs",
];

export interface StuckLine {
  tone: "attention" | "degraded";
  headline: string;
  secondary: string | null;
  /** The other stuck-work checks that also need a look. */
  more: number;
}

/**
 * Home's one line for stuck work: the worst of the stuck-work checks, as the
 * pod health band words and ranks them (`buildNeedsYou`, the one rule), and
 * how many more there are. `null` = nothing is stuck (or the viewer may not
 * open where it is fixed): the line is left out.
 */
export function stuckLine(
  sections: readonly DiagnoseSection[],
  audience: NavAudience
): StuckLine | null {
  const { rows } = buildNeedsYou({
    sections: sections.filter((s) => STUCK_WORK_SECTIONS.includes(s.key)),
    audience,
  });
  const first = rows[0];
  if (!first) return null;
  return {
    tone: first.tone,
    headline: first.headline,
    secondary: first.secondary ?? null,
    more: rows.length - 1,
  };
}

// ─── The pill ───────────────────────────────────────────────────────────────

/** The rows drawn under the pill, and whether the bar holds more. */
export function pillRows<T>(
  results: readonly T[],
  cap: number = PILL_RESULTS_CAP
): { shown: T[]; more: boolean } {
  return { shown: results.slice(0, cap), more: results.length > cap };
}

/** The highlighted row after a key: clamped to the rows drawn. */
export function pillMove(
  active: number,
  key: "ArrowDown" | "ArrowUp",
  shown: number
): number {
  if (shown <= 0) return 0;
  const next = key === "ArrowDown" ? active + 1 : active - 1;
  return Math.min(Math.max(next, 0), shown - 1);
}
