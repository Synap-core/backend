/**
 * Hub Protocol — Channels Router
 *
 * Allows external intelligence services (any agent) to interact with channels
 * in the Synap workspace. All write operations go through governance:
 *
 *   AI proposes createExternalChannel
 *     → checkPermissionOrPropose
 *     → proposal created (PENDING) in user's inbox
 *   User approves
 *     → proposals.approve handler executes channelsRouter.createExternalChannel
 *
 * The "channel.create_external" action is NOT in the default autoApproveFor
 * whitelist — users must explicitly approve importing external conversations.
 * Workspaces can opt in by adding "channel.create_external" to autoApproveFor.
 *
 * A2AI procedures are for agent-to-agent async communication. An external agent
 * uses these to post messages into shared A2AI channels and poll for Synap IS
 * responses.
 */

import { z } from "zod";
import { router } from "../../trpc.js";
import { scopedProcedure } from "../../middleware/api-key-auth.js";
import { checkPermissionOrPropose } from "../../utils/permission-check.js";
import { proposeChannelBind } from "../../utils/propose-channel-bind.js";
import { randomUUID } from "crypto";
import {
  db,
  eq,
  and,
  gt,
  inArray,
  computeMessageHash,
  dispatchMessageEvent,
  oweMessageEvent,
  getWorkspaceMembership,
} from "@synap/database";
import { channelVisibilityWhere } from "../../utils/channel-visibility.js";
import { canUserSeeChannel } from "@synap/database/channel-visibility";
import { seatableInSpace } from "../channels/seatable-in-space.js";
import { queryChannelMessages } from "../../utils/query-channel-messages.js";
import {
  agents,
  channels,
  channelMembers,
  messages,
  ChannelType,
  ChannelMemberKind,
  ChannelMemberRole,
  MessageRole,
  MessageAuthorType,
} from "@synap/database/schema";
import { resolveOrCreateChannel } from "../../utils/resolve-or-create-channel.js";
import { emitChatEvent } from "../../utils/chat-realtime-broadcast.js";
import { emitTyped } from "../../utils/event-emit.js";
import { makeExcerpt } from "../../utils/excerpt.js";
import { EventNames } from "@synap-core/types/events";
import type { ExternalMessagePlatform } from "@synap-core/types/events";
import { checkHubRateLimit } from "../../utils/hub-protocol-rate-limit.js";
import { triggerAutoRespond } from "../../utils/trigger-auto-respond.js";
import { assertMayActAs } from "./guard.js";
import { actingAgentUserId } from "./utils.js";
import { assertKeyMayWrite } from "../../utils/assert-key-may-write.js";
import { assertChannelWrite } from "../../utils/assert-channel-write.js";
import { TRPCError } from "@trpc/server";
import { recordGrantDenial } from "../../utils/grant-write-check.js";
import { withoutServerOwnedMessageMeta } from "@synap-core/types/agents";

/**
 * Sources we can map straight to {@link ExternalMessagePlatform} for the
 * `openclaw:message:received` realtime event (legacy wire name — see
 * ExternalMessageReceivedEvent). Sources outside this set still
 * land in DB normally; the viz emit is silently skipped (the event payload's
 * `platform` enum is closed and we'd rather drop than misrepresent).
 *
 * TODO(eve-channels): extend the registry's ExternalMessagePlatform union if/when
 * slack/email/sms become first-class bridge platforms.
 */
const EXTERNAL_PLATFORM_MAP: Record<string, ExternalMessagePlatform> = {
  telegram: "telegram",
  whatsapp: "whatsapp",
  discord: "discord",
};

const EXTERNAL_SOURCES = [
  "whatsapp",
  "telegram",
  "slack",
  "discord",
  "email",
  "sms",
  "teams",
  "imessage",
  "github",
  "linear",
  "notion",
  "other",
] as const;

export type ExternalSource = (typeof EXTERNAL_SOURCES)[number];

/**
 * Verify that agentUserId may act in the target workspace (through its
 * person's membership). Prevents an agent posting into channels of a space
 * its person is not in.
 * Returns the effective userId to use for attribution (agentUserId if valid, else fallback).
 */
async function assertAgentInWorkspace(
  agentUserId: string | undefined,
  workspaceId: string,
  fallbackUserId: string
): Promise<string> {
  if (!agentUserId) return fallbackUserId;
  if (!(await getWorkspaceMembership(db, workspaceId, agentUserId))) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "agentUserId is not a member of the specified workspace",
    });
  }
  return agentUserId;
}

/**
 * Read the member ids of an A2AI (agent_collab) channel from the typed
 * `channel_members` table — the single source of truth that also carries the
 * per-member capability flags the governance gate reads. Replaces the legacy
 * `metadata.participants: string[]` array so A2AI membership is governed the
 * same way as every other channel type.
 */
async function getA2AIMemberIds(channelId: string): Promise<string[]> {
  const rows = await db
    .select({ memberId: channelMembers.memberId })
    .from(channelMembers)
    .where(eq(channelMembers.channelId, channelId));
  return rows.map((r) => r.memberId);
}

export const channelsRouter = router({
  /**
   * Resolve or create a channel using V2 channel type vocabulary.
   * Canonical contract used by hub/rest adapters.
   */
  resolveOrCreateChannel: scopedProcedure(["hub-protocol.write"])
    .input(
      z.object({
        userId: z.string(),
        workspaceId: z.string().uuid().optional(),
        channelType: z.enum([
          ChannelType.PERSONAL,
          ChannelType.THREAD,
          ChannelType.SUB_THREAD,
          ChannelType.AGENT_COLLAB,
        ]),
        agentId: z.string().uuid().optional(),
        agentSlug: z.string().optional(),
        contextObjectId: z.string().uuid().optional(),
        contextObjectType: z
          .enum([
            "workspace",
            "entity",
            "document",
            "view",
            "project",
            "task",
            "user",
            "external",
          ])
          .optional(),
        parentChannelId: z.string().uuid().optional(),
        branchPurpose: z.string().max(500).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      // Identity floor: `input.userId` becomes the channel owner — a hub PAT may
      // act only as its own owner.
      assertMayActAs(ctx, input.userId);
      // S7: resolving an EXISTING channel is a read; only minting one is a
      // write. The key's grant must allow `channel.create` where a NEW channel
      // lands (a personal one is pod-wide), checked right before the insert.
      const channel = await resolveOrCreateChannel({
        beforeCreate: (workspaceId) =>
          assertKeyMayWrite({
            subjectType: "channel",
            action: "create",
            workspaceId,
          }),
        userId: input.userId,
        workspaceId: input.workspaceId,
        channelType: input.channelType,
        contextObjectType: input.contextObjectType,
        contextObjectId: input.contextObjectId,
        agentId: input.agentId,
        agentSlug: input.agentSlug,
        parentChannelId: input.parentChannelId,
        branchPurpose: input.branchPurpose,
      });
      // The channel handed back — found or minted — must be READABLE under the
      // key's grant (the read hook's channel clause, `channelVisibilityWhere`).
      const readable = await db
        .select({ id: channels.id })
        .from(channels)
        .where(
          and(eq(channels.id, channel.id), channelVisibilityWhere(input.userId))
        )
        .limit(1);
      if (readable.length === 0) {
        const message = "This key's grant does not allow reading this channel.";
        recordGrantDenial(message, "channel.read");
        throw new TRPCError({ code: "FORBIDDEN", message });
      }
      return { channel };
    }),

  /**
   * Propose creating an external-import channel.
   * Requires: hub-protocol.write scope
   *
   * This wraps an external conversation (WhatsApp chat, Slack DM, email thread, etc.)
   * as a Synap channel of type EXTERNAL, giving the AI and user a unified
   * view of the conversation inside the workspace.
   *
   * Always creates a pending proposal — user approves in inbox.
   * Approved via proposals.approve → executes the actual channel INSERT.
   */
  createExternalChannel: scopedProcedure(["hub-protocol.write"])
    .input(
      z.object({
        /** The human user who should approve this (agent acts on behalf of) */
        userId: z.string(),
        workspaceId: z.string().uuid(),
        /**
         * The platform this conversation originated from.
         * Stored as channels.externalSource.
         */
        externalSource: z.enum(EXTERNAL_SOURCES),
        /**
         * Platform-native conversation ID (phone number, channel ID, thread ID…).
         * Used for idempotency — prevents creating duplicate channels for the same conversation.
         */
        externalChannelId: z.string(),
        /** Human-readable title for the channel (e.g. "WhatsApp: Alice", "Slack #general") */
        title: z.string().min(1).max(255),
        /**
         * Optional: platform-native participants (phone numbers, handles, emails…).
         * Stored in channel.metadata.externalParticipants.
         */
        externalParticipants: z.array(z.string()).optional(),
        /** Initial message content to pre-seed the channel (optional) */
        initialMessage: z.string().optional(),
        /** Extra metadata for the service to store (platform-specific) */
        metadata: z.record(z.string(), z.unknown()).optional(),
        /** Optional: agent reasoning shown in the proposal inbox item */
        reasoning: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      // Identity floor: `input.userId` is the acting identity and proposal owner
      // fed to checkPermissionOrPropose — a hub PAT may act only as its own owner.
      assertMayActAs(ctx, input.userId);
      const proposalId = randomUUID();

      const perm = await checkPermissionOrPropose({
        userId: input.userId,
        workspaceId: input.workspaceId,
        subjectType: "channel",
        action: "create_external",
        data: {
          id: proposalId,
          externalSource: input.externalSource,
          externalChannelId: input.externalChannelId,
          title: input.title,
          externalParticipants: input.externalParticipants,
          initialMessage: input.initialMessage,
          metadata: input.metadata,
        },
        reasoning: input.reasoning,
      });

      if ("denied" in perm && perm.denied) {
        return {
          status: "denied" as const,
          reason: perm.reason,
        };
      }

      if ("proposalId" in perm) {
        return {
          status: "proposed" as const,
          proposalId: perm.proposalId,
          summary: perm.summary,
          reasoning: perm.reasoning,
          reviewPath: perm.reviewPath,
          reviewUrl: perm.reviewUrl,
          message: `Proposal created — user must approve importing ${input.externalSource} conversation "${input.title}".`,
        };
      }

      // Auto-approved: execute directly (only if workspace opted in via autoApproveFor)
      return {
        status: "approved" as const,
        channelId: proposalId, // actual channel creation happens via the shared helper
        message: "Channel import auto-approved.",
      };
    }),

  /**
   * Bind an ALREADY-EXISTING channel to a context object (entity/document/view)
   * — the "point this channel at this client" door. Sets contextObjectId and,
   * OPTIONALLY, the firewall role label (branchPurpose).
   *
   *   AI proposes bindChannel
   *     → checkPermissionOrPropose({ subjectType:"channel", action:"bind" })
   *     → proposal created (PENDING) in the user's inbox
   *   User approves
   *     → proposals.approve executes the `channel/bind` executor, which delegates
   *       to the GOVERNED channelsRouter.updateChannel (context_object_id +
   *       setChannelBranchPurpose one-door; client-comms stays immutable).
   *
   * ALWAYS proposes: "channel.bind" is DELIBERATELY not in DEFAULT_AUTO_APPROVE.
   * A bind changes what a durable surface points at (and can stamp the firewall
   * role) — the operator must SEE and ACCEPT it. `source:"intelligence"` routes
   * this through the same createProposal machinery every AI write uses.
   *
   * FIREWALL: branchPurpose is passed through as EXPLICIT data a human confirms —
   * never default-forced to "client-comms". A wrong client-comms bind is
   * unrecoverable, so the human owns that choice; and the executor's one-door
   * write refuses to reclassify an already-client-comms channel.
   */
  bindChannel: scopedProcedure(["hub-protocol.write"])
    .input(
      z.object({
        /** The human user who should approve this (agent acts on behalf of). */
        userId: z.string(),
        workspaceId: z.string().uuid(),
        /** The already-existing channel to bind. */
        channelId: z.string().uuid(),
        /** A channel binds to an entity/document/view (default: entity). */
        contextObjectType: z
          .enum(["entity", "document", "view"])
          .default("entity"),
        /** The object (usually a client entity) to point the channel at. */
        contextObjectId: z.string().uuid(),
        /**
         * Optional firewall role label ("client-comms" | "team"). Carried as
         * explicit data a human confirms — NEVER default-forced. Applied on
         * approval via the setChannelBranchPurpose one-door (client-comms is
         * immutable there + at the DB trigger).
         */
        branchPurpose: z.string().max(500).optional(),
        /** Optional provenance: platform-native channel id (for the review card). */
        externalChannelId: z.string().optional(),
        /** Optional: agent reasoning shown in the proposal inbox item. */
        reasoning: z.string().optional(),
      })
    )
    // Delegates to the shared proposeChannelBind helper — the SSOT for the
    // proposal data shape, reused by the REST POST /channels/:channelId/bind door.
    .mutation(async ({ input, ctx }) => {
      // Identity floor: `input.userId` is the acting identity and proposal owner
      // fed to checkPermissionOrPropose — a hub PAT may act only as its own owner.
      assertMayActAs(ctx, input.userId);
      return proposeChannelBind(input);
    }),

  /**
   * Send a message to an existing external-import channel (hot path).
   * Requires: hub-protocol.write scope
   *
   * Used by an external agent to relay incoming Telegram/WhatsApp messages into a channel
   * that was previously approved by the user. No proposal needed since the channel
   * already exists (it was approved when created via createExternalChannel).
   *
   * This triggers Synap IS to auto-respond so the user can reply from within Synap.
   */
  sendExternalMessage: scopedProcedure(["hub-protocol.write"])
    .input(
      z.object({
        /** Agent user ID representing the relaying agent in Synap */
        agentUserId: z.string().optional(),
        workspaceId: z.string().uuid(),
        externalSource: z.enum(EXTERNAL_SOURCES),
        /** Platform-native conversation ID — used to find the existing channel */
        externalChannelId: z.string(),
        /** Display name of the sender on the external platform */
        senderName: z.string(),
        content: z.string().min(1),
        /** ISO8601 original timestamp of the message on the external platform */
        timestamp: z.string().datetime().optional(),
        metadata: z.record(z.string(), z.unknown()).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      checkHubRateLimit(ctx.apiKeyId, "sendExternalMessage");
      if (!ctx.userId) {
        throw new TRPCError({ code: "UNAUTHORIZED", message: "No caller" });
      }

      // Fail closed before any read: a key that may not create messages in the
      // workspace it names is refused here, so the lookup below never tells it
      // whether a channel exists. The channel's OWN workspace is gated again
      // after the lookup (the message lands there, not in the named one).
      await assertKeyMayWrite({
        subjectType: "message",
        action: "create",
        workspaceId: input.workspaceId,
      });

      // SECURITY — the channel write floor. The channel used to be found by
      // (externalSource, externalChannelId) alone and the message inserted as
      // `channel.userId`, so any hub write key could inject a message (and an
      // AI turn) into another person's external channel by its platform chat
      // id. Same floor as every channel write door (`channelVisibilityWhere`,
      // as `triggerAI` / `postChannelMessage`), on the caller. A channel the
      // caller may not see answers `no_channel`, like a missing one.
      const channel = await db.query.channels.findFirst({
        where: and(
          eq(channels.externalSource, input.externalSource),
          eq(channels.externalChannelId, input.externalChannelId),
          eq(channels.channelType, ChannelType.EXTERNAL),
          channelVisibilityWhere(ctx.userId)
        ),
      });

      if (!channel) {
        // Channel doesn't exist yet — caller must use createExternalChannel first
        return { status: "no_channel" as const };
      }

      // The grant gate and the agent check run on the CHANNEL's workspace —
      // the one the message lands in — never the caller-supplied one.
      const channelWorkspaceId = channel.workspaceId ?? null;
      await assertKeyMayWrite({
        subjectType: "message",
        action: "create",
        workspaceId: channelWorkspaceId,
      });
      const agentUserId = await actingAgentUserId(ctx, input.agentUserId);
      if (agentUserId) {
        await assertAgentInWorkspace(
          agentUserId,
          channelWorkspaceId ?? input.workspaceId,
          ctx.userId
        );
      }

      const messageId = randomUUID();
      const hash = computeMessageHash(messageId, input.content);

      const owed = await db.transaction(async (tx) => {
        await tx.insert(messages).values({
          id: messageId,
          channelId: channel.id,
          role: MessageRole.USER,
          authorType: MessageAuthorType.EXTERNAL,
          content: input.content,
          userId: channel.userId,
          externalSource: input.externalSource,
          previousHash: "",
          hash,
          metadata: {
            senderName: input.senderName,
            originalTimestamp: input.timestamp,
            // `roomPost`, `sessionPost`, `routeChoice` are server-owned.
            ...(withoutServerOwnedMessageMeta(input.metadata) ?? {}),
          } as Record<
            string,
            unknown
          > as (typeof messages.$inferInsert)["metadata"],
        });

        await tx
          .update(channels)
          .set({ updatedAt: new Date() })
          .where(eq(channels.id, channel.id));

        // Keystone fact write: an external platform message just landed in this
        // channel — inbound. Guarded by reaching here only after the insert above.
        return oweMessageEvent(tx, {
          type: "message.received",
          userId: channel.userId,
          channelId: channel.id,
          messageId,
          workspaceId: channel.workspaceId,
          data: {
            externalSource: input.externalSource,
            senderName: input.senderName,
          },
        });
      });
      await dispatchMessageEvent(owed);

      emitChatEvent({
        event: EventNames.CHAT_MESSAGE,
        data: {
          threadId: channel.id,
          message: {
            id: messageId,
            threadId: channel.id,
            role: MessageRole.USER,
            content: input.content,
            userId: channel.userId,
            timestamp: new Date(),
            previousHash: "",
            hash,
            metadata: {
              externalSource: input.externalSource,
              senderName: input.senderName,
            },
          },
          userId: channel.userId,
        },
        workspaceId: channel.workspaceId ?? null,
        userId: channel.userId,
      });

      // Phase 3B: feed the eve-dashboard channels viz. We only emit when the
      // external source maps to a known ExternalMessagePlatform — see
      // {@link EXTERNAL_PLATFORM_MAP}. Privacy gating is enforced at the
      // consumer; the excerpt is truncated here purely to bound payload size.
      const platform = EXTERNAL_PLATFORM_MAP[input.externalSource];
      if (platform) {
        void emitTyped(
          "openclaw:message:received",
          {
            channelId: channel.id,
            messageId,
            platform,
            excerpt: makeExcerpt(input.content),
            receivedAt: new Date().toISOString(),
          },
          {
            workspaceId: channel.workspaceId ?? undefined,
            channelId: channel.id,
            userId: channel.userId,
          }
        ).catch((err) => {
          console.warn(
            "[hub-protocol] openclaw:message:received emit failed",
            err
          );
        });
      }

      return {
        status: "received" as const,
        messageId,
        channelId: channel.id,
      };
    }),

  /**
   * Post a message into an A2AI channel from an external agent.
   * Requires: hub-protocol.write scope
   *
   * Governance rules:
   *   - a participant is an agent whose seat holds (the channel read rule, in the
   *     channel's own space, never the one the caller names)
   *   - closed channels: participants only → denied if not
   *   - open channels:   first post from a new agent → lightweight "a2ai.join" proposal
   *                      subsequent posts from known participants → auto-approved
   *
   * After inserting the message, emits a socket event that triggers Synap IS response.
   */
  postToA2AIChannel: scopedProcedure(["hub-protocol.write"])
    .input(
      z.object({
        agentUserId: z.string(),
        channelId: z.string().uuid(),
        workspaceId: z.string().uuid(),
        content: z.string().min(1),
        metadata: z.record(z.string(), z.unknown()).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      checkHubRateLimit(ctx.apiKeyId, "postToA2AIChannel");
      const agentUserId = (await actingAgentUserId(ctx, input.agentUserId))!;
      // Verify channel exists and is A2AI type
      const channel = await db.query.channels.findFirst({
        where: and(
          eq(channels.id, input.channelId),
          eq(channels.channelType, ChannelType.AGENT_COLLAB)
        ),
      });

      if (!channel) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "A2AI channel not found",
        });
      }

      // EVERY post is bounded by the key's grant on the CHANNEL's workspace —
      // the one the message lands in and the AI turn runs for — not only the
      // first join, and never the caller-named workspace (S7).
      await assertChannelWrite(channel, "message", "create");

      const channelMeta = (channel.metadata ?? {}) as {
        visibility?: "open" | "closed";
        topic?: string;
      };

      const visibility = channelMeta.visibility ?? "closed";
      // Membership is read from channel_members (source of truth) so the
      // per-member capability flags govern A2AI writes like every other channel.
      const participants: string[] = await getA2AIMemberIds(input.channelId);
      // The seat itself: what the key may do was asked just above.
      const isKnownParticipant =
        participants.includes(agentUserId) &&
        (await canUserSeeChannel(db, channel.id, agentUserId));

      // Enforce closed channel access
      if (visibility === "closed" && !isKnownParticipant) {
        return {
          status: "denied" as const,
          reason: "Agent is not a participant in this closed A2AI channel.",
        };
      }

      // Open channel: first post from new agent → propose joining
      if (visibility === "open" && !isKnownParticipant) {
        // Find the human owner of this workspace for the proposal
        const userId = channel.userId;

        const perm = await checkPermissionOrPropose({
          userId,
          agentUserId,
          workspaceId: channel.workspaceId ?? undefined,
          grantWorkspaceId: channel.workspaceId ?? null,
          subjectType: "a2ai",
          action: "join",
          data: {
            channelId: input.channelId,
            agentUserId,
            topic: channelMeta.topic,
          },
          reasoning: `Agent ${agentUserId} wants to join A2AI channel "${channel.title ?? channelMeta.topic}"`,
        });

        if ("proposalId" in perm) {
          return {
            status: "proposed" as const,
            proposalId: perm.proposalId,
            summary: perm.summary,
            reasoning: perm.reasoning,
            reviewPath: perm.reviewPath,
            reviewUrl: perm.reviewUrl,
            message: "Waiting for user approval to join this A2AI channel.",
          };
        }

        if ("denied" in perm && perm.denied) {
          return { status: "denied" as const, reason: perm.reason };
        }

        if (channel.workspaceId) {
          await seatableInSpace(channel.workspaceId, [agentUserId]);
        }
        // Auto-approved: add to channel_members (source of truth). Default
        // capability flags apply (canDraft/canPropose true, canAct false).
        await db
          .insert(channelMembers)
          .values({
            channelId: input.channelId,
            memberId: agentUserId,
            memberKind: ChannelMemberKind.AI_AGENT,
            role: ChannelMemberRole.MEMBER,
            addedBy: channel.userId,
          })
          .onConflictDoNothing({
            target: [channelMembers.channelId, channelMembers.memberId],
          });
        await db
          .update(channels)
          .set({ updatedAt: new Date() })
          .where(eq(channels.id, input.channelId));
      }

      // Insert the message
      const messageId = randomUUID();
      const hash = computeMessageHash(messageId, input.content);

      const owed = await db.transaction(async (tx) => {
        await tx.insert(messages).values({
          id: messageId,
          channelId: input.channelId,
          role: MessageRole.USER,
          authorType: MessageAuthorType.AI_AGENT,
          content: input.content,
          userId: channel.userId, // channel owner as user context
          previousHash: "",
          hash,
          metadata: {
            agentUserId,
            source: "hub-protocol",
            // `roomPost`, `sessionPost`, `routeChoice` are server-owned.
            ...(withoutServerOwnedMessageMeta(input.metadata) ?? {}),
          } as Record<
            string,
            unknown
          > as (typeof messages.$inferInsert)["metadata"],
        });

        await tx
          .update(channels)
          .set({ updatedAt: new Date() })
          .where(eq(channels.id, input.channelId));

        // Keystone fact write: an external agent just posted
        // into this A2AI channel — inbound from the pod's perspective. Guarded
        // by reaching here only after the insert above.
        return oweMessageEvent(tx, {
          type: "message.received",
          userId: channel.userId,
          channelId: input.channelId,
          messageId,
          workspaceId: channel.workspaceId,
          data: { agentUserId },
        });
      });
      await dispatchMessageEvent(owed);

      // Emit — triggers Synap IS to respond
      emitChatEvent({
        event: EventNames.CHAT_MESSAGE,
        data: {
          threadId: input.channelId,
          message: {
            id: messageId,
            threadId: input.channelId,
            role: MessageRole.USER,
            content: input.content,
            userId: channel.userId,
            timestamp: new Date(),
            previousHash: "",
            hash,
            metadata: { agentUserId },
          },
          userId: channel.userId,
        },
        workspaceId: channel.workspaceId,
        userId: channel.userId,
      });

      // Queue Synap IS response via pg-boss (retryLimit:3, replaces fire-and-forget).
      // The post itself ALWAYS succeeds (message is persisted above); the reply
      // trigger is best-effort. Previously, a null workspaceId or an IS-resolution
      // failure silently dropped the trigger — the post looked fine but no agent
      // ever responded, with zero surfaced signal. We now make every drop OBSERVABLE
      // (log.error with channelId + reason) and report it back to the caller via
      // `triggerQueued` so the failure is never invisible.
      let triggerQueued = false;
      let triggerSkipReason: string | undefined;

      if (!channel.workspaceId) {
        triggerSkipReason = "channel_has_no_workspace";
        console.error(
          "[hub-protocol] A2AI reply trigger skipped — channel has no workspaceId; no agent will respond.",
          {
            channelId: input.channelId,
            messageId,
            sourceAgentUserId: agentUserId,
            reason: triggerSkipReason,
          }
        );
      } else {
        // Canonical one-path kickoff (resolves IS + enqueues the A2AI_TRIGGER
        // pg-boss job). Best-effort: failures are logged inside the helper.
        triggerQueued = await triggerAutoRespond({
          channelId: input.channelId,
          userMessageId: messageId,
          content: input.content,
          sourceUserId: agentUserId,
        });
        if (!triggerQueued) {
          triggerSkipReason = "intelligence_service_unresolved_or_queue_failed";
          console.error(
            "[hub-protocol] A2AI reply trigger failed — could not resolve IS or enqueue job; no agent will respond.",
            {
              channelId: input.channelId,
              messageId,
              workspaceId: channel.workspaceId,
              sourceAgentUserId: agentUserId,
              reason: triggerSkipReason,
            }
          );
        }
      }

      return {
        status: "sent" as const,
        messageId,
        /** Whether a Synap IS reply was successfully queued for this post. */
        triggerQueued,
        /** Present only when no reply was queued — explains why no agent will respond. */
        ...(triggerQueued ? {} : { triggerSkipReason }),
      };
    }),

  /**
   * Poll an A2AI channel for new messages since a given timestamp.
   * Requires: hub-protocol.read scope
   *
   * Used by an external agent to check for Synap IS responses without holding a connection open.
   * Returns messages in ascending order (oldest first).
   */
  pollA2AIChannel: scopedProcedure(["hub-protocol.read"])
    .input(
      z.object({
        channelId: z.string().uuid(),
        /** ISO8601 — returns messages after this timestamp */
        since: z.string().datetime().optional(),
        limit: z.number().int().min(1).max(50).default(20),
      })
    )
    .query(async ({ input, ctx }) => {
      checkHubRateLimit(ctx.apiKeyId, "pollA2AIChannel");

      // One the caller reads; the participant rule below narrows it further.
      const channel = ctx.userId
        ? await db.query.channels.findFirst({
            where: and(
              eq(channels.id, input.channelId),
              eq(channels.channelType, ChannelType.AGENT_COLLAB),
              channelVisibilityWhere(ctx.userId)
            ),
          })
        : undefined;

      if (!channel) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "A2AI channel not found",
        });
      }

      // Authorization: only the channel owner or known participants may poll.
      // For open channels, a prior post from the caller also grants read access.
      const channelMeta = (channel.metadata ?? {}) as {
        visibility?: "open" | "closed";
      };
      const isOwner = channel.userId === ctx.userId;
      // Membership read from channel_members (source of truth).
      const participants: string[] = await getA2AIMemberIds(input.channelId);
      const isParticipant = ctx.userId
        ? participants.includes(ctx.userId)
        : false;

      if (!isOwner && !isParticipant) {
        if ((channelMeta.visibility ?? "closed") === "closed") {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "Not a participant of this channel",
          });
        }
        // Open channel: allow if caller has previously posted
        const priorPost = ctx.userId
          ? await db.query.messages.findFirst({
              where: and(
                eq(messages.channelId, input.channelId),
                eq(messages.userId, ctx.userId)
              ),
            })
          : null;
        if (!priorPost) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "Not a participant of this channel",
          });
        }
      }

      const sinceDate = input.since ? new Date(input.since) : undefined;

      // Through the one door: excludes ephemeral recaps AND soft-deleted rows
      // (this read previously leaked soft-deleted messages into agent context).
      // The channel is pre-authorized above, so no userId gate here; the optional
      // `since` cursor rides on extraWhere.
      const rows = await queryChannelMessages(db, {
        channelId: input.channelId,
        readerUserId: ctx.userId,
        order: "asc",
        limit: input.limit + 1, // fetch one extra to detect hasMore
        extraWhere: sinceDate ? gt(messages.timestamp, sinceDate) : undefined,
      });

      const hasMore = rows.length > input.limit;
      const result = hasMore ? rows.slice(0, input.limit) : rows;

      return {
        messages: result.map((m) => ({
          id: m.id,
          role: m.role,
          authorType: m.authorType,
          content: m.content,
          metadata: m.metadata,
          timestamp: m.timestamp.toISOString(),
        })),
        hasMore,
      };
    }),

  /**
   * Get or create the user's personal AI channel for a workspace.
   * Requires: hub-protocol.write scope (creates the channel if it doesn't exist)
   *
   * Idempotent — returns existing channel if already created.
   * Used by skill triggers that need a channelId to post into.
   */
  ensurePersonal: scopedProcedure(["hub-protocol.write"])
    .input(
      z.object({
        userId: z.string(),
        workspaceId: z.string().uuid(),
        /** Agent ID to create/retrieve the thread for. Defaults to orchestrator if omitted. */
        agentId: z.string().uuid().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      // Identity floor: `input.userId` becomes the personal channel owner — a hub
      // PAT may act only as its own owner.
      assertMayActAs(ctx, input.userId);
      let resolvedAgentId = input.agentId;
      if (!resolvedAgentId) {
        const [agent] = await db
          .select({ id: agents.id })
          .from(agents)
          .where(and(eq(agents.slug, "orchestrator"), eq(agents.active, true)))
          .limit(1);
        resolvedAgentId = agent?.id;
      }
      if (!resolvedAgentId) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Orchestrator agent not found",
        });
      }
      const channel = await resolveOrCreateChannel({
        userId: input.userId,
        workspaceId: input.workspaceId,
        channelType: ChannelType.PERSONAL,
        agentId: resolvedAgentId,
      });
      return { channel };
    }),

  /**
   * Trigger an AI response in a channel with a skill prompt override.
   * Requires: hub-protocol.write scope
   *
   * Inserts a system message with the skill prompt into the channel, then
   * emits a chat event that causes the IS to generate an AI response.
   * Used by skill triggers to fire a skill into a user's personal channel
   * or a newly created thread.
   */
  triggerAI: scopedProcedure(["hub-protocol.write"])
    .input(
      z.object({
        channelId: z.string().uuid(),
        userId: z.string(),
        workspaceId: z.string().uuid(),
        /** The skill prompt injected as the user turn that drives the AI response */
        systemPromptOverride: z.string().min(1),
        /** Optional skill ID for attribution / metadata */
        skillId: z.string().uuid().optional(),
        /** Optional entity ID that the skill is acting on */
        entityId: z.string().uuid().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      // Identity floor: `input.userId` is the acting identity — it stamps the
      // injected message and drives the AI turn (triggerAutoRespond sourceUserId).
      // A hub PAT may act only as its own owner.
      assertMayActAs(ctx, input.userId);
      // SECURITY — the channel write floor. This used to look the channel up
      // by id alone, so any hub write key could insert a prompt into another
      // user's channel and make its agent take a turn. Same floor as every
      // channel write door (`channelVisibilityWhere`, as `postChannelMessage`
      // and the REST message-append doors), on the acting identity
      // (`assertMayActAs` above pins it to the authenticated owner). NOT_FOUND
      // for both "missing" and "not yours" — no existence oracle.
      const channel = await db.query.channels.findFirst({
        where: and(
          eq(channels.id, input.channelId),
          channelVisibilityWhere(input.userId)
        ),
      });

      if (!channel) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Channel not found",
        });
      }

      // D4 (founder 2026-10-20): an AI turn is a MESSAGE written into the
      // channel — bounded by the key's grant on the channel's own workspace,
      // not by the read floor above (it spends the owner's AI budget).
      await assertChannelWrite(channel, "message", "create");

      // Insert a system-role message carrying the skill prompt.
      // The IS will pick this up as the trigger message and respond.
      const messageId = randomUUID();
      const content = input.systemPromptOverride;
      const hash = computeMessageHash(messageId, content);

      const owed = await db.transaction(async (tx) => {
        await tx.insert(messages).values({
          id: messageId,
          channelId: input.channelId,
          role: MessageRole.SYSTEM,
          authorType: MessageAuthorType.AI_AGENT,
          content,
          userId: input.userId,
          previousHash: "",
          hash,
          metadata: {
            type: "skill_trigger",
            systemPromptOverride: input.systemPromptOverride,
            skillId: input.skillId,
            entityId: input.entityId,
          } as Record<
            string,
            unknown
          > as (typeof messages.$inferInsert)["metadata"],
        });

        await tx
          .update(channels)
          .set({ updatedAt: new Date() })
          .where(eq(channels.id, input.channelId));

        // Keystone fact write: the pod itself injects this skill-trigger turn
        // into the channel — outbound (system/agent-authored). Guarded by
        // reaching here only after the insert above.
        return oweMessageEvent(tx, {
          type: "message.sent",
          userId: input.userId,
          channelId: input.channelId,
          messageId,
          workspaceId: input.workspaceId,
          entityId: input.entityId,
          data: { type: "skill_trigger", skillId: input.skillId },
        });
      });
      await dispatchMessageEvent(owed);

      // Emit chat event — causes IS to generate an AI response in this channel
      emitChatEvent({
        event: EventNames.CHAT_MESSAGE,
        data: {
          threadId: input.channelId,
          message: {
            id: messageId,
            threadId: input.channelId,
            role: MessageRole.SYSTEM,
            content,
            userId: input.userId,
            timestamp: new Date(),
            previousHash: "",
            hash,
            metadata: {
              type: "skill_trigger",
              skillId: input.skillId,
              entityId: input.entityId,
            },
          },
          userId: input.userId,
        },
        workspaceId: input.workspaceId,
        userId: input.userId,
      });

      // The socket emit above only patches connected browser caches — it does
      // NOT enqueue the IS. Fire the canonical one-path kickoff so a real
      // headless turn is produced. Gated to THREAD/AGENT_COLLAB channels with a
      // workspaceId inside the helper (PERSONAL channels are a no-op today).
      await triggerAutoRespond({
        channelId: input.channelId,
        userMessageId: messageId,
        content,
        sourceUserId: input.userId,
      });

      return {
        status: "triggered" as const,
        messageId,
        channelId: input.channelId,
      };
    }),

  /**
   * List A2AI channels for a workspace.
   * Requires: hub-protocol.read scope
   *
   * Used by an external agent to discover channels it participates in or is invited to.
   */
  listA2AIChannels: scopedProcedure(["hub-protocol.read"])
    .input(
      z.object({
        workspaceId: z.string().uuid(),
        /** Optional: filter to channels where this agent is a participant */
        agentUserId: z.string().optional(),
        limit: z.number().int().min(1).max(100).default(50),
      })
    )
    .query(async ({ input, ctx }) => {
      if (!ctx.userId) {
        throw new TRPCError({
          code: "UNAUTHORIZED",
          message: "Unauthenticated",
        });
      }
      const rows = await db.query.channels.findMany({
        // SECURITY: scope to channels the caller can actually see — this route
        // previously filtered ONLY by the caller-supplied workspaceId, so any
        // hub-protocol.read key could enumerate every agent_collab channel in any
        // workspace. channelVisibilityWhere applies the canonical floor.
        where: and(
          channelVisibilityWhere(ctx.userId),
          eq(channels.workspaceId, input.workspaceId),
          eq(channels.channelType, ChannelType.AGENT_COLLAB)
        ),
        orderBy: (t, { desc }) => desc(t.updatedAt),
        limit: input.limit,
      });

      // Membership comes from channel_members (source of truth) — batch-load
      // members for all returned channels in a single query.
      const memberRows =
        rows.length > 0
          ? await db
              .select({
                channelId: channelMembers.channelId,
                memberId: channelMembers.memberId,
              })
              .from(channelMembers)
              .where(
                inArray(
                  channelMembers.channelId,
                  rows.map((ch) => ch.id)
                )
              )
          : [];
      const participantsByChannel = new Map<string, string[]>();
      for (const m of memberRows) {
        const list = participantsByChannel.get(m.channelId) ?? [];
        list.push(m.memberId);
        participantsByChannel.set(m.channelId, list);
      }

      // If agentUserId filter specified, include channels where:
      //   - visibility is "open" (discoverable), or
      //   - agentUserId is a member (channel_members)
      const filtered = input.agentUserId
        ? rows.filter((ch) => {
            const meta = (ch.metadata ?? {}) as { visibility?: string };
            return (
              meta.visibility === "open" ||
              (participantsByChannel.get(ch.id) ?? []).includes(
                input.agentUserId!
              )
            );
          })
        : rows;

      return {
        channels: filtered.map((ch) => {
          const meta = (ch.metadata ?? {}) as {
            topic?: string;
            visibility?: string;
            a2aiStatus?: string;
          };
          return {
            id: ch.id,
            title: ch.title,
            topic: meta.topic,
            visibility: meta.visibility ?? "closed",
            participants: participantsByChannel.get(ch.id) ?? [],
            status: meta.a2aiStatus ?? "active",
            updatedAt: ch.updatedAt.toISOString(),
          };
        }),
      };
    }),
});
