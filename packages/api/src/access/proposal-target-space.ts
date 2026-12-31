/**
 * WHERE A REQUEST FILED FROM CALLER DATA BELONGS (`POST /api/hub/proposals`).
 *
 * A space reads requests about its own things only. So the target's own row
 * says where its request is filed (its space, or none), whatever space the
 * caller names; the caller's space places only what a CREATE makes, and the
 * kinds that have no row of their own here (a capability, a send).
 *
 * The caller reads the target when their person does AND their key's grant
 * does. One that is not there and one they may not read get one answer.
 */
import {
  and,
  artifacts,
  automations,
  channels,
  db,
  documents,
  entities,
  entityFacets,
  eq,
  focusSessions,
  playbooks,
  projects,
  projectTracks,
  relations,
  views,
} from "@synap/database";
import { isUuid } from "@synap-core/types/property-render";
import { readByAll } from "../utils/read-by-all.js";
import { AccessContext } from "./context.js";
import { grantReadPredicate } from "./grant-read.js";
import { scopedDb } from "./scoped-db.js";

/** The kinds kept in a space, each with its table. */
const PLACED = {
  entity: entities,
  document: documents,
  view: views,
  whiteboard: views,
  focus_session: focusSessions,
  session: focusSessions,
  channel: channels,
  project: projects,
  relation: relations,
  link: relations,
  facet: entityFacets,
  entity_facet: entityFacets,
  artifact: artifacts,
  playbook: playbooks,
  automation: automations,
} as const;
type PlacedKind = keyof typeof PLACED;

export type TargetSpaceVerdict =
  | { ok: true; workspaceId: string | null }
  | {
      ok: false;
      status: 400 | 404;
      error: string;
      code: "PROPOSAL_TARGET_NOT_FOUND" | "PROPOSAL_TARGET_UNRESOLVED";
    };

const NOT_FOUND: TargetSpaceVerdict = {
  ok: false,
  status: 404,
  error: "The target of this request was not found.",
  code: "PROPOSAL_TARGET_NOT_FOUND",
};
const unresolved = (why: string): TargetSpaceVerdict => ({
  ok: false,
  status: 400,
  error: `The target of this request cannot be resolved: ${why}`,
  code: "PROPOSAL_TARGET_UNRESOLVED",
});

type Row = { workspaceId: string | null; readable: boolean };

/** Where a thing is kept and whether this person reads it; null: not there. */
async function placeOf(
  kind: PlacedKind,
  id: string,
  userId: string
): Promise<Row | null> {
  const table = PLACED[kind];
  const [row] = await db
    .select({ workspaceId: table.workspaceId })
    .from(table)
    .where(eq(table.id, id))
    .limit(1);
  if (!row) return null;
  // A document and a session are read by their own doors' rules.
  const own =
    table === documents
      ? "document"
      : table === focusSessions
        ? "session"
        : null;
  if (own) {
    const read = await readByAll(own, [id], [userId]);
    const [granted] = await db
      .select({ id: table.id })
      .from(table)
      .where(and(eq(table.id, id), grantReadPredicate(table, userId)))
      .limit(1);
    return {
      workspaceId: row.workspaceId,
      readable: read.has(id) && Boolean(granted),
    };
  }
  const [read] = await db
    .select({ id: table.id })
    .from(table)
    .where(
      and(
        eq(table.id, id),
        scopedDb(AccessContext.operator({ userId })).predicate(table)
      )
    )
    .limit(1);
  return { workspaceId: row.workspaceId, readable: Boolean(read) };
}

function payloadOf(data: Record<string, unknown>): Record<string, unknown> {
  const nested = data.data;
  return nested && typeof nested === "object" && !Array.isArray(nested)
    ? (nested as Record<string, unknown>)
    : data;
}

/** Where to file the request, or why it cannot be filed. */
export async function proposalTargetSpace(input: {
  targetType: string;
  targetId: string;
  /** What the request does to its target (`create`, `update`…). */
  action: string;
  data: Record<string, unknown>;
  /** The space the caller named, if any. */
  workspaceId: string | null;
  /** The person the caller files for. */
  userId: string;
}): Promise<TargetSpaceVerdict> {
  const named = { ok: true, workspaceId: input.workspaceId } as const;
  const payload = payloadOf(input.data);
  // Only a create names what does not exist yet.
  const makes = input.action === "create";

  let kind: PlacedKind;
  let ids: string[];
  if (input.targetType === "track") {
    // A goal is kept where its project is, and read with it.
    if (!isUuid(input.targetId))
      return makes ? named : unresolved("targetId is not an id.");
    const [track] = await db
      .select({ projectId: projectTracks.projectId })
      .from(projectTracks)
      .where(eq(projectTracks.id, input.targetId))
      .limit(1);
    if (!track) return makes ? named : NOT_FOUND;
    if (!track.projectId) return NOT_FOUND;
    kind = "project";
    ids = [track.projectId];
  } else if (Object.hasOwn(PLACED, input.targetType)) {
    kind = input.targetType as PlacedKind;
    // An update applies to the record its change names, else to the target.
    ids = [
      ...new Set([
        input.targetId,
        ...(typeof payload.id === "string" ? [payload.id] : []),
      ]),
    ];
  } else return named;

  const spaces = new Set<string | null>();
  for (const id of ids) {
    if (!isUuid(id)) {
      if (makes) continue;
      return unresolved("targetId is not an id.");
    }
    const row = await placeOf(kind, id, input.userId);
    if (row) {
      if (!row.readable) return NOT_FOUND;
      spaces.add(row.workspaceId);
      continue;
    }
    if (makes) continue;
    // A role put on a record: the role is new, the record is its place.
    const record = payload.entityId;
    if (
      PLACED[kind] === entityFacets &&
      typeof record === "string" &&
      isUuid(record)
    ) {
      const on = await placeOf("entity", record, input.userId);
      if (!on?.readable) return NOT_FOUND;
      spaces.add(on.workspaceId);
      continue;
    }
    return NOT_FOUND;
  }
  if (spaces.size > 1)
    return unresolved("it names two things kept in different spaces.");
  const [space] = spaces;
  return space === undefined ? named : { ok: true, workspaceId: space };
}
