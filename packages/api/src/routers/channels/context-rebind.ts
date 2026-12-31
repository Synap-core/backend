/**
 * Who may change what a channel is ABOUT (`chat.updateChannel`'s
 * `contextObjectType` / `contextObjectId`): the one guard every bind and
 * unbind goes through (the frame's `bind-room`, the `channel.bind` verb, the
 * bind and unbind approvals, `signal.unbindChannel`).
 *
 * A channel's context decides who reads it (`channelVisibilityWhere`): a
 * session's room is its roster's, an object's room follows its object, and an
 * app key reads the conversations of the records it reads
 * (`channelFollowsEntityWhere`). So a rebind is an ACCESS change,
 * and a member reaching the door was not enough (room wave, lane S):
 *
 *   1. a SESSION'S room (`focus_session`, stamped by its one mint) and an
 *      OBJECT'S room (a group stamped with a document or an entity, minted by
 *      `ensureObjectChannel`) keep their context: rebinding one would cut it
 *      from its session or object and hand it to other readers;
 *   2. only the channel's owner, or an owner or admin of its space, changes
 *      a context (the approvals run as the admin who approved);
 *   3. the new object must be one the caller may read (its own visibility
 *      rule, `scopedDb`), else NOT_FOUND, never told apart from "not there".
 *
 * Writing the context it already has is no change and passes.
 */
import { TRPCError } from "@trpc/server";
import {
  db,
  eq,
  getWorkspaceMembership,
  isUniqueViolation,
  uniqueViolationConstraint,
} from "@synap/database";
import {
  ChannelType,
  documents,
  entities,
  proposals,
  views,
} from "@synap/database/schema";
import { isUuid } from "@synap-core/types/property-render";
import { AccessContext, scopedDb } from "../../access/index.js";
import {
  isObjectRoomType,
  SESSION_ROOM_CONTEXT_TYPE,
} from "../../utils/channel-visibility.js";
import type { CONTEXT_OBJECT_TYPE_VALUES } from "./helpers.js";

type ContextObjectType = (typeof CONTEXT_OBJECT_TYPE_VALUES)[number];

/** What a caller reads when the room is a session's. */
export const SESSION_ROOM_REBIND_REFUSED =
  "This is a session's room: it stays bound to its session.";
/** What a caller reads when the room is an object's. */
export const OBJECT_ROOM_REBIND_REFUSED =
  "This is the room of a page or a record: it stays bound to it.";
/** What a caller reads when they may not change what the room is about. */
export const REBIND_NOT_OWNER =
  "Only the room's owner, or an admin of its space, can change what it is about.";
/** What a caller reads when the object is not there or not theirs to read. */
export const REBIND_TARGET_NOT_FOUND =
  "That item was not found, or you cannot read it.";
/** What a caller reads when the page or record already has its own room. */
export const OBJECT_ALREADY_HAS_ROOM =
  "That item already has its own room: open it there.";

/**
 * The index that keeps ONE active room per page or record per lens
 * (migration 0279): a group bound to an item that already has its room breaks
 * it, which `objectRoomTakenRefusal` turns into a refusal.
 */
const OBJECT_ROOM_INDEX = "channels_object_room_lens_uniq";

/**
 * The refusal for a bind that would give an item a second room (finding
 * f2aedbed: it was a 500), or null when `err` is something else. The index is
 * the arbiter (two binds racing both pass any check before it); a driver that
 * names no constraint is read as this index only when the write set a context.
 */
export function objectRoomTakenRefusal(
  err: unknown,
  change: ContextChange
): TRPCError | null {
  if (!isUniqueViolation(err) || !change.contextObjectId) return null;
  const constraint = uniqueViolationConstraint(err);
  if (constraint !== undefined && constraint !== OBJECT_ROOM_INDEX) return null;
  return new TRPCError({
    code: "CONFLICT",
    message: OBJECT_ALREADY_HAS_ROOM,
  });
}

/**
 * The write's `.catch`: a second room for a page or record becomes its
 * refusal (`objectRoomTakenRefusal`); anything else is thrown as it came.
 */
export function rethrowObjectRoomTaken(
  change: ContextChange
): (err: unknown) => never {
  return (err) => {
    throw objectRoomTakenRefusal(err, change) ?? err;
  };
}

/** Each bindable kind: its table (its visibility rule) and its id column. */
const TABLE_OF = {
  entity: { table: entities, id: entities.id },
  document: { table: documents, id: documents.id },
  view: { table: views, id: views.id },
  proposal: { table: proposals, id: proposals.id },
} as const satisfies Record<ContextObjectType, { table: object; id: unknown }>;

/**
 * May this caller link a channel to that item? `missing` = no such item (yet:
 * a record still waiting for its approval is linked by its id). The item's own
 * read floor decides, never the channel's.
 */
export async function contextTargetFor(
  type: string,
  id: string,
  ctx: { userId: string; agentUserId?: string | null }
): Promise<"readable" | "hidden" | "missing"> {
  const target = (
    TABLE_OF as Record<string, (typeof TABLE_OF)[ContextObjectType]>
  )[type];
  if (!target || !isUuid(id)) return "missing";
  const [seen] = await scopedDb(AccessContext.from(ctx)).findMany<{
    id: string;
  }>(target.table, { where: eq(target.id, id), columns: { id: true } });
  if (seen) return "readable";
  const [row] = await db
    .select({ id: target.id })
    .from(target.table)
    .where(eq(target.id, id))
    .limit(1);
  return row ? "hidden" : "missing";
}

export interface ContextChange {
  contextObjectType?: ContextObjectType | null;
  contextObjectId?: string | null;
}

export async function assertContextChangeAllowed(
  channel: {
    userId: string | null;
    workspaceId: string | null;
    channelType: string;
    contextObjectType: string | null;
    contextObjectId: string | null;
  },
  change: ContextChange,
  ctx: { userId: string; agentUserId?: string | null; isHubProtocol?: boolean }
): Promise<void> {
  if (
    change.contextObjectType === undefined &&
    change.contextObjectId === undefined
  ) {
    return;
  }
  const nextType =
    change.contextObjectType === undefined
      ? channel.contextObjectType
      : change.contextObjectType;
  const nextId =
    change.contextObjectId === undefined
      ? channel.contextObjectId
      : change.contextObjectId;
  // The context it already has: no change.
  if (
    nextType === channel.contextObjectType &&
    nextId === channel.contextObjectId
  ) {
    return;
  }

  // 1. A session's room and an object's room keep what they are about.
  if (channel.contextObjectType === SESSION_ROOM_CONTEXT_TYPE) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: SESSION_ROOM_REBIND_REFUSED,
    });
  }
  if (
    channel.channelType === ChannelType.GROUP &&
    isObjectRoomType(channel.contextObjectType)
  ) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: OBJECT_ROOM_REBIND_REFUSED,
    });
  }

  // 2. The channel's owner, or an owner or admin of its space.
  if (channel.userId !== ctx.userId) {
    const membership = channel.workspaceId
      ? await getWorkspaceMembership(db, channel.workspaceId, ctx.userId)
      : null;
    if (membership?.role !== "owner" && membership?.role !== "admin") {
      throw new TRPCError({ code: "FORBIDDEN", message: REBIND_NOT_OWNER });
    }
  }

  // A context is a pair: both set, or both cleared.
  if ((nextType === null) !== (nextId === null)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "A room is about an item: give its type and its id together.",
    });
  }
  if (nextType === null || nextId === null) return;

  // 3. The new object, on the caller's own read floor.
  const target = (
    TABLE_OF as Record<string, (typeof TABLE_OF)[ContextObjectType]>
  )[nextType];
  if (!target) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "A room cannot be about this kind of item.",
    });
  }
  const rows = await scopedDb(AccessContext.from(ctx)).findMany<{
    id: string;
  }>(target.table, { where: eq(target.id, nextId), columns: { id: true } });
  if (rows.length === 0) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: REBIND_TARGET_NOT_FOUND,
    });
  }
}
