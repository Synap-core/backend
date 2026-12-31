/**
 * WHERE A REQUEST FILED FROM CALLER DATA BELONGS (`POST /api/hub/proposals`).
 *
 * A space reads requests about its own things only. So the target's own row
 * says where its request is filed (its space, or none), whatever space the
 * caller names. A person's own skill or kind is in no space; a space's
 * settings are that space's. The caller's space places only what is new there:
 * what a CREATE makes, a run of something the whole pod shares, and a request
 * that is one person's alone by its type (a send), whatever space it names.
 * Any other kind has no place to read, so it is filed in no space.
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
  personalities,
  personalRequestOwner,
  profiles,
  propertyDefs,
  relationDefs,
  relations,
  secrets,
  playbookRuns,
  skills,
  tools,
  views,
  widgetDefinitions,
  workspaces,
} from "@synap/database";
import { isUuid } from "@synap-core/types/property-render";
import type { AnyPgColumn, PgTable } from "drizzle-orm/pg-core";
import { visibleSkillsWhere } from "../services/skills/visibility.js";
import { readByAll } from "../utils/read-by-all.js";
import { isOwnSetting } from "../services/proposals/own-records.js";
import { userVisibleWhere } from "../utils/user-visible-where.js";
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
  tool: tools,
  cell: widgetDefinitions,
  widget: widgetDefinitions,
  relation_def: relationDefs,
  playbook_run: playbookRuns,
  secret: secrets,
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

type Row = {
  workspaceId: string | null;
  readable: boolean;
  /** One person's own, not the pod's. */
  own?: boolean;
};

/** Where a thing is kept and whether this person reads it; null: not there. */
async function placeOf(
  kind: PlacedKind,
  id: string,
  userId: string
): Promise<Row | null> {
  // One plain shape: a read over any kind is typed once.
  const table = PLACED[kind] as PgTable & {
    id: AnyPgColumn;
    workspaceId: AnyPgColumn;
  };
  const [row] = await db
    .select({ workspaceId: table.workspaceId })
    .from(table)
    .where(eq(table.id, id))
    .limit(1);
  if (!row) return null;
  const workspaceId = row.workspaceId as string | null;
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
    return { workspaceId, readable: read.has(id) && Boolean(granted) };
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
  return { workspaceId, readable: Boolean(read) };
}

/** A row that may be one person's own: its person, its space, who reads it. */
async function skillPlace(id: string, userId: string): Promise<Row | null> {
  const [row] = await db
    .select({ workspaceId: skills.workspaceId, scope: skills.scope })
    .from(skills)
    .where(eq(skills.id, id))
    .limit(1);
  if (!row) return null;
  const [read] = await db
    .select({ id: skills.id })
    .from(skills)
    .where(
      and(
        eq(skills.id, id),
        visibleSkillsWhere(userId, undefined, {
          allSpaces: true,
          includeExpired: true,
        })
      )
    )
    .limit(1);
  const own = await isOwnSetting("skill", id);
  return {
    workspaceId: own ? null : row.workspaceId,
    readable: Boolean(read),
    own,
  };
}

async function readsSpace(id: string, userId: string): Promise<boolean> {
  const [read] = await db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(and(eq(workspaces.id, id), userVisibleWhere(workspaces.id, userId)))
    .limit(1);
  return Boolean(read);
}

async function kindPlace(id: string, userId: string): Promise<Row | null> {
  const [row] = await db
    .select({
      workspaceId: profiles.workspaceId,
      scope: profiles.scope,
      userId: profiles.userId,
    })
    .from(profiles)
    .where(eq(profiles.id, id))
    .limit(1);
  if (!row) return null;
  if (await isOwnSetting("profile", id))
    return { workspaceId: null, readable: row.userId === userId, own: true };
  return {
    workspaceId: row.workspaceId,
    readable: !row.workspaceId || (await readsSpace(row.workspaceId, userId)),
  };
}

/** The configuration kinds the access registry does not read, each its way. */
const CONFIG: Record<
  string,
  (id: string, userId: string) => Promise<Row | null>
> = {
  skill: skillPlace,
  // A saved capability is a skill, or a tool.
  capability: async (id, userId) =>
    (await skillPlace(id, userId)) ?? placeOf("tool", id, userId),
  profile: kindPlace,
  property_def: async (id, userId) => {
    const [row] = await db
      .select({
        workspaceId: propertyDefs.workspaceId,
        profileId: propertyDefs.profileId,
      })
      .from(propertyDefs)
      .where(eq(propertyDefs.id, id))
      .limit(1);
    if (!row) return null;
    // A field with no space of its own is where its kind is.
    if (!row.workspaceId && row.profileId)
      return kindPlace(row.profileId, userId);
    return {
      workspaceId: row.workspaceId,
      readable: !row.workspaceId || (await readsSpace(row.workspaceId, userId)),
    };
  },
  personality: async (id, userId) => {
    const [row] = await db
      .select({
        scope: personalities.scope,
        ownerUserId: personalities.ownerUserId,
      })
      .from(personalities)
      .where(eq(personalities.id, id))
      .limit(1);
    if (!row) return null;
    const own = await isOwnSetting("personality", id);
    return {
      workspaceId: null,
      readable: !own || row.ownerUserId === userId,
      own,
    };
  },
  workspace: async (id, userId) => {
    const [row] = await db
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(eq(workspaces.id, id))
      .limit(1);
    return row
      ? { workspaceId: row.id, readable: await readsSpace(id, userId) }
      : null;
  },
};
CONFIG.workspaces = CONFIG.workspace!;

function payloadOf(data: Record<string, unknown>): Record<string, unknown> {
  const nested = data.data;
  return nested && typeof nested === "object" && !Array.isArray(nested)
    ? (nested as Record<string, unknown>)
    : data;
}

/** Where to file the request, or why it cannot be filed. */
export async function proposalTargetSpace(input: {
  targetType: string;
  proposalType: string;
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

  // One person's alone by its type: no space reads it, whichever it names.
  const personal = personalRequestOwner({
    targetType: input.targetType,
    proposalType: input.proposalType,
    data: { actsWithAccountOf: null },
    workspaceId: input.workspaceId,
    subjectUserId: input.userId,
    createdBy: input.userId,
  });
  if (personal !== undefined) return named;

  if (Object.hasOwn(CONFIG, input.targetType)) {
    // A run names its skill; an edit, the thing or its payload's id.
    const id = [payload.skillId, payload.id].find(
      (v): v is string => typeof v === "string"
    );
    const ids = new Set(
      [input.targetId, id].filter((v): v is string => v !== undefined)
    );
    const spaces = new Set<string | null>();
    for (const one of ids) {
      const row = isUuid(one)
        ? await CONFIG[input.targetType]!(one, input.userId)
        : null;
      if (row && !row.readable) return NOT_FOUND;
      if (!row) {
        if (makes) continue;
        return isUuid(one) ? NOT_FOUND : unresolved("targetId is not an id.");
      }
      // A run is new work: of a thing the whole pod shares, where it is asked.
      const sharedRun = input.action === "run" && !row.workspaceId && !row.own;
      spaces.add(sharedRun ? input.workspaceId : row.workspaceId);
    }
    if (spaces.size > 1)
      return unresolved("it names two things kept in different spaces.");
    const [space] = spaces;
    return space === undefined ? named : { ok: true, workspaceId: space };
  }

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
  } else return makes ? named : { ok: true, workspaceId: null };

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
