/**
 * WHO READS WHAT THE JUDGE WRITES: the reason of a grade is stored on the
 * session and may quote anything the judge was shown. Its readers are the
 * session's own (`sessionReaderIds`: its owner and its roster), and the owner
 * and the judge of the goal it works in, who see what backs a criterion without
 * being on the session (`goal-content.ts`, D-6).
 *
 * So the judge is shown what ALL of them may open, by the pod's own read rule
 * for each kind. A session nobody else reads hides nothing.
 */
import { db, eq, projectTracks } from "@synap/database";
import { sessionReaderIds } from "../../../access/session-visibility.js";
import { loadGoalSeats } from "../../tracks/track-participant-store.js";

export { readByAll } from "../../../utils/read-by-all.js";

/** The people beside `userId`, the owner, who can read this session's grades. */
export async function otherGradeReaders(session: {
  id: string;
  userId: string;
  trackId: string | null;
}): Promise<string[]> {
  const readers = new Set(await sessionReaderIds(session.id));
  if (session.trackId) {
    const goals = await db
      .select({ id: projectTracks.id, userId: projectTracks.userId })
      .from(projectTracks)
      .where(eq(projectTracks.id, session.trackId));
    for (const { owner, judge } of (await loadGoalSeats(goals)).values()) {
      readers.add(owner);
      readers.add(judge);
    }
  }
  readers.delete(session.userId);
  return [...readers];
}
