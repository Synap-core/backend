/**
 * SEND A LINE — the ONE door through which a PERSON types a line into the
 * conversation of a goal, a record, a document or a session: a preview
 * (`previewSendLine`, a read that writes nothing and mints no room), then the
 * send on their click (`sendLineWords`).
 *
 * The words are stored by the existing send path (`channels.sendMessage`):
 * this file never inserts a message. It reaches that path with the internal
 * `ctx.sendLine` channel, which (a) starts and waits on NO model turn (the
 * room's agent is woken, queued, by the answer loop, never awaited), and
 * (b) tells the owner-reply step WHICH question the words may answer.
 *
 * Everything is re-checked at send time; the preview is never trusted.
 */
import { TRPCError } from "@trpc/server";
import {
  db,
  and,
  desc,
  drizzleSql,
  eq,
  focusSessions,
  messages,
  runnerLiveSql,
  sessionRunners,
} from "@synap/database";
import { APP_PERSON_KEY_TYPE } from "@synap/database/schema";
import { resolveSessionTitle } from "@synap-core/types/focus-sessions";
import type { Context } from "../../context.js";
import { channelsRouter } from "../../routers/channels.js";
import { sessionReadableWhere } from "../../access/session-visibility.js";
import { APP_PERSON_WRITE_UNSUPPORTED } from "../../access/grant-door-fence.js";
import { assertKeyMayWrite } from "../../utils/assert-key-may-write.js";
import {
  assertObjectReadable,
  ensureObjectChannelFor,
  findObjectChannel,
  type ObjectRef,
} from "../comments/object-channel.js";
import { getChatTurnByRequest } from "../chat-turns/chat-turn-store.js";
import { resolveRoomSession } from "../messaging/room-session.js";
import {
  conversationHolder,
  holderSessionOf,
} from "../focus-sessions/conversation-holder.js";
import {
  answerGrantWrite,
  findOpenQuestion,
  openQuestionStep,
  type OwnerRoomReplyResult,
} from "../focus-sessions/session-answer.js";

export const SEND_LINE_KINDS = [
  "track",
  "entity",
  "document",
  "session",
] as const;
export type SendLineKind = (typeof SEND_LINE_KINDS)[number];
export interface SendLineTarget {
  kind: SendLineKind;
  id: string;
}

/** Who can read the words, as a value (never a sentence). */
export type SendLineAudience =
  | { kind: "object_readers"; objectKind: "track" | "entity" | "document" }
  | { kind: "session_room"; sessionId: string };

/** Who is in charge there. A session the caller may not read is only "somebody". */
export type SendLineHolder =
  | {
      kind: "session";
      sessionId: string;
      title: string;
      lastSeenAt: string | null;
      /** A runner of it is live now (THE runner rule, `RUNNER_LIVE_WINDOW_SECONDS`). */
      seenRecently: boolean;
    }
  | { kind: "somebody" };

export interface SendLineQuestion {
  id: string;
  text: string;
  /**
   * `approval_card` and `commitment` are answered on their card, never here;
   * `question` may be answered by a line (`answering: id`) or sent beside.
   */
  kind: "approval_card" | "commitment" | "question";
  askedAt: string;
}

export interface SendLinePreview {
  name: string | null;
  /** The room, or null when nobody has spoken there yet. */
  conversationId: string | null;
  holder: SendLineHolder | null;
  audience: SendLineAudience;
  question: SendLineQuestion | null;
}

export type SendLineDelivery =
  "answered" | "woken" | "delivered" | "nobody_to_wake" | "unknown";

export interface SendLineSent {
  conversationId: string;
  messageId: string;
  delivery: SendLineDelivery;
}

export const SEND_LINE_REFUSALS = {
  personOnly: "PERSON_ONLY",
  appSignIn: "GRANT_DOOR_UNSUPPORTED",
  untrustedView: "SEND_LINE_UNTRUSTED_VIEW",
  questionNotOpen: "SEND_LINE_QUESTION_NOT_OPEN",
  answerOnCard: "SEND_LINE_ANSWER_ON_CARD",
  noRoom: "SEND_LINE_NO_ROOM",
} as const;

const refuse = (
  code: "FORBIDDEN" | "CONFLICT" | "PRECONDITION_FAILED",
  reasonCode: string,
  message: string
) => new TRPCError({ code, message, cause: { reasonCode } });

type CallerCtx = Pick<
  Context,
  "userId" | "agentUserId" | "keyType" | "workspaceId"
> &
  Partial<Pick<Context, "isHubProtocol" | "personRoster">>;

interface Caller {
  userId: string;
  roster: boolean;
}

/** A framed view that is not trusted writes and reads nothing here. */
async function assertViewTrusted(
  viewContext: { viewId?: string; typeKey?: string } | undefined,
  userId: string,
  workspaceId: string | null
): Promise<void> {
  if (!viewContext) return;
  const { resolveViewTrust } = await import("../view-trust-service.js");
  const trust = await resolveViewTrust(viewContext, userId, workspaceId);
  if (!trust.trusted) {
    throw refuse(
      "FORBIDDEN",
      SEND_LINE_REFUSALS.untrustedView,
      "This view is not trusted to speak for you: send the line from the command bar."
    );
  }
}

/** A person only: an agent's key and a connected app's sign-in are refused. */
export function assertPerson(ctx: CallerCtx): void {
  if (ctx.agentUserId) {
    throw refuse(
      "FORBIDDEN",
      SEND_LINE_REFUSALS.personOnly,
      "Sending a line is the person's door: an agent posts through synap_post_message."
    );
  }
  if (ctx.keyType === APP_PERSON_KEY_TYPE) {
    throw refuse(
      "FORBIDDEN",
      SEND_LINE_REFUSALS.appSignIn,
      APP_PERSON_WRITE_UNSUPPORTED
    );
  }
}

interface ResolvedTarget {
  ref: SendLineTarget;
  name: string | null;
  workspaceId: string | null;
  /** The room, when it exists (never minted here). */
  channelId: string | null;
  /** For a session target: the session whose own room this is. */
  sessionId: string | null;
}

/** The target as the caller may read it; NOT_FOUND for missing and unreadable alike. */
async function resolveTarget(
  caller: Caller,
  target: SendLineTarget
): Promise<ResolvedTarget> {
  if (target.kind === "session") {
    const [row] = await db
      .select({
        id: focusSessions.id,
        title: focusSessions.title,
        goal: focusSessions.goal,
        workspaceId: focusSessions.workspaceId,
        channelId: focusSessions.channelId,
      })
      .from(focusSessions)
      .where(and(eq(focusSessions.id, target.id), sessionReadableWhere(caller)))
      .limit(1);
    if (!row) {
      throw new TRPCError({ code: "NOT_FOUND", message: "Not found" });
    }
    return {
      ref: target,
      name: resolveSessionTitle(row),
      workspaceId: row.workspaceId ?? null,
      channelId: row.channelId ?? null,
      sessionId: row.id,
    };
  }
  const ref: ObjectRef = { type: target.kind, id: target.id };
  const { workspaceId, title } = await assertObjectReadable(caller.userId, ref);
  const room = await findObjectChannel(ref);
  return {
    ref: target,
    name: title,
    workspaceId,
    channelId: room?.id ?? null,
    sessionId: null,
  };
}

function audienceOf(t: ResolvedTarget): SendLineAudience {
  return t.ref.kind === "session"
    ? { kind: "session_room", sessionId: t.ref.id }
    : { kind: "object_readers", objectKind: t.ref.kind };
}

/** A runner of the session is live now: THE runner rule. */
async function sessionSeen(sessionId: string): Promise<{
  lastSeenAt: string | null;
  seenRecently: boolean;
}> {
  const [newest] = await db
    .select({ lastSeenAt: sessionRunners.lastSeenAt })
    .from(sessionRunners)
    .where(eq(sessionRunners.sessionId, sessionId))
    .orderBy(desc(sessionRunners.lastSeenAt))
    .limit(1);
  const [live] = await db
    .select({ sessionId: sessionRunners.sessionId })
    .from(sessionRunners)
    .where(and(eq(sessionRunners.sessionId, sessionId), runnerLiveSql()))
    .limit(1);
  return {
    lastSeenAt: newest?.lastSeenAt?.toISOString() ?? null,
    seenRecently: !!live,
  };
}

/** The session in charge of the target's conversation, whoever it belongs to. */
async function inChargeOf(t: ResolvedTarget): Promise<string | null> {
  if (t.sessionId) return t.sessionId;
  if (!t.channelId) return null;
  return (await conversationHolder(db, t.channelId))?.sessionId ?? null;
}

async function holderOf(
  caller: Caller,
  sessionId: string
): Promise<SendLineHolder> {
  const [row] = await db
    .select({
      id: focusSessions.id,
      title: focusSessions.title,
      goal: focusSessions.goal,
    })
    .from(focusSessions)
    .where(and(eq(focusSessions.id, sessionId), sessionReadableWhere(caller)))
    .limit(1);
  if (!row) return { kind: "somebody" };
  return {
    kind: "session",
    sessionId: row.id,
    title: resolveSessionTitle(row),
    ...(await sessionSeen(row.id)),
  };
}

/** The open question in the room and what kind of step it is. */
async function readQuestion(
  t: ResolvedTarget
): Promise<SendLineQuestion | null> {
  if (!t.channelId) return null;
  const q = await findOpenQuestion(t.channelId);
  if (!q) return null;
  const roomSessionId =
    (await resolveRoomSession(t.channelId))?.id ??
    (await holderSessionOf(t.channelId))?.id ??
    null;
  return {
    id: q.id,
    text: q.content,
    kind: await openQuestionStep({
      channelId: t.channelId,
      question: q,
      roomSessionId,
    }),
    askedAt: q.timestamp.toISOString(),
  };
}

/** A READ: writes nothing, creates no room. A failed read throws, never "empty". */
export async function previewSendLine(p: {
  ctx: CallerCtx;
  target: SendLineTarget;
  viewContext?: { viewId?: string; typeKey?: string };
}): Promise<SendLinePreview> {
  assertPerson(p.ctx);
  const userId = p.ctx.userId!;
  await assertViewTrusted(p.viewContext, userId, p.ctx.workspaceId ?? null);
  const caller = { userId, roster: rosterOf(p.ctx) };
  const t = await resolveTarget(caller, p.target);
  const heldBy = await inChargeOf(t);
  return {
    name: t.name,
    conversationId: t.channelId,
    holder: heldBy ? await holderOf(caller, heldBy) : null,
    audience: audienceOf(t),
    question: await readQuestion(t),
  };
}

function rosterOf(ctx: CallerCtx): boolean {
  if (ctx.agentUserId) return false;
  return !ctx.isHubProtocol || ctx.personRoster === true;
}

/**
 * What became of the words, from what the owner-reply step did. Pure.
 * `inCharge`: a session is in charge of the conversation; `seenRecently`: one
 * of its runners is live (THE runner rule).
 */
export function deliveryOf(p: {
  reply: OwnerRoomReplyResult | null;
  inCharge: boolean;
  seenRecently: boolean;
}): SendLineDelivery {
  const r = p.reply;
  if (!r) return "unknown";
  switch (r.status) {
    case "failed":
      return "unknown";
    case "no_session":
      return "nobody_to_wake";
    case "not_owner":
    case "ask_revised":
      return "delivered";
    case "answered":
      // A reply the slot's ask did not take stays a word to the agent only.
      if (r.slot === "kept_owed") return r.woke ? "woken" : "delivered";
      return "answered";
    case "no_open_question":
      if (r.woke) return "woken";
      // Reachable, woken moments ago: a pod-run agent has no runner to be seen.
      if (r.held) return "delivered";
      return p.inCharge && p.seenRecently ? "delivered" : "nobody_to_wake";
  }
}

/** Did this stored message answer a question? (the stamp carries its id) */
async function answeredBy(
  channelId: string,
  messageId: string
): Promise<boolean> {
  const [row] = await db
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.channelId, channelId),
        drizzleSql`(${messages.metadata} #>> '{roomPost,answer,messageId}') = ${messageId}`
      )
    )
    .limit(1);
  return !!row;
}

/**
 * Store the words in the target's room (once per `clientRequestId`) and say
 * how they were delivered. Refuses, storing nothing, on any failed check.
 */
export async function sendLineWords(p: {
  ctx: CallerCtx;
  target: SendLineTarget;
  text: string;
  clientRequestId: string;
  /** The open question's id, or null for "beside it". */
  answering: string | null;
  viewContext?: { viewId?: string; typeKey?: string };
}): Promise<SendLineSent> {
  const { ctx } = p;
  assertPerson(ctx);
  const userId = ctx.userId!;
  await assertViewTrusted(p.viewContext, userId, ctx.workspaceId ?? null);
  const caller = { userId, roster: rosterOf(ctx) };
  const t = await resolveTarget(caller, p.target);

  // A key bounded by a grant may post here, before anything is stored. The
  // shape of the Hub room-post rule (`roomPostGrantWrite`).
  await assertKeyMayWrite(
    t.sessionId
      ? await answerGrantWrite(t.sessionId)
      : {
          subjectType: "message",
          action: "create",
          workspaceId: t.workspaceId,
          data: { id: t.channelId ?? t.ref.id },
        }
  );

  // A retry of a send that already landed answers as that send did: the
  // question it answered is closed by now, and that is no refusal.
  const prior = await getChatTurnByRequest({
    userId,
    requestId: p.clientRequestId,
  });
  if (prior) {
    return {
      conversationId: prior.channelId,
      messageId: prior.userMessageId,
      delivery: (await answeredBy(prior.channelId, prior.userMessageId))
        ? "answered"
        : "unknown",
    };
  }

  if (p.answering !== null) {
    const open = await readQuestion(t);
    if (!open || open.id !== p.answering) {
      throw refuse(
        "CONFLICT",
        SEND_LINE_REFUSALS.questionNotOpen,
        "That question is not the open one any more. Nothing was sent: read the question again."
      );
    }
    if (open.kind !== "question") {
      throw refuse(
        "FORBIDDEN",
        SEND_LINE_REFUSALS.answerOnCard,
        open.kind === "approval_card"
          ? "An approval is answered on its card. Nothing was sent."
          : "A commitment is answered on its card. Nothing was sent."
      );
    }
  }

  let channelId = t.channelId;
  if (!channelId) {
    if (t.sessionId) {
      throw refuse(
        "PRECONDITION_FAILED",
        SEND_LINE_REFUSALS.noRoom,
        "This session has no room to speak in. Nothing was sent."
      );
    }
    channelId = (
      await ensureObjectChannelFor(userId, {
        type: p.target.kind as ObjectRef["type"],
        id: p.target.id,
      })
    ).id;
  }

  const sendLine: NonNullable<Context["sendLine"]> = {
    answering: p.answering,
  };
  let messageId: string;
  try {
    const sent = await channelsRouter
      .createCaller({ ...ctx, sendLine } as unknown as Context)
      .sendMessage({
        channelId,
        content: p.text,
        clientRequestId: p.clientRequestId,
      });
    messageId =
      (sent as { userMessageId?: string }).userMessageId ?? sent.messageId;
  } catch (err) {
    // A failure after the words were stored is not "not sent": the turn row is
    // written with them, so it says which. Without it nothing was stored.
    const stored = await getChatTurnByRequest({
      userId,
      requestId: p.clientRequestId,
    });
    if (!stored) throw err;
    return {
      conversationId: stored.channelId,
      messageId: stored.userMessageId,
      delivery: "unknown",
    };
  }

  // The words are kept. From here nothing may throw: an error would make the
  // person send again.
  let delivery: SendLineDelivery = "unknown";
  try {
    const reply = sendLine.outcome?.ownerReply ?? null;
    let inCharge = false;
    let seenRecently = false;
    if (reply?.status === "no_open_question" && !reply.woke && !reply.held) {
      const heldBy = await inChargeOf({ ...t, channelId });
      if (heldBy) {
        inCharge = true;
        seenRecently = (await sessionSeen(heldBy)).seenRecently;
      }
    }
    delivery = deliveryOf({ reply, inCharge, seenRecently });
  } catch {
    delivery = "unknown";
  }
  return { conversationId: channelId, messageId, delivery };
}
