/**
 * AN AGENT'S REQUEST TO MOVE A GOAL, in the words of whoever reads it.
 *
 * The stored request holds the new project's id and the fingerprint of what
 * the asker read. Whoever reviews it may not see that project: here the raw
 * `move` is replaced, for ONE reader, by a title and a line that name it, or
 * say "a project you cannot see". Run by the one door every read of a request
 * passes (`session-content-redaction.ts`); the approval reads the stored row.
 */

import { and, db, inArray, projects, projectTracks } from "@synap/database";
import { AccessContext, scopedDb } from "../../access/index.js";
import { GOAL_MOVE_WORDS_KEY } from "./goal-home-input.js";
import { withoutKey } from "./goal-home-words.js";

const moveOf = (row: { targetType: string; data: unknown }) => {
  if (row.targetType !== "track") return undefined;
  const move = (row.data as { data?: { move?: unknown } } | null)?.data?.move;
  return move && typeof move === "object"
    ? (move as { toProjectId?: unknown; says?: unknown })
    : undefined;
};

export async function goalMovesInWords<
  R extends {
    targetType: string;
    targetId?: string | null;
    data: unknown;
    revisionHistory?: unknown;
  },
>(rows: R[], userId: string): Promise<R[]> {
  const moves = rows.map(moveOf);
  if (!moves.some(Boolean)) return rows;
  // Where each goal is now: where it would leave from.
  const goals = await db
    .select({ id: projectTracks.id, projectId: projectTracks.projectId })
    .from(projectTracks)
    .where(
      inArray(
        projectTracks.id,
        rows.flatMap((r, i) => (moves[i] && r.targetId ? [r.targetId] : []))
      )
    );
  const placeOf = new Map(goals.map((g) => [g.id, g.projectId]));
  const ids = moves.flatMap((m) =>
    typeof m?.toProjectId === "string" ? [m.toProjectId] : []
  );
  const seen = await db
    .select({ id: projects.id, name: projects.name })
    .from(projects)
    .where(
      and(
        inArray(projects.id, [...ids, ...placeOf.values()]),
        scopedDb(AccessContext.operator({ userId })).predicate(projects)
      )
    );
  const nameOf = new Map(seen.map((p) => [p.id, p.name]));
  return rows.map((row, i) => {
    const stored = moves[i];
    if (!stored) return row;
    const envelope = row.data as { data: Record<string, unknown> };
    const { move: _move, ...data } = envelope.data;
    const to =
      nameOf.get(String(stored.toProjectId)) ?? "a project you cannot see";
    const at = placeOf.get(row.targetId ?? "");
    // Once it moved, it leaves from nowhere.
    const from = at && at !== stored.toProjectId ? nameOf.get(at) : undefined;
    const goal = typeof data.name === "string" ? `"${data.name}"` : "a goal";
    const title = `Move ${goal}${from ? ` from ${from}` : ""} to ${to}`;
    return {
      ...row,
      data: {
        ...envelope,
        summary: title,
        // Read first: a revise's own words must not stand in its place.
        _summary: title,
        data: {
          ...data,
          [GOAL_MOVE_WORDS_KEY]: [`Moves this goal to ${to}.`, stored.says]
            .filter((x) => typeof x === "string")
            .join(" "),
        },
      },
      ...("revisionHistory" in row
        ? { revisionHistory: withoutKey(row.revisionHistory, "move") }
        : {}),
    };
  });
}
