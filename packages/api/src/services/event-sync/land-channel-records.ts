/**
 * Land a synced item's OWN record when it is a channel (a mail thread): the
 * EXTERNAL channel keyed by (provider tag, thread id) and each of its messages
 * not stored yet, through the ONE channel + message writer
 * (`recordInboundMessage`), never a second one.
 *
 * Each new message owes its own fact (`message.received` / `.sent`) in its
 * insert's transaction, stamped with where it came from (`data.sync`); that
 * fact's id heads the chain what is extracted from the message joins (founder
 * rule, 17 Dec 2026). A message already in the channel lands nothing and owes
 * nothing: it was recorded by an earlier run. When the provider now says
 * something else of it (its text, or who sent it: a row stored before the
 * sender was kept or before an HTML mail's text was read), it is corrected in
 * place (`refreshSyncedMessage`): a re-read ("Bring in again from…") repairs
 * history (finding ecfa9a1e).
 *
 * Each message keeps who wrote it (`from`, stored as `metadata.sender`): a
 * mail's `userId` is the owner it belongs to, never its writer.
 *
 * History, not news: a synced message fires no message automation and does
 * not mark the inbox unread (`suppressSideEffects`, as the history import);
 * it is still indexed for search.
 */

import {
  and,
  channels,
  ChannelType,
  db,
  drizzleSql,
  eq,
  inArray,
  messages,
} from "@synap/database";
import {
  bindChannelToEntity,
  recordInboundMessage,
  refreshSyncedMessage,
  type StoredSyncedMessage,
} from "../connectors/inbound-recorder.js";
import type { Participant, SyncChannelRecord } from "./sync-graph.js";
import type { SyncKindContext } from "./sync-kind-registry.js";

export interface LandedChannelRecord {
  channelId: string | null;
  /** The channel is bound to a person already. */
  bound: boolean;
  /** Message external id → the id of the fact its write owed (new messages only). */
  factIds: Map<string, string | null>;
  /** Messages stored now. */
  recorded: number;
  /** Messages stored earlier whose text or sender were corrected now. */
  refreshed: number;
}

/** The same seed whatever path reads this message again. */
function seedOf(record: SyncChannelRecord, messageExternalId: string): string {
  return `${record.externalId}:${messageExternalId}`;
}

/** A message's writer, as the recorder stores it (`metadata.sender`). */
function fromOf(
  sender: Participant | null
): { name?: string | null; address: string } | undefined {
  return sender?.email
    ? { name: sender.name ?? null, address: sender.email }
    : undefined;
}

/**
 * The channel's id and binding, and which of these messages it already holds
 * (with their text and sender, to correct them): ONE read.
 */
async function knownMessages(
  record: SyncChannelRecord,
  owner: string,
  ids: string[]
): Promise<{
  channelId: string | null;
  bound: boolean;
  known: Map<string, StoredSyncedMessage>;
}> {
  const channel = await db.query.channels.findFirst({
    where: and(
      eq(channels.userId, owner),
      eq(channels.channelType, ChannelType.EXTERNAL),
      eq(channels.externalSource, record.source),
      eq(channels.externalId, record.externalId)
    ),
    columns: { id: true, contextObjectId: true },
  });
  if (!channel || ids.length === 0) {
    return {
      channelId: channel?.id ?? null,
      bound: !!channel?.contextObjectId,
      known: new Map(),
    };
  }
  const rows = await db
    .select({
      id: messages.id,
      hash: messages.hash,
      externalMessageId: messages.externalMessageId,
      content: messages.content,
      // Only the key compared, never the whole metadata.
      sender: drizzleSql<Record<
        string,
        unknown
      > | null>`${messages.metadata} -> 'sender'`,
    })
    .from(messages)
    .where(
      and(
        eq(messages.channelId, channel.id),
        inArray(messages.externalMessageId, ids)
      )
    );
  return {
    channelId: channel.id,
    bound: !!channel.contextObjectId,
    known: new Map(
      rows.flatMap((r) =>
        r.externalMessageId
          ? [
              [
                r.externalMessageId,
                {
                  id: r.id,
                  hash: r.hash,
                  content: r.content,
                  sender: r.sender ?? null,
                },
              ] as const,
            ]
          : []
      )
    ),
  };
}

/**
 * Store a channel record's new messages, oldest first. `sync(messageId)` is
 * the `data.sync` stamp each message's fact carries. A message whose body was
 * not read (`text: null`) is not written: a later run that reads it lands it.
 */
export async function landChannelRecord(
  record: SyncChannelRecord,
  ctx: Pick<SyncKindContext, "owner" | "workspaceId" | "toolId">,
  sync: (messageExternalId: string) => Record<string, unknown>
): Promise<LandedChannelRecord> {
  const readable = record.messages.filter((m) => m.text !== null);
  const found = await knownMessages(
    record,
    ctx.owner,
    readable.map((m) => m.externalId)
  );
  const landed: LandedChannelRecord = {
    channelId: found.channelId,
    bound: found.bound,
    factIds: new Map(),
    recorded: 0,
    refreshed: 0,
  };
  const one =
    record.counterparts.length === 1 ? record.counterparts[0]! : undefined;
  for (const m of readable) {
    const stored = found.known.get(m.externalId);
    if (stored) {
      const changed = await refreshSyncedMessage({
        stored,
        provider: record.source,
        idempotencySeed: seedOf(record, m.externalId),
        text: m.text!,
        from: fromOf(m.sender),
      });
      if (changed) landed.refreshed += 1;
      continue;
    }
    const result = await recordInboundMessage({
      provider: record.source,
      externalId: record.externalId,
      userId: ctx.owner,
      workspaceId: ctx.workspaceId,
      text: m.text!,
      title: record.title,
      // Who the conversation is with; the reply's recipient on a send.
      ...(one
        ? {
            participant: one.name || one.email,
            participantExternalId: one.email,
          }
        : {}),
      ...(record.counterparts.length > 1 ? { groupChat: true } : {}),
      // The same seed whatever path reads this message again.
      idempotencySeed: seedOf(record, m.externalId),
      messageId: m.externalId,
      ...(m.sentAt ? { sentAt: m.sentAt } : {}),
      direction: m.direction,
      ...(fromOf(m.sender) ? { from: fromOf(m.sender) } : {}),
      suppressSideEffects: true,
      origin: {
        producerType: "tool",
        producerId: ctx.toolId,
        producerName: record.source,
      },
      factData: { sync: sync(m.externalId) },
    });
    landed.channelId = result.channelId;
    if (result.contextObjectId) landed.bound = true;
    if (result.recorded) {
      landed.recorded += 1;
      landed.factIds.set(m.externalId, result.factId ?? null);
    }
  }
  return landed;
}

/**
 * Bind a channel record to the ONE person it is with, once that person landed.
 * Only an unbound channel is bound (a channel someone bound is never moved).
 */
export async function bindChannelRecord(
  channelId: string,
  entityId: string,
  owner: string,
  record: Pick<SyncChannelRecord, "source">
): Promise<boolean> {
  return bindChannelToEntity(channelId, entityId, {
    userId: owner,
    provider: record.source,
  });
}
