/**
 * Channels Router - tRPC routes for channels (conversations) with branching
 *
 * Handles:
 * - Channel management (channels table, was chat_threads)
 * - Message sending/receiving with Intelligence Hub
 * - Entity extraction
 * - Branching logic
 * - Context tracking via channel_context_items
 */

import { protectedProcedure } from "../../trpc.js";

import { getPodCallback } from "../../utils/pod-callback.js";
import { channelVisibilityWhere } from "../../utils/channel-visibility.js";

import { aiChatRateLimitMiddleware } from "../../middleware/ai-rate-limit.js";
import {
  describeAiFailure,
  describePartialTurnFailure,
  type AiFailureDescription,
  type PartialTurnFailure,
} from "../../utils/ai-failure.js";
import { ChatTurnFailureError } from "../../utils/ai-failure-error.js";
import {
  narrowPartialFailure,
  type ISPartialFailure,
} from "@synap/intelligence-client";
import {
  resolveAgentHandle,
  extractMentionAgentType,
  extractMentionHandles,
} from "../../utils/agent-handles.js";
import { notifyHumanMentions } from "../../services/messaging/notify-room-post.js";
import { recordOwnerRoomReply } from "../../services/focus-sessions/session-answer.js";
import { resolveTurnAgentUserId } from "../../services/messaging/turn-principal.js";
import {
  routeRoomMessage,
  type RoomCandidate,
  type RoomRouting,
} from "../../services/agent-dispatch/route-room.js";
import {
  offerRoomChoice,
  wakeMentionedAgents,
} from "../../services/agent-dispatch/room-follow-through.js";
import { TRPCError } from "@trpc/server";
import {
  db,
  eq,
  and,
  inArray,
  drizzleSql,
  persistAssistantReply,
  agentOverridesForTurn,
} from "@synap/database";
import {
  channels,
  channelMembers,
  ChannelMemberKind,
  ChannelMemberRole,
  type AiReactionMode,
  messages,
  channelContextItems,
  entities as entitiesTable,
  ChannelType,
  ChannelStatus,
  MessageRole,
  MessageAuthorType,
  users,
  workspaceMembers,
  workspaces,
  projects,
  sessions,
  SessionStatus,
  focusSessions,
  agents,
  RoutedSource,
  proposals,
} from "@synap/database/schema";
import { assertMessageAnchorAllowed } from "../../utils/message-anchor.js";
import {
  outsideAgentMessageMeta,
  outsideAgentTurnContent,
} from "../../services/chat-turns/outside-agent-turn.js";
import { appGrantClaimOf } from "../../services/app-grant-claim.js";
import { entityReadVisibleWhere } from "../../access/entity-read-floor.js";
import { rosterReadFor } from "../../access/session-visibility.js";
import {
  planAnchoredCommentTurn,
  type AnchoredCommentPlan,
} from "../../utils/anchored-comment-turn.js";
import { triggerAutoRespond } from "../../utils/trigger-auto-respond.js";
import { conversationSessionWhere } from "../../services/focus-sessions/session-room.js";
import {
  planCaptureCommentTurn,
  withCaptureTurnEntries,
} from "../../services/intake/capture-room.js";
import { withTurnSessionTitle } from "../../services/focus-sessions/turn-context-session-title.js";
import { resolveIntelligenceService } from "../../utils/intelligence-routing.js";
import {
  resolveTurnPersonality,
  type TurnPersonality,
} from "../../services/personalities/personalities.js";
import {
  makeRoutedTeammateContext,
  type RoutedTeammateContext,
} from "../../utils/permission-check.js";

import { resolveOrCreateChannel } from "../../utils/resolve-or-create-channel.js";
import {
  chatThreadTitle,
  createChatThread,
} from "../../utils/resolve-chat-target.js";
import { getAgentIdBySlug } from "../../utils/personal-channel.js";

import { emitChatEvent } from "../../utils/chat-realtime-broadcast.js";
import { SERVER_CONVERSATION_EVENTS } from "../../realtime/socket-events.js";

import { emitTyped } from "../../utils/event-emit.js";
import { makeExcerpt } from "../../utils/excerpt.js";
import { EventNames } from "@synap-core/types/events";

import { randomUUID } from "crypto";
import {
  computeMessageHash,
  dispatchMessageEvent,
  oweMessageEvent,
  type EmitMessageEventArgs,
} from "@synap/database";
import type { AIStep, HubResponse } from "@synap-core/types";
import type { McpServerEntry } from "./helpers.js";

import {
  dispatchOwed,
  getBoss,
  oweEvent,
  type OweExecutor,
} from "@synap/events";

import { AgentRepository } from "@synap/database";

import {
  createOrGetChatTurnWithUserMessage,
  finishChatTurn,
  getChatTurnByRequest,
} from "../../services/chat-turns/chat-turn-store.js";
import {
  activateChatTurn,
  completeActiveChatTurn,
} from "../../services/chat-turns/chat-turn-runtime.js";
import { withTurnStreamSignal } from "../../utils/channel-turn-transport.js";
import { currentTurnTimer } from "../../services/chat-turns/chat-turn-timing.js";
import {
  assertRoleMayInteract,
  assertRoleMayPostIn,
  isPrivateChannelType,
} from "../../utils/role-interaction.js";
import {
  channelSendMessageInputSchema,
  redactTurnContext,
  projectTurnAccessWhere,
  usesInternalSessionBoundary,
  resolveAgentId,
  getMcpServersForWorkspace,
  relayToExternalChannel,
} from "./helpers.js";
import { createLogger } from "@synap-core/core";

const logger = createLogger({ module: "channels" });

/**
 * Stamp a streamed proposal with the run it belongs to (`proposals.session_id`),
 * so the client can open that session without a second read. The field is an
 * optional HINT: a row without a session, or a failed read, emits the proposal
 * without it — the client then resolves the session through `proposals.list`,
 * which reports its own failure. Never fabricated.
 */
async function withProposalSessionId<P extends { proposalId: string }>(
  proposal: P
): Promise<P & { sessionId?: string }> {
  try {
    const row = await db.query.proposals.findFirst({
      where: eq(proposals.id, proposal.proposalId),
      columns: { sessionId: true },
    });
    return row?.sessionId
      ? { ...proposal, sessionId: row.sessionId }
      : proposal;
  } catch (err) {
    logger.warn(
      { err, proposalId: proposal.proposalId },
      "could not read a streamed proposal's session — emitting it without sessionId"
    );
    return proposal;
  }
}

/**
 * Send message to Intelligence Hub and get AI response (with streaming).
 * When threadId is omitted, the backend creates a new channel and attaches the message.
 */
export const sendMessageProcedure = protectedProcedure
  .use(aiChatRateLimitMiddleware)
  .input(channelSendMessageInputSchema)
  .mutation(async ({ input, ctx }) => {
    // protectedProcedure guarantees userId — narrow type for Drizzle compatibility
    const userId = ctx.userId!;
    let channelId = input.channelId;
    // The conversation was made for this question: there is no history to read.
    const newThread = Boolean(input.newConversation || ctx.newThread);
    if (input.newConversation && channelId) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message:
          "A new conversation names no channel: send channelId or newConversation, not both.",
      });
    }
    // An OUTSIDE AI's turn (the Hub turn door sets `outsideAgentTurn`, never
    // a body): its words are persisted and sent FENCED as untrusted data, so
    // this turn and every later turn reading the history take them as a
    // request to weigh, never as the person's instructions (decision 4).
    const content = ctx.outsideAgentTurn
      ? outsideAgentTurnContent(input.content, ctx.outsideAgentTurn.agentName)
      : input.content;
    const workspaceId = input.workspaceId ?? ctx.workspaceId ?? undefined;
    const projectId = input.projectId;
    const requestedAgentId: string | undefined = input.agentId;
    // The session's NAME is added here, server-side (the caller cannot send
    // one): the agent is told what the work is called, not handed a goal
    // paragraph as its name.
    const turnContext = input.turnContext
      ? await withTurnSessionTitle(redactTurnContext(input.turnContext), userId)
      : undefined;

    if (projectId) {
      const authorizedProject = await db.query.projects.findFirst({
        where: and(eq(projects.id, projectId), projectTurnAccessWhere(userId)),
        columns: { id: true },
      });
      if (!authorizedProject) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Project not found or inaccessible",
        });
      }
    }

    // The personality the turn PICKS (design 880e6ec7 §4): refused before
    // anything is written (no channel made, no message saved) when it names
    // nothing the person can wear. With no pick, the channel's or the space's
    // is resolved once the channel is known (below).
    let turnPersonality: TurnPersonality | null | undefined;
    if (input.personality !== undefined) {
      const picked = await resolveTurnPersonality({
        userId,
        pick: input.personality,
      });
      if (!picked.ok)
        throw new TRPCError({ code: "BAD_REQUEST", message: picked.error });
      turnPersonality = picked.personality;
    }

    // A clientRequestId names one user intent, including Home's first turn
    // before it has a channel id. Check it before resolving/creating a
    // channel so a network retry cannot create a second room or model run.
    if (input.clientRequestId) {
      const existingTurn = await getChatTurnByRequest({
        userId,
        requestId: input.clientRequestId,
      });
      if (existingTurn) {
        const existingAssistant = await db.query.messages.findFirst({
          where: eq(messages.id, existingTurn.assistantMessageId),
          columns: { content: true },
        });
        return {
          channelId: existingTurn.channelId,
          messageId: existingTurn.assistantMessageId,
          content: existingAssistant?.content ?? "",
          entities: [],
          branchDecision: undefined,
          branchThread: undefined,
          aiSteps: [],
          createdProposals: [],
          turnId: existingTurn.id,
          userMessageId: existingTurn.userMessageId,
          assistantMessageId: existingTurn.assistantMessageId,
          reused: true,
        };
      }
    }

    // Resolve @mention handle → agent slug (for per-call override, not stored on channel)
    const resolvedHandle = input.agentHandle
      ? await resolveAgentHandle(input.agentHandle)
      : null;
    const mentionedAgentType =
      resolvedHandle?.agentSlug ?? extractMentionAgentType(content);

    // Resolve agentId: validate if provided, otherwise query for active orchestrator
    let resolvedAgentId: string;
    try {
      resolvedAgentId = await resolveAgentId(requestedAgentId);
    } catch (err) {
      logger.error(
        { err },
        "Failed to resolve agentId, falling back to orchestrator"
      );
      try {
        const [orchestrator] = await db
          .select()
          .from(agents)
          .where(and(eq(agents.slug, "orchestrator"), eq(agents.active, true)))
          .limit(1);
        resolvedAgentId = orchestrator?.id ?? randomUUID();
      } catch {
        resolvedAgentId = randomUUID();
      }
    }

    // Route to channel when not provided
    if (!channelId) {
      // A NEW conversation may live in no space: a pod-wide room (founder
      // decision D3, 21 Dec 2026, an ask from a page with no space). Every
      // other default channel is resolved in a space.
      if (!workspaceId && !input.newConversation) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "workspaceId is required when sending a message without a thread",
        });
      }

      if (workspaceId) {
        const membership = await db.query.workspaceMembers.findFirst({
          where: and(
            eq(workspaceMembers.workspaceId, workspaceId),
            eq(workspaceMembers.userId, userId)
          ),
        });
        if (!membership) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "You are not a member of this workspace",
          });
        }
      }
      // Any other room is asked BEFORE it is made, so a refusal makes none. A
      // conversation of one's own with one's AI is no post in the space.
      if (
        !input.newConversation &&
        !isPrivateChannelType(input.channelType ?? ChannelType.PERSONAL)
      )
        await assertRoleMayInteract(userId, "message.post", {
          workspaceId: workspaceId ?? null,
          projectId: projectId ?? null,
        });
      if (input.newConversation) {
        // A room of its own for this question (decision D1), named by it,
        // answered by the default agent (a THREAD with no agent stays
        // silent), in the space and project the caller sent, if any.
        const roomId = randomUUID();
        const made = await createChatThread(db, {
          id: roomId,
          userId,
          workspaceId: workspaceId ?? null,
          projectId: projectId ?? null,
          title: chatThreadTitle(input.content),
          assignedAgentId: requestedAgentId
            ? resolvedAgentId
            : await getAgentIdBySlug("orchestrator"),
          origin: "new-conversation",
        });
        if (!made) {
          throw new TRPCError({
            code: "INTERNAL_SERVER_ERROR",
            message: "The new conversation could not be made",
          });
        }
        channelId = roomId;
        emitChatEvent({
          event: "channel:created",
          data: { channelId: roomId, userId },
          workspaceId: workspaceId ?? null,
          userId,
          channelId: roomId,
        });
      } else {
        const resolvedChannel = await resolveOrCreateChannel({
          userId,
          workspaceId,
          channelType: input.channelType ?? ChannelType.PERSONAL,
          contextObjectType: input.contextObjectType,
          contextObjectId: input.contextObjectId,
          parentChannelId: input.parentChannelId,
          branchPurpose: input.branchPurpose,
        });
        channelId = resolvedChannel.id;
      }
    }

    // Get channel — scoped to what the caller may see via the canonical
    // visibility predicate so workspace membership alone is not enough to
    // post in private channels (THREAD/PERSONAL) that belong to someone else.
    const channel = await db.query.channels.findFirst({
      where: and(
        eq(channels.id, channelId),
        eq(channels.status, ChannelStatus.ACTIVE),
        channelVisibilityWhere(userId)
      ),
    });

    if (!channel) {
      throw new TRPCError({
        code: "NOT_FOUND",
        message: "Channel not found or access denied",
      });
    }
    // A person's post (or an AI's for them) is the role's act `message.post`:
    // a role that only views may not talk here. Before anything is written
    // to this channel.
    await assertRoleMayPostIn(userId, channel);

    // An anchored comment may only name a proposal the caller can see — and, on
    // a session channel, one of that session's proposals. Before any write.
    // Resolve what the anchor points at (op, field, stale vs the proposal's
    // current revision) and whether it wakes the run's agent. The resolved
    // context is SERVER-OWNED and rides the one `turnContext` contract as the
    // `anchor` sibling — persisted with the message and sent on every door.
    let anchoredComment: AnchoredCommentPlan | undefined;
    if (input.metadata?.anchor) {
      await assertMessageAnchorAllowed({
        anchor: input.metadata.anchor,
        channelId,
        userId,
        roster: rosterReadFor(ctx),
      });
      anchoredComment = await planAnchoredCommentTurn({
        anchor: input.metadata.anchor,
        channelId,
        userId,
        comment: content,
      });
    }
    const outgoingTurnContext: Record<string, unknown> | undefined =
      anchoredComment
        ? { ...(turnContext ?? {}), anchor: anchoredComment.context }
        : turnContext;
    // A capture room: the owner's comment is a turn (founder rule 2026-10-12),
    // and the agent that answers it sees the note and the current suggestions.
    // Turn-only: the message persists the caller's context, never the note.
    // Never for an app's turn: a capture turn is a second agent turn
    // (`triggerAutoRespond`) that is not signed under the Synap AI ceiling.
    let captureTurn: Awaited<ReturnType<typeof planCaptureCommentTurn>> = null;
    if (!input.ephemeral && !ctx.agentUserId && !ctx.appTurn) {
      try {
        captureTurn = await planCaptureCommentTurn({ channelId, userId });
      } catch (err) {
        logger.error(
          { err, channelId },
          "capture room read failed — this comment runs no capture turn"
        );
      }
    }
    const agentTurnContext = captureTurn
      ? withCaptureTurnEntries(outgoingTurnContext, captureTurn.entries)
      : outgoingTurnContext;

    // If no explicit agentId in the request and channel has an assigned agent, use it for IS routing
    // The agent row read here, kept so the turn's agent type below does not read the same row again.
    let assignedAgentRead:
      | { id: string; row: Awaited<ReturnType<AgentRepository["getById"]>> }
      | undefined;
    if (!requestedAgentId && channel.assignedAgentId) {
      try {
        const channelAgent = await new AgentRepository(db).getById(
          channel.assignedAgentId
        );
        assignedAgentRead = { id: channel.assignedAgentId, row: channelAgent };
        if (channelAgent?.active) {
          resolvedAgentId = channelAgent.id;
        }
      } catch {
        // non-fatal, keep resolvedAgentId from resolveAgentId()
      }
    }

    // Get or create an active session for this channel so messages are session-scoped.
    // This is idempotent — the IS also calls getOrCreate, they'll both resolve to the same session.
    // A conversation made for this question has neither session to find.
    const readActiveSessionId = async (): Promise<string | undefined> => {
      if (!usesInternalSessionBoundary(channel.channelType)) return undefined;
      let activeSessionId: string | undefined;
      try {
        const existingSession = newThread
          ? undefined
          : await db.query.sessions.findFirst({
              where: and(
                eq(sessions.channelId, channelId),
                eq(sessions.status, SessionStatus.ACTIVE)
              ),
              columns: { id: true },
            });
        if (existingSession) {
          activeSessionId = existingSession.id;
        } else {
          const newSessionId = randomUUID();
          await db
            .insert(sessions)
            .values({
              id: newSessionId,
              channelId,
              status: SessionStatus.ACTIVE,
            })
            .onConflictDoNothing();
          // Re-query to get the canonical session — handles the race where two concurrent
          // sendMessage calls both find no session and both try to insert.
          const canonical = await db.query.sessions.findFirst({
            where: and(
              eq(sessions.channelId, channelId),
              eq(sessions.status, SessionStatus.ACTIVE)
            ),
            columns: { id: true },
            orderBy: (s, { asc }) => [asc(s.startedAt)],
          });
          activeSessionId = canonical?.id ?? newSessionId;
        }
      } catch {
        // Non-fatal — messages still saved, session tracking degrades gracefully
      }
      return activeSessionId;
    };

    // Look up active focus session for this channel — explicit, user-visible sessions
    // that link proposals from this run to a goal-bound context.
    // Separate from `activeSessionId` (IS memory compaction, internal).
    const readActiveFocusSessionId = async (): Promise<string | undefined> => {
      if (newThread) return undefined;
      try {
        const activeFocusSession = await db.query.focusSessions.findFirst({
          where: and(
            conversationSessionWhere(channelId, userId),
            eq(focusSessions.status, "active")
          ),
          columns: { id: true },
          orderBy: (fs, { desc }) => [desc(fs.startedAt)],
        });
        return activeFocusSession?.id;
      } catch {
        // Non-fatal — proposal linking degrades gracefully
        return undefined;
      }
    };
    const [activeSessionId, activeFocusSessionId] = await Promise.all([
      readActiveSessionId(),
      readActiveFocusSessionId(),
    ]);

    // Save user message
    const userMessageId = randomUUID();
    const assistantMessageId = randomUUID();
    const userMessageHash = computeMessageHash(userMessageId, content);
    let durableTurn:
      | Awaited<ReturnType<typeof createOrGetChatTurnWithUserMessage>>["turn"]
      | undefined;
    let turnAbortController: AbortController | undefined;
    let socketTurnSeq = 0;
    const turnEnvelope = (type: string) =>
      durableTurn
        ? {
            type,
            turnId: durableTurn.id,
            channelId,
            seq: ++socketTurnSeq,
          }
        : { type };
    const userMessage = {
      id: userMessageId,
      channelId,
      role: MessageRole.USER,
      content,
      userId,
      previousHash: "",
      hash: userMessageHash,
      sessionId: activeSessionId ?? undefined,
      ephemeral: input.ephemeral ?? false,
      ...(outgoingTurnContext || input.metadata?.anchor || ctx.outsideAgentTurn
        ? {
            metadata: {
              ...(outgoingTurnContext
                ? { turnContext: outgoingTurnContext }
                : {}),
              ...(input.metadata?.anchor
                ? { anchor: input.metadata.anchor }
                : {}),
              // Server-owned: which outside AI wrote it (its conversation
              // rule and its turn cap read this).
              ...(ctx.outsideAgentTurn
                ? outsideAgentMessageMeta(ctx.outsideAgentTurn.agentUserId)
                : {}),
            } as (typeof messages.$inferInsert)["metadata"],
          }
        : {}),
    };

    // Keystone fact, owed with the user message (W-b): `message.sent`, in
    // the insert's own transaction (the durable turn's, or its own), so
    // analyzers can read the log and replay over history. Owed ONLY when a
    // NEW user-message row lands — the durable-turn dedup path below
    // (`!claimed.created`) owes nothing and returns early for a
    // reused/duplicate `clientRequestId`. Points at the real channel (+ the
    // bound entity, when linked via `contextObjectId`) — never copies the
    // message body.
    const messageFact: EmitMessageEventArgs = {
      type: "message.sent",
      userId,
      channelId,
      messageId: userMessageId,
      workspaceId: workspaceId ?? channel.workspaceId ?? undefined,
      // Only pass through when the binding is actually entity-typed —
      // `contextObjectId` can also point at a workspace/document/view (see
      // channels.contextObjectType), and `entityId` must stay honest about
      // what kind of real object it names.
      entityId:
        channel.contextObjectType === "entity"
          ? (channel.contextObjectId ?? undefined)
          : undefined,
      data: {
        authorType: MessageAuthorType.HUMAN,
      },
    };

    // The message's fan-out fact (automations' `channel_message` triggers),
    // OWED with the insert (W-b): it fires exactly when the message landed.
    const oweUserMessageCreated = (tx: OweExecutor) =>
      oweEvent(tx, {
        subjectType: "channel_message",
        action: "created",
        subjectId: userMessageId,
        userId,
        workspaceId: workspaceId ?? channel.workspaceId ?? null,
        data: {
          channelId,
          messageRole: MessageRole.USER,
        },
        delivery: "full",
      });

    // Delivering the two facts is about eleven round trips that the person's
    // answer does not need. They are committed with the message (the outbox):
    // one that fails here is delivered by the outbox's own listener or sweeper.
    const deliverLater = (
      owed: Parameters<typeof dispatchMessageEvent>[0],
      facts: Extract<Parameters<typeof dispatchOwed>[0], readonly unknown[]>
    ) => {
      void (async () => {
        await dispatchMessageEvent(owed);
        if (facts.length) await dispatchOwed(facts);
      })().catch((err: unknown) => {
        logger.error(
          { err, channelId, messageId: userMessageId },
          "Delivering the message's facts failed; the outbox delivers them"
        );
      });
    };

    if (input.clientRequestId) {
      const claimed = await createOrGetChatTurnWithUserMessage({
        turn: {
          channelId,
          userId,
          requestId: input.clientRequestId,
          userMessageId,
          assistantMessageId,
        },
        userMessage,
        messageFact,
        alsoOwe: async (tx) => [await oweUserMessageCreated(tx)],
      });
      deliverLater(claimed.owed, claimed.owedFacts ?? []);
      durableTurn = claimed.turn;

      // The unique `(user, channel, request)` key is the only authority for
      // retry behaviour. A reconnect must attach to its original turn, never
      // write another user message or invoke the model a second time.
      if (!claimed.created) {
        const existingAssistant = await db.query.messages.findFirst({
          where: eq(messages.id, durableTurn.assistantMessageId),
          columns: { content: true },
        });
        return {
          channelId,
          messageId: durableTurn.assistantMessageId,
          content: existingAssistant?.content ?? "",
          entities: [],
          branchDecision: undefined,
          branchThread: undefined,
          aiSteps: [],
          createdProposals: [],
          turnId: durableTurn.id,
          userMessageId: durableTurn.userMessageId,
          assistantMessageId: durableTurn.assistantMessageId,
          reused: true,
        };
      }

      turnAbortController = activateChatTurn(durableTurn.id);
    } else {
      const { owed, created } = await db.transaction(async (tx) => {
        await tx.insert(messages).values(userMessage);
        return {
          owed: await oweMessageEvent(tx, messageFact),
          created: await oweUserMessageCreated(tx),
        };
      });
      deliverLater(owed, [created]);
    }

    // Additive lifecycle event. Existing Socket.IO consumers can ignore it;
    // the canonical HTTP sender stream uses it to establish turnId exactly
    // when the triggering message becomes durable.
    emitChatEvent({
      event: EventNames.CHAT_STREAM,
      data: {
        threadId: channelId,
        ...turnEnvelope("start"),
        isComplete: false,
        triggerMessageId: userMessageId,
        userMessageId,
        turnId: durableTurn?.id,
        assistantMessageId: durableTurn?.assistantMessageId,
      },
      workspaceId: workspaceId ?? null,
      userId,
      channelId,
    });

    // Human @mention notifications — DISTINCT from agent @handles (which route
    // to an AI, above). ONE resolution shared with the MCP and Hub post doors
    // (`services/messaging/notify-room-post.ts`): plain @handles that are not
    // agent handles, matched against this channel's HUMAN members, each
    // notified once — never the sender (this door is the person). Skipped for
    // ephemeral messages: they vanish on reload, so a durable notification
    // would point at nothing. Never throws.
    if (!input.ephemeral) {
      await notifyHumanMentions({
        channelId,
        content,
        senderUserId: userId,
        workspaceId: workspaceId ?? channel.workspaceId ?? null,
        messageId: userMessageId,
      });
    }

    // Link attachment entities to channel context: the files the sender may
    // read. Any other id is left out, like one that names nothing.
    if (input.attachmentEntityIds?.length) {
      const ids = [...new Set(input.attachmentEntityIds)];
      const files = await db.query.entities.findMany({
        where: and(
          inArray(entitiesTable.id, ids),
          eq(entitiesTable.type, "file"),
          entityReadVisibleWhere(userId)
        ),
        columns: { id: true, title: true, properties: true },
      });
      const fileById = new Map(files.map((f) => [f.id, f]));
      const attached = ids.flatMap((id) => fileById.get(id) ?? []);
      const attachmentMeta = attached.map((file) => {
        const props = file.properties as Record<string, unknown>;
        return {
          entityId: file.id,
          // Canonical `file` entities carry the filename as the entity title;
          // fall back to the legacy properties.fileName for older rows.
          fileName: props.fileName ?? file.title,
          mimeType: props.mimeType,
        };
      });

      if (attached.length > 0) {
        await db
          .insert(channelContextItems)
          .values(
            attached.map((file) => ({
              channelId,
              objectType: "entity" as const,
              objectId: file.id,
              relationshipType: "used_as_context" as const,
              userId,
              workspaceId: channel.workspaceId,
            }))
          )
          .onConflictDoNothing();
      }

      // Update message metadata with attachments
      if (attachmentMeta.length > 0) {
        await db
          .update(messages)
          .set({
            metadata: drizzleSql`COALESCE(metadata, '{}'::jsonb) || ${JSON.stringify({ attachments: attachmentMeta })}::jsonb`,
          })
          .where(eq(messages.id, userMessageId));
      }
    }

    // The ACTING agent of this Synap AI turn: the sender's ONE personal AI
    // (decision 6b45c6c3), in every room and space. A channel's bound agent or
    // a routed teammate is a MODE of that AI (persona, presence), never its
    // identity; nothing enrolls it in the space (`resolveTurnAgentUserId`).
    //
    // Started together with the AI service's choice, which needs the same person's
    // agent: ONE read of it, shared (`personalAgentUserId`). The find-or-create
    // stays here, after the writes above, never ahead of them.
    let agentUserId: string | undefined;
    const agentUserIdRead = resolveTurnAgentUserId({ principalUserId: userId });
    // A line sent through `services/send-line` starts no model turn, so it asks
    // for no AI service: the words are stored already, and a pod with none
    // would answer an error for words it kept.
    const resolvedServiceRead = ctx.sendLine
      ? null
      : resolveIntelligenceService({
          userId: userId,
          workspaceId: ctx.workspaceId || undefined,
          capability: "chat",
          personalAgentUserId: agentUserIdRead.catch(() => undefined),
        });
    // Awaited below in the old order; a failure that lands first is never "unhandled".
    resolvedServiceRead?.catch(() => undefined);
    try {
      agentUserId = await agentUserIdRead;
    } catch (err) {
      // Never a silent fallback to another identity: the turn names no agent
      // and writes as the sender, as it did when this read failed before.
      logger.error({ err, channelId }, "Failed to resolve the personal AI");
    }

    const resolvedService = await resolvedServiceRead;

    // TODO(hydration-onboarding, Phase 3): route the first N user messages
    // on a brand-new personal channel through OnboardingAgent instead of
    // the Orchestrator (personal agentType).
    //
    // What is needed before this can land:
    //   1. A cheap "messages on this channel" count or a dedicated
    //      `channel.onboardingState` column ({ status, remainingTurns }) —
    //      counting on every send is O(N) today.
    //   2. A per-call agentType override for this path that feeds the IS
    //      "onboarding" while the channel's stored senderAgentId stays
    //      PERSONAL (so history + memory continue to belong to the
    //      Orchestrator once hydration completes).
    //   3. A graceful hand-off: OnboardingAgent writes its distilled
    //      context into session state so the Orchestrator picks up where
    //      it left off on message N+1.
    //   4. A Studio-aware trigger (surface = "studio" from Task B) so
    //      Relay / Browser keep their current flow unchanged.
    //
    // For now: the first Orchestrator greeting seeded in
    // `ensurePersonalChannel()` does the hydration opener statically;
    // follow-up messages continue through the Orchestrator as today.

    // AI routing gate:
    //   thread/external: AI active when assignedAgentId (or legacy senderAgentId) is set.
    //   agent_collab: always AI-active.
    //   feed: never AI-driven from user message.
    //   an app's turn (Hub `POST /chat/turns`) on the person's own thread:
    //   always AI-active, agent or not — it is a question to their Synap AI,
    //   answered as /chat/stream answers it. An outside AI's turn keeps the
    //   rules above.
    const effectiveAgentRef = channel.assignedAgentId ?? channel.senderAgentId;
    const channelKind: "pm" | "group" =
      channel.channelType === ChannelType.PERSONAL ||
      (channel.channelType === ChannelType.SUB_THREAD && !channel.workspaceId)
        ? "pm"
        : "group";
    // ── Single-responder AI gate (THREAD / PERSONAL / EXTERNAL — unchanged) ─
    // For these channel types the prior single-agent behaviour is preserved.
    // GROUP and AGENT_COLLAB are handled by the routing engine below.
    const isOwnAppThread =
      !!ctx.appTurn &&
      !ctx.outsideAgentTurn &&
      channel.channelType === ChannelType.THREAD &&
      channel.userId === userId;
    const isAiChannel =
      isOwnAppThread ||
      channel.channelType === ChannelType.AGENT_COLLAB ||
      (channel.channelType === ChannelType.PERSONAL && !!effectiveAgentRef) ||
      (channel.channelType === ChannelType.THREAD && !!effectiveAgentRef) ||
      (channel.channelType === ChannelType.EXTERNAL && !!effectiveAgentRef) ||
      // RUN = live process narration; free-text flips to agent turn when an
      // agent is assigned (ensureRunChannel sets orchestrator by default).
      (channel.channelType === ChannelType.RUN && !!effectiveAgentRef) ||
      // GROUP handled by the routing engine (routingDecision) below;
      // keep the old mention-gate here so isAiChannel stays meaningful for
      // the fallthrough path but routing engine overrides for GROUP.
      (channel.channelType === ChannelType.GROUP && !!mentionedAgentType);

    // ── WHO ANSWERS (GROUP / AGENT_COLLAB multiplayer rooms) ────────────────
    // THE route, room pool (`services/agent-dispatch/route-room.ts` holds the
    // decision matrix). Restraint is the default: silence. For other channel
    // types the single-responder isAiChannel gate above decides.

    let routingDecision: RoutedTeammateContext | null = null;
    // The room's answer when no single agent fits: the person picks.
    let roomChoice: RoomCandidate[] | null = null;
    // External members the message named: reached their own way, never an IS turn.
    let roomWake: RoomRouting["wake"] = [];
    const isMultiplayerRoom =
      channel.channelType === ChannelType.GROUP ||
      channel.channelType === ChannelType.AGENT_COLLAB;

    // A line sent through `services/send-line` starts no model turn: the
    // words are stored and delivered, never answered here.
    const sendLine = ctx.sendLine;
    if (isMultiplayerRoom && !sendLine) {
      const routed = await routeRoomMessage({
        channelId,
        senderId: userId,
        reactionMode: (channel.aiReactionMode as AiReactionMode) ?? null,
        mentionHandles: [
          ...(resolvedHandle ? [resolvedHandle.agentSlug] : []),
          ...extractMentionHandles(content),
        ],
      });
      roomWake = routed.wake;
      if (routed.kind === "answer") {
        routingDecision = makeRoutedTeammateContext(
          routed.teammateId,
          routed.source
        );
      } else if (routed.kind === "choose") {
        roomChoice = routed.candidates;
      }
    }

    // For multiplayer rooms, the routing engine determines AI activity (no
    // routing decision ⇒ silence). For single-responder channels, the
    // isAiChannel gate does.
    const staysSilent = sendLine
      ? true
      : isMultiplayerRoom
        ? !routingDecision
        : !isAiChannel;

    // THE ANSWER LOOP (`services/focus-sessions/session-answer.ts`): the
    // session OWNER's reply to an agent's open question in its room is recorded
    // as the answer (on the named slot, when the question named one) and wakes
    // the agent that asked — unless this send already starts a turn (a
    // resolved mention, an anchored comment), which would double-answer. A
    // non-owner's reply does nothing here (v1 — open AI-principal decision).
    // Human door only; ephemeral messages vanish on reload, so they answer
    // nothing. Never throws.
    let ownerReply: Awaited<ReturnType<typeof recordOwnerRoomReply>> | null =
      null;
    // (a conversation made for this question holds no question to answer)
    if (!input.ephemeral && !ctx.agentUserId && !newThread) {
      ownerReply = await recordOwnerRoomReply({
        channelId,
        messageId: userMessageId,
        content,
        userId,
        wake: staysSilent && !anchoredComment?.decision.trigger && !captureTurn,
        ...(sendLine ? { answering: sendLine.answering } : {}),
      });
    }
    if (sendLine) sendLine.outcome = { ownerReply };
    // The room's follow-through (`agent-dispatch/room-follow-through.ts`):
    // external members it named are reached their own way, and when several
    // house agents fit with nobody named, the person is asked who answers.
    if (isMultiplayerRoom && !input.ephemeral) {
      await wakeMentionedAgents({
        channelId,
        senderId: userId,
        messageId: userMessageId,
        content,
        wake: roomWake,
      });
      // Never ask "who should answer?" about a message something already
      // answers: a reply to an agent's open question (the answer loop), a
      // free message that woke the session's agent, an anchored comment's or
      // a capture room's own turn.
      if (
        roomChoice &&
        ownerReply?.status !== "answered" &&
        ownerReply?.status !== "ask_revised" &&
        !(ownerReply?.status === "no_open_question" && ownerReply.woke) &&
        !anchoredComment?.decision.trigger &&
        !captureTurn
      ) {
        await offerRoomChoice({
          channelId,
          senderId: userId,
          triggerMessageId: userMessageId,
          candidates: roomChoice,
        });
      }
    }
    if (staysSilent) {
      // An anchored HUMAN comment on an intake run (or on a pending proposal of
      // this session) wakes the run's agent even with none assigned — through
      // the ONE auto-respond door, carrying the resolved anchor. It runs for a
      // silent GROUP session room too: an anchored comment IS a summons, so the
      // restraint default must not swallow it. The agent is named explicitly
      // (orchestrator "meta" when the plan records none) because the door only
      // wakes a GROUP room for a named agent. This door is human-only (Kratos
      // session principal), so an agent's anchored message can never reach
      // here and loop. Assigned/mentioned channels took the interactive path
      // below and already carry the same anchor context.
      if (anchoredComment?.decision.trigger) {
        await triggerAutoRespond({
          channelId,
          userMessageId,
          content,
          sourceUserId: userId,
          focusSessionId: activeFocusSessionId,
          agentType: anchoredComment.decision.agentType ?? "meta",
          turnContext: agentTurnContext,
        });
      } else if (captureTurn) {
        await triggerAutoRespond({
          channelId,
          userMessageId,
          content,
          sourceUserId: userId,
          focusSessionId: activeFocusSessionId,
          agentType: captureTurn.agentType,
          turnContext: agentTurnContext,
        });
      }
      // Nobody answers this message HERE: the durable turn the send reserved
      // ends now. A turn left `running` reads as "an agent is working" on
      // every surface (session liveness), with nothing behind it (finding
      // 6a5973e9). A woken agent (the auto-respond door, the answer loop, a
      // mentioned member) runs its own turn or run, never this one.
      if (durableTurn) {
        await finishChatTurn({ turnId: durableTurn.id, status: "completed" });
        completeActiveChatTurn(durableTurn.id);
        // The `start` envelope above told Socket observers a turn began; its
        // terminal envelope tells them it ended, with no assistant message.
        emitChatEvent({
          event: EventNames.CHAT_STREAM,
          data: {
            threadId: channelId,
            ...turnEnvelope("complete"),
            triggerMessageId: userMessageId,
            userMessageId,
            assistantMessageId: null,
          },
          workspaceId: workspaceId ?? null,
          userId,
          channelId,
        });
      }
      return { messageId: userMessageId, channelId };
    }
    // Null only for a line, and a line always stays silent (returned above).
    if (!resolvedService) {
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "No AI service was chosen for this turn",
      });
    }

    // Stream from Intelligence Service
    let fullContent = "";
    const aiSteps: AIStep[] = [];
    // Proposals created by backend governance during this AI response
    const createdProposals: Array<{
      proposalId: string;
      toolName: string;
      description: string;
      sessionId?: string;
    }> = [];
    const emittedProposalIds = new Set<string>();
    let hubResponse: Partial<HubResponse> = { content: "" };
    /**
     * A COMMITTED PARTIAL turn: the provider died mid-stream, the IS committed
     * the text produced so far and ended the stream NORMALLY (no `error`
     * frame). `fullContent` is real but TRUNCATED, so every terminal signal on
     * this path — the SSE `complete` frame and the persisted assistant row —
     * would otherwise report a complete success. This is the only thing that
     * distinguishes the two.
     */
    let partialFailure: ISPartialFailure | null = null;

    // ── The turn's last reads, started together ──────────────────────────────
    // The agent's slug and its overrides, the space's tools, the space's and the
    // person's personality used to wait for each other one by one. They read only
    // (no write, no refusal decided here), so each is started now and awaited
    // below in the order the steps used to run: when two fail, the same one wins.
    const quiet = <T>(read: Promise<T>): Promise<T> => {
      read.catch(() => undefined); // awaited later; never an unhandled rejection
      return read;
    };

    // Effective agent type: @mention override → assignedAgentId (or legacy senderAgentId) → default
    const baseAgentTypeRead = quiet(
      (async () => {
        if (mentionedAgentType) return mentionedAgentType;
        if (!effectiveAgentRef) return "meta";
        // The channel's assigned agent was read above (when it was read at all).
        const agent =
          assignedAgentRead && assignedAgentRead.id === effectiveAgentRef
            ? assignedAgentRead.row
            : await new AgentRepository(db).getById(effectiveAgentRef);
        return agent?.slug ?? "meta";
      })()
    );
    // The routed teammate's agentType overrides it (a multiplayer room's answer).
    const routedTeammateId = routingDecision?.teammateId;
    const routedAgentTypeRead = routedTeammateId
      ? quiet(
          (async () => {
            try {
              const [routedUser] = await db
                .select({ agentType: users.agentType })
                .from(users)
                .where(eq(users.id, routedTeammateId))
                .limit(1);
              return routedUser?.agentType || undefined;
            } catch {
              // Non-critical — use the existing agent type
              return undefined;
            }
          })()
        )
      : undefined;
    const agentTypeRead = quiet(
      (async () => {
        const base = await baseAgentTypeRead;
        return (await routedAgentTypeRead) ?? base;
      })()
    );
    const agentOverridesRead = quiet(
      agentTypeRead.then((agentType) =>
        agentOverridesForTurn({ userId, workspaceId, agentType })
      )
    );

    // Fetch workspace MCP server configs (cached 30s — avoids a DB hit on every message).
    // Only approved + enabled servers are forwarded to Intelligence Hub.
    const mcpServersRead = quiet(
      (async (): Promise<McpServerEntry[] | undefined> => {
        if (!workspaceId) return undefined;
        try {
          const rows = await getMcpServersForWorkspace(workspaceId, {
            userId,
            agentUserId,
          });
          return rows.length > 0 ? rows : undefined;
        } catch {
          // Non-critical — agents still work without MCP servers
          return undefined;
        }
      })()
    );

    // Merge workspace-level agentPersonality into agentConfig so the IS picks it up.
    // Channel agentConfig takes precedence (more specific) over workspace defaults.
    // No pick: the channel's personality, else the space's (both just merged
    // into `effectiveAgentConfig.personality`), resolved to its stored row,
    // else the default of the person's Synap AI (0506), else none. A failed read is logged and the turn keeps the legacy id in
    // `agentConfig.personality`, which the IS still renders for one release.
    const personalityRead = quiet(
      (async () => {
        let agentConfig = (channel.agentConfig ?? {}) as Record<
          string,
          unknown
        >;
        if (workspaceId) {
          try {
            const [wsRow] = await db
              .select({ settings: workspaces.settings })
              .from(workspaces)
              .where(eq(workspaces.id, workspaceId))
              .limit(1);
            const wsSettings = wsRow?.settings as
              { agentPersonality?: string } | undefined;
            const wsPersonality = wsSettings?.agentPersonality;
            if (wsPersonality && !agentConfig.personality) {
              agentConfig = { ...agentConfig, personality: wsPersonality };
            }
          } catch {
            // Non-critical — skip personality if fetch fails
          }
        }
        let personality = turnPersonality;
        if (personality === undefined) {
          try {
            const inherited = await resolveTurnPersonality({
              userId,
              inheritedSlug:
                typeof agentConfig.personality === "string"
                  ? agentConfig.personality
                  : null,
            });
            personality = inherited.ok ? inherited.personality : null;
          } catch (err) {
            logger.error(
              { err, channelId },
              "Could not read the channel's personality; the IS renders its legacy id"
            );
            personality = null;
          }
        }
        return { agentConfig, personality };
      })()
    );

    // ── ...and awaited in the order the steps used to run ────────────────────
    const effectiveAgentType = await agentTypeRead;

    // ── Routing dispatch wiring ───────────────────────────────────────────────
    // For multiplayer rooms with a routing decision:
    //   1. The acting agent is NOT the teammate: it stays the sender's
    //      personal AI (decision 6b45c6c3); the teammate is a mode of it.
    //   2. Resolve the teammate's agentType for IS dispatch (read above).
    //   3. Broadcast presence so the UI can show the typing indicator.
    if (routingDecision) {
      // Presence: broadcast "teammate X is answering" so the UI can
      // show the typing indicator. Fire-and-forget; never blocks the response.
      emitChatEvent({
        event: SERVER_CONVERSATION_EVENTS.TEAMMATE_ANSWERING,
        data: {
          channelId,
          teammateId: routingDecision.teammateId,
          routedSource: routingDecision.source,
          triggerMessageId: userMessageId,
        },
        workspaceId: workspaceId ?? channel.workspaceId ?? null,
        userId,
        channelId,
      });
    }

    let mcpServersList = await mcpServersRead;
    // Filter to per-channel MCPs if the channel has an explicit opt-in list.
    // null = backward-compat (use workspace defaults); [] = no MCPs; [...] = explicit subset.
    const channelMcpIds = channel.mcpServerIds as string[] | null;
    if (channelMcpIds !== null && channelMcpIds !== undefined) {
      // Per-channel opt-in: only include MCPs explicitly added to this channel
      mcpServersList =
        channelMcpIds.length > 0
          ? mcpServersList?.filter((s) => channelMcpIds.includes(s.id))
          : undefined; // empty array = no MCPs
    }
    // If channelMcpIds is null, use workspace defaults (backward compat)
    // Inject the resolved intelligence service's MCP endpoint (an external agent's)
    // as a pre-configured HTTP MCP server so agents can use its local tools.
    // Guard: only inject if explicitly approved — prevents unauthorized tool injection.
    if (resolvedService.mcpEndpoint && resolvedService.mcpApproved) {
      const serviceMcpEntry = {
        id: resolvedService.serviceId,
        name: resolvedService.serviceId,
        transport: "http" as const,
        url: resolvedService.mcpEndpoint,
        enabled: true,
        // The IS's OWN local tools (an external agent's), already owner-approved via
        // `mcpApproved`. Explicitly inline: an absent policy means GOVERNED, and
        // these tools have no pod tool row to govern through, so leaving it out
        // would make every one of them fail.
        toolPolicy: { default: "inline" as const },
      };
      mcpServersList = mcpServersList
        ? [
            ...mcpServersList.filter((s) => s.id !== resolvedService.serviceId),
            serviceMcpEntry,
          ]
        : [serviceMcpEntry];
    }

    const { agentConfig: effectiveAgentConfig, personality } =
      await personalityRead;
    turnPersonality = personality;
    const agentOverrides = await agentOverridesRead;

    // 8-minute hard deadline — if the IS hangs mid-stream, break out and
    // emit a complete event so the frontend is never permanently stuck.
    // (Set once every read above answered: a read that fails no longer leaves
    // the deadline timer and the cancellation poll running.)
    const streamDeadline = new AbortController();
    let streamDeadlineExceeded = false;
    const streamDeadlineTimer = setTimeout(
      () => {
        logger.error({ channelId }, "Stream deadline exceeded — aborting");
        streamDeadlineExceeded = true;
        streamDeadline.abort();
      },
      8 * 60 * 1000
    );

    let receivedStreamOutput = false;
    let turnCancelled = false;
    // `failure` carries the CLASSIFICATION across the throw (see
    // utils/ai-failure-error.ts). Without it the verdict computed below was
    // recomputed nowhere and simply lost at the tRPC boundary, which is what
    // made the SSE error frame hardcode `recoverable: false`. Null = no failure
    // class: either a user cancellation, or a path that never classified.
    let terminalTurnFailure:
      | {
          status: "failed" | "cancelled";
          error: string;
          failure: AiFailureDescription | null;
        }
      | undefined;
    const intelligenceRequest = {
      query: content,
      threadId: channelId,
      ...(newThread ? { newThread } : {}),
      userId,
      agentId: resolvedAgentId,
      agentType: effectiveAgentType,
      agentConfig:
        Object.keys(effectiveAgentConfig).length > 0
          ? effectiveAgentConfig
          : undefined,
      projectId,
      workspaceId,
      sourceMessageId: userMessageId,
      agentUserId: agentUserId ?? resolvedService.agentUserId,
      // An app started this turn (the Hub app turn door): its delegation reads
      // under the person's Synap AI ceiling only, and is never left unsigned.
      ...(ctx.appTurn ? { ceilingRequired: true } : {}),
      // An outside AI's turn: its grant rides the delegation (`caller_grant`)
      // and the hub bounds the turn by ceiling ∩ grant (decision 4). Only
      // beside `ceilingRequired` (the door sets `appTurn` with it).
      ...(ctx.appTurn && ctx.outsideAgentTurn?.callerGrant
        ? { callerGrant: appGrantClaimOf(ctx.outsideAgentTurn.callerGrant) }
        : {}),
      // ...and the outside AI itself (`caller_agent`): the write gate applies
      // its own write mode beside Synap AI's, the stricter of the two.
      ...(ctx.appTurn && ctx.outsideAgentTurn
        ? { callerAgentUserId: ctx.outsideAgentTurn.agentUserId }
        : {}),
      mcpServers: mcpServersList,
      deepAnalysis: input.deepAnalysis,
      ...(agentOverrides !== undefined ? { agentOverrides } : {}),
      // The stored personality Synap AI wears on this turn (the IS renders it
      // in place of the legacy `agentConfig.personality` catalog id).
      ...(turnPersonality ? { personality: turnPersonality } : {}),
      contextObjectType: channel.contextObjectType ?? undefined,
      contextObjectId: channel.contextObjectId ?? undefined,
      ...getPodCallback(),
      // One person's own question in an app is neither their main conversation
      // nor a group: saying "group" told the assistant that others take part
      // and to keep its opinion to itself. Unsaid, it adds no tone of its own.
      ...(isOwnAppThread ? {} : { channelKind }),
      focusSessionId: activeFocusSessionId,
      ...(agentTurnContext ? { turnContext: agentTurnContext } : {}),
      ...(input.onboardingSkill
        ? { forcedSkillName: input.onboardingSkill }
        : {}),
    };
    try {
      // Both the durable Stop action and the hard deadline must interrupt
      // the actual Pod -> IS fetch, not merely stop consuming its iterator.
      const streamSignal = turnAbortController
        ? AbortSignal.any([turnAbortController.signal, streamDeadline.signal])
        : streamDeadline.signal;
      // The turn's timing line (when a door started one) learns when the request
      // leaves and when the service's headers come back.
      const timer = currentTurnTimer();
      const streamRequest = {
        ...withTurnStreamSignal(intelligenceRequest, streamSignal),
        ...(timer
          ? {
              onPhase: (phase: "sent" | "headers") =>
                timer.mark(phase === "sent" ? "is_sent" : "is_headers"),
            }
          : {}),
      };
      const stream = resolvedService.client.sendMessageStream(streamRequest);

      for await (const chunk of stream) {
        if (streamDeadline.signal.aborted) {
          throw new Error("AI response timed out");
        }
        if (chunk.type === "chunk" && chunk.content) {
          receivedStreamOutput = true;
          fullContent += chunk.content;

          emitChatEvent({
            event: EventNames.CHAT_STREAM,
            data: {
              threadId: channelId,
              ...turnEnvelope("delta"),
              content: chunk.content,
              isComplete: false,
            },
            workspaceId: workspaceId ?? null,
            userId: userId,
            channelId,
          });
        } else if (chunk.type === "step" && chunk.step) {
          receivedStreamOutput = true;
          aiSteps.push(chunk.step);

          emitChatEvent({
            event: SERVER_CONVERSATION_EVENTS.AI_STEP,
            data: {
              threadId: channelId,
              messageId: userMessageId,
              step: chunk.step,
              ...(durableTurn
                ? {
                    turnId: durableTurn.id,
                    channelId,
                    seq: socketTurnSeq + 1,
                  }
                : {}),
            },
            workspaceId: workspaceId ?? null,
            userId: userId,
            channelId,
          });
          // Canonical Socket observer envelope for other Browser clients.
          // Keep the legacy ai:step event above for existing consumers.
          emitChatEvent({
            event: EventNames.CHAT_STREAM,
            data: {
              threadId: channelId,
              ...turnEnvelope("step"),
              step: chunk.step,
            },
            workspaceId: workspaceId ?? null,
            userId,
            channelId,
          });
        } else if (chunk.type === "entities" && chunk.entities) {
          hubResponse.entities = chunk.entities;
        } else if (chunk.type === "branch_decision" && chunk.decision) {
          hubResponse.branchDecision = chunk.decision;

          emitChatEvent({
            event: SERVER_CONVERSATION_EVENTS.BRANCH_DECISION,
            data: {
              threadId: channelId,
              messageId: userMessageId,
              decision: chunk.decision,
            },
            workspaceId: workspaceId ?? null,
            userId: userId,
            channelId,
          });
        } else if (
          chunk.type === "route_to_channel" &&
          (chunk as any).routing
        ) {
          emitChatEvent({
            event: SERVER_CONVERSATION_EVENTS.ROUTE_TO_CHANNEL,
            data: {
              threadId: channelId,
              messageId: userMessageId,
              routing: (chunk as any).routing,
            },
            workspaceId: workspaceId ?? null,
            userId: userId,
            channelId,
          });

          // Phase 3B: parallel typed emit for the eve-dashboard channels viz.
          // The legacy `route_to_channel` event above stays for backwards-compat.
          // Internal Synap-to-Synap routing → targetPlatform="synap"; the
          // viz layer can distinguish that from external relay routes when
          // an agent-side outbound emit lands.
          const routingPayload = (chunk as { routing?: { reason?: string } })
            .routing;
          void emitTyped(
            "synap:reply:routed",
            {
              channelId,
              messageId: userMessageId,
              targetPlatform: "synap",
              excerpt: makeExcerpt(routingPayload?.reason ?? content),
              routedAt: new Date().toISOString(),
            },
            {
              workspaceId: workspaceId ?? undefined,
              userId,
              channelId,
            }
          ).catch((err) => {
            logger.warn(
              { err, event: "synap:reply:routed", channelId },
              "emitTyped failed"
            );
          });
        } else if (chunk.type === "proposal" && chunk.proposal) {
          const proposal = await withProposalSessionId(chunk.proposal);
          if (
            !createdProposals.some(
              (item) => item.proposalId === proposal.proposalId
            )
          ) {
            createdProposals.push(proposal);
            emittedProposalIds.add(proposal.proposalId);
            emitChatEvent({
              event: EventNames.AI_PROPOSAL,
              data: {
                threadId: channelId,
                messageId: userMessageId,
                proposalId: proposal.proposalId,
                toolName: proposal.toolName,
                description: proposal.description,
                ...(proposal.sessionId
                  ? { sessionId: proposal.sessionId }
                  : {}),
                agentUserId: agentUserId ?? resolvedService.agentUserId,
                ...(durableTurn
                  ? {
                      turnId: durableTurn.id,
                      channelId,
                      seq: socketTurnSeq + 1,
                    }
                  : {}),
              },
              workspaceId: workspaceId ?? null,
              userId,
              channelId,
            });
            emitChatEvent({
              event: EventNames.CHAT_STREAM,
              data: {
                threadId: channelId,
                ...turnEnvelope("proposal"),
                proposal: {
                  proposalId: proposal.proposalId,
                  toolName: proposal.toolName,
                  description: proposal.description,
                  ...(proposal.sessionId
                    ? { sessionId: proposal.sessionId }
                    : {}),
                },
              },
              workspaceId: workspaceId ?? null,
              userId,
              channelId,
            });
          }
        } else if (chunk.type === "error") {
          // An IS SSE error is terminal for this turn. Treat it like a
          // transport failure so the established non-streaming fallback can
          // recover; otherwise the loop would persist a blank or partial
          // assistant message as if the response succeeded.
          // Carry the IS's structured failure evidence on the thrown error so
          // the failure door classifies on `code`/`retryable` rather than on
          // the prose. `chunk.error` stays the message for logs.
          throw Object.assign(
            new Error(chunk.error ?? "Intelligence service stream failed"),
            chunk.failure ? { failure: chunk.failure } : {}
          );
        } else if (chunk.type === "complete") {
          if (chunk.data) {
            const data = chunk.data as Partial<HubResponse>;
            hubResponse = { ...hubResponse, ...data };
            // ONE narrowing door, shared with the headless drain — see
            // is-chat-stream.ts. First one wins; a later clean complete on the
            // same turn must not erase a truncation we already observed.
            partialFailure =
              partialFailure ??
              narrowPartialFailure(
                (data as Record<string, unknown>).partialFailure
              );
            // Collect proposals created by backend governance during this response
            const incoming = (data as Record<string, unknown>)
              .createdProposals as
              | Array<{
                  proposalId: string;
                  toolName: string;
                  description: string;
                }>
              | undefined;
            if (incoming?.length) {
              for (const proposal of incoming) {
                if (
                  !createdProposals.some(
                    (item) => item.proposalId === proposal.proposalId
                  )
                ) {
                  createdProposals.push(await withProposalSessionId(proposal));
                }
              }
            }
          }

          // Notify client of each proposal created during this AI response
          for (const cp of createdProposals) {
            if (emittedProposalIds.has(cp.proposalId)) continue;
            emittedProposalIds.add(cp.proposalId);
            emitChatEvent({
              event: EventNames.AI_PROPOSAL,
              data: {
                threadId: channelId,
                messageId: userMessageId,
                proposalId: cp.proposalId,
                toolName: cp.toolName,
                description: cp.description,
                ...(cp.sessionId ? { sessionId: cp.sessionId } : {}),
                agentUserId: agentUserId ?? resolvedService.agentUserId,
              },
              workspaceId: workspaceId ?? null,
              userId: userId,
              channelId,
            });
          }

          // Echo agentType to the client so the PersonaChip can slide-in animate
          // the transition when a branch-dispatched specialist answered.
          // Prefers IS-reported agentType, falls back to the type we dispatched with.
          const completedAgentType =
            (chunk.data as { agentType?: string } | undefined)?.agentType ??
            effectiveAgentType;
          emitChatEvent({
            event: EventNames.CHAT_STREAM,
            data: {
              threadId: channelId,
              type: "complete",
              isComplete: true,
              agentType: completedAgentType,
              // Live proposal chips must be available on the same terminal
              // event as the answer. The separate ai:proposal event remains
              // for existing observers.
              createdProposals,
              // Originating user message id — lets the FE pair this completion
              // to its trigger deterministically (replaces clock-skew guessing
              // in useCatchMeUp). Additive; existing consumers ignore it.
              triggerMessageId: userMessageId,
              // When the trigger was ephemeral (catch-me-up recap), flag the
              // completion so the room's useChannelStream skips promoting this
              // reply into the persisted message cache (it lives only in the
              // recap panel, never as a stray room-timeline message).
              ephemeral: input.ephemeral === true,
            },
            workspaceId: workspaceId ?? null,
            userId: userId,
            channelId,
          });
        }
      }
    } catch (streamError) {
      turnCancelled = turnAbortController?.signal.aborted === true;
      const streamErrMsg =
        streamError instanceof Error
          ? streamError.message
          : String(streamError);
      const isStreamAuthError =
        streamErrMsg.includes("401") || streamErrMsg.includes("Unauthorized");
      logger.error(
        {
          err: streamError,
          channelId,
          serviceId: resolvedService.serviceId,
          endpoint: resolvedService.endpoint,
          isCircuit: streamErrMsg.includes("circuit open"),
          isAbort: streamErrMsg.includes("abort"),
          isAuthError: isStreamAuthError,
        },
        turnCancelled || receivedStreamOutput
          ? "Streaming stopped after output; preserving the single canonical turn"
          : "Streaming error before output, falling back to non-streaming"
      );

      // Once a sender has received any model/tool output, a non-streaming
      // retry could produce a different answer for the same durable user
      // message. Never make that second invocation. Cancellation is equally
      // terminal: the abort signal already reached the IS request.
      if (turnCancelled || streamDeadlineExceeded || receivedStreamOutput) {
        // A cancelled turn is not a failure — the user ended it — so it carries
        // no failure class. Everything else goes through the one door: the
        // deadline case has VERIFIED evidence (our own timer fired), the rest
        // is classified from the stream error itself.
        const streamFailure = turnCancelled
          ? null
          : describeAiFailure(
              streamDeadlineExceeded ? "timeout" : streamError,
              {
                reference: input.clientRequestId,
              }
            );
        const error = turnCancelled
          ? "Chat turn cancelled"
          : (streamFailure?.message ?? streamErrMsg);
        terminalTurnFailure = {
          status: turnCancelled ? "cancelled" : "failed",
          error,
          // Null for a cancellation — the user ended the turn, there is no
          // failure to classify. Everything else carries its real verdict.
          failure: streamFailure,
        };
        emitChatEvent({
          event: SERVER_CONVERSATION_EVENTS.CHAT_STREAM_ERROR,
          data: {
            threadId: channelId,
            error,
            fallback: false,
            cancelled: turnCancelled,
            // ADDITIVE wire contract (`error` unchanged): a stable code + an
            // evidence-derived retryable, so the browser stops offering a
            // Retry button for failures no retry can fix.
            ...(streamFailure
              ? {
                  code: streamFailure.code,
                  retryable: streamFailure.retryable,
                }
              : {}),
          },
          workspaceId: workspaceId ?? null,
          userId: userId,
          channelId,
        });
        emitChatEvent({
          event: EventNames.CHAT_STREAM,
          data: {
            threadId: channelId,
            ...turnEnvelope("error"),
            error: {
              code: turnCancelled ? "CHAT_TURN_CANCELLED" : "CHAT_TURN_FAILED",
              message: error,
              // Same defect as the SSE frame, same fix: the verdict is already
              // computed, so stop hardcoding a pessimistic constant over it.
              // Fail-safe — a cancellation (no failure class) stays false, as
              // does anything unclassified.
              recoverable: streamFailure?.retryable ?? false,
            },
          },
          workspaceId: workspaceId ?? null,
          userId,
          channelId,
        });
      } else {
        // Trigger auto-repair on auth errors so the next request succeeds
        if (isStreamAuthError) {
          try {
            const { markServiceCredentialError } =
              await import("../../utils/credential-auto-repair.js");
            markServiceCredentialError();
          } catch {
            /* best-effort */
          }
        }

        emitChatEvent({
          event: SERVER_CONVERSATION_EVENTS.CHAT_STREAM_ERROR,
          data: {
            threadId: channelId,
            error:
              streamError instanceof Error
                ? streamError.message
                : "Streaming failed",
            fallback: true,
            // `fallback: true` — the non-streaming retry is still in flight, so
            // this is progress, not a verdict. The code says WHAT failed; the
            // turn stays retryable because we are literally retrying it.
            code: describeAiFailure(streamError).code,
            retryable: true,
          },
          workspaceId: workspaceId ?? null,
          userId: userId,
          channelId,
        });

        try {
          hubResponse =
            await resolvedService.client.sendMessage(intelligenceRequest);
        } catch (fallbackError) {
          // Both stream and non-streaming fallback failed — Intelligence Hub is down
          const errorDetail =
            fallbackError instanceof Error
              ? fallbackError.message
              : String(fallbackError);
          // ONE door from failure → user-facing words (utils/ai-failure.ts).
          // It classifies on real evidence (status / provider code / error
          // text) and never invents a cause or promises a retry that cannot
          // work — a 402 out-of-credit used to read as "temporarily
          // unavailable, try again shortly", which could never come true.
          const failure = describeAiFailure(fallbackError, {
            reference: input.clientRequestId,
          });

          logger.error(
            {
              err: fallbackError,
              channelId,
              failureClass: failure.class,
              retryable: failure.retryable,
            },
            "Both streaming and non-streaming IS calls failed"
          );

          // The response never began, so this is a terminal turn error rather
          // than an assistant reply. Persisting a synthetic error as an AI
          // message makes transcript identity and retry semantics ambiguous.
          if (failure.class === "auth") {
            // Auto-repair: request fresh credentials from CP in the background.
            // The current request fails gracefully, but the next one should succeed.
            try {
              const { markServiceCredentialError } =
                await import("../../utils/credential-auto-repair.js");
              markServiceCredentialError();
            } catch {
              // Non-critical — auto-repair is best-effort
            }
          }

          terminalTurnFailure = {
            status: "failed",
            error: failure.message,
            failure,
          };

          emitChatEvent({
            event: SERVER_CONVERSATION_EVENTS.CHAT_STREAM_ERROR,
            data: {
              threadId: channelId,
              // `error` is what the browser RENDERS (useChannelStream →
              // StreamError), so it carries the honest classified sentence;
              // the raw provider string stays available as `detail` for
              // diagnostics rather than being shown to the user.
              error: failure.message,
              detail: errorDetail,
              fallback: false,
              // Terminal verdict — the browser must not offer Retry unless the
              // evidence says a retry can actually succeed.
              code: failure.code,
              retryable: failure.retryable,
            },
            workspaceId: workspaceId ?? null,
            userId: userId,
            channelId,
          });
        }

        if (!terminalTurnFailure) {
          fullContent = hubResponse?.content || fullContent || "";
        }

        // Recover any proposals created during the (failed) stream or fallback response
        const fallbackProposals = hubResponse.createdProposals ?? [];
        if (fallbackProposals.length > 0) {
          for (const rawProposal of fallbackProposals) {
            const cp = await withProposalSessionId(rawProposal);
            if (
              !createdProposals.some(
                (item) => item.proposalId === cp.proposalId
              )
            ) {
              createdProposals.push(cp);
            }
            if (emittedProposalIds.has(cp.proposalId)) continue;
            emittedProposalIds.add(cp.proposalId);
            emitChatEvent({
              event: EventNames.AI_PROPOSAL,
              data: {
                threadId: channelId,
                messageId: userMessageId,
                proposalId: cp.proposalId,
                toolName: cp.toolName,
                description: cp.description,
                ...(cp.sessionId ? { sessionId: cp.sessionId } : {}),
                agentUserId: agentUserId ?? resolvedService.agentUserId,
              },
              workspaceId: workspaceId ?? null,
              userId: userId,
              channelId,
            });
          }
        }
      }
    } finally {
      clearTimeout(streamDeadlineTimer);
      if (streamDeadlineExceeded && !terminalTurnFailure) {
        // Route the deadline through the SAME classifier as every other path
        // instead of a hand-written sentence. Our own timer firing IS the
        // evidence, so the class is `timeout` — which carries
        // `retryable: true`, the honest verdict for a deadline.
        const failure = describeAiFailure("timeout", {
          reference: input.clientRequestId,
        });
        terminalTurnFailure = {
          status: "failed",
          error: failure.message,
          failure,
        };
      }
    }

    if (terminalTurnFailure) {
      if (durableTurn) {
        await finishChatTurn({
          turnId: durableTurn.id,
          status: terminalTurnFailure.status,
          error: terminalTurnFailure.error,
        });
        completeActiveChatTurn(durableTurn.id);
      }
      // Carry the verdict ACROSS the boundary. A bare TRPCError holds only
      // code + message, so everything classified above used to die right here
      // and the SSE error frame had nothing left to report.
      throw new ChatTurnFailureError({
        message: terminalTurnFailure.error,
        failure: terminalTurnFailure.failure,
        cancelled: terminalTurnFailure.status === "cancelled",
      });
    }

    // Save assistant message — via the shared hash-chain writer
    // (persistAssistantReply), the same one the a2ai worker uses.
    // Provenance metadata: IS + agent that produced this message. Surfaces
    // a "Synap · agent-name" badge in chat clients (Eve, Relay, Studio).
    // Truncation verdict, translated ONCE from the IS's own code union into the
    // client's (`describePartialTurnFailure` — the unions differ). Used twice
    // below and both uses must agree: the live SSE `complete` frame, and the
    // persisted assistant row's metadata. Live-only would flash the affordance
    // and lose it on the first refetch — worse than never showing it.
    const partialTurnFailure: PartialTurnFailure | null = partialFailure
      ? describePartialTurnFailure(partialFailure)
      : null;
    if (partialFailure) {
      logger.warn(
        {
          channelId,
          userMessageId,
          // Raw provider text: DIAGNOSTIC ONLY, never rendered.
          isCode: partialFailure.code,
          isMessage: partialFailure.message,
          providerId: partialFailure.providerId,
        },
        "AI turn committed PARTIAL content after a mid-stream provider failure"
      );
    }

    const messageMetadata = {
      aiSteps,
      // Who the turn ran for: the steps' inputs and results are theirs.
      turnUserId: userId,
      intelligenceServiceId: resolvedService.serviceId,
      agentId: resolvedAgentId,
      agentType: effectiveAgentType,
      // Durable half: a reloaded turn still renders the truncation.
      ...(partialTurnFailure ? { partialFailure: partialTurnFailure } : {}),
    };

    let persistedAssistantMessageId: string;
    let assistantMessageHash: string;
    try {
      const persisted = await persistAssistantReply({
        ...(durableTurn ? { assistantId: durableTurn.assistantMessageId } : {}),
        channelId,
        userMessageId,
        triggerContent: content,
        content: fullContent,
        userId,
        metadata: messageMetadata,
        sessionId: activeSessionId ?? null,
        // Mirror the trigger's transience: an ephemeral request gets an
        // ephemeral reply (live over socket, excluded from history).
        ephemeral: input.ephemeral === true,
        // Routed attribution: which teammate answered + how it was selected.
        // Null for non-routed (single-responder) messages — back-compat.
        routed: routingDecision
          ? {
              teammateId: routingDecision.teammateId,
              source:
                routingDecision.source === "mention"
                  ? RoutedSource.MENTION
                  : routingDecision.source === "orchestrator"
                    ? RoutedSource.ORCHESTRATOR
                    : RoutedSource.DIRECT,
            }
          : null,
        // The reply's fan-out fact (automations' `channel_message` triggers),
        // OWED with the reply (W-b), under the id the reply really got.
        alsoOwe: (tx, replyId) =>
          oweEvent(tx, {
            subjectType: "channel_message",
            action: "created",
            subjectId: replyId,
            userId,
            workspaceId: workspaceId ?? channel.workspaceId ?? null,
            data: {
              channelId,
              messageRole: MessageRole.ASSISTANT,
            },
            delivery: "full",
          }),
      });
      if (persisted.alsoOwed) await dispatchOwed(persisted.alsoOwed);
      persistedAssistantMessageId = persisted.assistantId;
      assistantMessageHash = persisted.hash;
    } catch (error) {
      if (durableTurn) {
        const detail =
          error instanceof Error
            ? error.message
            : "Could not persist the AI response";
        await finishChatTurn({
          turnId: durableTurn.id,
          status: "failed",
          error: detail,
        });
        completeActiveChatTurn(durableTurn.id);
      }
      throw error;
    }

    // The durable path preallocates the id; retain a defensive assertion so
    // a future writer change cannot silently reintroduce flash/reconciliation
    // bugs between the live bubble and persisted message.
    if (
      durableTurn &&
      persistedAssistantMessageId !== durableTurn.assistantMessageId
    ) {
      await finishChatTurn({
        turnId: durableTurn.id,
        status: "failed",
        error: "Persisted assistant message did not match chat turn",
      });
      completeActiveChatTurn(durableTurn.id);
      throw new Error("Persisted assistant message did not match chat turn");
    }

    if (durableTurn) {
      await finishChatTurn({
        turnId: durableTurn.id,
        status: turnCancelled ? "cancelled" : "completed",
      });
      completeActiveChatTurn(durableTurn.id);
      // Publish completion only after the assistant row is durable. The SSE
      // sender owns its own final frame; this envelope is for Socket
      // observers on other Browser clients.
      emitChatEvent({
        event: EventNames.CHAT_STREAM,
        data: {
          threadId: channelId,
          ...turnEnvelope("complete"),
          triggerMessageId: userMessageId,
          userMessageId,
          assistantMessageId: persistedAssistantMessageId,
          createdProposals,
        },
        workspaceId: workspaceId ?? null,
        userId,
        channelId,
      });
    }

    // Lazily enroll the human owner + AI agent in channel_members so
    // listRoomMembers returns real data for personal channels that were
    // created without explicit participants. Idempotent via onConflictDoNothing.
    const effectiveAgentUserId = agentUserId ?? resolvedService.agentUserId;
    if (effectiveAgentUserId) {
      db.insert(channelMembers)
        .values([
          {
            channelId,
            memberId: userId,
            memberKind: ChannelMemberKind.HUMAN,
            role: ChannelMemberRole.OWNER,
            addedBy: userId,
          },
          {
            channelId,
            memberId: effectiveAgentUserId,
            memberKind: ChannelMemberKind.AI_AGENT,
            role: ChannelMemberRole.MEMBER,
            addedBy: userId,
          },
        ])
        .onConflictDoNothing()
        .catch((err) =>
          logger.warn({ err, channelId }, "lazy channel_members enroll failed")
        );
    }

    // Update session activity + token usage (fire-and-forget — non-critical)
    if (activeSessionId) {
      const totalTokens = hubResponse?.usage?.totalTokens;
      db.update(sessions)
        .set({
          lastActivityAt: new Date(),
          ...(totalTokens
            ? {
                totalTokensUsed: drizzleSql`COALESCE(total_tokens_used, 0) + ${totalTokens}`,
                messageCount: drizzleSql`COALESCE(message_count, 0) + 2`,
              }
            : { messageCount: drizzleSql`COALESCE(message_count, 0) + 2` }),
        })
        .where(eq(sessions.id, activeSessionId))
        .catch((err) => {
          logger.warn(
            { err, sessionId: activeSessionId },
            "Session activity/token update failed"
          );
        });
    }

    // Create entities via event chain
    const createdEntities = [];
    const entities = hubResponse?.entities || [];

    if (entities.length > 0) {
      try {
        for (const entity of entities) {
          await getBoss().send("entity-embedding", {
            type: entity.type,
            title: entity.title,
            preview: entity.description,
            userId: userId,
            workspaceId: workspaceId ?? ctx.workspaceId,
            source: "chat-extraction",
            action: "create",
          });

          createdEntities.push({
            type: entity.type,
            title: entity.title,
            status: "requested",
          });
        }
      } catch (err) {
        // Non-critical — entity embedding is a background enrichment.
        // Job queue being down should not fail the chat message.
        console.warn("[sendMessage] Entity embedding job queue failed:", err);
      }
    }

    emitChatEvent({
      event: EventNames.CHAT_MESSAGE,
      data: {
        threadId: channelId,
        message: {
          id: assistantMessageId,
          threadId: channelId,
          role: MessageRole.ASSISTANT,
          content: fullContent,
          userId: userId,
          timestamp: new Date(),
          previousHash: userMessageHash,
          hash: assistantMessageHash,
          metadata: messageMetadata,
        },
        userId: userId,
      },
      workspaceId: workspaceId ?? null,
      userId: userId,
    });

    // Outbound relay: for EXTERNAL channels, forward the AI response back to
    // the external platform via the `channels` service (relayToExternalChannel).
    // Non-blocking — failure here must never affect the response to the frontend.
    const externalMeta = (channel.metadata ?? {}) as {
      relayEnabled?: boolean;
      connectorLive?: boolean;
    };
    const relayToExternalEnabled =
      externalMeta.relayEnabled === true && externalMeta.connectorLive === true;
    if (
      channel.channelType === ChannelType.EXTERNAL &&
      relayToExternalEnabled &&
      channel.externalSource &&
      channel.externalChannelId &&
      fullContent
    ) {
      relayToExternalChannel({
        workspaceId: workspaceId || channel.workspaceId || undefined,
        userId: userId,
        externalSource: channel.externalSource,
        externalChannelId: channel.externalChannelId,
        content: fullContent,
      }).catch((err) => {
        logger.error(
          { err, channelId, externalSource: channel.externalSource },
          "Outbound relay to external channel failed"
        );
      });
    }

    // Create branch if decided
    let branchChannel = undefined;
    const branchDecision = hubResponse?.branchDecision;
    if (branchDecision?.shouldBranch) {
      const [branch] = await db
        .insert(channels)
        .values({
          userId: userId,
          parentChannelId: channelId,
          branchedFromMessageId: assistantMessageId,
          branchPurpose:
            branchDecision.suggestedPurpose || branchDecision.reason,
          channelType: ChannelType.SUB_THREAD,
          status: ChannelStatus.ACTIVE,
        })
        .returning();

      branchChannel = branch;
    }

    // Auto-title: generate a short title from the first user message when channel has no title.
    // Fires fire-and-forget so it never blocks the response.
    if (
      !channel.title &&
      channel.channelType === ChannelType.THREAD &&
      content
    ) {
      (async () => {
        try {
          // Derive a concise title (≤ 60 chars) from the user message content.
          // Strips markdown syntax, trims to word boundary, capitalises first letter.
          const raw = content
            .replace(/[#*_`~[\]()>!]/g, " ") // strip markdown punctuation
            .replace(/\s+/g, " ")
            .trim();
          const truncated =
            raw.length <= 60
              ? raw
              : raw
                  .slice(0, 60)
                  .replace(/\s\S*$/, "")
                  .trim();
          const autoTitle =
            truncated.charAt(0).toUpperCase() + truncated.slice(1);
          if (!autoTitle) return;

          await db
            .update(channels)
            .set({ title: autoTitle, updatedAt: new Date() })
            .where(eq(channels.id, channelId));

          emitChatEvent({
            event: "channel:updated",
            data: { channelId, userId: userId },
            workspaceId: workspaceId ?? null,
            userId: userId,
          });
        } catch {
          // Non-critical — title generation is best-effort
        }
      })();
    }

    // channels.updatedAt was already bumped by persistAssistantReply (the
    // assistant-reply write) — no second update needed on this path.

    return {
      channelId,
      messageId: assistantMessageId,
      content: fullContent,
      entities: createdEntities,
      branchDecision,
      branchThread: branchChannel,
      aiSteps,
      createdProposals,
      // Live half: `chat-turn-sse.ts` spreads this result onto the `complete`
      // frame, so the codec sees it on the same terminal event as the answer.
      ...(partialTurnFailure ? { partialFailure: partialTurnFailure } : {}),
      ...(durableTurn
        ? {
            turnId: durableTurn.id,
            userMessageId: durableTurn.userMessageId,
            assistantMessageId: durableTurn.assistantMessageId,
          }
        : {}),
    };
  });
