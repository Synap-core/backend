/**
 * queryChannelMessages — THE ONE DOOR for channel message-HISTORY reads.
 *
 * Every path that loads a list of a channel's messages as conversation history
 * MUST go through this helper. It structurally owns the read filter triad so a
 * future read path physically cannot forget one of them:
 *
 *   1. VISIBILITY  — when a `userId` is given, the channel is verified against
 *                    the canonical `channelVisibilityWhere` predicate and a
 *                    `NOT_FOUND` is thrown if the caller can't see it. Callers
 *                    that authorize the channel by ANOTHER gate (the access
 *                    layer's `getReadScope`, or a bespoke workspace-membership
 *                    check) simply OMIT `userId` — they must have already
 *                    authorized `channelId` themselves.
 *   2. deletedAt   — `isNull(messages.deletedAt)`: soft-deleted messages never
 *                    surface on (re)load.
 *   3. ephemeral   — `eq(messages.ephemeral, false)`: ephemeral recaps
 *                    ("catch me up" summaries) are live-only and must never be
 *                    restored into a fresh client's / agent's history.
 *
 * This closes the ephemeral-leak class permanently: you cannot fetch history
 * without (2) and (3), because there is no other supported door.
 *
 * NOT for this door (leave them as direct reads — they are not history reads):
 *   - single-row write-support lookups (`findFirst` by message id),
 *   - aggregates / counters (unread badges, "has-assistant" flags, rate limits),
 *   - Typesense `searchMessages` (already gated by `channelVisibilityWhere` as a
 *     DB pre-check before hitting the index).
 *
 * This is a PURE EXTRACTION of filters that were already applied verbatim at the
 * migrated call sites — it changes no query's columns or filters. Paths whose
 * current shape lacks part of the triad are deliberately NOT migrated
 * (migrating them would change behavior); they are tracked separately as
 * divergences to reconcile.
 *
 * TOOL DETAILS. A reply's steps (`metadata.aiSteps`) carry what its tools took
 * and returned: they go to the person the turn ran for
 * (`messagesForReader`), every other reader gets them reduced
 * (`tool-step-visibility.ts`). A read that names no reader is reduced.
 *
 * ORDER AND PAGING (channels wave, 0393). Rows are ordered by
 * `(timestamp, id)`: the id breaks a tie between two messages of the same
 * instant, so a page boundary is stable. A page continues by KEYSET on that
 * pair, never on the id alone: ids are random UUIDs, so `id < cursor` (the
 * old paging) returned a random subset, not the next page.
 */

import type { SQL } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import {
  type db,
  messages,
  channels,
  and,
  eq,
  isNull,
  lt,
  asc,
  desc,
  drizzleSql,
  ChannelType,
} from "@synap/database";
import { channelVisibilityWhere } from "./channel-visibility.js";
import { reduceMessageMetadata } from "./tool-step-visibility.js";

/** The full message row exactly as `db.query.messages.findMany()` returns it. */
type FullMessageRow = Awaited<
  ReturnType<typeof db.query.messages.findMany>
>[number];

export interface QueryChannelMessagesOptions {
  /** Channel whose history to read. */
  channelId: string;
  /**
   * When set, the channel is gated by `channelVisibilityWhere(userId)` and a
   * `TRPCError NOT_FOUND` is thrown if the caller can't see it. OMIT this when
   * the caller has ALREADY authorized `channelId` via another gate (access
   * layer / bespoke membership check) — the door then trusts that gate.
   */
  userId?: string;
  /**
   * Who the rows are read FOR, when the caller authorised the channel itself
   * (no `userId`). Omit both and every reply's tool details are reduced.
   */
  readerUserId?: string | null;
  /** `asc` / `desc` on `messages.timestamp`. */
  order: "asc" | "desc";
  /** Row cap. Omit for no limit. */
  limit?: number;
  /**
   * Keyset cursor: a message id of this channel. Only the rows AFTER it in the
   * read order come back (`desc`: older than it; `asc`: newer), compared on
   * `(timestamp, id)`. An id that names no message of this channel reads
   * nothing.
   */
  cursor?: string;
  /**
   * Only rows strictly before this point. With `id` (a message of this
   * channel, the one a page ended on) the comparison is on that message's own
   * `(timestamp, id)`, so a tie of instants is broken exactly; with `at`
   * alone, `timestamp < at`.
   */
  before?: { at?: Date; id?: string };
  /**
   * Relational-API column projection (e.g. `{ role: true, content: true }`).
   * Omit for the full row.
   */
  columns?: Record<string, boolean>;
  /**
   * An extra AND-ed predicate for callers with an additional row filter that is
   * NOT part of the triad (e.g. `metadata->>'pinned' = 'true'`). The triad is
   * always applied regardless.
   */
  extraWhere?: SQL;
}

/**
 * Read a channel's message history through the single gated door.
 *
 * @typeParam T - row shape; defaults to the full message row. Callers that pass
 *   `columns` should supply the matching subset type.
 */
export async function queryChannelMessages<T = FullMessageRow>(
  database: typeof db,
  opts: QueryChannelMessagesOptions
): Promise<T[]> {
  const {
    channelId,
    userId,
    order,
    limit,
    cursor,
    before,
    columns,
    extraWhere,
    readerUserId,
  } = opts;

  // (1) VISIBILITY — only when the caller delegates the gate to the door.
  if (userId !== undefined) {
    const channel = await database.query.channels.findFirst({
      where: and(eq(channels.id, channelId), channelVisibilityWhere(userId)),
    });
    if (!channel) {
      throw new TRPCError({
        code: "NOT_FOUND",
        message: "Channel not found or access denied",
      });
    }
  }

  // (2) deletedAt + (3) ephemeral are ALWAYS applied — this is the whole point.
  const where = and(
    eq(messages.channelId, channelId),
    isNull(messages.deletedAt),
    eq(messages.ephemeral, false),
    cursor
      ? keysetWhere(channelId, cursor, order === "desc" ? "<" : ">")
      : undefined,
    before ? beforeWhere(channelId, before) : undefined,
    extraWhere
  );

  const rows = await database.query.messages.findMany({
    where,
    orderBy:
      order === "asc"
        ? [asc(messages.timestamp), asc(messages.id)]
        : [desc(messages.timestamp), desc(messages.id)],
    ...(limit !== undefined ? { limit } : {}),
    ...(columns ? { columns } : {}),
  });
  // Column projection is caller-parameterized (`columns`), so the concrete row
  // shape is only known to the caller via the `T` type argument.
  return (await messagesForReader(
    database,
    channelId,
    rows,
    userId ?? readerUserId
  )) as unknown as T[];
}

/**
 * The person a reply's turn ran for is stamped on it (`metadata.turnUserId`).
 * A reply with no stamp is theirs only when its author column names the reader
 * AND the channel is not an external one (a bridge writes its key's person
 * there, whoever the turn ran for). Anything else is reduced.
 *
 * Exported for the few reads that are not history reads but still hand a
 * message row to a client (an edit's or a pin's answer, a run's detail).
 */
export async function messagesForReader<
  T extends { metadata?: unknown; userId?: string | null },
>(
  database: typeof db,
  channelId: string,
  rows: T[],
  readerUserId: string | null | undefined
): Promise<T[]> {
  let external: boolean | undefined;
  const out: T[] = [];
  for (const row of rows) {
    const meta = row?.metadata as
      { aiSteps?: unknown; turnUserId?: unknown } | null | undefined;
    if (meta?.aiSteps === undefined) {
      out.push(row);
      continue;
    }
    let theirs = false;
    if (readerUserId && typeof meta.turnUserId === "string") {
      theirs = meta.turnUserId === readerUserId;
    } else if (readerUserId && row.userId === readerUserId) {
      if (external === undefined) {
        const channel = await database.query.channels.findFirst({
          where: eq(channels.id, channelId),
          columns: { channelType: true },
        });
        external = !channel || channel.channelType === ChannelType.EXTERNAL;
      }
      theirs = !external;
    }
    out.push(
      theirs ? row : { ...row, metadata: reduceMessageMetadata(row.metadata) }
    );
  }
  return out;
}

/**
 * Strictly before `before`. With the id of a message of this channel, on that
 * message's own stored `(timestamp, id)` (exact: a client's ISO time carries
 * milliseconds, the column microseconds); with the time alone, `timestamp <
 * at`.
 */
function beforeWhere(
  channelId: string,
  before: { at?: Date; id?: string }
): SQL | undefined {
  if (before.id) return keysetWhere(channelId, before.id, "<");
  return before.at ? lt(messages.timestamp, before.at) : undefined;
}

/**
 * A row comparison against message `id`'s own `(timestamp, id)` (one indexed
 * lookup). An id that names no message of the channel matches nothing.
 */
function keysetWhere(channelId: string, id: string, op: "<" | ">"): SQL {
  return drizzleSql`(${messages.timestamp}, ${messages.id}) ${drizzleSql.raw(
    op
  )} (
    SELECT c."timestamp", c."id" FROM "messages" c
     WHERE c."id" = ${id} AND c."channel_id" = ${channelId}
  )`;
}
