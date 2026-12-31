/**
 * postChannelMessage — shared service behind the MCP `synap_post_message` tool.
 *
 * Inserts a single message into a channel and, when `triggerAI` is set, emits a
 * CHAT_MESSAGE realtime event flagged to trigger an AI reply. Extracted verbatim
 * from the MCP adapter so the tool handler does ZERO direct DB work. The Hub
 * REST `POST /threads/:id/messages` door sends every AGENT QUESTION through
 * here too (one code path for a question); its other posts keep their own
 * insert (their own autoRespond trigger and the owner's reply loop).
 *
 * RETRIES: a tool call's retry is held by the write wrapper every MCP tool passes
 * (`routers/mcp/write-receipt.ts`, `write_receipts`). What stays here is the
 * EXPLICIT `idempotencyKey` → the message id is derived from it, so a retry
 * collapses on the PRIMARY KEY (`ON CONFLICT DO NOTHING`); internal callers
 * (seed-once, comments, process rooms) depend on it. On a duplicate hit the AI turn
 * is NOT re-triggered (at-most-once external effect).
 */

import type { ResolvedSessionPost } from "./session-post.js";
import {
  ROUTE_CHOICE_META_KEY,
  SESSION_POST_META_KEY,
  type RouteChoiceMeta,
  type SessionPostMeta,
} from "@synap-core/types/agents";
import { randomUUID } from "crypto";
import type { SlotAsk } from "@synap/playbooks";
import type { AskResolvesWhen } from "@synap-core/types/ask";
import type { AskCost } from "@synap-core/types/ask/envelope";
import { TRPCError } from "@trpc/server";
import { isLikelyUUID } from "@synap-core/types/proposals";
import {
  db,
  channels,
  messages,
  MessageRole,
  MessageAuthorType,
  MessageCategory,
  RoutedSource,
  computeMessageHash,
  dispatchMessageEvent,
  oweMessageEvent,
  and,
  eq,
  inArray,
  isNull,
  focusSessions,
  drizzleSql,
} from "@synap/database";
import { createLogger } from "@synap-core/core";
import {
  type WriteAckState,
  deterministicUuidFromKey,
} from "../../utils/write-door-idempotency.js";
import { channelVisibilityWhere } from "../../utils/channel-visibility.js";
import { emitPodMessageChanged } from "../../utils/chat-message-changed.js";
import { notifyRoomPost } from "./notify-room-post.js";
import {
  ROOM_POST_META_KEY,
  roomPostMeta,
  type RoomPostSlotRef,
  type RoomPostKind,
  type RoomPostRecord,
  type RoomPostDecision,
} from "./room-post-kind.js";
import { withRoomPostSlotRef } from "./room-post-slot-sql.js";
import type { AutoRespondSkip } from "../../utils/trigger-auto-respond.js";
import type { CommentAskRef } from "../comments/ask-on-anchor.js";

const logger = createLogger({ module: "post-message" });

export interface PostChannelMessageParams {
  channelId: string;
  content: string;
  /** "user" | "system" | anything else → assistant. */
  role?: string;
  triggerAI?: boolean;
  userId: string;
  /**
   * Optional caller-supplied idempotency key. When present, the message id is
   * derived from it so a retry collapses on the primary key (window-less). When
   * absent, a short-window content-equality dedup guards fast retries.
   */
  idempotencyKey?: string;
  /**
   * The acting AGENT's principal, when an agent key authored this post.
   *
   * `userId` is always the HUMAN owner — `api-key-auth.ts` remaps an agent key
   * to its owner — so without this, two agents posting into one channel produce
   * byte-identical rows and a reader cannot attribute either. Mirrors the
   * established door `rest/entities.ts:1027`. Absent ⇒ a human wrote it.
   */
  agentUserId?: string;
  /**
   * Pod-internal (the room projector): this question is the room's COPY of an
   * ask already on its slot. Files nothing, claims no run, pushes nobody.
   */
  slotCopy?: boolean;
  /**
   * Pod-internal (the room projector), with `slotCopy`: the decision the slot
   * asks, as data beside the card's words (`roomPost.decision`).
   */
  decision?: RoomPostDecision;
  /**
   * Pod-internal: the slot's key and ask version, from a caller that already
   * holds the slot (the room projector). An agent's own question resolves it
   * here (`checkRoomQuestionSlot`).
   */
  slotRef?: RoomPostSlotRef;
  /**
   * What an AGENT's post is: `'question'` (the person is needed — pushes once
   * per session window when the room is a session's) or `'update'` (default:
   * progress/results — in-app only, never a push). Ignored for a human's post,
   * whose only notifications are the @mentions it names.
   */
  kind?: RoomPostKind;
  /**
   * For a `kind: 'question'` post: the declared label of the owed slot the
   * question is about. Persisted with the kind (`messages.metadata.roomPost`),
   * so the session owner's reply can be recorded on THAT slot
   * (`session-answer.ts`). Ignored on an update or a human's post.
   */
  slotLabel?: string;
  /**
   * With a `question`: HOW the person answers it — already parsed
   * (`AskSchema`). With a `slotLabel` it is filed ON that slot
   * (`fileRoomQuestionOnSlot`); without one the question is its OWN ask
   * (`slotless-room-question.ts`). Absent ⇒ a free-text answer.
   */
  ask?: SlotAsk;
  /**
   * With a `question`: what answers it without the person (A7). With a
   * `slotLabel`, vetted by the post door BEFORE posting
   * (`vetRoomQuestionResolvesWhen`); without one, when the ask is planned.
   */
  resolvesWhen?: AskResolvesWhen;
  /**
   * With a `question` + `slotLabel`: the provider tool call this card asks the
   * person to approve (`RoomPostMeta.confirmationId`). SERVER-INTERNAL — set
   * only by the external-agent status poll, never passed from a wire.
   */
  providerConfirmationId?: string;
  /**
   * A COMMENT in an object room (Documents v2): the thread root it replies to
   * (`messages.parent_id`), and/or the object anchor a root carries
   * (`messages.metadata.anchor`, the D19 contract). Written ONLY by the
   * comments service (`services/comments`), which floors the caller on the
   * object and validates both first — never passed straight from a wire.
   * Either one marks the row `message_category = 'comment'`.
   */
  comment?: {
    parentId?: string;
    anchor?: Record<string, unknown>;
    /**
     * A root that ASKS (`services/comments/ask-on-anchor.ts`): the session ask
     * it points to, stored as `metadata.askRef` and as the room-question card
     * (`roomPost`) the room projector converges. Files and notifies nothing:
     * the slot already did.
     */
    askRef?: CommentAskRef;
  };
  /**
   * The room's "who should answer?" question (`@synap-core/types/agents`
   * `RouteChoiceMeta`), persisted at `messages.metadata.routeChoice`.
   * SERVER-INTERNAL — written only by `offerRoomChoice` from the route's own
   * candidates, never passed from a wire.
   */
  routeChoice?: RouteChoiceMeta;
  /**
   * A COORDINATION POST's stamp (`messages.metadata.sessionPost`): an agent's
   * typed message to another session. SERVER-INTERNAL — built only by
   * `resolveSessionPost` (`session-post.ts`) from the verified principal and
   * the sender session it derived, never passed from a wire. Agent posts only.
   * Such a post notifies no person (`notifyRoomPost`).
   */
  sessionPost?: SessionPostMeta;
  /**
   * Decides the stamp's wake and root INSIDE the insert's transaction
   * (`ResolvedSessionPost.settle`): the cap reads and the insert share one
   * transaction and the pair lock. When given, it replaces `sessionPost`.
   */
  settleSessionPost?: ResolvedSessionPost["settle"];
  /**
   * A HOLDER WAKE note's mark (`messages.metadata.holderWake`): `pending`
   * until the door reached the agent, then `woken`. SERVER-INTERNAL — written
   * only by `wakeSessionHolder` (`wake-session-holder.ts`), never from a wire.
   */
  holderWake?: "pending";
  /**
   * The pod's record of what a session created
   * (`messages.metadata.roomPost.record`). SERVER-INTERNAL — written only by
   * `session-record-line.ts`, on a system line, never from a wire.
   */
  record?: RoomPostRecord;
  /**
   * ⚠️ NOT written to `messages.sessionId`. That column FKs to `sessions` (the
   * channel-scoped conversation-memory session), whereas `X-Session-Id` carries
   * a FOCUS session id — writing one into the other violates the FK and 500s the
   * post. A focus session owns its channel (`focus_sessions.channelId`), so the
   * linkage already exists through the channel. Kept only so callers may pass it
   * without error; it is deliberately unused.
   */
  sessionId?: string | null;
  /**
   * Who the channel write floor reads, when it is not `userId`: the Hub door
   * floors on the AUTHENTICATED key owner while posting as the acting user.
   */
  floorUserId?: string;
  /**
   * The caller's own message metadata, ALREADY gated (anchor) and stripped of
   * every server-owned key by the door. Server stamps are written over it.
   */
  clientMetadata?: Record<string, unknown>;
  /** A repeated slot question posts its own message, never edits the open one. */
  separateCards?: boolean;
  /**
   * The messages of THIS channel the post answers, stored at
   * `messages.metadata.answers`. An id of no live message here is dropped and
   * named in `warnings`, never a refusal. Not `parent_id` (that is branching).
   */
  answers?: string[];
}

/**
 * What `triggerAI` did (present only when the post asked for it): an agent
 * turn queued, or why none started. Never a silent success: a GROUP room
 * wakes an agent only when one is named, only a `user` message starts a turn,
 * an idempotent replay starts nothing new.
 */
export type PostAiTurn =
  | { status: "started" }
  | {
      status: "skipped";
      reason:
        | AutoRespondSkip
        | "not_a_user_message"
        | "duplicate_post"
        | "edited_post";
    };

export interface PostChannelMessageResult {
  success: true;
  messageId: string;
  channelId: string;
  /** applied = inserted now; duplicate-ignored = idempotent replay of a prior post. */
  ackState: WriteAckState;
  /** Present on a duplicate hit — the prior message id (same as `messageId`). */
  priorMessageId?: string;
  /**
   * The slot already had an open question: its card (`messageId`) was EDITED
   * to this content, no new message.
   */
  updated?: true;
  /** With `triggerAI`: whether an agent turn started, or why not. */
  aiTurn?: PostAiTurn;
  /** What of `answers` was not recorded, in words. */
  warnings?: string[];
  /**
   * An agent's `question` naming a `slotLabel`: what filing it ON the slot did
   * (`fileRoomQuestionOnSlot`) — `blocked` when the slot now carries the
   * question as its ask; otherwise why not (`already_done`, `not_found`,
   * `failed`). A slot the session does not declare, or a room with no
   * session, is REFUSED before posting (`checkRoomQuestionSlot`), so
   * `unknown_label` / `no_session` only reach here on a race. Absent for
   * every other post. `hint` when the ask's prompt only repeats the slot's
   * label (`ask-text.ts`): filed anyway, said back.
   */
  slot?: {
    status: string;
    hint?: string;
    warnings?: string[];
    /** ONE CARD PER QUESTION: the open card this question was filed on instead. */
    deduped?: { key: string | null; label: string; asked: string };
    /** What asking cost (A9): open questions and asks today, against the soft caps. */
    askCost?: AskCost;
    /** A question with no `slotLabel`: the session and key of the ask it became. */
    sessionId?: string;
    key?: string;
    /** `status: "proposed"`: the proposal the person reviews first. */
    proposalId?: string;
  };
}

/**
 * The id a post with this `idempotencyKey` lands under — known BEFORE the post,
 * so a caller can stamp a record that names the message and post only once
 * that record has committed (the answer door: a refusal then leaves no
 * message behind). The ONE derivation; `postChannelMessage` uses it too.
 */
export function postedMessageIdFor(
  channelId: string,
  idempotencyKey: string
): string {
  return deterministicUuidFromKey(
    `post_message:${channelId}:${idempotencyKey.trim()}`
  );
}

/**
 * WHO WROTE this post — the ONE derivation of `messages.authorType` for this
 * door. `userId` is always the HUMAN owner (see `agentUserId`), so the owner id
 * on a row says nothing about who spoke; the author type does:
 *   - an agent key authored it            → `ai_agent`
 *   - a `user`-role post (a person typing) → `human`
 *   - anything else (`assistant` / `system` with no agent: the POD speaking —
 *     recall, input, dispatch and route notices)  → `bot`
 * It used to be `agentUserId ? ai_agent : human`, which filed every pod notice
 * as the owner's own words (verified live 2026-10-22 on the session-recall
 * notice) — a reader that trusts `authorType: 'human'` (the answer door, the
 * bridge wake, attention counts) then mistook the pod for the person.
 */
export function authorTypeForPost(p: {
  role: string;
  agentUserId?: string;
}): MessageAuthorType {
  if (p.agentUserId) return MessageAuthorType.AI_AGENT;
  return p.role === "user" ? MessageAuthorType.HUMAN : MessageAuthorType.BOT;
}

/** Build a duplicate-ignored receipt for a prior message id (pure — no I/O). */
function duplicateReceipt(
  msgId: string,
  channelId: string
): PostChannelMessageResult {
  return {
    success: true,
    messageId: msgId,
    channelId,
    ackState: "duplicate-ignored",
    priorMessageId: msgId,
  };
}

/**
 * Channel WRITE floor for this door.
 *
 * This service used to take a caller-supplied `channelId` and insert straight
 * into it — no authorization at all. Since `synap_post_message` is in the
 * curated MCP tool set, any key holding `mcp.write` plus a known channel UUID
 * could append to that channel and, with `triggerAI`, make that channel's agent
 * take a turn.
 *
 * The predicate is `channelVisibilityWhere` — the canonical channel access
 * predicate, the SAME one the Hub REST message-append doors
 * (`hub-protocol/rest/threads.ts` `callerMayWriteToChannel`),
 * `hub-protocol/sessions.ts` (`assertChannelVisible`) and the access-layer
 * `VisibilityRule` for `channels` (`access/registry.ts`) all floor on. It is
 * deliberately NOT a new rule.
 *
 * ⚠️ It is a READ predicate: "can SEE the channel" APPROXIMATES "may WRITE to
 * the channel", because no write-side channel predicate exists today (same
 * caveat, verbatim, as the Hub REST door). A session-owned channel keeps
 * working: `focus_sessions.channelId` points at a channel owned by the caller
 * (branch 1) or shared into a workspace they belong to (branch 3).
 *
 * `userId` MUST be the AUTHENTICATED key owner — `api-key-auth.ts` remaps an
 * agent key to its human owner, so an agent post is floored by what its owner
 * may see, never by a body-supplied author.
 *
 * NOT_FOUND (never FORBIDDEN) on an invisible channel, per the convention in
 * `hub-protocol/context.ts`: the "does not exist" and "not yours" cases stay
 * indistinguishable so no existence oracle is created. A non-UUID id is
 * rejected here rather than bound into a Postgres `uuid` comparison (which
 * throws `invalid input syntax for type uuid` and escapes as a bare 500).
 */
async function assertCallerMayPostToChannel(
  channelId: string,
  userId: string
): Promise<{ workspaceId: string | null }> {
  const [row] =
    typeof channelId === "string" && isLikelyUUID(channelId)
      ? await db
          .select({ id: channels.id, workspaceId: channels.workspaceId })
          .from(channels)
          .where(
            and(eq(channels.id, channelId), channelVisibilityWhere(userId))
          )
          .limit(1)
      : [];

  if (!row) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Channel not found" });
  }
  return { workspaceId: row.workspaceId ?? null };
}

/** The `answers` ids that name a live message of this channel, and the rest. */
async function readAnsweredIds(
  channelId: string,
  asked: readonly string[]
): Promise<{ kept: string[]; dropped: string[] }> {
  const ids = [...new Set(asked)];
  const wellFormed = ids.filter((id) => isLikelyUUID(id));
  const rows = wellFormed.length
    ? await db
        .select({ id: messages.id })
        .from(messages)
        .where(
          and(
            eq(messages.channelId, channelId),
            inArray(messages.id, wellFormed),
            isNull(messages.deletedAt)
          )
        )
    : [];
  const here = new Set(rows.map((r) => r.id));
  return {
    kept: ids.filter((id) => here.has(id)),
    dropped: ids.filter((id) => !here.has(id)),
  };
}

/**
 * An agent's question ABOUT A SLOT is filed on that slot as its ask
 * (`room-question-slot.ts`). After the post: the question stands whatever the
 * slot says, and the outcome is reported, never thrown. `undefined` when the
 * post is not a slot question.
 */
async function fileSlotQuestion(
  params: PostChannelMessageParams,
  messageId: string
): Promise<PostChannelMessageResult["slot"]> {
  const { channelId, content, userId, agentUserId } = params;
  if (
    !agentUserId ||
    params.slotCopy ||
    params.kind !== "question" ||
    !params.slotLabel?.trim()
  )
    return undefined;
  const { fileRoomQuestionOnSlot } =
    await import("../focus-sessions/room-question-slot.js");
  try {
    const filed = await fileRoomQuestionOnSlot({
      channelId,
      slotLabel: params.slotLabel,
      question: content,
      ...(params.ask ? { ask: params.ask } : {}),
      ...(params.resolvesWhen ? { resolvesWhen: params.resolvesWhen } : {}),
      agentUserId,
      userId,
      messageId,
    });
    return {
      status: filed.status,
      ...("deduped" in filed && filed.deduped
        ? { deduped: filed.deduped }
        : {}),
      ...("hint" in filed && filed.hint ? { hint: filed.hint } : {}),
      ...("warnings" in filed && filed.warnings?.length
        ? { warnings: filed.warnings }
        : {}),
      ...("askCost" in filed && filed.askCost
        ? { askCost: filed.askCost }
        : {}),
    };
  } catch (err) {
    logger.warn(
      { err, channelId, messageId },
      "question post: filing the question on its slot failed — the post stands"
    );
    return { status: "failed" };
  }
}

/**
 * ONE OPEN CARD PER SLOT: an agent asking again on a slot whose question is
 * still open EDITS that card (the room's copy of the ask included) instead of
 * posting a second one. Returns the edited message's id, or `null` when there
 * is nothing to edit and the post inserts as usual.
 *
 * No `message.sent`, no mention and no question push: nobody is told twice.
 * A relay waiting for the person's tap answered the OLD words, so it is
 * dropped. An external tool call's approval card is never rewritten, nor is a
 * card turned into one: its typed confirm settles that call.
 */
async function editOpenSlotQuestion(
  params: PostChannelMessageParams,
  slotNames: readonly string[],
  slotRef: RoomPostSlotRef | undefined,
  newMessageId: string
): Promise<string | null> {
  const { channelId, content, userId, agentUserId } = params;
  if (!agentUserId || params.providerConfirmationId || params.comment) {
    return null;
  }
  // A keyed replay of a post that DID insert stays a duplicate: its old words
  // must not overwrite a later edit.
  if (params.idempotencyKey?.trim()) {
    const [replayed] = await db
      .select({ id: messages.id })
      .from(messages)
      .where(eq(messages.id, newMessageId))
      .limit(1);
    if (replayed) return null;
  }

  const { findOpenQuestion } =
    await import("../focus-sessions/session-answer.js");
  let open: Awaited<ReturnType<typeof findOpenQuestion>> = null;
  for (const slotLabel of slotNames) {
    open = await findOpenQuestion(channelId, { slotLabel });
    if (open) break;
  }
  if (!open || open.confirmationId) return null;
  const messageId = open.id;

  const owed = await db.transaction((tx) =>
    editRoomAskCard(tx, {
      messageId,
      channelId,
      userId,
      content,
      slotRef,
      // Whoever asked last may withdraw it and is woken by the answer.
      routedTeammateId: agentUserId,
    })
  );
  if (!owed) return null;
  await announceRoomAskCardEdit(owed, { channelId, messageId });
  return messageId;
}

type RoomAskCardTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * THE one in-place edit of a room question card (this door, and the room
 * projector when a slot's ask moves to a new version). Still open: a card
 * answered, closed or deleted meanwhile is left alone (`null`). A relay
 * waiting for the person's tap answered the old version, so it is dropped.
 * Without `content` the words stay (an agent's own card): only its slot ref
 * moves. Returns what the edit owes; after the commit, hand it to
 * {@link announceRoomAskCardEdit}.
 */
export async function editRoomAskCard(
  tx: RoomAskCardTx,
  p: {
    messageId: string;
    channelId: string;
    userId: string;
    content?: string;
    /** The slot's key and ask version; `undefined` leaves the card's ref. */
    slotRef?: RoomPostSlotRef;
    routedTeammateId?: string;
    /** The decision the slot asks, rewritten with the words (`roomPost.decision`). */
    decision?: RoomPostDecision;
  }
) {
  let unrelayed = drizzleSql`${messages.metadata} #- ${`{${ROOM_POST_META_KEY},pendingRelay}`}::text[]`;
  if (p.decision) {
    unrelayed = drizzleSql`jsonb_set(${unrelayed}, ${`{${ROOM_POST_META_KEY},decision}`}::text[], ${JSON.stringify(p.decision)}::jsonb, true)`;
  }
  const rows = await tx
    .update(messages)
    .set({
      ...(p.content !== undefined
        ? {
            content: p.content,
            hash: computeMessageHash(p.messageId, p.content),
            editedAt: new Date(),
          }
        : {}),
      ...(p.routedTeammateId
        ? {
            routedTeammateId: p.routedTeammateId,
            routedSource: RoutedSource.DIRECT,
          }
        : {}),
      metadata: p.slotRef
        ? withRoomPostSlotRef(unrelayed, p.slotRef)
        : unrelayed,
    })
    // Not `openRoomQuestionConditions`: the pod's own card of an agent-less
    // ask is not agent-authored, and must be editable too.
    .where(
      and(
        eq(messages.id, p.messageId),
        isNull(messages.deletedAt),
        drizzleSql`${messages.metadata}->${ROOM_POST_META_KEY}->>'kind' = 'question'`,
        drizzleSql`NOT ((${messages.metadata}->${ROOM_POST_META_KEY}) ? 'answer')`,
        drizzleSql`NOT ((${messages.metadata}->${ROOM_POST_META_KEY}) ? 'closed')`
      )
    )
    .returning({ id: messages.id });
  if (rows.length === 0) return null;
  return oweRoomPostEdit(tx, p);
}

/** The edit's fact (search re-index), as the person's own edit door owes. */
async function oweRoomPostEdit(
  tx: RoomAskCardTx,
  p: { messageId: string; channelId: string; userId: string }
) {
  const { oweEvent } = await import("@synap/events");
  return oweEvent(tx, {
    subjectType: "channel_message",
    action: "update",
    subjectId: p.messageId,
    userId: p.userId,
    data: { channelId: p.channelId },
    delivery: "full",
  });
}

/**
 * The same in-place edit for a pod NOTICE (a `system` line, no agent): its
 * words are replaced by the later state of the thing it is about, so the room
 * keeps one line per thing. `onlyUnedited` leaves a line that was already
 * replaced. Returns `missing` when no such live line exists (the caller posts),
 * `kept` when nothing had to change.
 */
export async function replacePodNotice(p: {
  messageId: string;
  channelId: string;
  userId: string;
  content: string;
  onlyUnedited?: boolean;
}): Promise<"missing" | "kept" | "replaced"> {
  const [row] = await db
    .select({ content: messages.content, editedAt: messages.editedAt })
    .from(messages)
    .where(
      and(
        eq(messages.id, p.messageId),
        eq(messages.channelId, p.channelId),
        isNull(messages.deletedAt)
      )
    )
    .limit(1);
  if (!row) return "missing";
  if (row.content === p.content || (p.onlyUnedited && row.editedAt)) {
    return "kept";
  }
  const owed = await db.transaction(async (tx) => {
    await tx
      .update(messages)
      .set({
        content: p.content,
        hash: computeMessageHash(p.messageId, p.content),
        editedAt: new Date(),
      })
      .where(eq(messages.id, p.messageId));
    return oweRoomPostEdit(tx, p);
  });
  await announceRoomAskCardEdit(owed, p);
  return "replaced";
}

/**
 * A DECIDED decision's card says so (the room projector, founder 28 Dec
 * 2026): its words and its `roomPost.decision` are rewritten once the card is
 * settled, so the room's text keeps the whole decision and what was decided.
 * Only a settled question card that does not say it yet (`decision.chosen`
 * absent), so a redelivery writes nothing. True: rewritten (and told).
 */
export async function rewriteDecidedRoomCard(p: {
  messageId: string;
  channelId: string;
  userId: string;
  content: string;
  decision: RoomPostDecision;
}): Promise<boolean> {
  const owed = await db.transaction(async (tx) => {
    const rows = await tx
      .update(messages)
      .set({
        content: p.content,
        hash: computeMessageHash(p.messageId, p.content),
        editedAt: new Date(),
        metadata: drizzleSql`jsonb_set(${messages.metadata}, ${`{${ROOM_POST_META_KEY},decision}`}::text[], ${JSON.stringify(p.decision)}::jsonb, true)`,
      })
      .where(
        and(
          eq(messages.id, p.messageId),
          isNull(messages.deletedAt),
          drizzleSql`${messages.metadata}->${ROOM_POST_META_KEY}->>'kind' = 'question'`,
          // A card stamped before it carried a decision has none: not decided yet.
          drizzleSql`NOT (COALESCE(${messages.metadata}->${ROOM_POST_META_KEY}->'decision', '{}'::jsonb) ? 'chosen')`
        )
      )
      .returning({ id: messages.id });
    return rows.length > 0 ? oweRoomPostEdit(tx, p) : null;
  });
  if (!owed) return false;
  await announceRoomAskCardEdit(owed, p);
  return true;
}

/** Deliver an in-place edit of a room post and tell the room's readers. */
export async function announceRoomAskCardEdit(
  owed: NonNullable<Awaited<ReturnType<typeof editRoomAskCard>>>,
  p: { channelId: string; messageId: string }
): Promise<void> {
  const { dispatchOwed } = await import("@synap/events");
  await dispatchOwed(owed);
  emitPodMessageChanged({ ...p, change: "edited" });
}

/**
 * An agent's post in a session's room is a write attributed to that session,
 * like any governed write (`reviveSessionForWrite`): a stale session is
 * revived and the run handed to THAT agent is claimed. A worker's launched
 * agent posts here before anything else. Never throws: a failed claim leaves
 * the run to the reaper's window.
 */
async function claimRoomRun(
  channelId: string,
  agentUserId: string
): Promise<void> {
  try {
    const [session] = await db
      .select({ id: focusSessions.id, userId: focusSessions.userId })
      .from(focusSessions)
      .where(eq(focusSessions.channelId, channelId))
      .limit(1);
    if (!session) return;
    const { reviveSessionForWrite } =
      await import("../focus-sessions/revive-stale-session.js");
    await reviveSessionForWrite({
      userId: session.userId,
      agentUserId,
      sessionId: session.id,
      subjectType: "message",
    });
  } catch (err) {
    logger.warn(
      { err, channelId, agentUserId },
      "an agent's room post could not claim its run"
    );
  }
}

/** The push a plain question owes, when its ask was not filed after all. */
async function tellPlainQuestion(
  params: PostChannelMessageParams
): Promise<void> {
  const roomQuestion = await import("./room-question-needs-you.js");
  const planned = await roomQuestion.planRoomQuestion({
    channelId: params.channelId,
    content: params.content,
    userId: params.userId,
    agentUserId: params.agentUserId,
    kind: params.kind,
  });
  if (!planned) return;
  const owed = await db.transaction((tx) =>
    roomQuestion.owePlannedRoomQuestion(tx, planned)
  );
  if (!owed) return;
  const { dispatchNeedsYou } =
    await import("../focus-sessions/needs-you-raised.js");
  await dispatchNeedsYou(owed);
}

export async function postChannelMessage(
  params: PostChannelMessageParams
): Promise<PostChannelMessageResult> {
  const { channelId, content, userId, agentUserId } = params;

  // Fail CLOSED before ANY write or idempotency work: an unknown or
  // unauthorized channel throws, it never falls through to the insert.
  const channel = await assertCallerMayPostToChannel(
    channelId,
    params.floorUserId ?? userId
  );

  // After the floor: which ids exist is only said to a caller who may post.
  const answered = await readAnsweredIds(channelId, params.answers ?? []);
  const answerWarnings = answered.dropped.length
    ? [
        `answers: not a message of this channel, not recorded: ${answered.dropped.join(", ")}`,
      ]
    : [];
  const warned = answerWarnings.length ? { warnings: answerWarnings } : {};

  // An agent's question ABOUT A SLOT must name a slot that exists, or nothing
  // is posted: posting it anyway left the ask attached to nothing
  // (`slot: unknown_label`, live 2026-10-22). See `room-question-slot.ts`.
  // EVERY agent question, with a slot or without, meets the escalation stop
  // (P11) here: dropping `slotLabel` is no way around it.
  let slotNames: string[] | undefined;
  let slotRef = params.slotRef;
  if (agentUserId && params.kind === "question" && !params.slotCopy) {
    const { checkRoomQuestionSlot } =
      await import("../focus-sessions/room-question-slot.js");
    const { roomQuestionSlotRefusal } =
      await import("../focus-sessions/room-question-slot-refusal.js");
    const check = await checkRoomQuestionSlot({
      channelId,
      slotLabel: params.slotLabel,
      userId,
      agentUserId,
      ...(params.ask ? { ask: params.ask } : {}),
    });
    if (check.status === "ok") {
      slotNames = check.slotNames;
      slotRef = check.slotRef;
    }
    const refusal = roomQuestionSlotRefusal(check, params.slotLabel);
    if (refusal) throw new TRPCError({ code: "BAD_REQUEST", message: refusal });
  }

  const role = params.role || "assistant";
  const triggerAI = Boolean(params.triggerAI);
  const roleEnum =
    role === "user"
      ? MessageRole.USER
      : role === "system"
        ? MessageRole.SYSTEM
        : MessageRole.ASSISTANT;

  const explicitKey =
    typeof params.idempotencyKey === "string" && params.idempotencyKey.trim()
      ? params.idempotencyKey.trim()
      : undefined;

  // ── Idempotency: an EXPLICIT key derives the message id (PK-level, so a retry
  // collapses on ON CONFLICT DO NOTHING; internal callers rely on it). A tool
  // call's own retry is held by the write wrapper (`routers/mcp/write-receipt.ts`);
  // this door keeps no content lookup of its own.
  const msgId = explicitKey
    ? postedMessageIdFor(channelId, explicitKey)
    : randomUUID();

  // A QUESTION WITH NO OUTPUT NAMED IS ITS OWN ASK (D2): planned here, so the
  // message is born stamped with it; filed after the insert.
  const slotlessParams =
    agentUserId &&
    params.kind === "question" &&
    !params.slotLabel?.trim() &&
    !params.slotCopy &&
    !params.sessionPost &&
    !params.settleSessionPost &&
    !params.comment &&
    !params.providerConfirmationId
      ? { agentUserId }
      : null;
  const slotless = slotlessParams
    ? await import("../focus-sessions/slotless-room-question.js")
    : null;
  const plan = slotless
    ? await slotless.planSlotlessRoomQuestion({
        channelId,
        messageId: msgId,
        keyed: Boolean(explicitKey),
        question: content,
        ...(params.ask ? { ask: params.ask } : {}),
        ...(params.resolvesWhen ? { resolvesWhen: params.resolvesWhen } : {}),
        userId,
        agentUserId: slotlessParams!.agentUserId,
      })
    : null;
  if (plan?.status === "replayed") {
    return {
      ...duplicateReceipt(msgId, channelId),
      ...warned,
      ...(triggerAI
        ? {
            aiTurn: {
              status: "skipped" as const,
              reason: "duplicate_post" as const,
            },
          }
        : {}),
    };
  }
  const asked = plan?.status === "file" ? plan : null;
  if (asked) {
    slotNames = [asked.slot.label, asked.slot.key];
    slotRef = { slotKey: asked.slot.key };
  }

  /** What filing the question did, whichever kind of question it is. */
  const fileQuestion = async (
    messageId: string,
    edited = false
  ): Promise<PostChannelMessageResult["slot"]> => {
    if (plan?.status === "proposed") {
      return { status: "proposed", proposalId: plan.proposalId };
    }
    if (!asked) return fileSlotQuestion(params, messageId);
    const filed = await slotless!.fileSlotlessRoomQuestion(asked, {
      channelId,
      messageId,
      userId,
      agentUserId: agentUserId!,
      edited,
    });
    // Not asked after all: the words stand, and the person is told of them.
    if (
      !edited &&
      filed.status !== "blocked" &&
      !slotless!.slotlessFilingIsQuiet(filed)
    ) {
      await tellPlainQuestion(params);
    }
    return filed;
  };

  const editedId =
    slotNames &&
    (asked || !params.separateCards) &&
    !params.sessionPost &&
    !params.settleSessionPost
      ? await editOpenSlotQuestion(params, slotNames, slotRef, msgId)
      : null;
  if (editedId && agentUserId) {
    await claimRoomRun(channelId, agentUserId);
    const slot = await fileQuestion(editedId, true);
    return {
      success: true,
      messageId: editedId,
      channelId,
      ackState: "applied",
      updated: true,
      ...(slot ? { slot } : {}),
      ...(params.answers?.length
        ? {
            warnings: [
              ...answerWarnings,
              "answers: not recorded, the open question card was edited instead of posting a new message",
            ],
          }
        : {}),
      ...(triggerAI
        ? {
            aiTurn: {
              status: "skipped" as const,
              reason: "edited_post" as const,
            },
          }
        : {}),
    };
  }

  const hash = computeMessageHash(msgId, content);

  // Insert. For the explicit-key path, ON CONFLICT DO NOTHING makes the retry a
  // no-op; an empty `returning` means the row already existed → duplicate-ignored.
  // Keystone fact, owed with the insert (W-b): `message.sent`, in the
  // insert's own transaction, ONLY when a NEW row landed (the conflict/no-op
  // owes nothing). This is the MCP/programmatic post door
  // (`synap_post_message`), so agent/API posts become facts too. No entityId
  // lookup here (honest absence over a per-post query); the channel is the
  // subject.
  // An agent's question to the person: who it needs is read here, and owed
  // with the message below.
  // A slot's copy (`slotCopy`) owes nothing: its slot already asked.
  const roomQuestion =
    agentUserId &&
    params.kind === "question" &&
    !params.sessionPost &&
    !params.slotCopy &&
    // An ask's own door tells the person (the slot write).
    !asked
      ? await import("./room-question-needs-you.js")
      : null;
  const questionPlan = roomQuestion
    ? await roomQuestion.planRoomQuestion({
        channelId,
        content,
        userId,
        agentUserId,
        kind: params.kind,
      })
    : null;

  const { inserted, owed, needsYou } = await db.transaction(async (tx) => {
    const sessionPostStamp =
      agentUserId && params.settleSessionPost
        ? await params.settleSessionPost(tx, msgId)
        : agentUserId
          ? params.sessionPost
          : undefined;
    const inserted = await tx
      .insert(messages)
      .values({
        id: msgId,
        channelId,
        role: roleEnum,
        content,
        userId,
        // See `agentUserId` on the params type: without this an agent post is
        // indistinguishable from its owner's. Hash-safe — `computeMessageHash`
        // covers (id, content, previousHash) only.
        authorType: authorTypeForPost({ role, agentUserId }),
        // `routedSource` must accompany `routedTeammateId` — the UI resolver
        // (`@synap-core/channels` room-adapters/message.ts:92) requires BOTH or it
        // renders no attribution at all. DIRECT = this agent posted on its own
        // behalf (not orchestrator-routed, not mention-summoned).
        ...(agentUserId
          ? {
              routedTeammateId: agentUserId,
              routedSource: RoutedSource.DIRECT,
            }
          : {}),
        hash,
        previousHash: "",
        // The kind is PERSISTED, not only routed: the answer loop has to find
        // "the agent's open question in this room" later. Agent posts only —
        // `kind` is ignored on a human's post.
        ...(agentUserId ||
        answered.kept.length ||
        params.clientMetadata ||
        params.slotCopy ||
        params.comment?.anchor ||
        params.routeChoice ||
        params.holderWake ||
        params.record
          ? {
              metadata: {
                ...params.clientMetadata,
                ...(answered.kept.length ? { answers: answered.kept } : {}),
                ...(params.holderWake ? { holderWake: params.holderWake } : {}),
                ...(params.routeChoice
                  ? { [ROUTE_CHOICE_META_KEY]: params.routeChoice }
                  : {}),
                ...(sessionPostStamp
                  ? { [SESSION_POST_META_KEY]: sessionPostStamp }
                  : {}),
                ...(agentUserId || params.slotCopy
                  ? {
                      [ROOM_POST_META_KEY]: {
                        ...roomPostMeta(
                          params.kind,
                          asked?.slot.label ?? params.slotLabel,
                          params.providerConfirmationId,
                          slotRef
                        ),
                        ...(asked?.elsewhere
                          ? { askSessionId: asked.sessionId }
                          : {}),
                        ...(params.slotCopy ? { slotCopy: true } : {}),
                        ...(params.slotCopy && params.decision
                          ? { decision: params.decision }
                          : {}),
                      },
                    }
                  : {}),
                ...(params.record
                  ? {
                      [ROOM_POST_META_KEY]: {
                        kind: "update",
                        record: params.record,
                      },
                    }
                  : {}),
                ...(params.comment?.anchor
                  ? { anchor: params.comment.anchor }
                  : {}),
                ...(params.comment?.askRef
                  ? {
                      askRef: params.comment.askRef,
                      [ROOM_POST_META_KEY]: roomPostMeta(
                        "question",
                        params.comment.askRef.slotLabel,
                        undefined,
                        {
                          slotKey: params.comment.askRef.slotKey,
                          askVersion: params.comment.askRef.askVersion,
                        }
                      ),
                    }
                  : {}),
              } as (typeof messages.$inferInsert)["metadata"],
            }
          : {}),
        ...(params.comment
          ? {
              messageCategory: MessageCategory.COMMENT,
              parentId: params.comment.parentId ?? null,
            }
          : {}),
      })
      .onConflictDoNothing({ target: messages.id })
      .returning({ id: messages.id });
    if (inserted.length === 0) return { inserted, owed: null, needsYou: null };
    const owed = await oweMessageEvent(tx, {
      type: "message.sent",
      userId,
      channelId,
      messageId: msgId,
      data: { role },
    });
    const needsYou = roomQuestion
      ? await roomQuestion.owePlannedRoomQuestion(tx, questionPlan)
      : null;
    return { inserted, owed, needsYou };
  });
  await dispatchMessageEvent(owed);

  if (inserted.length === 0) {
    // Explicit-key retry (or a concurrent double-insert of the same derived id):
    // the prior write is authoritative, and its AI turn already fired — do NOT
    // re-trigger (at-most-once external effect). The slot filing still runs:
    // it converges (a re-stamp), it is not an external effect.
    const slot = await fileQuestion(msgId);
    return {
      ...duplicateReceipt(msgId, channelId),
      ...warned,
      ...(slot ? { slot } : {}),
      ...(triggerAI
        ? {
            aiTurn: {
              status: "skipped" as const,
              reason: "duplicate_post" as const,
            },
          }
        : {}),
    };
  }

  if (agentUserId && !params.slotCopy) {
    await claimRoomRun(channelId, agentUserId);
  }

  // Who hears about it — the ONE resolution every posting door shares
  // (`notify-room-post.ts`): @mentioned humans (an agent's operator included —
  // an agent post is not a self-mention), and for an agent in a session room
  // the question push or the in-app update. Only here, after a NEW row landed:
  // a replayed post notifies nobody twice. Never throws.
  // A slot's copy in its room (`slotCopy`) tells nobody: the slot itself
  // already did.
  if (!params.slotCopy) {
    await notifyRoomPost({
      channelId,
      content,
      messageId: msgId,
      userId,
      agentUserId,
      workspaceId: channel.workspaceId,
      sessionPost: Boolean(agentUserId && params.sessionPost),
    });
  }
  // After the mentions, so one person hears once about this post.
  if (needsYou) {
    const { dispatchNeedsYou } =
      await import("../focus-sessions/needs-you-raised.js");
    await dispatchNeedsYou(needsYou);
  }

  const slot = await fileQuestion(msgId);

  let aiTurn: PostAiTurn | undefined;
  if (triggerAI) {
    const { emitChatEvent } =
      await import("../../utils/chat-realtime-broadcast.js");
    const { EventNames } = await import("@synap-core/types/events");
    emitChatEvent({
      event: EventNames.CHAT_MESSAGE,
      data: {
        threadId: channelId,
        message: {
          id: msgId,
          threadId: channelId,
          role: roleEnum,
          content,
          userId,
          timestamp: new Date(),
          previousHash: "",
          hash,
        },
        userId,
      },
      workspaceId: null,
      userId,
    });

    // The socket emit above is a UI hint only — no consumer turns it into an IS
    // reply. Fire the canonical one-path kickoff so a real headless turn is
    // produced. The helper gates to THREAD/AGENT_COLLAB channels with a
    // workspaceId (other channel types are a no-op today).
    //
    // ROLE GATE: only a USER message may kick off an agent turn. Mirrors the Hub
    // REST door (`hub-protocol/rest/threads.ts` postMessage: `autoRespond ===
    // true && role === "user"`). Without it, `{ role: "assistant", triggerAI:
    // true }` — reachable straight from the MCP `synap_post_message` tool, which
    // exposes both fields — makes an agent respond to an assistant message, i.e.
    // an agent can trigger a turn on its own (or another agent's) output.
    // What happened is said back (`aiTurn`), never a silent success: the
    // caller (an agent) learns that no turn started and why.
    if (roleEnum === MessageRole.USER) {
      const { triggerAutoRespond } =
        await import("../../utils/trigger-auto-respond.js");
      const seen: { outcome?: PostAiTurn } = {};
      const queued = await triggerAutoRespond({
        channelId,
        userMessageId: msgId,
        content,
        sourceUserId: userId,
        report: (o) => {
          seen.outcome = o;
        },
      });
      aiTurn =
        seen.outcome ??
        (queued
          ? { status: "started" }
          : { status: "skipped", reason: "enqueue_failed" });
    } else {
      aiTurn = { status: "skipped", reason: "not_a_user_message" };
    }
  }

  return {
    success: true,
    messageId: msgId,
    channelId,
    ackState: "applied",
    ...warned,
    ...(slot ? { slot } : {}),
    ...(aiTurn ? { aiTurn } : {}),
  };
}
