/**
 * A GOAL'S REQUEST SAYS ITS SUB-PROJECT, in the words of whoever reads it.
 *
 * The stored request holds ids: the reviewer, the asker and a teammate do not
 * see the same spaces. Here the raw `home` is replaced, for ONE reader, by a
 * title that names the goal AND the sub-project, and one line that says what a
 * yes writes. What the reader cannot see is a number, never a name. Run by the
 * one door every read of a request passes (`session-content-redaction.ts`).
 */

import { and, db, inArray, projects } from "@synap/database";
import { AccessContext, scopedDb } from "../../access/index.js";
import { hydrateUsedWorkspaces } from "../../utils/project-workspace.js";
import { GOAL_HOME_WORDS_KEY } from "./goal-home-input.js";

/** There is no one-step undo; said before the yes, with what to do instead. */
export const GOAL_HOME_TAKE_BACK =
  "This cannot be undone in one step: to take it back, archive the sub-project.";

interface StoredHome {
  opens?: { name?: unknown; spaceIds?: unknown };
  existing?: { projectId?: unknown };
}

const homeOf = (row: { targetType: string; data: unknown }) =>
  row.targetType === "track"
    ? ((row.data as { data?: { home?: StoredHome } } | null)?.data?.home ??
      undefined)
    : undefined;

/** `value` with no such key at any depth: a past version of the request. */
export function withoutKey(value: unknown, key: string): unknown {
  if (Array.isArray(value)) return value.map((v) => withoutKey(v, key));
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([k]) => k !== key)
      .map(([k, v]) => [k, withoutKey(v, key)])
  );
}

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];

/** Spaces as one reader may be told them: "Brand, Content and 1 you cannot see". */
export function spacesInWords(names: string[], unseen: number): string {
  const parts = [...names, ...(unseen > 0 ? [`${unseen} you cannot see`] : [])];
  return parts.length < 2
    ? parts.join("")
    : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

export async function goalHomesInWords<
  R extends { targetType: string; data: unknown; revisionHistory?: unknown },
>(rows: R[], userId: string): Promise<R[]> {
  const homes = rows.map(homeOf);
  if (!homes.some(Boolean)) return rows;
  const inner = (row: R) =>
    (row.data as { data: Record<string, unknown> }).data;
  const projectIds = new Set<string>();
  const spaceIds = new Set<string>();
  rows.forEach((row, i) => {
    const home = homes[i];
    if (!home) return;
    for (const id of [inner(row).projectId, home.existing?.projectId]) {
      if (typeof id === "string") projectIds.add(id);
    }
    for (const id of strings(home.opens?.spaceIds)) spaceIds.add(id);
  });
  const seen = await db
    .select({ id: projects.id, name: projects.name, status: projects.status })
    .from(projects)
    .where(
      and(
        inArray(projects.id, [...projectIds]),
        scopedDb(AccessContext.operator({ userId })).predicate(projects)
      )
    );
  const project = new Map(seen.map((p) => [p.id, p]));
  const space = new Map(
    (await hydrateUsedWorkspaces(db, [...spaceIds], userId)).map((s) => [
      s.id,
      s.name,
    ])
  );

  return rows.map((row, i) => {
    const home = homes[i];
    if (!home) return row;
    const { home: _home, ...data } = inner(row);
    const goal = typeof data.name === "string" ? data.name : "the goal";
    let title: string;
    let line: string;
    if (home.opens) {
      const inside = project.get(String(data.projectId));
      // Its name holds the project's: one who cannot see that is not told it.
      const name =
        inside && typeof home.opens.name === "string"
          ? `the sub-project "${home.opens.name}"`
          : "a sub-project";
      const ids = strings(home.opens.spaceIds);
      const names = ids.flatMap((id) => space.get(id) ?? []);
      const uses = spacesInWords(names, ids.length - names.length);
      title = `Start "${goal}" and open ${name}`;
      line = `Opens ${name}${inside ? ` in "${inside.name}"` : ""}, and the goal goes in it.${uses ? ` It uses ${uses}.` : ""} ${GOAL_HOME_TAKE_BACK}`;
    } else {
      const there = project.get(String(home.existing?.projectId));
      const name = there ? `"${there.name}"` : "a sub-project you cannot see";
      const again = there && there.status !== "active";
      title = again
        ? `Start "${goal}" and open ${name} again`
        : `Start "${goal}" in ${name}`;
      line = again
        ? `Opens the ${there.status} home ${name} again, and the goal goes in it.`
        : `Goes into the existing home ${name}.`;
    }
    return {
      ...row,
      data: {
        ...(row.data as Record<string, unknown>),
        summary: title,
        // Read first: a revise's own words must not stand in its place.
        _summary: title,
        data: { ...data, [GOAL_HOME_WORDS_KEY]: line },
      },
      ...("revisionHistory" in row
        ? { revisionHistory: withoutKey(row.revisionHistory, "home") }
        : {}),
    };
  });
}
