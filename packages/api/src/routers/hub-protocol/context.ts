/**
 * Hub Protocol - Context Router
 *
 * Thin wrapper around regular API endpoints.
 * Uses API key authentication but calls regular API internally
 * to ensure all operations go through the same infrastructure.
 */

import { z } from "zod";
import { router } from "../../trpc.js";
import { scopedProcedure } from "../../middleware/api-key-auth.js";
import { channelsRouter } from "../channels.js";
import { entitiesRouter } from "../entities.js";
import { createHubProtocolCallerContext } from "./utils.js";
import { assertMayActAs } from "./guard.js";
import { db } from "@synap/database";
import {
  channelContextItems,
  channels,
  documents,
  entities,
} from "@synap/database/schema";
import { inArray, eq, and } from "@synap/database";
import { TRPCError } from "@trpc/server";
import { channelVisibilityWhere } from "../../utils/channel-visibility.js";
import {
  renderProposalForPrompt,
  type ProposalPromptContext,
} from "../proposals/render-for-prompt.js";
import { assertProposalVisibleTo } from "../../utils/proposal-visibility.js";
import { findUserDefaultWorkspaceId } from "../../utils/user-default-workspace.js";
import { assertChannelWrite } from "../../utils/assert-channel-write.js";
import { mayWriteStoredRow } from "../../utils/stored-row-write.js";
import { AccessContext, scopedDb } from "../../access/index.js";

/** A message's `metadata.answers` (`post_message`), absent when it has none. */
function answersOf(metadata: unknown): { answers?: string[] } {
  const answers = (metadata as { answers?: unknown } | null)?.answers;
  return Array.isArray(answers) ? { answers: answers as string[] } : {};
}

export const contextRouter = router({
  /**
   * Get thread context (messages + metadata + linked entities/documents)
   * Requires: hub-protocol.read scope
   *
   * Calls regular API's getThread and getMessages endpoints internally.
   * Includes linked entities and documents (from thread_entities, thread_documents) for AI context.
   */
  getThreadContext: scopedProcedure(["hub-protocol.read"])
    .input(
      z.object({
        threadId: z.string().uuid(),
        /** Newest messages to return (1–100). Omitted ⇒ 50, the long-standing default. */
        limit: z.number().int().min(1).max(100).optional(),
        /** The page before this message (a previous read's `nextCursor`): older messages. */
        cursor: z.string().uuid().optional(),
        /**
         * `false`: the caller's 10 recent entities are not read, and
         * `recentEntities` is empty. For an AI turn, which never uses them
         * and waits for this answer. Omitted ⇒ read, as always.
         */
        includeRecentEntities: z.boolean().optional(),
      })
    )
    .query(async ({ input, ctx }) => {
      // SECURITY — floor the channel lookup by the CALLER's read visibility
      // BEFORE any owner-impersonation below. Without this, any holder of a
      // hub-protocol.read key could pass an arbitrary threadId and receive its
      // 50 messages + linked entities/docs/proposal (the handler rebuilds the
      // caller context AS the thread's owner). `channelVisibilityWhere` is the
      // same predicate `GET /messaging/channels` uses — it already admits
      // shared-type + NULL-workspace pod-wide channels, so this does not narrow
      // legitimately-visible channels to membership-only.
      const thread = await db
        .select({
          id: channels.id,
          userId: channels.userId,
          workspaceId: channels.workspaceId,
          projectId: channels.projectId,
          assignedAgentId: channels.assignedAgentId,
          senderAgentId: channels.senderAgentId,
          contextSummary: channels.contextSummary,
          metadata: channels.metadata,
          contextObjectType: channels.contextObjectType,
          contextObjectId: channels.contextObjectId,
        })
        .from(channels)
        .where(
          and(
            eq(channels.id, input.threadId),
            channelVisibilityWhere(ctx.userId!)
          )
        )
        .limit(1)
        .then((r) => r[0]);
      if (!thread) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Thread not found" });
      }
      const workspaceId =
        thread?.workspaceId ??
        ((ctx as Record<string, unknown>).workspaceId as string | null) ??
        null;
      const threadUserId = thread?.userId ?? ctx.userId!;
      // The channel and its messages are read AS THE THREAD'S OWNER: the floor
      // above already admitted the caller to this channel, and the owner's
      // context is what the channel reads key on. Nothing else is: the recent
      // entities and the linked items below are read as the CALLER (audit F6,
      // 2026-10-28) — read as the owner, they handed any member who could see
      // a shared channel the owner's 10 newest entity titles, including ones
      // in spaces that member is not in.
      const callerContext = await createHubProtocolCallerContext(
        threadUserId,
        ctx.scopes || [],
        workspaceId
      );
      const chatCaller = channelsRouter.createCaller(callerContext);
      const entitiesCaller = entitiesRouter.createCaller(
        await createHubProtocolCallerContext(
          ctx.userId!,
          ctx.scopes || [],
          workspaceId
        )
      );
      const asCaller = scopedDb(AccessContext.from(ctx));

      // Independent of each other, so they run together: every AI turn waits
      // for this door before its first word. `getMessages` checks the owner's
      // own channel floor (`queryChannelMessages`), so no separate channel read
      // is made for it.
      const [messagesResult, contextItems, recentEntities] = await Promise.all([
        chatCaller.getMessages({
          threadId: input.threadId,
          limit: input.limit ?? 50,
          cursor: input.cursor,
        }),
        // What is attached to the channel: ids only, resolved below as the CALLER.
        db
          .select({
            objectType: channelContextItems.objectType,
            objectId: channelContextItems.objectId,
          })
          .from(channelContextItems)
          .where(eq(channelContextItems.channelId, input.threadId)),
        // The caller's own recent entities (floored by the caller and its grant).
        input.includeRecentEntities === false
          ? []
          : entitiesCaller.list({ limit: 10 }).then((r) => r.entities),
      ]);

      const linkedEntityIds: string[] = contextItems
        .filter((i: { objectType: string }) => i.objectType === "entity")
        .map((i: { objectId: string }) => i.objectId);
      const linkedDocumentIds: string[] = contextItems
        .filter((i: { objectType: string }) => i.objectType === "document")
        .map((i: { objectId: string }) => i.objectId);

      // Resolve linked entities and documents for prompt injection (id, type/title)
      let linkedEntities: Array<{
        id: string;
        type: string;
        title: string | null;
        properties?: Record<string, unknown>;
      }> = [];
      let linkedDocuments: Array<{ id: string; title: string | null }> = [];

      if (linkedEntityIds.length > 0) {
        // Through the caller's read floor + grant: an item attached to the
        // channel is shown only if the caller may read it.
        const rows = await asCaller.findMany<{
          id: string;
          type: string;
          title: string | null;
          properties: unknown;
        }>(entities, {
          where: inArray(entities.id, linkedEntityIds),
          columns: { id: true, type: true, title: true, properties: true },
        });
        linkedEntities = rows.map((r) => ({
          id: r.id,
          type: r.type,
          title: r.title ?? null,
          // Pass document metadata through for `file` entities so linked
          // uploads carry their storage/mime properties into AI context.
          ...(r.type === "file"
            ? { properties: r.properties as Record<string, unknown> }
            : {}),
        }));
      }
      if (linkedDocumentIds.length > 0) {
        const rows = await asCaller.findMany<{
          id: string;
          title: string | null;
        }>(documents, {
          where: inArray(documents.id, linkedDocumentIds),
          columns: { id: true, title: true },
        });
        linkedDocuments = rows.map((r) => ({
          id: r.id,
          title: r.title ?? null,
        }));
      }

      // On-demand "discuss/refine this proposal" threads bind to the proposal via
      // the channel's primary contextObject (not a context-item). Hydrate it so
      // the agent sees the proposal it may revise (via update_proposal) — and
      // surface `proposalId` explicitly so the tool has its target.
      let linkedProposal: ProposalPromptContext | null = null;
      if (thread?.contextObjectType === "proposal" && thread?.contextObjectId) {
        // SECURITY (defense in depth) — re-verify the channel OWNER may see the
        // bound proposal before injecting its contents into the prompt. The
        // channel-bind chokepoint (resolve-or-create-channel) is the primary
        // gate; this is the belt-and-suspenders re-check on the hydration side.
        // A binding the owner can't justify ⇒ skip hydration (never hard-crash a
        // legit thread that merely lost visibility later).
        try {
          await assertProposalVisibleTo(thread.contextObjectId, threadUserId, {
            db,
          });
          linkedProposal = await renderProposalForPrompt(
            thread.contextObjectId,
            // Whoever gets the answer, not the thread's owner.
            { readerUserId: ctx.userId! }
          );
        } catch {
          linkedProposal = null;
        }
      }

      return {
        thread: {
          id: thread.id,
          userId: thread.userId,
          // `channels.project_id` has existed since the project lens landed and
          // the full row is already in hand here — this projection hardcoded
          // `undefined`, so every agent turn read the thread as project-less.
          projectId: thread.projectId ?? undefined,
          agentId:
            (thread.assignedAgentId ?? thread.senderAgentId) || undefined,
        },
        ...(linkedProposal
          ? { proposalId: linkedProposal.id, linkedProposal }
          : {}),
        contextSummary: thread?.contextSummary ?? null,
        metadata: thread?.metadata ?? null,
        // Attribution travels with the message. The underlying query already
        // returns these columns; this projection used to drop them, which is why
        // a reader of a multi-agent room could not tell two agents apart — every
        // message looked like the same human owner. `authorType` distinguishes
        // human/agent/external/bot, `routedTeammateId` names WHICH agent, and
        // `sessionId` ties the message to the session it was written in.
        // `@synap-core/chat-ui`'s MessageBubble already renders on these fields.
        messages: messagesResult.messages.map((m) => ({
          id: m.id,
          role: m.role,
          content: m.content,
          timestamp: m.timestamp,
          authorType: m.authorType ?? null,
          userId: m.userId ?? null,
          routedTeammateId: m.routedTeammateId ?? null,
          // Both halves or neither: the UI resolver
          // (`@synap-core/channels` room-adapters/message.ts:92) returns
          // undefined unless `routedSource` AND `routedTeammateId` are present,
          // so projecting the teammate alone still renders no attribution.
          routedSource: m.routedSource ?? null,
          sessionId: m.sessionId ?? null,
          // A channel with a person: which way the message went and the
          // provider's own message id, so a reader can tell an echoed copy of
          // our own send from a real reply (additive; null on a message that
          // is neither, e.g. an in-pod chat turn).
          direction: m.direction ?? null,
          externalMessageId: m.externalMessageId ?? null,
          // The room messages this reply answers (`post_message` `answers`).
          ...answersOf(m.metadata),
        })),
        // Older messages exist: read them with `cursor: nextCursor`.
        hasMore: messagesResult.hasMore,
        nextCursor: messagesResult.nextCursor ?? null,
        recentEntities: recentEntities.slice(0, 10).map((e) => ({
          id: e.id,
          type: e.type,
          title: e.title || null,
        })),
        linkedEntityIds,
        linkedDocumentIds,
        linkedEntities,
        linkedDocuments,
      };
    }),

  /**
   * Get user context
   * Requires: hub-protocol.read scope
   *
   * Calls regular API's list endpoints internally
   */
  getUserContext: scopedProcedure(["hub-protocol.read"])
    .input(
      z.object({
        userId: z.string(),
      })
    )
    .query(async ({ input, ctx }) => {
      // SECURITY — a hub-protocol.read key must not read ANOTHER user's context
      // by supplying an arbitrary `input.userId`. The requested identity must
      // equal the authenticated key owner (assertMayActAs — the ONE identity
      // floor shared by every hub-protocol delegation procedure).
      assertMayActAs(ctx, input.userId);
      // Look up user's primary workspace (by input.userId — the real user, not the API key owner)
      // D7: the ONE fallback — never pod-admin, never archived.
      const workspaceId =
        (await findUserDefaultWorkspaceId(db, input.userId)) ??
        ((ctx as Record<string, unknown>).workspaceId as string | null) ??
        null;
      // Use input.userId (the real user) not ctx.userId (the API key owner "system")
      const callerContext = await createHubProtocolCallerContext(
        input.userId,
        ctx.scopes || [],
        workspaceId
      );
      const chatCaller = channelsRouter.createCaller(callerContext);
      const entitiesCaller = entitiesRouter.createCaller(callerContext);

      // Get recent entities
      const entitiesResult = await entitiesCaller.list({
        limit: 20,
      });

      // Get recent channels
      const threadsResult = await chatCaller.listChannels({
        limit: 5,
      });

      return {
        userId: input.userId,
        preferences: {},
        recentActivity: [
          ...entitiesResult.entities.map((e) => ({
            type: "entity_created",
            timestamp: e.createdAt,
            data: { entityId: e.id, entityType: e.type },
          })),
          ...threadsResult.channels.map((t) => ({
            type: "channel_updated",
            timestamp: t.updatedAt,
            data: { channelId: t.id },
          })),
        ]
          .sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime())
          .slice(0, 10),
      };
    }),

  /**
   * Update thread context
   * Requires: hub-protocol.write scope
   *
   * Note: Regular API's updateThread doesn't have contextSummary parameter.
   * This is a specialized Hub Protocol operation, so we keep direct DB update
   * but it's a simple metadata update (not a state change).
   */
  updateThreadContext: scopedProcedure(["hub-protocol.write"])
    .input(
      z.object({
        threadId: z.string().uuid(),
        contextSummary: z.string(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      // SECURITY — the channel WRITE floor. This used to update any channel
      // by id: any hub write key could rewrite another user's summary, which
      // is injected into that channel's next AI turn. The floor is the one
      // every channel write door uses (`channelVisibilityWhere` — see
      // `callerMayWriteToChannel` in rest/threads.ts and `postChannelMessage`;
      // a READ predicate standing in for a write one, same caveat) and the
      // same one `getThreadContext` above reads through, so a caller that may
      // read a thread's context may also write its summary. NOT_FOUND, never
      // a distinguishable 403 — no existence oracle.
      const visible = ctx.userId
        ? await db
            .select({
              id: channels.id,
              workspaceId: channels.workspaceId,
              ownerId: channels.userId,
            })
            .from(channels)
            .where(
              and(
                eq(channels.id, input.threadId),
                channelVisibilityWhere(ctx.userId)
              )
            )
            .limit(1)
        : [];
      if (visible.length === 0) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Thread not found" });
      }
      // Seeing a thread is not changing it: its owner, or a writer in its space.
      if (!(await mayWriteStoredRow(ctx.userId!, visible[0]))) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "Changing a conversation's context needs to own it, or write access in its space. Nothing was changed.",
        });
      }
      // The read floor above is not a write check: the key's grant must allow
      // changing the channel, in the channel's own workspace (S7).
      await assertChannelWrite(visible[0], "channel", "update");

      // A simple metadata update (contextSummary is not event-sourced); kept
      // direct as a specialized Hub Protocol operation.
      await db
        .update(channels)
        .set({
          contextSummary: input.contextSummary,
          updatedAt: new Date(),
        })
        .where(eq(channels.id, input.threadId));

      return { success: true };
    }),
});
