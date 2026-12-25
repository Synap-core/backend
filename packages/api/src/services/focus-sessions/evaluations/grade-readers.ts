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
import {
  and,
  db,
  entities,
  eq,
  focusSessions,
  inArray,
  projectTracks,
  views,
} from "@synap/database";
import { sessionReaderIds } from "../../../access/session-visibility.js";
import { loadReadableDocumentTitles } from "../../../utils/document-edit-access.js";
import { hydrationScopeWhere } from "../../object-graph/graph-service.js";
import { loadGoalSeats } from "../../tracks/track-participant-store.js";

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

const TABLES = {
  entity: entities,
  view: views,
  session: focusSessions,
} as const;

/** Of `ids`, those every one of `readers` may read. All, when there is none. */
export async function readByAll(
  kind: keyof typeof TABLES | "document",
  ids: readonly string[],
  readers: readonly string[]
): Promise<Set<string>> {
  if (readers.length === 0 || ids.length === 0) return new Set(ids);
  if (kind === "document") {
    // The document read door itself: a body follows its record, a canvas its view.
    const seen = await Promise.all(
      readers.map((r) => loadReadableDocumentTitles(r, ids))
    );
    return new Set(ids.filter((id) => seen.every((s) => s.has(id))));
  }
  const table = TABLES[kind];
  const rows = await db
    .select({ id: table.id })
    .from(table)
    .where(
      and(
        inArray(table.id, [...ids]),
        ...readers.map((r) => hydrationScopeWhere(kind, table, r))
      )
    );
  return new Set(rows.map((r) => r.id));
}
