/**
 * THE ENTITY DOORS OWE THEIR FACTS (durable events E-gamma, plan W-c).
 *
 * `entities.create`, `update`, `delete` and `restore` write their row and
 * OWE its fact (`oweEvent`, `delivery: "full"`) in ONE transaction, then
 * deliver it after the commit (`dispatchOwed`); the outbox sweeper delivers
 * what that misses. Before, the row committed first and its fact followed
 * fire-and-forget: a crash or a queue outage lost
 * the fact, and the automations, webhooks and search index never heard of
 * the write.
 *
 * ONE `events` ROW PER FACT. A create or an update went through
 * `EntityRepository`, whose echo (`emitCompleted`) appended an
 * `entity.<action>.completed` row on the shared repository (the SSE,
 * Socket.IO and peer-sync push) BESIDE the door's audit row of the same
 * type: two rows of one fact. The echo is now appended under the owed
 * fact's id and time (`entityFactReceipt`), so the delivery adopts it and
 * appends nothing more, and it carries what the audit row carried: the
 * space, the session, the acting agent, the agent flag, the proposal the
 * write went through, the correlation, the app, and the audit row's own
 * data keys (`profileSlug`, `global`). It stays the push the open pages
 * live on: the echo is the only producer of `entity:created` /
 * `entity:updated` (as #2032 found for the config doors).
 *
 * A delete or a restore has no repository echo: its audit row is written
 * under the owed id after the commit, as before, and the delivery adopts it.
 *
 * A ROLLBACK OWES AND ECHOES NOTHING: the echo is held (`holdEchoes`) and the
 * repository's other notices too (`holdNoticesUntilCommit`: the role
 * attach's fan-out), released only after the commit (`commitEntityWrite`).
 */
import {
  eventRepository,
  getRequestGrant,
  holdEchoes,
  holdNoticesUntilCommit,
  type EchoReceipt,
  type EventRepository,
} from "@synap/database";
import type { SynapEventSource } from "@synap-core/core";
import { createLogger } from "@synap-core/core";
import { randomUUID } from "node:crypto";

const logger = createLogger({ module: "entity-fact" });

/**
 * On a create's log row: an AI key that names no agent wrote it. Without it the
 * row reads as a person's own (no agent, no app), and a status born there would
 * pass for a person's word (`fitting-start.ts`).
 */
export const UNNAMED_AI_WRITE = "unnamedAiWrite";

/** Who and what an entity fact names, as its door's audit row did. */
export interface EntityFactActor {
  /** The governance lens: the `workspace_id` column of the fact's row. */
  workspaceId?: string | null;
  sessionId?: string | null;
  agentUserId?: string | null;
  proposalId?: string | null;
  correlationId?: string | null;
  /** The keys the audit row carried beside the record (`profileSlug`...). */
  data?: Record<string, unknown>;
}

/**
 * The receipt of one entity fact: the repository echo is appended under it,
 * and the owed fact takes its id and time (`owedOfReceipt`), so the echo IS
 * the fact's one `events` row.
 */
export function entityFactReceipt(actor: EntityFactActor): EchoReceipt {
  return {
    id: randomUUID(),
    at: new Date(),
    workspaceId: actor.workspaceId ?? null,
    sessionId: actor.sessionId ?? null,
    agentUserId: actor.agentUserId ?? null,
    correlationId: actor.correlationId ?? null,
    appId: getRequestGrant()?.clientId ?? null,
    proposalId: actor.proposalId ?? null,
    // As the audit row it replaces (`auditLog`): an agent's write is flagged
    // an agent's, so the daily write ceiling still counts it.
    ...(actor.agentUserId ? { isAgent: true } : {}),
    ...(actor.data ? { data: actor.data } : {}),
  };
}

/** The owed fact's own columns, from the same receipt as its echo. */
export function owedOfReceipt(receipt: EchoReceipt): {
  id: string;
  at: Date;
  agentUserId: string | null;
  sessionId: string | null;
} {
  return {
    id: receipt.id,
    at: receipt.at,
    agentUserId: receipt.agentUserId ?? null,
    sessionId: receipt.sessionId ?? null,
  };
}

/**
 * The change an `entity.update` fact carries, flat, under the catalog's filter
 * keys: `changedKeys`, `changed.<key>`, `previous.<key>` and the new values.
 */
export function changedPropertiesData(
  before: Record<string, unknown>,
  changed: Record<string, unknown>
): Record<string, unknown> {
  const keys = Object.keys(changed);
  return {
    changedKeys: keys,
    ...Object.fromEntries(keys.map((k) => [`changed.${k}`, true])),
    ...Object.fromEntries(
      keys.map((k) => [`previous.${k}`, before[k] ?? null])
    ),
    ...changed,
  };
}

/** The keys of `patch` whose value differs from what the record holds. */
export function changedKeysOf(
  before: Record<string, unknown>,
  patch: Record<string, unknown>
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(patch).filter(
      ([k, v]) => (before[k] ?? null) !== (v ?? null)
    )
  );
}

/**
 * An event repository that appends the echo of `type` under the owed fact's id
 * and time: for a repository whose write takes no receipt, so its echo is still
 * the fact's one `events` row.
 */
export function echoAs(
  target: EventRepository,
  type: string,
  fact: { id: string; at: Date }
): EventRepository {
  return {
    append: (event: Parameters<EventRepository["append"]>[0]) =>
      target.append(
        event.type === type
          ? { ...event, id: fact.id, timestamp: fact.at }
          : event
      ),
  } as unknown as EventRepository;
}

/** The columns and keys a door's log row would have carried beside the record. */
export type EchoRow = EchoReceipt & { source?: SynapEventSource };

/**
 * `echoAs` for a door whose echo must be the fact's WHOLE `events` row, where
 * the repository call takes no receipt, or the row is known only after it (a
 * sync landing's chain): the echo of `type` takes every column and key of
 * `row()`. `row` is read when the echo is APPENDED, so under `holdEchoes` /
 * `holdNoticesUntilCommit` the write fills it in its transaction, once the
 * fact is owed. Null: the echo is appended as the repository built it. The
 * record's own keys win over the row's.
 */
export function echoAsRow(
  target: EventRepository,
  type: string,
  row: () => EchoRow | null
): EventRepository {
  return {
    append: (event: Parameters<EventRepository["append"]>[0]) => {
      const fact = event.type === type ? row() : null;
      if (!fact) return target.append(event);
      return target.append({
        ...event,
        id: fact.id,
        timestamp: fact.at,
        ...(fact.source ? { source: fact.source } : {}),
        ...(fact.workspaceId ? { workspaceId: fact.workspaceId } : {}),
        ...(fact.sessionId ? { sessionId: fact.sessionId } : {}),
        ...(fact.correlationId ? { correlationId: fact.correlationId } : {}),
        ...(fact.appId ? { appId: fact.appId } : {}),
        ...(fact.agentUserId ? { agentUserId: fact.agentUserId } : {}),
        ...(fact.proposalId ? { proposalId: fact.proposalId } : {}),
        ...(fact.isAgent !== undefined ? { isAgent: fact.isAgent } : {}),
        data: {
          ...fact.data,
          ...(event.data as Record<string, unknown> | undefined),
        },
      });
    },
  } as unknown as EventRepository;
}

/**
 * Run an entity write in ONE transaction whose repository echoes and
 * notices wait for its commit. `write` gets the transaction and the event
 * repository to build every repository on. Call `afterCommit()` once the
 * call returned (the write committed), BEFORE `dispatchOwed`: the held echo
 * is then appended first and the delivery adopts it. A throw rolls the
 * write and its owed fact back, and nothing held is ever appended or sent.
 */
export async function commitEntityWrite<Tx, T>(
  database: { transaction<R>(fn: (tx: Tx) => Promise<R>): Promise<R> },
  write: (tx: Tx, events: EventRepository) => Promise<T>
): Promise<{ result: T; afterCommit: () => Promise<void> }> {
  const echoes = holdEchoes(eventRepository);
  const { result, release } = await holdNoticesUntilCommit(() =>
    database.transaction((tx) => write(tx, echoes.repo))
  );
  return {
    result,
    afterCommit: async () => {
      // The notices first: a repository's echo queued as a notice lands in
      // the held echoes, which the flush then appends.
      try {
        await release();
      } catch (err) {
        logger.warn({ err }, "a held entity notice failed after the commit");
      }
      await echoes.flush();
    },
  };
}
