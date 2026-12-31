/**
 * The Requests page, arranged BY JOB (founder, 30 Dec 2026, decision
 * 46d7b423): what stops work until the person answers, what they decide one
 * at a time, and what is ready for their yes, one line per job.
 *
 * PURE: rows in, sections and groups out. It arranges; it decides nothing.
 * What is ready is what THE sweep rule takes (`ReviewRow.sweep`), and what
 * needs the person now is the pod's one needs-you rule (`reviewLater` marks
 * every row it leaves out of its number), so no count here is a new one.
 */

import { isUuid } from "../../../../lib/format";
import type { SweepRow } from "../../../_lib/object/views/proposed-sweep";
import {
  changeKeyOf,
  type RequestAct,
} from "../../../_lib/object/views/sweep-confirm-model";
import { projectGroups, type ReviewRow } from "./review-rows";

/** How what is ready is grouped. */
export const GROUPINGS = ["job", "project", "kind"] as const;
export type Grouping = (typeof GROUPINGS)[number];

/**
 * The groupings this page had before, still named by old links: `package`
 * grouped by kind of decision; work, agent and time are read by job.
 */
const OLD_GROUPINGS: Readonly<Record<string, Grouping>> = {
  package: "kind",
  work: "job",
  agent: "job",
  time: "job",
};

/** `?group=`, else by project when the link names one (`?project=`), else by job. */
export function groupingOf(
  group: string | null,
  project: string | null = null
): Grouping {
  const named =
    GROUPINGS.find((g) => g === group) ??
    (group && Object.hasOwn(OLD_GROUPINGS, group)
      ? OLD_GROUPINGS[group]
      : undefined);
  return named ?? (project ? "project" : "job");
}

/** `?project=`: the one project the page is narrowed to, or null. */
export function reviewProjectOf(
  param: string | null | undefined
): string | null {
  return param && isUuid(param) ? param : null;
}

export interface ReviewSections {
  /** An agent's questions that stop work now: answered in place. */
  questions: ReviewRow[];
  /** Needs the person now, and never in bulk: access, a choice, a notice. */
  alone: ReviewRow[];
  /** What one press may approve. */
  ready: ReviewRow[];
  /** The rest, which the needs-you rule says can wait. */
  later: ReviewRow[];
}

/** Every row in exactly one section, each in the pod's order. */
export function reviewSections(rows: readonly ReviewRow[]): ReviewSections {
  const out: ReviewSections = {
    questions: [],
    alone: [],
    ready: [],
    later: [],
  };
  for (const row of rows) {
    if (row.sweep && row.batchIds) out.ready.push(row);
    else if (row.reviewLater) out.later.push(row);
    else if (row.detail?.kind === "ask") out.questions.push(row);
    else out.alone.push(row);
  }
  return out;
}

/** What a group stands for; the page words it. */
export type JobGroupName =
  /** A session; `title` null = the pod gave it no name. */
  | { kind: "session"; title: string | null }
  /** No session: who asks. */
  | { kind: "asker"; title: string }
  /** Neither a session nor a named asker. */
  | { kind: "unfiled" }
  /** Several jobs of one or two requests each. */
  | { kind: "small"; jobs: number }
  /** `title` null = a project this person may not read. */
  | { kind: "project"; title: string | null }
  | { kind: "no-project" }
  | { kind: "change"; act: RequestAct; object: string };

export interface JobGroup {
  /** Stable, and what an open or confirming group is remembered by. */
  key: string;
  name: JobGroupName;
  /** The object its name opens; null when it has no page of its own. */
  door: { kind: "session" | "project"; id: string } | null;
  rows: ReviewRow[];
}

/** A job of fewer requests than this is gathered with the other small ones. */
export const SMALL_JOB_UNDER = 3;

function jobOf(row: ReviewRow): Omit<JobGroup, "rows"> {
  if (row.sessionId)
    return {
      key: `session:${row.sessionId}`,
      name: { kind: "session", title: row.sessionTitle },
      door: { kind: "session", id: row.sessionId },
    };
  const asker = row.agent?.label ?? row.who;
  return asker
    ? {
        key: `asker:${row.agent?.id ?? asker}`,
        name: { kind: "asker", title: asker },
        door: null,
      }
    : { key: "unfiled", name: { kind: "unfiled" }, door: null };
}

function gather(
  rows: readonly ReviewRow[],
  of: (row: ReviewRow) => Omit<JobGroup, "rows">
): JobGroup[] {
  const groups = new Map<string, JobGroup>();
  for (const row of rows) {
    const named = of(row);
    const seen = groups.get(named.key);
    if (!seen) {
      groups.set(named.key, { ...named, rows: [row] });
      continue;
    }
    seen.rows.push(row);
    // A session named on one of its rows only is named for all of them.
    if (seen.name.kind === "session" && seen.name.title === null)
      seen.name = named.name;
  }
  return bySize([...groups.values()]);
}

/** Largest first: the most settled by one yes. Ties keep the pod's order. */
function bySize(groups: JobGroup[]): JobGroup[] {
  return groups.sort((a, b) => b.rows.length - a.rows.length);
}

/** One line per job, then the jobs of one or two requests as one line. */
function byJob(rows: readonly ReviewRow[]): JobGroup[] {
  const jobs = gather(rows, jobOf);
  const small = jobs.filter((g) => g.rows.length < SMALL_JOB_UNDER);
  if (small.length < 2) return jobs;
  return [
    ...jobs.filter((g) => g.rows.length >= SMALL_JOB_UNDER),
    {
      key: "small",
      name: { kind: "small", jobs: small.length },
      door: null,
      rows: small.flatMap((g) => g.rows),
    },
  ];
}

function byProject(
  rows: readonly ReviewRow[],
  names: ReadonlyMap<string, string> | null
): JobGroup[] {
  const groups = projectGroups(rows, names).map((g): JobGroup => ({
    key: `project:${g.id ?? "none"}`,
    name:
      g.id === null
        ? { kind: "no-project" }
        : { kind: "project", title: g.title },
    door: g.id !== null && g.named ? { kind: "project", id: g.id } : null,
    rows: g.rows,
  }));
  const none = (g: JobGroup) => g.name.kind === "no-project";
  return [
    ...bySize(groups.filter((g) => !none(g))),
    ...groups.filter((g) => none(g)),
  ];
}

export function jobGroups(
  ready: readonly ReviewRow[],
  {
    by,
    requests,
    projectNames = null,
  }: {
    by: Grouping;
    /** The requests by id: what a row changes is read from them. */
    requests: ReadonlyMap<string, SweepRow>;
    /** The viewer's own projects, by id; null = not read. */
    projectNames?: ReadonlyMap<string, string> | null;
  }
): JobGroup[] {
  if (by === "job") return byJob(ready);
  if (by === "project") return byProject(ready, projectNames);
  return gather(ready, (row) => {
    const request = requests.get(row.batchIds?.[0] ?? "");
    if (!request)
      return { key: "unfiled", name: { kind: "unfiled" }, door: null };
    const { key, act, kind } = changeKeyOf(request);
    return {
      key: `change:${key}`,
      name: { kind: "change", act, object: kind },
      door: null,
    };
  });
}

/** The requests rows stand for, in their order. */
export function requestsOf(
  rows: readonly ReviewRow[],
  requests: ReadonlyMap<string, SweepRow>
): SweepRow[] {
  return rows.flatMap((r) =>
    (r.batchIds ?? []).flatMap((id) => requests.get(id) ?? [])
  );
}

/**
 * Everything of a job that its "Approve" is pressed over: what it takes, and
 * what waits in the same job and stays (a question, a choice), so the confirm
 * can say so. Any other grouping covers its own rows only.
 */
export function jobScope(
  group: JobGroup,
  sections: ReviewSections
): ReviewRow[] {
  if (group.door?.kind !== "session") return group.rows;
  const id = group.door.id;
  return [
    ...group.rows,
    ...[...sections.alone, ...sections.questions, ...sections.later].filter(
      (r) => r.sessionId === id
    ),
  ];
}
