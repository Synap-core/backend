/**
 * WHOSE OWN RECORDS A REQUEST TOUCHES — read at filing, so a request about
 * records only their owner reads is that person's alone
 * (`personal-proposal-targets.ts`, @synap/database): nobody else reads its
 * content, nobody else decides it, so its result is written as theirs.
 *
 * What it touches is judged part by part, by each record's own read rule
 * (the access registry's, asked for every other person of the pod):
 *  - a record that exists (a record, a document, a session, a project, a
 *    view, a relation, a role, a channel, an artifact; a track through its
 *    project): its owner's when it lies in no space and nobody but its owner
 *    reads it; one in a space, or one a role, a project or its home space
 *    shares, is read by others and leaves the request as it was;
 *  - a new record: the asker's, unless the request files it for a space (a
 *    space, a home space) where others will read it;
 *  - a record that cannot be read (a missing or foreign id): the asker's.
 *  - pod-wide configuration inside a plan (a kind, a lifecycle, a skill, a
 *    rule… named one by one) is not a record and decides nothing here; any
 *    other plan operation is a record's.
 *
 * A request filed IN a space is judged by the records it takes from where
 * they are NOW: one that takes a private record into a space or a project (a
 * move, a role, a link) is still that record's owner's alone, even when a
 * pod admin runs the space. What it creates in the space is the space's.
 *
 * One person's own records make the whole request theirs. The own records of
 * more than one person make it nobody's to approve (`SEVERAL_PEOPLE`): only
 * refused, as approving would write half of it for each.
 *
 * Returns the person, `SEVERAL_PEOPLE`, `null` when every part is read by
 * others (nobody's alone), or `undefined` when the request is not one this
 * reads. An agent asks for its person. A failed read throws: the filing door
 * files it unread (its person's).
 */

import {
  and,
  artifacts,
  channels,
  db,
  documents,
  drizzleSql,
  entities,
  entityFacets,
  eq,
  focusSessions,
  projects,
  projectTracks,
  relations,
  views,
  mayTouchOwnRecords,
  ne,
  SEVERAL_PEOPLE,
  users,
  type SQL,
} from "@synap/database";
import { isUuid } from "@synap-core/types/property-render";
import { AccessContext, scopedDb } from "../../access/index.js";

type Reader = Pick<typeof db, "select">;

/**
 * One thing the request touches: read by others, one person's own record as
 * it is now, a new record (its space's when filed in one), or a record that
 * could not be read (a missing or foreign id): its asker's, failing closed.
 */
type Part = "shared" | { own: string } | "new" | "unread";

/**
 * Plan operations that change the pod's CONFIGURATION, not a record: they
 * add no part. Every other operation is a record's (read where it names one,
 * else judged as a new record), so an operation this list does not know is
 * never taken for nobody's.
 */
const CONFIG_OPS = new Set([
  "create_skill",
  "create_automation",
  "create_rule",
  "create_playbook",
  "create_workspace",
  "define_kind",
  "declare_lifecycle",
  "create_cell",
  "bind_renderer",
  "update_skill",
  "update_automation",
  "update_rule",
  "update_playbook",
]);

/**
 * The private-record tables a request can name, by target type: the
 * access registry's `ownerPrivate` tables, with their owner and space. A
 * track has no space of its own: it is read through its project.
 */
const RECORD_TABLES = {
  entity: {
    table: entities,
    id: entities.id,
    owner: entities.userId,
    space: entities.workspaceId,
  },
  document: {
    table: documents,
    id: documents.id,
    owner: documents.userId,
    space: documents.workspaceId,
  },
  relation: {
    table: relations,
    id: relations.id,
    owner: relations.userId,
    space: relations.workspaceId,
  },
  facet: {
    table: entityFacets,
    id: entityFacets.id,
    owner: entityFacets.userId,
    space: entityFacets.workspaceId,
  },
  focus_session: {
    table: focusSessions,
    id: focusSessions.id,
    owner: focusSessions.userId,
    space: focusSessions.workspaceId,
  },
  project: {
    table: projects,
    id: projects.id,
    owner: projects.userId,
    space: projects.workspaceId,
  },
  view: {
    table: views,
    id: views.id,
    owner: views.userId,
    space: views.workspaceId,
  },
  channel: {
    table: channels,
    id: channels.id,
    owner: channels.userId,
    space: channels.workspaceId,
  },
  artifact: {
    table: artifacts,
    id: artifacts.id,
    owner: artifacts.userId,
    space: artifacts.workspaceId,
  },
} as const;
type RecordKind = keyof typeof RECORD_TABLES;

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.length > 0 ? v : undefined;
}

/** The payload: a request-shaped envelope keeps it in `data.data`. */
function payloadOf(data: Record<string, unknown>): Record<string, unknown> {
  const inner = data.data;
  return inner && typeof inner === "object" && !Array.isArray(inner)
    ? (inner as Record<string, unknown>)
    : data;
}

/** A new record filed for a space others read? */
function filedForASpace(p: Record<string, unknown>): boolean {
  return [
    p.resolvedWorkspaceId,
    p.resolvedHomeWorkspaceId,
    p.homeWorkspaceId,
    p.targetWorkspaceId,
    p.workspaceId,
  ].some((v) => str(v) !== undefined);
}

/**
 * ONE person's read clause on a record's table (its own read rule, the
 * access registry's). Every person's clause is built here, one call per
 * person ({@link othersReadClauses}): how each person's clause is built is
 * decided in this one place.
 */
function personReadsClause(kind: RecordKind, personId: string): SQL {
  const rule = scopedDb(AccessContext.operator({ userId: personId })).predicate(
    RECORD_TABLES[kind].table
  );
  return rule ? drizzleSql`coalesce((${rule}), false)` : drizzleSql`true`;
}

/** Every one of `people`'s read clause, built one by one (see above). */
function othersReadClauses(kind: RecordKind, people: readonly string[]): SQL[] {
  return people.map((person) => personReadsClause(kind, person));
}

/**
 * An existing record, read where it is NOW: shared when it lies in a space,
 * or when anybody but its owner reads it (every other person's clause ORed
 * in ONE statement, as `readByAll` asks every reader at once,
 * `utils/read-by-all.ts`); else its owner's own. A record that cannot be
 * read is its asker's.
 */
async function recordPart(
  reader: Reader,
  kind: RecordKind,
  id: unknown
): Promise<Part> {
  const recordId = str(id);
  if (!recordId || !isUuid(recordId)) return "unread";
  const t = RECORD_TABLES[kind];
  const [row] = await reader
    .select({ owner: t.owner, space: t.space })
    .from(t.table)
    .where(eq(t.id, recordId))
    .limit(1);
  if (!row || !row.owner) return "unread";
  if (row.space) return "shared";
  const others = await reader
    .select({ id: users.id })
    .from(users)
    .where(and(ne(users.id, row.owner), ne(users.userType, "agent")));
  if (others.length === 0) return { own: row.owner };
  const [seen] = await reader
    .select({
      byOthers: drizzleSql<boolean>`(${drizzleSql.join(
        othersReadClauses(
          kind,
          others.map((o) => o.id)
        ),
        drizzleSql` OR `
      )})`,
    })
    .from(t.table)
    .where(eq(t.id, recordId))
    .limit(1);
  return seen?.byOthers ? "shared" : { own: row.owner };
}

/** A track is read through its project (a track has no space of its own). */
async function trackPart(reader: Reader, id: unknown): Promise<Part> {
  const trackId = str(id);
  if (!trackId || !isUuid(trackId)) return "unread";
  const [row] = await reader
    .select({ projectId: projectTracks.projectId })
    .from(projectTracks)
    .where(eq(projectTracks.id, trackId))
    .limit(1);
  return row?.projectId
    ? recordPart(reader, "project", row.projectId)
    : "unread";
}

/** The record a role is on. */
async function facetEntity(
  reader: Reader,
  facetId: unknown
): Promise<string | undefined> {
  const id = str(facetId);
  if (!id || !isUuid(id)) return undefined;
  const [row] = await reader
    .select({ entityId: entityFacets.entityId })
    .from(entityFacets)
    .where(eq(entityFacets.id, id))
    .limit(1);
  return row?.entityId;
}

/** A new record: its space's when filed for one, else a new private one. */
function newPart(p: Record<string, unknown>): Part {
  return filedForASpace(p) ? "shared" : "new";
}

/** One plan operation's part, or none for configuration. */
async function opPart(
  reader: Reader,
  op: Record<string, unknown>
): Promise<Part | null> {
  const kind = String(op.op ?? "");
  if (CONFIG_OPS.has(kind)) return null;
  switch (kind) {
    case "update_entity":
      return recordPart(reader, "entity", op.entityId);
    case "update_session":
      return recordPart(reader, "focus_session", op.sessionId);
    case "update_view":
      return recordPart(reader, "view", op.viewId);
    default:
      // A create (entity, relation, link, view, session, document, project,
      // track), a removed link, or an operation added after this list: a new
      // record, its space's when it names one.
      return newPart(op);
  }
}

async function partsOf(
  request: {
    targetType: string | null;
    proposalType: string | null;
    targetId: string;
    data: Record<string, unknown>;
  },
  reader: Reader
): Promise<Part[]> {
  const p = payloadOf(request.data);
  // An agent's held writes: records only, each with its own space.
  if (Array.isArray(p.deferredWrites)) {
    return p.deferredWrites.map((w) =>
      str((w as Record<string, unknown>)?.workspaceId) ? "shared" : "new"
    );
  }
  // A plan, a capture graph, an import: part by part.
  if (Array.isArray(p.operations)) {
    const parts: Part[] = [];
    for (const raw of p.operations) {
      const part = await opPart(reader, (raw ?? {}) as Record<string, unknown>);
      if (part) parts.push(part);
    }
    return parts;
  }
  // A pack of record changes: an item that cannot be read is its asker's.
  if (Array.isArray(p.items)) {
    const parts: Part[] = [];
    for (const raw of p.items) {
      const item = (raw ?? {}) as Record<string, unknown>;
      parts.push(await recordPart(reader, "entity", item.id ?? item.ref));
    }
    return parts;
  }
  const create = request.proposalType === "create";
  const target = p.id ?? request.targetId;
  switch (request.targetType) {
    case "entity":
      if (create) return [newPart(p)];
      if (request.proposalType === "merge") {
        return [
          await recordPart(reader, "entity", p.winnerId),
          await recordPart(reader, "entity", p.loserId),
        ];
      }
      return [await recordPart(reader, "entity", target)];
    case "facet": {
      const entityId =
        str(p.entityId) ?? (await facetEntity(reader, p.facetId));
      return [await recordPart(reader, "entity", entityId)];
    }
    case "relation":
    case "link": {
      // It takes the records at its two ends where it puts them.
      const ends = [
        p.sourceEntityId,
        p.targetEntityId,
        p.fromId,
        p.toId,
        p.entityId,
      ].filter((v) => str(v) !== undefined);
      const parts: Part[] = [];
      for (const end of ends)
        parts.push(await recordPart(reader, "entity", end));
      if (!create && request.targetType === "relation") {
        parts.push(await recordPart(reader, "relation", target));
      }
      return parts.length > 0 ? parts : [create ? newPart(p) : "unread"];
    }
    case "whiteboard":
      return [await recordPart(reader, "view", p.viewId ?? target)];
    case "track":
      return create ? [newPart(p)] : [await trackPart(reader, target)];
    case "document":
    case "focus_session":
    case "project":
    case "view":
    case "channel":
    case "artifact":
      return create
        ? [newPart(p)]
        : [await recordPart(reader, request.targetType, target)];
    default:
      return ["unread"];
  }
}

export async function personWhoseOwnRecordsRequestTouches(
  request: {
    workspaceId: string | null;
    targetType: string | null;
    proposalType: string | null;
    targetId: string;
    data: Record<string, unknown>;
    asUserId: string;
  },
  reader: Reader = db
): Promise<string | null | undefined> {
  if (!mayTouchOwnRecords(request)) return undefined;
  const inNoSpace = request.workspaceId === null;
  const parts = await partsOf(request, reader);
  const owners = new Set<string>();
  let askers = false;
  for (const part of parts) {
    if (part === "shared") continue;
    if (part === "new") {
      // In a space, what it creates is the space's.
      if (inNoSpace) askers = true;
    } else if (part === "unread") {
      // A record that cannot be read is its asker's, in a space too.
      askers = true;
    } else owners.add(part.own);
  }
  if (askers) owners.add(await personOf(reader, request.asUserId));
  // Nothing of anybody's own: read, nobody's alone (in a space too, so a
  // request is never left awaiting its reading).
  if (owners.size === 0) return null;
  return owners.size === 1 ? [...owners][0]! : SEVERAL_PEOPLE;
}

/** The person an asker acts for: an agent's person, else themselves. */
async function personOf(reader: Reader, userId: string): Promise<string> {
  const [runner] = await reader
    .select({ userType: users.userType, person: users.createdByUserId })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return runner?.userType === "agent" && runner.person ? runner.person : userId;
}
