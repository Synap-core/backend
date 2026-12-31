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
 * Returns the person, `null` when every part is read by others (nobody's
 * alone), or `undefined` when the request is not one this reads
 * (`touchesOwnRecordsInNoSpace`). An agent asks for its person. A failed
 * read throws: the filing door files it unread (its person's).
 */

import {
  and,
  db,
  entities,
  entityFacets,
  eq,
  ne,
  touchesOwnRecordsInNoSpace,
  users,
} from "@synap/database";
import { isUuid } from "@synap-core/types/property-render";
import { entityReadVisibleWhere } from "../../access/entity-read-floor.js";

type Reader = Pick<typeof db, "select">;

/** One thing the request touches: read by others, or one person's own. */
type Part = "shared" | { own: string } | "asker";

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

/** An existing record: shared when anybody but its owner reads it. */
async function entityPart(reader: Reader, id: unknown): Promise<Part> {
  const entityId = str(id);
  if (!entityId || !isUuid(entityId)) return "asker";
  const [row] = await reader
    .select({ owner: entities.userId, workspaceId: entities.workspaceId })
    .from(entities)
    .where(eq(entities.id, entityId))
    .limit(1);
  if (!row) return "asker";
  if (row.workspaceId) return "shared";
  const others = await reader
    .select({ id: users.id })
    .from(users)
    .where(and(ne(users.id, row.owner), ne(users.userType, "agent")));
  for (const { id: other } of others) {
    const [seen] = await reader
      .select({ id: entities.id })
      .from(entities)
      .where(and(eq(entities.id, entityId), entityReadVisibleWhere(other)))
      .limit(1);
    if (seen) return "shared";
  }
  return { own: row.owner };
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
      str((w as Record<string, unknown>)?.workspaceId) ? "shared" : "asker"
    );
  }
  // A plan, a capture graph, an import: part by part.
  if (Array.isArray(p.operations)) {
    const parts: Part[] = [];
    for (const raw of p.operations) {
      const op = (raw ?? {}) as Record<string, unknown>;
      if (op.op === "create_entity") {
        parts.push(filedForASpace(op) ? "shared" : "asker");
      } else if (op.op === "update_entity") {
        parts.push(await entityPart(reader, op.entityId));
      } else if (RECORD_OPS.has(String(op.op))) {
        parts.push("asker");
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
      return [filedForASpace(p) ? "shared" : "asker"];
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
    return [filedForASpace(p) ? "shared" : "asker"];
  }
  return ["asker"];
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
  if (!touchesOwnRecordsInNoSpace(request)) return undefined;
  const parts = await partsOf(request, reader);
  const owners = new Set<string>();
  let asker = false;
  for (const part of parts) {
    if (part === "shared") continue;
    if (part === "asker") asker = true;
    else owners.add(part.own);
  }
  if (!asker && owners.size === 0) return null;
  // One owner, and nothing new of the asker's: that owner's.
  if (!asker && owners.size === 1) return [...owners][0]!;
  const [runner] = await reader
    .select({ userType: users.userType, person: users.createdByUserId })
    .from(users)
    .where(eq(users.id, request.asUserId))
    .limit(1);
  return runner?.userType === "agent" && runner.person
    ? runner.person
    : request.asUserId;
}
