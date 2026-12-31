/**
 * Comments — the ONE door for a comment on an object (Documents v2, founder
 * model 2026-09-25/26).
 *
 * A comment is a MESSAGE in the object's ONE linked channel (its object room,
 * `object-channel.ts`), never a second store:
 *   - a thread ROOT carries `metadata.anchor` (the D19 contract extended:
 *     `ObjectCommentAnchorSchema` in `utils/message-anchor.ts`);
 *   - a REPLY carries `parent_id = <root>`;
 *   - RESOLVE is state on the root (`messages.resolved_at` / `resolved_by`).
 * So a comment always shows in the channel, and the rail is a filtered view of
 * that channel (`listObjectComments`).
 *
 * SESSION SCREEN COMMENTS (founder decision a918b09c, 26 Dec 2026): a comment
 * the person makes on a SCREEN (a local-pack render, a preview) while a work
 * session runs carries a `session` anchor (`SessionAnchorSchema`: the session
 * and what was on screen) and lives in THAT SESSION'S OWN ROOM, never a second
 * room. Its floors are the session's: writing and listing need READ access to
 * the session (`sessionReadableWhere`: the owner, a human roster seat on a
 * human door, a scoped key's grant ANDed in) and the room's visibility; the
 * room is minted only for the session's owner; resolving is the thread's
 * author's or the session owner's act. The session room also holds proposal
 * and slot threads: the listing filters on `anchor->>'kind' = 'session'`. An
 * owner's comment wakes the session's agent through the change feed
 * (`owner_message` + `comment`, session-changes.ts); `postComment` never
 * starts an intelligence-service turn.
 *
 * Floors (founder decision V2): WRITING a comment needs READ access to the
 * object and a role that may comment (a role that only views does not).
 * RESOLVING needs the root's
 * author or a person who may EDIT the object — and it is a human act: an
 * agent is refused at `setCommentResolved` (agents propose, humans resolve).
 * A SCOPED KEY (a person's app token, an agent's key) has the same floors,
 * capped by its grant: its read right on the object (`objectCommentGrant`),
 * to comment and, for a key acting for a person, to resolve.
 *
 * Agent comments are SPEECH, not mutations: like `synap_post_message` they are
 * ungoverned and attributed (`agentUserId` → `routed_teammate_id`). An agent's
 * suggested EDIT stays a document proposal (the patch door).
 *
 * A root that ASKS (`askInComment`) is one session ask anchored at the passage:
 * the root carries `metadata.askRef`, the room projector keeps its state, and
 * the owner's reply answers it.
 *
 * The message itself is written by `postChannelMessage`, the one message door,
 * so mentions (`notifyRoomPost`, widened to the room's readers), the event log
 * and idempotency are the door's, not re-implemented here.
 */

import { questionForThePerson } from "./asks-the-person.js";
import { TRPCError } from "@trpc/server";
import { createLogger } from "@synap-core/core";
import {
  db,
  and,
  asc,
  eq,
  inArray,
  isNull,
  isNotNull,
  drizzleSql,
  MessageAuthorType,
  MessageRole,
  users,
} from "@synap/database";
import {
  channels,
  focusSessions,
  messages,
  ChannelType,
} from "@synap/database/schema";
import type {
  AskSettledBy,
  Ask,
  QuestionState,
  RoomPostMeta,
} from "@synap-core/types/ask";
import { EventNames } from "@synap-core/types/events";
import {
  postChannelMessage,
  postedMessageIdFor,
} from "../messaging/post-message.js";
import { readRoomPostMeta } from "../messaging/room-post-kind.js";
import {
  fileAskForComment,
  type CommentAskRef,
  type CommentAskResult,
} from "./ask-on-anchor.js";
import { rememberAskRoom } from "../focus-sessions/ask-session.js";
import { findSlotIndex } from "../focus-sessions/slot-keys.js";
import type { ExpectedOutput } from "@synap/playbooks";
import type { AnswerSessionSlotResult } from "../focus-sessions/session-answer.js";
import { NotificationService } from "../../notifications/NotificationService.js";
import { emitChatEvent } from "../../utils/chat-realtime-broadcast.js";
import {
  canUserSeeChannel,
  isObjectRoomType,
  SESSION_ROOM_CONTEXT_TYPE,
} from "../../utils/channel-visibility.js";
import { sessionReadableWhere } from "../../access/session-visibility.js";
import { ensureSessionChannel } from "../focus-sessions/ensure-session-channel.js";
import { extractHumanMentionHandles } from "../../utils/agent-handles.js";
import { handleCandidatesFor } from "../../routers/channels/helpers.js";
import {
  anchorObjectRef,
  CommentDoorAnchorSchema,
  ObjectCommentAnchorSchema,
  readCommentAnchor,
  type CommentDoorAnchor,
  type ObjectCommentAnchor,
} from "@synap-core/types/comment-anchor";
import {
  assertObjectReadable,
  ensureObjectChannelFor,
  isObjectEditor,
  findObjectChannel,
  type ObjectRef,
} from "./object-channel.js";
import { SERVER_CONVERSATION_EVENTS } from "../../realtime/socket-events.js";
import { zodIssuesSentence } from "../../utils/zod-field-errors.js";
import {
  assertRoleMayAnswerSession,
  assertRoleMayInteract,
  projectsOfObject,
} from "../../utils/role-interaction.js";
import {
  grantWriteDenial,
  type GrantWriteInput,
} from "../../utils/grant-write-check.js";

const logger = createLogger({ module: "comments" });

/** Longest comment body (same bound as the retired comment doors). */
export const COMMENT_CONTENT_MAX = 50_000;
/** Most threads one listing returns (a document with more is an outlier). */
const THREADS_MAX = 300;
const PREVIEW_MAX = 140;

type MessageRow = typeof messages.$inferSelect;

/** What a thread is about: an object (its room), or a work session (its room). */
export type CommentTarget = ObjectRef | { type: "session"; id: string };

/** A session refusal: missing and not-yours are the same NOT_FOUND. */
const sessionNotFound = (reasonCode: string, message = "Session not found") =>
  new TRPCError({ code: "NOT_FOUND", message, cause: { reasonCode } });

interface ReadableSession {
  id: string;
  userId: string;
  channelId: string | null;
  workspaceId: string | null;
  projectId: string | null;
}

/**
 * The session as `userId` may READ it — the one session read predicate
 * (`sessionReadableWhere`: the owner; with `roster`, a human roster seat; a
 * scoped key's grant ANDed in) — or null.
 */
async function findReadableSession(
  userId: string,
  sessionId: string,
  roster: boolean
): Promise<ReadableSession | null> {
  const [row] = await db
    .select({
      id: focusSessions.id,
      userId: focusSessions.userId,
      channelId: focusSessions.channelId,
      workspaceId: focusSessions.workspaceId,
      projectId: focusSessions.projectId,
    })
    .from(focusSessions)
    .where(
      and(
        eq(focusSessions.id, sessionId),
        sessionReadableWhere({ userId, roster })
      )
    )
    .limit(1);
  return row ?? null;
}

/**
 * The session's OWN room for a comment: the room it has, or (only for the
 * session's owner, only when `mint`) the room `ensureSessionChannel` mints.
 * The caller must also see the room (its roster read rule).
 */
async function sessionRoomFor(
  userId: string,
  session: ReadableSession,
  mint: boolean
): Promise<string> {
  let channelId = session.channelId;
  if (!channelId && mint && session.userId === userId) {
    channelId = await ensureSessionChannel({ sessionId: session.id, userId });
    // The mint is best-effort and logs its own failure: a failed mint is a
    // failure, never "this session has no room".
    if (!channelId) {
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "The session's room could not be opened. Try again.",
        cause: { reasonCode: "session_room_mint_failed" },
      });
    }
  }
  if (!channelId) throw sessionNotFound("session_has_no_room");
  if (!(await canUserSeeChannel(db, channelId, userId))) {
    throw sessionNotFound("session_room_not_visible");
  }
  return channelId;
}

export interface PostCommentParams {
  /** The authenticated principal (an agent key: its human OWNER). */
  userId: string;
  /** The acting agent, when an agent key wrote it. */
  agentUserId?: string;
  /** A thread ROOT: what it is about. Exactly one of `anchor` / `parentId`. */
  anchor?: CommentDoorAnchor;
  /** A REPLY: any message of the thread (its root is resolved here). */
  parentId?: string;
  content: string;
  idempotencyKey?: string;
}

/** A thread that asks: a new anchored thread by an agent. */
export interface AskInCommentParams {
  userId: string;
  agentUserId: string;
  anchor: ObjectCommentAnchor;
  content: string;
  ask?: Ask;
  /** The slot's own words (see `fileAskForComment`). */
  slot?: Parameters<typeof fileAskForComment>[0]["slot"];
  idempotencyKey?: string;
  /** A session the call names, and the one the request verifiably runs in. */
  namedSessionId?: string;
  verifiedSessionId?: string | null;
}

export interface PostCommentResult {
  messageId: string;
  rootId: string;
  channelId: string;
  object: CommentTarget;
  ackState: "applied" | "duplicate-ignored";
  /** A reply to a thread that asks, by the asking session's owner: what became of the question. */
  answered?: AnswerSessionSlotResult["status"];
}

/** The `askRef` a stored root carries, or null. */
export function readAskRef(
  row: Pick<MessageRow, "metadata">
): CommentAskRef | null {
  const raw = (row.metadata as { askRef?: Partial<CommentAskRef> } | null)
    ?.askRef;
  return raw?.sessionId && raw.slotKey ? (raw as CommentAskRef) : null;
}

/**
 * The thread root a reply answers, with what its room is about. `roster`: the
 * door's session-roster semantics (false on an agent door).
 */
async function loadThread(
  userId: string,
  messageId: string,
  roster: boolean
): Promise<{
  root: MessageRow;
  object: CommentTarget;
  channelId: string;
  workspaceId: string | null;
  projectId: string | null;
  /** The session's owner, when the thread is in a session room. */
  sessionOwnerId: string | null;
}> {
  const notFound = (reasonCode = "comment_not_found") =>
    new TRPCError({
      code: "NOT_FOUND",
      message: "Comment not found",
      cause: { reasonCode },
    });
  const parent = await db.query.messages.findFirst({
    where: and(eq(messages.id, messageId), isNull(messages.deletedAt)),
  });
  if (!parent) throw notFound();
  const root = parent.parentId
    ? await db.query.messages.findFirst({
        where: and(
          eq(messages.id, parent.parentId),
          isNull(messages.deletedAt)
        ),
      })
    : parent;
  const anchor = root ? readThreadAnchor(root) : null;
  if (!root || root.parentId || !anchor) throw notFound();

  const room = await db.query.channels.findFirst({
    where: eq(channels.id, root.channelId),
    columns: {
      id: true,
      workspaceId: true,
      projectId: true,
      channelType: true,
      contextObjectType: true,
      contextObjectId: true,
    },
  });
  if (!room || room.channelType !== ChannelType.GROUP || !room.contextObjectId)
    throw notFound();

  if (room.contextObjectType === SESSION_ROOM_CONTEXT_TYPE) {
    // A session thread: its anchor names THIS room's session, the caller
    // reads the session, and the room is still the session's own.
    if (
      anchor.kind !== "session" ||
      anchor.sessionId !== room.contextObjectId
    ) {
      throw notFound();
    }
    const session = await findReadableSession(
      userId,
      room.contextObjectId,
      roster
    );
    if (!session) throw notFound("session_not_readable");
    if (session.channelId !== room.id) throw notFound("session_room_moved");
    if (!(await canUserSeeChannel(db, room.id, userId))) {
      throw notFound("session_room_not_visible");
    }
    return {
      root,
      object: { type: "session", id: session.id },
      channelId: room.id,
      workspaceId: room.workspaceId ?? null,
      projectId: session.projectId,
      sessionOwnerId: session.userId,
    };
  }

  if (!isObjectRoomType(room.contextObjectType) || anchor.kind === "session") {
    throw notFound();
  }
  const object: ObjectRef = {
    type: room.contextObjectType,
    id: room.contextObjectId,
  };
  // The object's own floor — a thread on an object the caller cannot read
  // does not exist for them.
  await assertObjectReadable(userId, object);
  return {
    root,
    object,
    channelId: room.id,
    workspaceId: room.workspaceId ?? null,
    projectId: room.projectId,
    sessionOwnerId: null,
  };
}

/**
 * The anchor a stored thread root carries, or null: read through the ONE
 * parser (`readCommentAnchor`), and only the kinds the comments door writes
 * (document, entity, session). A proposal or slot anchor in a session room is
 * another door's thread, never a comment thread here.
 */
export function readThreadAnchor(
  row: Pick<MessageRow, "metadata">
): CommentDoorAnchor | null {
  const read = readCommentAnchor(
    (row.metadata as { anchor?: unknown } | null)?.anchor
  );
  if (!read) return null;
  switch (read.kind) {
    case "document":
    case "entity":
    case "session":
      return read.anchor;
    case "proposal":
    case "session_slot":
      return null;
  }
}

/**
 * The grant a SCOPED key (a person's app token, an agent's key) needs to
 * comment on an object or resolve one of its threads: the same floor as the
 * person's (V2: a reader may comment), capped by the key's grant, so its
 * READ right on the object (`entity.<kind>.read` / `document.read`) in the
 * space its room lives in (the object's). Named here so the door's grant bound
 * is explicit, beside the read floor `assertObjectReadable` already applies;
 * never the update right: a sync-owned record (a ui-component, a ui-page) is
 * never edited by hand, and its pins must still be written and resolved
 * (lead decision, 26 Nov 2026). A no-op without a grant (a signed-in session).
 */
function objectCommentGrant(
  object: ObjectRef,
  workspaceId: string | null
): GrantWriteInput {
  return {
    subjectType: object.type,
    action: "read",
    workspaceId,
    data: { id: object.id },
  };
}

/**
 * The anchor parsed and its object's room, for a caller that may comment there
 * (V2: read access; a scoped key, as its grant allows). Every check a new
 * thread owes, before anything else is written.
 */
async function openAnchoredRoom(userId: string, anchor: unknown) {
  // Validate here too: the MCP door hands a JSON object straight in. A
  // refusal names every bad field (`locator.point.x: …`), on every door.
  const parsed = ObjectCommentAnchorSchema.safeParse(anchor);
  if (!parsed.success) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `Invalid comment anchor: ${zodIssuesSentence(parsed.error.issues)}`,
      cause: parsed.error,
    });
  }
  const object = anchorObjectRef(parsed.data);
  // Write floor = READ access to the object (V2); mints the room if absent.
  const room = await ensureObjectChannelFor(userId, object);
  await assertRoleMayInteract(userId, "comment.create", {
    workspaceId: room.workspaceId ?? null,
    projectId: room.projectId,
    projectIds: await projectsOfObject(object),
  });
  await assertMayComment(object, room.workspaceId ?? null);
  return { anchor: parsed.data, object, room };
}

// A scoped key (a person's app token, an agent's key) takes part in an
// object's conversation only as its grant allows (`objectCommentGrant`).
async function assertMayComment(
  object: ObjectRef,
  workspaceId: string | null
): Promise<void> {
  const denial = await grantWriteDenial(
    objectCommentGrant(object, workspaceId)
  );
  if (denial) throw new TRPCError({ code: "FORBIDDEN", message: denial });
}

/**
 * Ask a question ON A PASSAGE: one session ask (`fileAskForComment`), and the
 * thread root that points to it. `posted` is null when nothing was asked, with
 * why. Asked again with the same words on the same passage: the same thread.
 */
export async function askInComment(params: AskInCommentParams): Promise<{
  ask: CommentAskResult;
  posted: PostCommentResult | null;
}> {
  const content = params.content.trim();
  if (!content) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "Empty comment" });
  }
  const { anchor, object, room } = await openAnchoredRoom(
    params.userId,
    params.anchor
  );
  const receipt = (root: MessageRow) => {
    const askRef = readAskRef(root)!;
    return {
      ask: { status: "asked" as const, askRef },
      posted: {
        messageId: root.id,
        rootId: root.id,
        channelId: room.id,
        object,
        ackState: "duplicate-ignored" as const,
      },
    };
  };
  // A retry answers with what the first call wrote, filing nothing.
  const key = params.idempotencyKey?.trim();
  if (key) {
    const replayed = await db.query.messages.findFirst({
      where: eq(messages.id, postedMessageIdFor(room.id, key)),
    });
    if (replayed && readAskRef(replayed)) return receipt(replayed);
  }
  const ask = await fileAskForComment({ ...params, anchor, content });
  if (ask.status !== "asked") return { ask, posted: null };
  // One ask, one thread: the open one on this passage's room stands.
  const [standing] = await db
    .select()
    .from(messages)
    .where(
      and(
        eq(messages.channelId, room.id),
        isNull(messages.parentId),
        isNull(messages.deletedAt),
        drizzleSql`${messages.metadata}->'askRef'->>'sessionId' = ${ask.askRef.sessionId}`,
        drizzleSql`${messages.metadata}->'askRef'->>'slotKey' = ${ask.askRef.slotKey}`,
        drizzleSql`NOT ((${messages.metadata}->'roomPost') ?| array['answer','closed','state'])`
      )
    )
    .limit(1);
  if (standing) return receipt(standing);
  // The projector reads this room beside the session's own.
  await rememberAskRoom(ask.askRef.sessionId, room.id);

  const posted = await postChannelMessage({
    channelId: room.id,
    content,
    role: "assistant",
    userId: params.userId,
    agentUserId: params.agentUserId,
    idempotencyKey: params.idempotencyKey,
    comment: {
      anchor: anchor as Record<string, unknown>,
      askRef: ask.askRef,
    },
  });
  if (posted.ackState === "applied") {
    broadcastComment({
      channelId: room.id,
      object,
      rootId: posted.messageId,
      messageId: posted.messageId,
      userId: params.userId,
      content,
      role: MessageRole.ASSISTANT,
    });
  }
  return {
    ask,
    posted: {
      messageId: posted.messageId,
      rootId: posted.messageId,
      channelId: room.id,
      object,
      ackState: posted.ackState === "applied" ? "applied" : "duplicate-ignored",
    },
  };
}

/**
 * A reply in a thread that asks, by the asking session's OWNER (v1's owner-only
 * rule, `session-answer.ts`), answers the question through THE answer door, at
 * the version the thread shows. Words a closed ask does not take (a choice, a
 * yes/no) stay conversation, as in the room. Undefined: nothing to answer.
 */
async function answerFromThread(p: {
  root: MessageRow;
  userId: string;
  content: string;
}): Promise<PostCommentResult["answered"]> {
  const ref = readAskRef(p.root);
  if (!ref) return undefined;
  const meta = readRoomPostMeta(p.root.metadata);
  if (!meta || meta.answer || meta.closed || meta.state) return undefined;
  // The reply is already posted: a failure here is logged, never thrown, so it
  // is not sent twice. The question then stays open on its card.
  try {
    // Lazy: the answer door's graph is heavy and posts messages itself.
    const { answerSessionSlot, answerGrantWrite } =
      await import("../focus-sessions/session-answer.js");
    // Answering writes the session: a key that may only comment does not.
    if (await grantWriteDenial(await answerGrantWrite(ref.sessionId))) {
      return undefined;
    }
    // The role's act `ask.answer`: a refusal leaves the question open.
    await assertRoleMayAnswerSession(p.userId, ref.sessionId);
    // The door floors on the session's owner: anyone else is `not_found`.
    const result = await answerSessionSlot({
      sessionId: ref.sessionId,
      userId: p.userId,
      expectedLabel: ref.slotKey,
      text: p.content,
      askVersion: meta.askVersion ?? 1,
      requireOpenAsk: true,
      fromReply: true,
    });
    return result.status === "not_found" ? undefined : result.status;
  } catch (err) {
    logger.warn(
      { err, sessionId: ref.sessionId, messageId: p.root.id },
      "reply posted; the question it answers is still open"
    );
    return undefined;
  }
}

/** Post a comment (a root with an anchor) or a reply (with a parent). */
export async function postComment(
  params: PostCommentParams
): Promise<PostCommentResult> {
  const content = params.content.trim();
  if (!content) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "Empty comment" });
  }
  if (Boolean(params.anchor) === Boolean(params.parentId)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "A comment names either an anchor (new thread) or a parent (reply)",
    });
  }
  // An AGENT's new comment (a thread's root) that asks the person something is
  // buried there: refused before anything is posted, with the fix. A question
  // goes in as kind `question`, which files it on a session the person
  // answers. A REPLY is a conversation the person is already in: untouched.
  if (params.agentUserId && !params.parentId) {
    const asked = questionForThePerson(content);
    if (asked) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: `NOTHING WAS POSTED. This comment asks the person something ("${asked.length > 120 ? `${asked.slice(0, 119)}…` : asked}"), where they cannot answer it. Send it with kind "question" (and an optional ask) and comment.anchor on the passage: that files it as a question on the session shown at that passage.`,
      });
    }
  }

  // The door's session-roster semantics: a human door honours a roster seat,
  // an agent's key reads owner-only (`SessionReader.roster`).
  const roster = !params.agentUserId;
  let object: CommentTarget;
  let channelId: string;
  let roomWorkspaceId: string | null;
  let roomProjectId: string | null = null;
  let root: MessageRow | null = null;
  if (params.anchor) {
    // Validate here too: the MCP door hands a JSON object straight in. A
    // refusal names every bad field (`locator.point.x: …`), on every door.
    const parsed = CommentDoorAnchorSchema.safeParse(params.anchor);
    if (!parsed.success) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: `Invalid comment anchor: ${zodIssuesSentence(parsed.error.issues)}`,
        cause: parsed.error,
      });
    }
    const anchor = parsed.data;
    if (anchor.kind === "session") {
      // Write floor = READ access to the session; the room is the session's
      // own (minted only for its owner).
      const session = await findReadableSession(
        params.userId,
        anchor.sessionId,
        roster
      );
      if (!session) throw sessionNotFound("session_not_readable");
      channelId = await sessionRoomFor(params.userId, session, true);
      object = { type: "session", id: session.id };
      roomWorkspaceId = session.workspaceId;
      roomProjectId = session.projectId;
    } else {
      const ref = anchorObjectRef(anchor);
      object = ref;
      // Write floor = READ access to the object (V2); mints the room if absent.
      const room = await ensureObjectChannelFor(params.userId, ref);
      channelId = room.id;
      roomWorkspaceId = room.workspaceId ?? null;
      roomProjectId = room.projectId;
    }
    params = { ...params, anchor };
  } else {
    const thread = await loadThread(params.userId, params.parentId!, roster);
    root = thread.root;
    object = thread.object;
    channelId = thread.channelId;
    roomWorkspaceId = thread.workspaceId;
    roomProjectId = thread.projectId;
    if (thread.object.type !== "session") {
      // The room must still be THE object's room (an archived room takes no
      // replies — its object was deleted). A session thread's room was
      // checked against the session in `loadThread`.
      const current = await ensureObjectChannelFor(
        params.userId,
        thread.object
      );
      if (current.id !== thread.channelId) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Comment not found",
        });
      }
      roomWorkspaceId = current.workspaceId ?? null;
      roomProjectId = current.projectId;
    }
  }

  // The role's act `comment.create` (a viewer only views), for the person this
  // comment is by, an AI for them included. Before anything is written.
  await assertRoleMayInteract(params.userId, "comment.create", {
    workspaceId: roomWorkspaceId,
    projectId: roomProjectId,
    projectIds: await projectsOfObject(object),
  });

  // A scoped key (a person's app token, an agent's key) takes part in an
  // object's conversation only as its grant allows (`objectCommentGrant`). A
  // session's read predicate already ANDs the key's grant (`session`
  // subject), so a session thread needs no second check.
  if (object.type !== "session") {
    const denial = await grantWriteDenial(
      objectCommentGrant(object, roomWorkspaceId)
    );
    if (denial) throw new TRPCError({ code: "FORBIDDEN", message: denial });
  }

  const posted = await postChannelMessage({
    channelId,
    content,
    role: params.agentUserId ? "assistant" : "user",
    userId: params.userId,
    ...(params.agentUserId ? { agentUserId: params.agentUserId } : {}),
    idempotencyKey: params.idempotencyKey,
    comment: root
      ? { parentId: root.id }
      : { anchor: params.anchor as Record<string, unknown> },
  });
  const rootId = root?.id ?? posted.messageId;

  const answered =
    posted.ackState === "applied" && root && !params.agentUserId
      ? await answerFromThread({ root, userId: params.userId, content })
      : undefined;
  if (posted.ackState === "applied") {
    if (root) await notifyThreadAuthor({ root, params, content, channelId });
    broadcastComment({
      channelId,
      object,
      rootId,
      messageId: posted.messageId,
      userId: params.userId,
      content,
      role: params.agentUserId ? MessageRole.ASSISTANT : MessageRole.USER,
    });
  }

  return {
    messageId: posted.messageId,
    rootId,
    channelId,
    object,
    ackState: posted.ackState === "applied" ? "applied" : "duplicate-ignored",
    ...(answered ? { answered } : {}),
  };
}

/**
 * A reply tells the thread's author (a person; an agent-authored root has no
 * one to tell) — unless they wrote the reply or were already @mentioned in it
 * (`notifyRoomPost` told them by name).
 */
async function notifyThreadAuthor(p: {
  root: MessageRow;
  params: PostCommentParams;
  content: string;
  channelId: string;
}): Promise<void> {
  const { root, params } = p;
  if (root.authorType !== MessageAuthorType.HUMAN) return;
  if (!params.agentUserId && root.userId === params.userId) return;
  try {
    const [author] = await db
      .select({ name: users.name })
      .from(users)
      .where(eq(users.id, root.userId))
      .limit(1);
    const handles = extractHumanMentionHandles(p.content);
    const candidates = handleCandidatesFor(author?.name ?? null);
    if (handles.some((h) => candidates.has(h))) return;

    const senderId = params.agentUserId ?? params.userId;
    const [sender] = await db
      .select({ name: users.name })
      .from(users)
      .where(eq(users.id, senderId))
      .limit(1);
    const room = await db.query.channels.findFirst({
      where: eq(channels.id, p.channelId),
      columns: { workspaceId: true },
    });
    await NotificationService.create({
      type: "comment.reply",
      userId: root.userId,
      workspaceId: room?.workspaceId ?? null,
      sourceType: "system",
      sourceId: p.channelId,
      data: {
        sender: sender?.name?.trim() || "Someone",
        preview:
          p.content.length > PREVIEW_MAX
            ? `${p.content.slice(0, PREVIEW_MAX)}…`
            : p.content,
        channelId: p.channelId,
        messageId: root.id,
      },
    });
  } catch {
    // Side effect only — a failed notification never fails the reply.
  }
}

/**
 * Tell every reader of the room: `comments:changed` (open rails refetch) and,
 * for a new message, `chat:message` (an open channel view appends it). The
 * audience is the room's read rule (`emitChatEvent` → the channel audience).
 */
export function broadcastComment(p: {
  channelId: string;
  object: CommentTarget;
  rootId: string;
  messageId?: string;
  userId: string;
  content?: string;
  role?: MessageRole;
}): void {
  emitChatEvent({
    event: SERVER_CONVERSATION_EVENTS.COMMENTS_CHANGED,
    data: {
      channelId: p.channelId,
      objectType: p.object.type,
      objectId: p.object.id,
      rootId: p.rootId,
    },
    channelId: p.channelId,
    userId: p.userId,
  });
  if (p.messageId && p.content !== undefined) {
    emitChatEvent({
      event: EventNames.CHAT_MESSAGE,
      data: {
        threadId: p.channelId,
        message: {
          id: p.messageId,
          threadId: p.channelId,
          role: p.role,
          content: p.content,
          userId: p.userId,
          timestamp: new Date(),
        },
        userId: p.userId,
      },
      channelId: p.channelId,
      userId: p.userId,
    });
  }
}

/** The thread's own (human) author. */
function isAuthor(
  userId: string,
  root: Pick<MessageRow, "authorType" | "userId">
) {
  return root.authorType === MessageAuthorType.HUMAN && root.userId === userId;
}

/**
 * May `userId` resolve this thread? Its author, or an editor of the object
 * (in a session room: the session's owner) — the ONE rule:
 * `setCommentResolved` enforces it and the listing reports it (`canResolve`),
 * so the rail never offers a resolve the door would refuse.
 */
async function mayResolve(
  userId: string,
  root: MessageRow,
  object: CommentTarget,
  sessionOwnerId: string | null
): Promise<boolean> {
  if (isAuthor(userId, root)) return true;
  if (object.type === "session") return sessionOwnerId === userId;
  return isObjectEditor(userId, object);
}

/**
 * Resolve / re-open a thread (a HUMAN door). Idempotent: setting the state it
 * already has changes nothing and broadcasts nothing.
 */
export async function setCommentResolved(params: {
  userId: string;
  /** The acting agent, when a door reached here with an agent's key: refused. */
  agentUserId?: string;
  messageId: string;
  resolved: boolean;
}): Promise<{ rootId: string; resolvedAt: Date | null; changed: boolean }> {
  if (params.agentUserId) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        "Resolving a comment is the person's act: reply in the thread with what you did, and the person resolves it.",
    });
  }
  const { root, object, channelId, workspaceId, sessionOwnerId } =
    await loadThread(params.userId, params.messageId, true);
  // A scoped key acting for a person (an app token) resolves on that
  // person's floor, capped by its grant (`objectCommentGrant`; a session's
  // read predicate already carries it).
  if (object.type !== "session") {
    const denial = await grantWriteDenial(
      objectCommentGrant(object, workspaceId)
    );
    if (denial) throw new TRPCError({ code: "FORBIDDEN", message: denial });
  }
  if (!(await mayResolve(params.userId, root, object, sessionOwnerId))) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        object.type === "session"
          ? "Only the comment's author or the session's owner can resolve it."
          : "Only the comment's author or an editor can resolve it.",
    });
  }
  const isResolved = root.resolvedAt !== null;
  if (isResolved === params.resolved) {
    return { rootId: root.id, resolvedAt: root.resolvedAt, changed: false };
  }
  const [row] = await db
    .update(messages)
    .set(
      params.resolved
        ? { resolvedAt: drizzleSql`now()`, resolvedBy: params.userId }
        : { resolvedAt: null, resolvedBy: null }
    )
    .where(eq(messages.id, root.id))
    .returning({ resolvedAt: messages.resolvedAt });
  broadcastComment({
    channelId,
    object,
    rootId: root.id,
    userId: params.userId,
  });
  return {
    rootId: root.id,
    resolvedAt: row?.resolvedAt ?? null,
    changed: true,
  };
}

export type CommentState = "open" | "resolved";

export interface CommentReply {
  id: string;
  content: string;
  userId: string;
  authorType: string;
  agentUserId: string | null;
  timestamp: Date;
}

export interface CommentThread extends CommentReply {
  anchor: CommentDoorAnchor;
  /** May the VIEWER resolve / re-open it (the same rule the door enforces)? */
  canResolve: boolean;
  resolvedAt: Date | null;
  resolvedBy: string | null;
  replyCount: number;
  replies: CommentReply[];
  /** The session ask this thread is (`askRef`), with its state: draw the ask card. */
  ask?: CommentThreadAsk;
}

export interface CommentThreadAsk {
  sessionId: string;
  slotKey: string;
  askVersion: number;
  state: QuestionState | null;
  answer: RoomPostMeta["answer"] | null;
  closed: RoomPostMeta["closed"] | null;
  settledBy: AskSettledBy | null;
  /** May the VIEWER answer it: the asking session's owner, while it is open. */
  canAnswer: boolean;
}

export interface ObjectCommentsListing {
  /** The room, or null when nobody has spoken about the object yet (a
   *  session with no room yet). */
  channelId: string | null;
  counts: { open: number; resolved: number };
  threads: CommentThread[];
}

function toReply(m: MessageRow): CommentReply {
  return {
    id: m.id,
    content: m.content,
    userId: m.userId,
    authorType: m.authorType,
    agentUserId: m.routedTeammateId ?? null,
    timestamp: m.timestamp,
  };
}

/**
 * THE listing door: an object's (or a session's) comment threads in one
 * state, with both counts. Floored by the object's read floor (a session's:
 * `sessionReadableWhere`) AND the room's channel visibility. Never mints a
 * room (a read does not write).
 */
export async function listObjectComments(params: {
  userId: string;
  /** The acting agent, when an agent reads: it may resolve nothing. */
  agentUserId?: string;
  object: CommentTarget;
  state: CommentState;
}): Promise<ObjectCommentsListing> {
  const empty = {
    channelId: null,
    counts: { open: 0, resolved: 0 },
    threads: [],
  };
  const agent = Boolean(params.agentUserId);
  let roomId: string;
  let sessionOwnerId: string | null = null;
  if (params.object.type === "session") {
    const session = await findReadableSession(
      params.userId,
      params.object.id,
      !agent
    );
    if (!session) throw sessionNotFound("session_not_readable");
    if (!session.channelId) return empty;
    roomId = await sessionRoomFor(params.userId, session, false);
    sessionOwnerId = session.userId;
  } else {
    await assertObjectReadable(params.userId, params.object);
    const room = await findObjectChannel(params.object);
    if (!room) return empty;
    if (!(await canUserSeeChannel(db, room.id, params.userId))) {
      throw new TRPCError({ code: "NOT_FOUND", message: "Object not found" });
    }
    roomId = room.id;
  }

  const isRoot = and(
    eq(messages.channelId, roomId),
    isNull(messages.parentId),
    isNull(messages.deletedAt),
    eq(messages.ephemeral, false),
    // A session room also holds proposal and slot threads (other doors'):
    // only screen comments are its comment threads.
    params.object.type === "session"
      ? drizzleSql`(${messages.metadata} -> 'anchor' ->> 'kind') = 'session'`
      : drizzleSql`(${messages.metadata} -> 'anchor') IS NOT NULL`
  );
  const [counts] = await db
    .select({
      open: drizzleSql<number>`count(*) filter (where ${messages.resolvedAt} is null)::int`,
      resolved: drizzleSql<number>`count(*) filter (where ${messages.resolvedAt} is not null)::int`,
    })
    .from(messages)
    .where(isRoot);

  const roots = await db
    .select()
    .from(messages)
    .where(
      and(
        isRoot,
        params.state === "open"
          ? isNull(messages.resolvedAt)
          : isNotNull(messages.resolvedAt)
      )
    )
    .orderBy(asc(messages.timestamp))
    .limit(THREADS_MAX);

  const threads: CommentThread[] = [];
  // An agent resolves nothing (`setCommentResolved` refuses it), so the
  // listing never offers it a resolve.
  const target = params.object;
  const editor =
    !agent &&
    roots.length > 0 &&
    (target.type === "session"
      ? sessionOwnerId === params.userId
      : await isObjectEditor(params.userId, target));
  const askSessions = [
    ...new Set(roots.flatMap((r) => readAskRef(r)?.sessionId ?? [])),
  ];
  const sessions = askSessions.length
    ? await db
        .select({
          id: focusSessions.id,
          userId: focusSessions.userId,
          outputs: focusSessions.expectedOutputs,
        })
        .from(focusSessions)
        .where(inArray(focusSessions.id, askSessions))
    : [];
  const askOf = (root: MessageRow): CommentThreadAsk | undefined => {
    const ref = readAskRef(root);
    const meta = ref && readRoomPostMeta(root.metadata);
    if (!ref || !meta) return undefined;
    const session = sessions.find((s) => s.id === ref.sessionId);
    const outputs = Array.isArray(session?.outputs)
      ? (session.outputs as ExpectedOutput[])
      : [];
    const slot = outputs[findSlotIndex(outputs, { key: ref.slotKey })];
    // The projector's stamp; a card another door closed says only that it did.
    const settledBy =
      meta.settledBy ??
      (meta.answer ? "answer" : meta.closed || meta.state ? "withdrawn" : null);
    return {
      sessionId: ref.sessionId,
      slotKey: ref.slotKey,
      askVersion: meta.askVersion ?? ref.askVersion,
      state: meta.state ?? null,
      answer: meta.answer ?? null,
      closed: meta.closed ?? null,
      settledBy,
      canAnswer:
        !agent &&
        !settledBy &&
        slot?.owner === "human" &&
        session?.userId === params.userId,
    };
  };
  const rootIds = roots.map((r) => r.id);
  const replies = rootIds.length
    ? await db
        .select()
        .from(messages)
        .where(
          and(
            eq(messages.channelId, roomId),
            inArray(messages.parentId, rootIds),
            isNull(messages.deletedAt),
            eq(messages.ephemeral, false)
          )
        )
        .orderBy(asc(messages.timestamp))
    : [];
  for (const root of roots) {
    const anchor = readThreadAnchor(root);
    // A malformed anchor (or another door's kind) is not a comment thread.
    if (!anchor) continue;
    if ((anchor.kind === "session") !== (target.type === "session")) continue;
    const mine = replies.filter((r) => r.parentId === root.id).map(toReply);
    threads.push({
      ...toReply(root),
      anchor,
      canResolve: !agent && (editor || isAuthor(params.userId, root)),
      resolvedAt: root.resolvedAt,
      resolvedBy: root.resolvedBy,
      replyCount: mine.length,
      replies: mine,
      ...(readAskRef(root) ? { ask: askOf(root) } : {}),
    });
  }

  return {
    channelId: roomId,
    counts: { open: counts?.open ?? 0, resolved: counts?.resolved ?? 0 },
    threads,
  };
}
