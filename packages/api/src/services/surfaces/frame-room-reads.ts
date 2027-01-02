/**
 * The room's doors read through a frame (frame contract 50, the room wave,
 * lane R1; `@synap-core/types/cell-bridge` `room-doors.ts`): what
 * `runFrameReadOp` answers for `chat.proposals`, `chat.slashables` and
 * `files.image`. Each reads the procedure (or the door) the app's own room
 * reads, as the viewer: nothing here widens their floor.
 *
 *   chat.proposals  the viewer reads the ONE channel (`canUserSeeChannel`,
 *                   the read gate of the room), then `proposals.list`
 *                   narrowed to the requests filed from it (`threadId`),
 *                   every visibility predicate of the list still applied,
 *                   each row with no person named by an email
 *                   (`frameProposalRow`);
 *   chat.slashables the four sources of the `/` menu read together, each on
 *                   its own floor; a source that fails is named, never
 *                   folded into "nothing to launch" (`chatSlashablesAnswer`);
 *   files.image     the file door's floor (`readableFileEntity`, what
 *                   `GET /api/files/:id/url` signs), then the bytes, only for
 *                   an image type a frame may draw and within its size.
 */

import {
  CHAT_PROPOSALS_FRAME_DEFAULT_LIMIT,
  CHAT_PROPOSALS_FRAME_MAX_LIMIT,
  CHAT_SLASHABLES_DEFAULT_LIMIT,
  CHAT_SLASHABLE_SOURCES,
  bareMediaType,
  FILE_IMAGE_FRAME_LARGE_MAX_BYTES,
  FILE_IMAGE_FRAME_MAX_BYTES,
  chatSlashablesAnswer,
  FILE_MEDIA_FRAME_MAX_BYTES,
  FILE_MEDIA_NOT_PLAYABLE,
  FILE_MEDIA_TOO_LARGE,
  isFrameImageMimeType,
  isFrameMediaMimeType,
  type ChatProposalsStatus,
  type ChatSlashableSource,
  type ChatSlashablesAnswer,
  type FileImageAnswer,
  type FileMediaRow,
} from "@synap-core/types/cell-bridge";
import { createLogger } from "@synap-core/core";
import { db } from "@synap/database";
import { TRPCError } from "@trpc/server";
import type { Context } from "../../types/context.js";
import { canUserSeeChannel } from "../../utils/channel-visibility.js";

const logger = createLogger({ module: "frame-room-reads" });

function requireUser(ctx: Context): string {
  const userId = ctx.userId;
  if (!userId) throw new TRPCError({ code: "UNAUTHORIZED" });
  return userId;
}

/**
 * The requests filed from one channel, as the room's proposals read them.
 * A channel the viewer may not read is NOT_FOUND, never an empty list.
 */
export async function readChatProposals(
  ctx: Context,
  p: { channelId: string; status: ChatProposalsStatus; limit?: number }
): Promise<unknown> {
  const userId = requireUser(ctx);
  if (!(await canUserSeeChannel(db, p.channelId, userId))) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Channel not found or access denied",
    });
  }
  const { proposalsRouter } = await import("../../routers/proposals.js");
  const answer = await proposalsRouter.createCaller(ctx).list({
    // No space filter: the channel narrows, and the list's visibility
    // predicates floor what the viewer sees of it.
    threadId: p.channelId,
    status: p.status,
    limit: Math.min(
      CHAT_PROPOSALS_FRAME_MAX_LIMIT,
      p.limit ?? CHAT_PROPOSALS_FRAME_DEFAULT_LIMIT
    ),
    offset: 0,
  });
  return { ...answer, items: answer.items.map(frameProposalRow) };
}

/**
 * The people named on a `proposals.list` row (who filed it, the agent, whom
 * it acts for, who decided it). The list calls a person with no display
 * name "Member" (`displayNameForUser`); a name that IS an email, typed as
 * one, never reaches a frame.
 */
const PERSON_NAME_KEYS = [
  "authorName",
  "agentActorName",
  "onBehalfOfName",
  "approverName",
] as const;

/** A name a frame may show: a display name, never an email (the card's rule, `proposalCardAnswer`). */
function frameName(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() && !v.includes("@") ? v : undefined;
}

/**
 * One room request as a frame receives it: the row the room's own chip
 * reads whole (`InlineMessageProposals` draws its presentation from the
 * request's data and review), with every person's name that is an email
 * taken off: absent, as the list says a role it cannot name.
 */
export function frameProposalRow<T extends object>(row: T): T {
  const out: Record<string, unknown> = { ...(row as Record<string, unknown>) };
  for (const key of PERSON_NAME_KEYS) {
    if (key in out) {
      const name = frameName(out[key]);
      if (name === undefined) delete out[key];
    }
  }
  const principal = out.principal as Record<string, unknown> | undefined;
  if (principal && "name" in principal && !frameName(principal.name)) {
    const { name: _email, ...rest } = principal;
    out.principal = rest;
  }
  const review = out.review as Record<string, unknown> | undefined;
  if (review && "actorName" in review && !frameName(review.actorName)) {
    const { actorName: _email, ...rest } = review;
    out.review = rest;
  }
  return out as T;
}

/**
 * The composer's `/` menu in one read, in the host's space (`workspaceId`;
 * none: the viewer's pod-wide floor, as `useSlashables` reads with no space).
 */
export async function readChatSlashables(
  ctx: Context,
  workspaceId: string | null,
  limit: number = CHAT_SLASHABLES_DEFAULT_LIMIT
): Promise<ChatSlashablesAnswer> {
  const ws = workspaceId ?? undefined;
  const reads: Record<ChatSlashableSource, () => Promise<unknown>> = {
    commands: async () => {
      const { intelligenceRouter } =
        await import("../../routers/intelligence.js");
      return intelligenceRouter.createCaller(ctx).listCommands({ limit });
    },
    playbooks: async () => {
      const { playbooksRouter } = await import("../../routers/playbooks.js");
      return playbooksRouter.createCaller(ctx).listAllPage({
        // Every status, as the app's own `/` menu lists them.
        ...(ws ? { workspaceId: ws } : {}),
        limit,
      });
    },
    skills: async () => {
      const { skillsRouter } = await import("../../routers/skills.js");
      return skillsRouter
        .createCaller(ctx)
        .list({ ...(ws ? { workspaceId: ws } : {}), limit });
    },
    tools: async () => {
      const { toolsRouter } = await import("../../routers/tools.js");
      return toolsRouter
        .createCaller(ctx)
        .list({ ...(ws ? { workspaceId: ws } : {}), limit });
    },
  };
  const settled = await Promise.allSettled(
    CHAT_SLASHABLE_SOURCES.map((s) => reads[s]())
  );
  const sources = {} as Record<ChatSlashableSource, unknown>;
  CHAT_SLASHABLE_SOURCES.forEach((s, i) => {
    const r = settled[i]!;
    if (r.status === "fulfilled") {
      sources[s] = r.value;
    } else {
      logger.warn({ err: r.reason, source: s }, "A / menu source failed");
      sources[s] = { failed: true };
    }
  });
  return chatSlashablesAnswer(sources, limit);
}

/** What the frame reads when the file is not an image it may draw. */
export const FILE_IMAGE_NOT_DRAWABLE =
  "This file is not an image a frame can show: open it instead.";
/** What the frame reads when the image is too large to hand over. */
export const FILE_IMAGE_TOO_LARGE =
  "This image is too large to show here: open it instead.";

/**
 * One stored image's bytes, on the file door's floor. Refused NOT_FOUND
 * (not there, deleted, no bytes), FORBIDDEN (the viewer, or their key, may
 * not read it), BAD_REQUEST (not a drawable image type, or too large).
 */
export async function readFrameImage(
  ctx: Context,
  id: string,
  /** The frame makes it smaller itself: a larger one is handed over. */
  large = false
): Promise<FileImageAnswer> {
  const userId = requireUser(ctx);
  const max = large
    ? FILE_IMAGE_FRAME_LARGE_MAX_BYTES
    : FILE_IMAGE_FRAME_MAX_BYTES;
  const { readableFileEntity } = await import("../../routers/file-upload.js");
  const readable = await readableFileEntity(userId, id);
  if (!readable.ok) {
    throw new TRPCError({
      code: readable.status === 403 ? "FORBIDDEN" : "NOT_FOUND",
      message: readable.error,
    });
  }
  const { entity } = readable;
  if (entity.deletedAt || !entity.storageKey) {
    throw new TRPCError({ code: "NOT_FOUND", message: "File not found" });
  }
  const mimeType = (entity.mimeType ?? "").toLowerCase().split(";")[0]!.trim();
  if (!isFrameImageMimeType(mimeType)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: FILE_IMAGE_NOT_DRAWABLE,
    });
  }
  if (typeof entity.size === "number" && entity.size > max) {
    throw new TRPCError({ code: "BAD_REQUEST", message: FILE_IMAGE_TOO_LARGE });
  }
  const { storage } = await import("@synap/storage");
  const bytes = await storage.downloadBuffer(entity.storageKey);
  // The stored size can be absent or wrong: the bytes read are what count.
  if (bytes.length > max) {
    throw new TRPCError({ code: "BAD_REQUEST", message: FILE_IMAGE_TOO_LARGE });
  }
  return {
    id: entity.id,
    mimeType,
    size: bytes.length,
    base64: Buffer.from(bytes).toString("base64"),
  };
}

/**
 * One stored video or sound the viewer may play (`files.media`): its type and
 * size, on the file door's floor, never its address nor its bytes (the host
 * fetches them with the person's own session). Refused as
 * {@link readFrameImage} refuses: NOT_FOUND, FORBIDDEN, or BAD_REQUEST (not a
 * type a frame plays, or too large).
 */
export async function readFrameMedia(
  ctx: Context,
  id: string
): Promise<FileMediaRow> {
  const userId = requireUser(ctx);
  const { readableFileEntity } = await import("../../routers/file-upload.js");
  const readable = await readableFileEntity(userId, id);
  if (!readable.ok) {
    throw new TRPCError({
      code: readable.status === 403 ? "FORBIDDEN" : "NOT_FOUND",
      message: readable.error,
    });
  }
  const { entity } = readable;
  if (entity.deletedAt || !entity.storageKey) {
    throw new TRPCError({ code: "NOT_FOUND", message: "File not found" });
  }
  if (!isFrameMediaMimeType(entity.mimeType)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: FILE_MEDIA_NOT_PLAYABLE,
    });
  }
  const size = typeof entity.size === "number" ? entity.size : null;
  if (size !== null && size > FILE_MEDIA_FRAME_MAX_BYTES) {
    throw new TRPCError({ code: "BAD_REQUEST", message: FILE_MEDIA_TOO_LARGE });
  }
  return { id: entity.id, mimeType: bareMediaType(entity.mimeType), size };
}
