/**
 * THE GOAL A NEEDS-YOU ROW SERVES (plan 25a50ba4 L2): the name of the goal
 * (track, `project_tracks`) its session works toward, so the row says what the
 * question is for, not only which session asked it.
 *
 * Read ONCE per page, for the session ids of the rows the page already holds
 * (every one of them came through its half's floor: the owner's own owed
 * slots, the read floor of a notification's container, the needs-you session
 * populations), as one `IN (...)` read bounded by the page: never one query
 * per row (`rules/read-performance`). The same exposure as the Next-moves
 * read (`next-moves.ts`): a session the viewer reads names its goal.
 *
 * A failed read THROWS: the caller decides (a row without its goal name is
 * still the row; see `withGoals` in `routers/signals.ts`).
 */
import {
  db,
  eq,
  focusSessions,
  inArray,
  projectTracks,
} from "@synap/database";
import type { Signal, SignalGoal } from "./needs-you-union.js";

/** The session a needs-you row belongs to: its group, else its source or door. */
export function sessionIdOfSignal(s: Signal): string | null {
  if (s.groupKey?.startsWith("session:")) return s.groupKey.slice(8) || null;
  if (s.source?.kind === "session") return s.source.id;
  if (s.target?.kind === "session") return s.target.id;
  return null;
}

/** sessionId → the goal it serves, for these sessions. */
export async function readSessionGoals(
  sessionIds: readonly string[],
  database: typeof db = db
): Promise<Map<string, SignalGoal>> {
  const ids = [...new Set(sessionIds)];
  if (ids.length === 0) return new Map();
  const rows = await database
    .select({
      sessionId: focusSessions.id,
      id: projectTracks.id,
      name: projectTracks.name,
    })
    .from(focusSessions)
    .innerJoin(projectTracks, eq(projectTracks.id, focusSessions.trackId))
    .where(inArray(focusSessions.id, ids));
  const out = new Map<string, SignalGoal>();
  for (const r of rows) {
    const name = r.name?.trim();
    if (name) out.set(r.sessionId, { id: r.id, name });
  }
  return out;
}

/** Each row with the goal its session serves, when it has one. Pure. */
export function stampGoals(
  signals: readonly Signal[],
  goals: ReadonlyMap<string, SignalGoal>
): Signal[] {
  return signals.map((s) => {
    const id = sessionIdOfSignal(s);
    const goal = id ? goals.get(id) : undefined;
    return goal ? { ...s, goal } : s;
  });
}
