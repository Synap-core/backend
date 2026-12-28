/**
 * THE RELATION WRITES THAT SAVED A ROW AND ONLY ECHOED OWE THEIR FACT.
 *
 * `RelationRepository.create` / `delete` append a repository echo
 * (`relation.<action>.completed`) that drives realtime, SSE and peer sync and
 * reaches no reactor. A door that wrote through it alone (a share's
 * `visible_to` edge, `relations.createMany`, a capture's fallback edge, a
 * cell's link) never told the automations, webhooks or search that a relation
 * changed, though the catalog promises its type fans out.
 *
 * These two functions are the same write the relation door makes
 * (`relation-writer.ts`), for the doors that hold no governance of their own
 * here: the row, `oweEvent` (`delivery: "full"`) in ONE transaction, the echo
 * held to the commit and appended under the fact's id and time (so the
 * delivery adopts it: ONE `events` row), then `dispatchOwed`. A rollback owes
 * and echoes nothing.
 *
 * The fact carries the keys the relation door's carries: `relationType`,
 * `fromEntityId`, `toEntityId` (a cell's edge names `fromCellId` instead of
 * a source entity). `origin` is the door's own (`resolveFanOutOrigin`): a
 * sync's or an approved import's edge keeps the skip rules the reactors
 * already have.
 */
import { randomUUID } from "node:crypto";
import {
  getDb,
  RelationRepository,
  type EventRepository,
} from "@synap/database";
import { dispatchOwed, oweEvent } from "@synap/events";
import { resolveFanOutOrigin } from "../../utils/fan-out-origin.js";
import { commitEntityWrite, echoAs } from "../entities/entity-fact.js";

type CreateRelationData = Parameters<RelationRepository["create"]>[0];
type CreateRelationOpts = Parameters<RelationRepository["create"]>[2];

/** Who and what a relation fact names beside the edge itself. */
export interface RelationFactActor {
  /** The person acting (the fact's user). */
  actingUserId: string;
  agentUserId?: string | null;
  sessionId?: string | null;
  /** The fan-out's origin: a sync's or an import's edge. */
  origin?: "sync" | "merge";
  /** The proposal that authorized the edge: an approved sync import is `origin: "sync"`. */
  proposalId?: string | null;
}

async function originOf(actor: RelationFactActor) {
  return resolveFanOutOrigin({
    origin: actor.origin,
    proposalId: actor.proposalId,
    subjectType: "relation",
  });
}

/** The echo, appended under the fact's id and time, carrying the fact's filter keys. */
function relationEcho(
  events: EventRepository,
  type: "relation.create.completed" | "relation.delete.completed",
  fact: { id: string; at: Date },
  keys: Record<string, unknown>
): EventRepository {
  const shared = echoAs(events, type, fact);
  return {
    append: (event: Parameters<EventRepository["append"]>[0]) =>
      shared.append(
        event.type === type
          ? {
              ...event,
              data: {
                ...(event.data as Record<string, unknown> | undefined),
                ...keys,
              },
            }
          : event
      ),
  } as unknown as EventRepository;
}

function edgeKeys(edge: {
  type: string;
  sourceEntityId?: string | null;
  targetEntityId?: string | null;
  sourceCellId?: string | null;
}): Record<string, unknown> {
  return {
    relationType: edge.type,
    ...(edge.sourceEntityId ? { fromEntityId: edge.sourceEntityId } : {}),
    ...(edge.sourceCellId ? { fromCellId: edge.sourceCellId } : {}),
    ...(edge.targetEntityId ? { toEntityId: edge.targetEntityId } : {}),
  };
}

/** Write a relation and owe its `relation.create` fact, then deliver it. */
export async function createRelationOwing(
  data: CreateRelationData,
  actor: RelationFactActor,
  opts?: CreateRelationOpts
): Promise<Awaited<ReturnType<RelationRepository["create"]>>> {
  const database = await getDb();
  const fact = { id: randomUUID(), at: new Date() };
  const keys = edgeKeys(data);
  const origin = await originOf(actor);
  const committed = await commitEntityWrite(database, async (tx, events) => {
    const row = await new RelationRepository(
      tx,
      relationEcho(events, "relation.create.completed", fact, keys)
    ).create(data, actor.actingUserId, opts);
    const owed = await oweEvent(tx, {
      id: fact.id,
      at: fact.at,
      subjectType: "relation",
      action: "create",
      subjectId: row.id,
      userId: actor.actingUserId,
      agentUserId: actor.agentUserId ?? null,
      workspaceId: data.workspaceId ?? null,
      sessionId: actor.sessionId ?? null,
      ...(origin ? { origin } : {}),
      data: keys,
      delivery: "full",
    });
    return { row, owed };
  });
  await committed.afterCommit();
  await dispatchOwed(committed.result.owed);
  return committed.result.row;
}

/**
 * Delete a relation and owe its `relation.delete` fact, then deliver it.
 * `ownerUserId` is the edge's owner (the repository deletes by id and owner).
 */
export async function deleteRelationOwing(
  edge: {
    id: string;
    ownerUserId: string;
    type: string;
    sourceEntityId?: string | null;
    targetEntityId?: string | null;
    workspaceId?: string | null;
  },
  actor: RelationFactActor
): Promise<void> {
  const database = await getDb();
  const fact = { id: randomUUID(), at: new Date() };
  const keys = edgeKeys(edge);
  const origin = await originOf(actor);
  const committed = await commitEntityWrite(database, async (tx, events) => {
    await new RelationRepository(
      tx,
      relationEcho(events, "relation.delete.completed", fact, keys)
    ).delete(edge.id, edge.ownerUserId);
    return oweEvent(tx, {
      id: fact.id,
      at: fact.at,
      subjectType: "relation",
      action: "delete",
      subjectId: edge.id,
      userId: actor.actingUserId,
      agentUserId: actor.agentUserId ?? null,
      workspaceId: edge.workspaceId ?? null,
      sessionId: actor.sessionId ?? null,
      ...(origin ? { origin } : {}),
      data: keys,
      delivery: "full",
    });
  });
  await committed.afterCommit();
  await dispatchOwed(committed.result);
}
