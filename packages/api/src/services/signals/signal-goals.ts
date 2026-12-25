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
 * read (`next-moves.ts`): a session the viewer reads names its goal, unless
 * the calling key may not read goals (its grant): the row then names none.
 *
 * A failed read THROWS: the caller decides (a row without its goal name is
 * still the row; see `withGoals` in `routers/signals.ts`).
 */
import {
  and,
  db,
  focusSessions,
  inArray,
  isNotNull,
  projectTracks,
} from "@synap/database";
import { grantReadPredicate } from "../../access/grant-read.js";
import type { Signal, SignalGoal } from "./needs-you-union.js";

/** The session a needs-you row belongs to: its group, else its source or door. */
export function sessionIdOfSignal(s: Signal): string | null {
  if (s.groupKey?.startsWith("session:")) return s.groupKey.slice(8) || null;
  if (s.source?.kind === "session") return s.source.id;
  if (s.target?.kind === "session") return s.target.id;
  return null;
}

/**
 * sessionId → the goal it serves, for these sessions: the sessions' tracks
 * first, then the names of those tracks only (most rows serve no goal, so
 * most pages stop after the first read). Two bounded `IN (...)` reads.
 */
export async function readSessionGoals(
  sessionIds: readonly string[],
  database: typeof db = db
): Promise<Map<string, SignalGoal>> {
  const ids = [...new Set(sessionIds)];
  if (ids.length === 0) return new Map();
  const filed = await database
    .select({ sessionId: focusSessions.id, trackId: focusSessions.trackId })
    .from(focusSessions)
    .where(
      and(inArray(focusSessions.id, ids), isNotNull(focusSessions.trackId))
    );
  const trackIds = [
    ...new Set(filed.flatMap((r) => (r.trackId ? [r.trackId] : []))),
  ];
  if (trackIds.length === 0) return new Map();
  const tracks = await database
    .select({ id: projectTracks.id, name: projectTracks.name })
    .from(projectTracks)
    .where(
      and(
        inArray(projectTracks.id, trackIds),
        grantReadPredicate(projectTracks)
      )
    );
  const nameOf = new Map(
    tracks.flatMap((t) => {
      const name = t.name?.trim();
      return name ? [[t.id, name] as const] : [];
    })
  );
  const out = new Map<string, SignalGoal>();
  for (const r of filed) {
    const name = r.trackId ? nameOf.get(r.trackId) : undefined;
    if (r.trackId && name) out.set(r.sessionId, { id: r.trackId, name });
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
