/**
 * message-anchor — the ONE contract for a channel message that focuses on one
 * part of a run (founder decision D19, amended 2026-09-13).
 *
 * Comments on a run live in the SESSION'S CHANNEL — one findable place. A
 * message may carry `metadata.anchor = { proposalId?, opRef?, field?,
 * contentVersion }` so a block / proposal can show the comments anchored to it
 * as a filtered view of that same channel, never a second store.
 *
 * THE SCHEMAS LIVE IN `@synap-core/types/comment-anchor` (moved unchanged,
 * 26 Dec 2026) so every reader parses a stored anchor with the door's own
 * schema, through ONE parser (`readCommentAnchor`). They are re-exported here
 * for the server's existing imports; what stays here is server-only (the send
 * doors' metadata schema and the proposal authority check).
 *
 * OBJECT ANCHORS (document / entity, Documents v2) and SESSION SCREEN
 * anchors (`session`) are written by ONE door only, the comments service
 * (`services/comments`), which mints them into the object's or the session's
 * room after that room's read floor — see `CommentDoorAnchorSchema`.
 * `sendMessage` and the Hub REST doors keep the proposal shape and refuse the
 * others (`.strict()`), so there is no second write path.
 *
 * Two rules, enforced for every human-send door that accepts an anchor
 * (`channels.sendMessage` tRPC + the Hub REST message-append doors):
 *
 *   1. SHAPE — strict and bounded. Unknown keys are refused, strings are
 *      capped, `contentVersion` is a non-negative integer (the proposal's
 *      revision-history length the commenter saw).
 *   2. AUTHORITY — an anchor naming a proposal must never let a caller pin a
 *      comment to a proposal they cannot see (`assertProposalCommentableBy`:
 *      the SSOT visibility gate, or a reader of the proposal's own session —
 *      decision 2026-09-27), and on a SESSION channel the proposal must belong to that
 *      session — a comment in run A's channel cannot claim a block of run B.
 */

import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { db as defaultDb, eq } from "@synap/database";
import { focusSessions, proposals } from "@synap/database/schema";
import { MessageAnchorSchema } from "@synap-core/types/comment-anchor";
import type { MessageAnchor } from "@synap-core/types/comment-anchor";
import { assertProposalCommentableBy } from "./proposal-visibility.js";

export {
  MESSAGE_ANCHOR_TOKEN_MAX,
  MessageAnchorSchema,
  DOCUMENT_ANCHOR_QUOTE_MAX,
  DocumentAnchorSchema,
  COMMENT_LOCATOR_TOKEN_MAX,
  CommentLocatorSchema,
  EntityAnchorSchema,
  SessionSlotAnchorSchema,
  ScreenLocatorSchema,
  SessionAnchorSchema,
  ObjectCommentAnchorSchema,
  CommentDoorAnchorSchema,
  anchorObjectRef,
  readCommentAnchor,
  COMMENT_ANCHOR_KINDS,
} from "@synap-core/types/comment-anchor";
export type {
  MessageAnchor,
  DocumentAnchor,
  CommentLocator,
  EntityAnchor,
  SessionSlotAnchor,
  ScreenLocator,
  SessionAnchor,
  ObjectCommentAnchor,
  CommentDoorAnchor,
  ReadCommentAnchor,
} from "@synap-core/types/comment-anchor";

type Database = typeof defaultDb;

/**
 * The client-writable part of a message's `metadata`. ONLY `anchor` — every
 * other metadata key (`turnContext`, `attachments`, provenance) is server-owned
 * and set by the door itself, never accepted from the wire.
 */
export const ChannelMessageMetadataInputSchema = z
  .object({ anchor: MessageAnchorSchema })
  .strict();
export type ChannelMessageMetadataInput = z.infer<
  typeof ChannelMessageMetadataInputSchema
>;

/**
 * Throw unless `userId` may pin `anchor` to a message in `channelId`.
 * NOT_FOUND / FORBIDDEN come from the proposal-visibility gate; BAD_REQUEST
 * when the proposal belongs to a different run than the session channel.
 */
export async function assertMessageAnchorAllowed(params: {
  anchor: MessageAnchor;
  channelId: string;
  userId: string;
  /**
   * The door's session-roster semantics (`rosterReadFor(ctx)`; `false` on an
   * agent door). Required: a human seat on the proposal's session room may
   * comment on it even as a workspace viewer.
   */
  roster: boolean;
  db?: Database;
}): Promise<void> {
  const { anchor, channelId, userId, roster } = params;
  const database = params.db ?? defaultDb;
  if (!anchor.proposalId) return;

  await assertProposalCommentableBy(
    anchor.proposalId,
    { userId, roster },
    { db: database }
  );

  const channelSessions = await database.query.focusSessions.findMany({
    where: eq(focusSessions.channelId, channelId),
    columns: { id: true },
  });
  if (channelSessions.length === 0) return;

  const proposal = await database.query.proposals.findFirst({
    where: eq(proposals.id, anchor.proposalId),
    columns: { sessionId: true },
  });
  const sessionIds = new Set(channelSessions.map((s) => s.id));
  if (!proposal?.sessionId || !sessionIds.has(proposal.sessionId)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "The anchored proposal does not belong to this session",
    });
  }
}
