/**
 * THE ROLE FACT DOOR: what a newly attached role says is owed in the insert's
 * own transaction, so the role and its facts commit together or not at all.
 *
 * `FacetRepository.attach()` is THE door every role attach goes through (the
 * facet router, capture's and a sync's upsert, the role adapter of
 * `EntityRepository.create`, the proposal materializer, the entity merge, the
 * team-person bridge), so the facts are owed there, once per NEW row, and no
 * caller owes them again.
 *
 * The owe is INJECTED (@synap/database cannot import @synap/events): @synap/api
 * registers it at boot (`registerRoleAttachFacts`, `setup-event-broadcasting.ts`).
 * Unregistered (scripts, backfills) an attach owes nothing: a backfill
 * attaching a thousand roles must not start a thousand processes.
 */
import { is } from "drizzle-orm";
import { PgTransaction } from "drizzle-orm/pg-core";
import type { EntityFacet } from "../schema/entity-facets.js";
import type { MessageFactTx } from "./emit-message-event.js";
import { holdsNotices, sendOrHoldNotice } from "./request-write-context.js";

/** What the caller knows that the facet row cannot carry. All optional. */
export interface FacetAttachContext {
  sessionId?: string | null;
  /**
   * `"sync"`: a bulk mirror. `"merge"`: a role MOVED onto the surviving entity
   * of a merge — not a new role. Event automations skip both unless a rule
   * opts in (`AUTOMATION_ORIGIN_OPT_INS`, the matcher); listeners still see it.
   */
  origin?: "sync" | "merge";
  /**
   * The id and time the attach fact is owed under, when its door also writes
   * the fact's one `events` row itself (the delivery adopts it).
   */
  fact?: { id: string; at: Date };
  /**
   * Who attached the role, when it is not the row's own author: a merge moves
   * a role another person or agent gave. Default: the row's.
   */
  by?: { userId: string; agentUserId?: string | null };
  /** Automation chain tracking (cycle guard) — opaque here. */
  automationContext?: unknown;
  entityTitle?: string | null;
  contextEntityTitle?: string | null;
  /**
   * The caller's governance lens: the workspace the fan-out names when the
   * facet itself is pod-wide (webhooks and the parent refresh land there). The
   * automation matcher is told the facet is pod-wide (`podWideSubject`) and
   * matches beyond this lens too, so a shared role attached from one space
   * reaches the rules of every space the actor can reach.
   */
  fallbackWorkspaceId?: string | null;
  /**
   * ONE bulk run (an import, a capture graph apply) attaching many roles. It
   * rides the attach event as `data.batchId`, so a propose-mode activator
   * files ONE proposal for the whole batch instead of one per record.
   */
  batchId?: string | null;
}

export interface FacetAttachedEvent {
  facet: EntityFacet;
  /** The role's slug: the owe reads nothing, it writes in an open transaction. */
  profileSlug: string;
  userId: string;
  context?: FacetAttachContext;
}

export interface FacetFactDoor {
  /** Owe the attach's facts in `tx`. Throws on failure: the attach rolls back. */
  owe(tx: MessageFactTx, event: FacetAttachedEvent): Promise<unknown>;
  /** Deliver what `owe` returned, after the commit. Never throws. */
  dispatch(owed: unknown): Promise<unknown>;
}

let door: FacetFactDoor | null = null;

/** Wired once at boot by @synap/api. Last registration wins. */
export function registerFacetFactDoor(next: FacetFactDoor | null): void {
  door = next;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- any drizzle handle (db / tx / pglite)
type AnyDb = any;

/**
 * Insert a role with what it says in ONE transaction (a savepoint inside a
 * caller's), then deliver. Inside a transaction that holds its notices the
 * delivery waits for the commit; inside any other the outbox listener does it,
 * because a dispatch there would wait on a row nobody else can see yet.
 */
export async function insertOwingAttach(
  on: AnyDb,
  insert: (tx: AnyDb) => Promise<FacetAttachedEvent>
): Promise<EntityFacet> {
  const owing = door;
  const inTransaction: boolean = is(on, PgTransaction);
  const write = async (tx: AnyDb) => {
    const event = await insert(tx);
    return { facet: event.facet, owed: await owing?.owe(tx, event) };
  };
  // A role already there is a refused insert the caller recovers from: in a
  // caller's transaction only a savepoint leaves that transaction usable.
  const { facet, owed } =
    owing || inTransaction ? await on.transaction(write) : await write(on);
  if (owing && (holdsNotices() || !inTransaction)) {
    await sendOrHoldNotice(() => owing.dispatch(owed));
  }
  return facet;
}
