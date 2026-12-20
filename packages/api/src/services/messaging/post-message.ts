/**
 * postChannelMessage — shared service behind the MCP `synap_post_message` tool.
 *
 * Inserts a single message into a channel and, when `triggerAI` is set, emits a
 * CHAT_MESSAGE realtime event flagged to trigger an AI reply. Extracted verbatim
 * from the MCP adapter so the tool handler does ZERO direct DB work. (The Hub
 * REST `POST /threads/:id/messages` path uses a different hash input + pg-boss
 * autoRespond trigger, so it is intentionally NOT unified here.)
 *
 * ACKNOWLEDGMENT INTEGRITY (C1): a client-perceived failure while the insert LANDED
 * makes an agent re-emit the same post → a duplicate line, and — worse — a SECOND
 * agent turn. Two idempotency modes close this (see `write-door-idempotency.ts`):
 *   - EXPLICIT `idempotencyKey` → the message id is derived from it, so a retry
 *     collapses on the PRIMARY KEY (`ON CONFLICT DO NOTHING`). Caller-owned,
 *     window-less.
 *   - NO key → a short-window CONTENT-equality lookup ((channel, role, content,
 *     user) within `MESSAGE_DEDUP_WINDOW_MS`) catches the fast retry. Deliberately
 *     NARROW: identical message TEXT is a legitimate recurring event (an agent may
 *     honestly post "Done." twice), so this is a tight-window retry guard, NOT a
 *     forever content-hash. The window is why a legit repeat next hour is untouched.
 * On a duplicate hit the AI turn is NOT re-triggered (at-most-once external effect).
 * Both lookups are best-effort — a lookup hiccup degrades to a normal insert.
 *
 * TRIGGER-AI EXEMPTION: a post that TURNS THE AI ON (`triggerAI`) SKIPS the no-key
 * content lookup. Content-dedup cannot tell a landed-but-un-acked retry from a
 * genuinely-distinct turn (two "yes" answers to two agent questions inside the
 * window), and silently dropping a real turn is the worse, un-mitigable harm. Retry
 * safety for a triggering post therefore lives ONLY on the explicit `idempotencyKey`
 * path — a caller that needs at-most-once turn semantics passes a key.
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
  isNull,
  desc,
  drizzleSql,
  focusSessions,
} from "@synap/database";
import { createLogger } from "@synap-core/core";
import {
  type WriteAckState,
  deterministicUuidFromKey,
  idempotencyWindowSeconds,
} from "../../utils/write-door-idempotency.js";
import { channelVisibilityWhere } from "../../utils/channel-visibility.js";
import { notifyRoomPost } from "./notify-room-post.js";
import {
  ROOM_POST_META_KEY,
  roomPostMeta,
  type RoomPostKind,
} from "./room-post-kind.js";
import type { AutoRespondSkip } from "../../utils/trigger-auto-respond.js";

const logger = createLogger({ module: "post-message" });

/**
 * Retry window for the no-explicit-key content dedup. Short on purpose: a "failed"
 * call is retried within seconds, while a genuinely-repeated identical message
 * arrives much later — so a narrow window catches the retry without collapsing a
 * legitimate repeat.
 */
export const MESSAGE_DEDUP_WINDOW_MS = 90 * 1000; // 90 seconds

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
   * With a `question` + `slotLabel`: HOW the person answers it — already
   * parsed (`AskSchema`). The question is filed ON the slot as its `why` +
   * `ask` (`fileRoomQuestionOnSlot`); absent ⇒ a free-text answer.
   */
  ask?: SlotAsk;
  /**
   * With a `question` + `slotLabel`: what answers it without the person (A7),
   * vetted by the post door BEFORE posting (`vetRoomQuestionResolvesWhen`);
   * filed with the question on its slot (the block door checks it again).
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
   * ⚠️ NOT written to `messages.sessionId`. That column FKs to `sessions` (the
   * channel-scoped conversation-memory session), whereas `X-Session-Id` carries
   * a FOCUS session id — writing one into the other violates the FK and 500s the
   * post. A focus session owns its channel (`focus_sessions.channelId`), so the
   * linkage already exists through the channel. Kept only so callers may pass it
   * without error; it is deliberately unused.
   */
  sessionId?: string | null;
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
      reason: AutoRespondSkip | "not_a_user_message" | "duplicate_post";
    };

export interface PostChannelMessageResult {
  success: true;
  messageId: string;
  channelId: string;
  /** applied = inserted now; duplicate-ignored = idempotent replay of a prior post. */
  ackState: WriteAckState;
  /** Present on a duplicate hit — the prior message id (same as `messageId`). */
  priorMessageId?: string;
  /** With `triggerAI`: whether an agent turn started, or why not. */
  aiTurn?: PostAiTurn;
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
  if (!agentUserId || params.kind !== "question" || !params.slotLabel?.trim())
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

export async function postChannelMessage(
  params: PostChannelMessageParams
): Promise<PostChannelMessageResult> {
  const { channelId, content, userId, agentUserId } = params;

  // Fail CLOSED before ANY write or idempotency work: an unknown or
  // unauthorized channel throws, it never falls through to the insert.
  const channel = await assertCallerMayPostToChannel(channelId, userId);

  // An agent's question ABOUT A SLOT must name a slot that exists, or nothing
  // is posted: posting it anyway left the ask attached to nothing
  // (`slot: unknown_label`, live 2026-10-22). See `room-question-slot.ts`.
  // EVERY agent question, with a slot or without, meets the escalation stop
  // (P11) here: dropping `slotLabel` is no way around it.
  if (agentUserId && params.kind === "question") {
    const { checkRoomQuestionSlot } =
      await import("../focus-sessions/room-question-slot.js");
    const { roomQuestionSlotRefusal } =
      await import("../focus-sessions/room-question-slot-refusal.js");
    const refusal = roomQuestionSlotRefusal(
      await checkRoomQuestionSlot({
        channelId,
        slotLabel: params.slotLabel,
        userId,
        agentUserId,
        ...(params.ask ? { ask: params.ask } : {}),
      }),
      params.slotLabel
    );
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

  // ── Idempotency: resolve the message id + detect a prior write ──────────────
  // Explicit key → deterministic id (PK-level idempotency). No key → best-effort
  // short-window content lookup. A lookup failure must never block a real insert.
  let msgId: string;
  if (explicitKey) {
    msgId = postedMessageIdFor(channelId, explicitKey);
  } else if (triggerAI) {
    // An AI-triggering post is a DELIBERATE invocation, not an accidental retry
    // — never suppress it as a content-duplicate (a same-text message that turns
    // the AI on would otherwise be swallowed and the turn dropped). Explicit-key
    // idempotency still applies above; only the content-window guard is skipped.
    msgId = randomUUID();
  } else if (params.comment) {
    // A COMMENT is keyed by its thread, which the content window cannot see:
    // "Agreed" on two threads of one document within the window is two
    // comments, not a retry (every thread shares the object room). Retry
    // safety for a comment lives on the explicit `idempotencyKey` only.
    msgId = randomUUID();
  } else {
    msgId = randomUUID();
    try {
      const [prior] = await db
        .select({ id: messages.id })
        .from(messages)
        .where(
          and(
            eq(messages.channelId, channelId),
            eq(messages.userId, userId),
            eq(messages.role, roleEnum),
            eq(messages.content, content),
            isNull(messages.deletedAt),
            // In-DB cutoff — a bound JS Date crashes postgres.js 3.4.8 on the pod
            // image, and this lookup is best-effort so that would silently degrade
            // to a duplicate insert. Compute the window in SQL instead.
            drizzleSql`${messages.timestamp} >= now() - (${idempotencyWindowSeconds(MESSAGE_DEDUP_WINDOW_MS)}::int * interval '1 second')`
          )
        )
        .orderBy(desc(messages.timestamp))
        .limit(1);
      if (prior) {
        // A replayed question still files on its slot: the first post may have
        // named a slot that did not exist yet, and dedup must not swallow the
        // EFFECT along with the duplicate row. Filing is a re-stamp, so safe.
        const slot = await fileSlotQuestion(params, prior.id);
        return {
          ...duplicateReceipt(prior.id, channelId),
          ...(slot ? { slot } : {}),
        };
      }
    } catch (err) {
      // Best-effort — degrade to a normal insert rather than block a real write.
      logger.warn(
        { err, channelId },
        "message dedup lookup failed — inserting"
      );
    }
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
  const { inserted, owed } = await db.transaction(async (tx) => {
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
        params.comment?.anchor ||
        params.routeChoice ||
        params.holderWake
          ? {
              metadata: {
                ...(params.holderWake ? { holderWake: params.holderWake } : {}),
                ...(params.routeChoice
                  ? { [ROUTE_CHOICE_META_KEY]: params.routeChoice }
                  : {}),
                ...(sessionPostStamp
                  ? { [SESSION_POST_META_KEY]: sessionPostStamp }
                  : {}),
                ...(agentUserId
                  ? {
                      [ROOM_POST_META_KEY]: roomPostMeta(
                        params.kind,
                        params.slotLabel,
                        params.providerConfirmationId
                      ),
                    }
                  : {}),
                ...(params.comment?.anchor
                  ? { anchor: params.comment.anchor }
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
    if (inserted.length === 0) return { inserted, owed: null };
    const owed = await oweMessageEvent(tx, {
      type: "message.sent",
      userId,
      channelId,
      messageId: msgId,
      data: { role },
    });
    return { inserted, owed };
  });
  await dispatchMessageEvent(owed);

  if (inserted.length === 0) {
    // Explicit-key retry (or a concurrent double-insert of the same derived id):
    // the prior write is authoritative, and its AI turn already fired — do NOT
    // re-trigger (at-most-once external effect). The slot filing still runs:
    // it converges (a re-stamp), it is not an external effect.
    const slot = await fileSlotQuestion(params, msgId);
    return {
      ...duplicateReceipt(msgId, channelId),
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

  if (agentUserId) await claimRoomRun(channelId, agentUserId);

  // Who hears about it — the ONE resolution every posting door shares
  // (`notify-room-post.ts`): @mentioned humans (an agent's operator included —
  // an agent post is not a self-mention), and for an agent in a session room
  // the question push or the in-app update. Only here, after a NEW row landed:
  // a replayed post notifies nobody twice. Never throws.
  await notifyRoomPost({
    channelId,
    content,
    messageId: msgId,
    userId,
    agentUserId,
    kind: params.kind,
    workspaceId: channel.workspaceId,
    sessionPost: Boolean(agentUserId && params.sessionPost),
  });

  const slot = await fileSlotQuestion(params, msgId);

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
    ...(slot ? { slot } : {}),
    ...(aiTurn ? { aiTurn } : {}),
  };
}
