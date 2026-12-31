/**
 * WHERE A REQUEST FILED FROM CALLER DATA BELONGS (`POST /api/hub/proposals`).
 *
 * A request about a thing kept in a space is that space's: its people see it
 * and decide it. The door takes the space and the target from the body, so
 * the target's own row says which space that is, for every key:
 *  - a space that is not the target's own is refused;
 *  - no space named: the target's own, when the caller may read it.
 * A target kept in no space, a new thing, and a target that is no such thing
 * (a capability, a package) keep the space the caller named.
 */
import {
  channels,
  db,
  documents,
  entities,
  eq,
  focusSessions,
  projects,
  projectTracks,
  views,
} from "@synap/database";
import { isUuid } from "@synap-core/types/property-render";
import { canUserSeeChannel } from "../utils/channel-visibility.js";
import { readByAll } from "../utils/read-by-all.js";

const readable =
  (kind: Parameters<typeof readByAll>[0]) =>
  async (id: string, userId: string) =>
    (await readByAll(kind, [id], [userId])).has(id);

const session = { table: focusSessions, mayRead: readable("session") };
const view = { table: views, mayRead: readable("view") };

/** The targets kept in a space, each with its table and its own read rule. */
const PLACED = {
  entity: { table: entities, mayRead: readable("entity") },
  document: { table: documents, mayRead: readable("document") },
  view,
  whiteboard: view,
  focus_session: session,
  session,
  channel: {
    table: channels,
    mayRead: (id: string, userId: string) => canUserSeeChannel(db, id, userId),
  },
  project: { table: projects, mayRead: readable("project") },
} as const;

export type TargetSpaceVerdict =
  | { ok: true; workspaceId: string | null }
  | { ok: false; error: string; code: "PROPOSAL_TARGET_SPACE_MISMATCH" };

const NOT_THERE =
  "The target of this request is not in the space it is filed for. Name the target's own space (workspaceId).";

/** The records the request changes: the one it names, and the payload's own. */
function namedIds(targetId: string, data: Record<string, unknown>): string[] {
  const nested = data.data;
  const payload =
    nested && typeof nested === "object" && !Array.isArray(nested)
      ? (nested as Record<string, unknown>)
      : data;
  return [...new Set([targetId, payload.id])].filter(
    (id): id is string => typeof id === "string" && isUuid(id)
  );
}

/** The space to file under, or why the one named is not the target's. */
export async function proposalTargetSpace(input: {
  targetType: string;
  targetId: string;
  data: Record<string, unknown>;
  /** The space the caller named, if any. */
  workspaceId: string | null;
  /** The person the caller files for. */
  userId: string;
}): Promise<TargetSpaceVerdict> {
  const named = { ok: true, workspaceId: input.workspaceId } as const;
  let type = input.targetType;
  let ids = namedIds(input.targetId, input.data);
  if (type === "track") {
    // A goal is kept where its project is.
    const [track] = ids[0]
      ? await db
          .select({ projectId: projectTracks.projectId })
          .from(projectTracks)
          .where(eq(projectTracks.id, ids[0]))
          .limit(1)
      : [];
    if (!track?.projectId) return named;
    type = "project";
    ids = [track.projectId];
  }
  if (!Object.hasOwn(PLACED, type)) return named;
  const { table, mayRead } = PLACED[type as keyof typeof PLACED];

  let space = input.workspaceId;
  for (const id of ids) {
    const [row] = await db
      .select({ workspaceId: table.workspaceId })
      .from(table)
      .where(eq(table.id, id))
      .limit(1);
    if (!row?.workspaceId || row.workspaceId === space) continue;
    // Which space is right is told only to who may read the target.
    const reads = await mayRead(id, input.userId);
    if (space === null && reads) {
      space = row.workspaceId;
      continue;
    }
    return {
      ok: false,
      error: reads
        ? `${NOT_THERE} Its space is ${row.workspaceId}.`
        : NOT_THERE,
      code: "PROPOSAL_TARGET_SPACE_MISMATCH",
    };
  }
  return { ok: true, workspaceId: space };
}
