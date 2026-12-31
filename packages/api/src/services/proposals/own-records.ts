/**
 * WHOSE OWN RECORDS A REQUEST IN NO SPACE TOUCHES — read at filing, so a
 * request about records only their owner reads is that person's alone
 * (`personal-proposal-targets.ts`, @synap/database): nobody else reads its
 * content, nobody else decides it, so its result is written as theirs.
 *
 * What it touches is judged part by part, by the read rule itself:
 *  - a record that exists: its owner's when nobody but its owner reads it
 *    today (`entityReadVisibleWhere`, asked for every other person of the
 *    pod); a record in a space, or one a role, a project or its home space
 *    shares, is read by others and leaves the request as it was;
 *  - a new record: the asker's, unless the request files it for a space (a
 *    space, a home space) where others will read it;
 *  - anything else of an owner-private table in no space (a link, a
 *    document, a session, a view…): the asker's. When it cannot be known
 *    before the write who would read it, it is the asker's: the safe answer.
 *  - pod-wide configuration (a kind, a lifecycle, a skill, a rule…) inside a
 *    plan is not a record and decides nothing here.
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
  db,
  drizzleSql,
  entities,
  entityFacets,
  eq,
  mayTouchOwnRecords,
  ne,
  SEVERAL_PEOPLE,
  users,
  type SQL,
} from "@synap/database";
import { isUuid } from "@synap-core/types/property-render";
import { entityReadVisibleWhere } from "../../access/entity-read-floor.js";

type Reader = Pick<typeof db, "select">;

/**
 * One thing the request touches: read by others, one person's own record as
 * it is now, a new record, or something whose readers cannot be known before
 * the write.
 */
type Part = "shared" | { own: string } | "new" | "unknown";

/** Plan operations that write a record (the rest is configuration). */
const RECORD_OPS = new Set([
  "create_relation",
  "create_view",
  "create_session",
  "create_document",
  "create_project",
  "create_link",
  "create_track",
  "update_session",
  "remove_link",
  "update_view",
]);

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
 * ONE person's read clause on `entities` (the record read rule). Every
 * person's clause is built here, one call per person
 * ({@link othersReadClauses}): how each person's clause is built is decided in
 * this one place.
 */
function personReadsEntityClause(personId: string): SQL {
  return drizzleSql`coalesce((${entityReadVisibleWhere(personId)}), false)`;
}

/** Every one of `people`'s read clause, built one by one (see the seam above). */
function othersReadClauses(people: readonly string[]): SQL[] {
  return people.map(personReadsEntityClause);
}

/**
 * An existing record: shared when anybody but its owner reads it, every
 * other person's clause ORed in ONE statement (as `readByAll` asks every
 * reader at once, `utils/read-by-all.ts`).
 */
async function entityPart(reader: Reader, id: unknown): Promise<Part> {
  const entityId = str(id);
  if (!entityId || !isUuid(entityId)) return "unknown";
  const [row] = await reader
    .select({ owner: entities.userId, workspaceId: entities.workspaceId })
    .from(entities)
    .where(eq(entities.id, entityId))
    .limit(1);
  if (!row) return "unknown";
  if (row.workspaceId) return "shared";
  const others = await reader
    .select({ id: users.id })
    .from(users)
    .where(and(ne(users.id, row.owner), ne(users.userType, "agent")));
  if (others.length === 0) return { own: row.owner };
  const [seen] = await reader
    .select({
      byOthers: drizzleSql<boolean>`(${drizzleSql.join(
        othersReadClauses(others.map((o) => o.id)),
        drizzleSql` OR `
      )})`,
    })
    .from(entities)
    .where(eq(entities.id, entityId))
    .limit(1);
  return seen?.byOthers ? "shared" : { own: row.owner };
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
      const op = (raw ?? {}) as Record<string, unknown>;
      if (op.op === "create_entity") {
        parts.push(filedForASpace(op) ? "shared" : "new");
      } else if (op.op === "update_entity") {
        parts.push(await entityPart(reader, op.entityId));
      } else if (RECORD_OPS.has(String(op.op))) {
        parts.push("unknown");
      }
    }
    return parts;
  }
  // A pack of record changes.
  if (Array.isArray(p.items)) {
    const parts: Part[] = [];
    for (const raw of p.items) {
      const item = (raw ?? {}) as Record<string, unknown>;
      parts.push(await entityPart(reader, item.id ?? item.ref));
    }
    return parts;
  }
  if (request.targetType === "entity") {
    if (request.proposalType === "create") {
      return [filedForASpace(p) ? "shared" : "new"];
    }
    if (request.proposalType === "merge") {
      return [
        await entityPart(reader, p.winnerId),
        await entityPart(reader, p.loserId),
      ];
    }
    return [await entityPart(reader, p.id ?? request.targetId)];
  }
  if (request.targetType === "facet") {
    const entityId = str(p.entityId) ?? (await facetEntity(reader, p.facetId));
    return [await entityPart(reader, entityId)];
  }
  if (request.targetType === "project" && request.proposalType === "create") {
    return [filedForASpace(p) ? "shared" : "new"];
  }
  // A link or a relation takes the records at its two ends where it puts them.
  if (request.targetType === "relation" || request.targetType === "link") {
    const ends = [
      p.sourceEntityId,
      p.targetEntityId,
      p.fromId,
      p.toId,
      p.entityId,
    ].filter((v) => str(v) !== undefined);
    const parts: Part[] = ["unknown"];
    for (const end of ends) parts.push(await entityPart(reader, end));
    return parts;
  }
  return ["unknown"];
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
    if (part === "new" || part === "unknown") {
      // In a space, what it creates is the space's, and what cannot be read
      // is judged as it was before this rule.
      if (inNoSpace) askers = true;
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
