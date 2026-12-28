/**
 * THE MESSAGE FACT DOOR — `message.received` / `message.sent`, OWED with the
 * message (durable events, wave W-b, lead decision 15 Dec 2026).
 *
 *   let owed: OwedMessageEvent | null = null;
 *   await db.transaction(async (tx) => {
 *     const [msg] = await tx.insert(messages)…onConflictDoNothing().returning();
 *     if (msg) owed = await oweMessageEvent(tx, { type: "message.sent", … });
 *   });
 *   await dispatchMessageEvent(owed);          // after commit
 *
 * The fact is catalogued `reach: "log"` (events `logged-event-types.ts`): it
 * is owed `delivery: "log"` in the message insert's OWN transaction (one
 * `event_outbox` row), so the message and its fact commit together or not at
 * all; its delivery appends the ONE `events` row, retried, and reaches NO
 * reactor. Owe ONLY when the insert landed a NEW row (the caller checks its
 * own `onConflictDoNothing` / chat-turn dedup result). An owe that fails
 * throws, and rolls the message back with it.
 *
 * INJECTED (@synap/database cannot import @synap/events, which owns the
 * outbox door and the catalog): @synap/events registers the door at module
 * load (`registerMessageFactDoor`, events `owed-events.ts`), so any process
 * that imports @synap/events owes its message facts. With NO door registered
 * the owe throws and the message rolls back: only a process that loads
 * @synap/events may write one.
 *
 * THE ROW, governance-safe on purpose: subject = the real channel
 * (`subjectType: "channel"`); `data` carries small fact fields only (never
 * the body) plus `channelId`, `messageId` and, when the channel is bound to
 * one, the `entityId`. No `isAgent`, no proposal: a message landing must
 * never burn an agent's daily write ceiling. Its delivery indexes the
 * message for search (the search-index reactor alone, events
 * `messageFactSearchIndexing`), so a room message is findable whichever
 * writer landed it. No other reactor: wiring these facts
 * into automations is a separate, deliberate decision (the type strings
 * string-COINCIDE with `MESSAGE_ALIAS_PATTERNS`, which bind the PHYSICAL
 * types `external_message.received.completed` /
 * `channel_message.created.completed`, never these rows). The outbox row
 * carries no `correlationId`: the
 * message id stays readable as `data.messageId`.
 */

import { createLogger } from "@synap-core/core";
import type { db } from "../client-pg.js";

const logger = createLogger({ module: "message-event" });

/** A transaction of the one database: a message fact is owed INSIDE one. */
export type MessageFactTx = Parameters<
  Parameters<(typeof db)["transaction"]>[0]
>[0];

export type MessageFactType = "message.received" | "message.sent";

/**
 * More facts a message writer's CALLER owes with the message, in its insert's
 * transaction (injected: this package cannot import @synap/events, which owns
 * the outbox door). Called only when the insert landed a NEW row, with the
 * transaction and the row's id; what it returns comes back to the caller
 * (`alsoOwed`) to deliver after commit. A throw rolls the message back.
 */
export type OweWithMessage<T> = (
  tx: MessageFactTx,
  messageId: string
) => Promise<T>;

export interface EmitMessageEventArgs {
  /** `message.received` (inbound) or `message.sent` (outbound). */
  type: MessageFactType;
  userId: string;
  /** The real channel this message landed on — the primary subject. */
  channelId: string;
  /** The just-inserted message row's id. */
  messageId: string;
  workspaceId?: string | null;
  /**
   * The real entity this channel is bound to (`contextObjectId`), when one
   * exists. Carried in `data.entityId` — NOT swapped in as `subjectType` —
   * so every message observation stays queryable by channel while an
   * entity-scoped reader can still filter on `data->>'entityId'`.
   */
  entityId?: string | null;
  /**
   * Minimal fact fields ONLY (authorType, externalSource, threadId, …) —
   * never the message body/content.
   */
  data: Record<string, unknown>;
  /**
   * When this message actually happened. Pass the message's real `sentAt` on
   * a historical backfill so the fact is stamped with WHEN it occurred.
   * Omit for live inbound/outbound (now).
   */
  timestamp?: Date;
}

/** The fact as the door owes it: its subject is the channel. */
export interface MessageFact {
  type: MessageFactType;
  userId: string;
  channelId: string;
  workspaceId: string | null;
  /** The fact's data: the caller's fields plus channelId, messageId, entityId. */
  data: Record<string, unknown>;
  /** When it happened; absent = now. */
  at?: Date;
}

/** What the outbox door owed: at least the fact's id (the `events` row's id). */
export interface OwedMessageFact {
  readonly id: string;
}

/** The outbox door, injected by @synap/events. */
export interface MessageFactDoor {
  /** Owe the fact in `tx` (one `event_outbox` row, delivery "log"). Throws on failure. */
  owe(tx: MessageFactTx, fact: MessageFact): Promise<OwedMessageFact>;
  /** Deliver what `owe` returned, after commit. */
  dispatch(owed: OwedMessageFact): Promise<unknown>;
}

/** What owing a message fact gave: hand it to `dispatchMessageEvent` after commit. */
export type OwedMessageEvent = OwedMessageFact;

/**
 * The id of an owed message fact (what a chain of writes made from the
 * message names: a synced mail's correspondents). `null` when none was owed.
 */
export function owedMessageFactId(
  owed: OwedMessageEvent | null | undefined
): string | null {
  return owed?.id ?? null;
}

let door: MessageFactDoor | null = null;

/** Wired at module load by @synap/events (`owed-events.ts`). Last registration wins. */
export function registerMessageFactDoor(next: MessageFactDoor | null): void {
  door = next;
}

function messageFact(args: EmitMessageEventArgs): MessageFact {
  return {
    type: args.type,
    userId: args.userId,
    channelId: args.channelId,
    workspaceId: args.workspaceId ?? null,
    data: {
      ...args.data,
      channelId: args.channelId,
      messageId: args.messageId,
      ...(args.entityId ? { entityId: args.entityId } : {}),
    },
    ...(args.timestamp ? { at: args.timestamp } : {}),
  };
}

/**
 * Owe one `message.received` / `message.sent` fact, in the message insert's
 * transaction. Call ONLY when that insert landed a NEW row. Throws when the
 * owe fails or no door is registered (the transaction, and the message with
 * it, rolls back).
 */
export async function oweMessageEvent(
  tx: MessageFactTx,
  args: EmitMessageEventArgs
): Promise<OwedMessageEvent> {
  if (!door) {
    throw new Error(
      `${args.type} cannot be recorded: no message fact door is registered. Load @synap/events in this process (it calls registerMessageFactDoor with MESSAGE_FACT_DOOR).`
    );
  }
  return door.owe(tx, messageFact(args));
}

/**
 * Deliver an owed message fact: call right after its transaction commits
 * (`null`: nothing was owed). Never throws: a row that fails stays owed for
 * the sweeper.
 */
export async function dispatchMessageEvent(
  owed: OwedMessageEvent | null | undefined
): Promise<void> {
  if (!owed) return;
  try {
    await door?.dispatch(owed);
  } catch (err) {
    logger.warn({ err }, "message event delivery failed (non-fatal)");
  }
}
