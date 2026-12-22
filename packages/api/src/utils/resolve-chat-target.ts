/**
 * Where a chat turn goes: the workspace and the channel a streaming chat route
 * (`POST /api/chat/stream`, `POST /api/external/chat/stream`) sends a turn to.
 *
 * ONE resolver for both routes: neither keeps its own copy. An explicit
 * `channelId` is never resolved by id alone. The read floor
 * (`channelVisibilityWhere`) is what refuses a channel with no workspace (a
 * personal agent thread) that is not the caller's, since the
 * workspace-membership check runs only when the channel has a workspace.
 *
 * Rules:
 *  - `workspaceId` given: the caller must be a member. Absent: the caller's
 *    default workspace (`findUserDefaultWorkspaceId`, the ONE fallback).
 *  - `channelId` given: the channel must be ACTIVE and visible to the caller
 *    (the canonical grant-aware read floor), and when it lives in a workspace
 *    the caller must be a member of it. Any refusal is "Channel not found"
 *    (404), never 403: a refusal does not reveal that the channel exists.
 *  - `newChannelId` given (an app's NEW conversation, its id minted by the
 *    app): a channel with that id that does not exist yet is returned with
 *    `create: true` and made by `createChatThread` once the turn is cleared to
 *    run; one that exists must be the caller's own ACTIVE thread in that same
 *    workspace (a later turn, or a retry of the first), else "Channel not
 *    found" (404).
 *  - neither: the caller's personal thread with the default agent
 *    (`ensureAgentThread`, created on first use).
 */
import { and, eq, type db as Db } from "@synap/database";
import {
  channels,
  ChannelStatus,
  ChannelType,
  workspaceMembers,
} from "@synap/database/schema";
import { createLogger } from "@synap-core/core";
import { channelVisibilityWhere } from "./channel-visibility.js";
import { ensureAgentThread, getAgentIdBySlug } from "./personal-channel.js";
import { findUserDefaultWorkspaceId } from "./user-default-workspace.js";

const logger = createLogger({ module: "resolve-chat-target" });

export type ChatTargetFailure =
  | "workspace_denied"
  | "no_workspace"
  | "channel_not_found"
  | "no_default_agent"
  | "thread_failed";

export type ChatTarget =
  | {
      ok: true;
      workspaceId: string;
      channelId: string;
      /** The channel does not exist yet: `createChatThread` makes it. */
      create?: true;
    }
  | {
      ok: false;
      reason: ChatTargetFailure;
      status: 404 | 500;
      error: string;
    };

const FAILURES: Record<
  ChatTargetFailure,
  { status: 404 | 500; error: string }
> = {
  workspace_denied: {
    status: 404,
    error: "Workspace not found or access denied",
  },
  no_workspace: { status: 404, error: "No workspace found for this user" },
  channel_not_found: { status: 404, error: "Channel not found" },
  no_default_agent: { status: 500, error: "Failed to resolve chat channel" },
  thread_failed: { status: 500, error: "Failed to resolve chat channel" },
};

function refuse(reason: ChatTargetFailure): ChatTarget {
  return { ok: false, reason, ...FAILURES[reason] };
}

async function isWorkspaceMember(
  database: typeof Db,
  workspaceId: string,
  userId: string
): Promise<boolean> {
  const membership = await database.query.workspaceMembers.findFirst({
    where: and(
      eq(workspaceMembers.workspaceId, workspaceId),
      eq(workspaceMembers.userId, userId)
    ),
    columns: { workspaceId: true },
  });
  return Boolean(membership);
}

export async function resolveChatTarget(
  database: typeof Db,
  userId: string,
  input: { workspaceId?: string; channelId?: string; newChannelId?: string }
): Promise<ChatTarget> {
  let workspaceId: string;
  if (input.workspaceId) {
    if (!(await isWorkspaceMember(database, input.workspaceId, userId))) {
      return refuse("workspace_denied");
    }
    workspaceId = input.workspaceId;
  } else {
    // D7: never the pod-admin console, never archived (the ONE fallback).
    const fallback = await findUserDefaultWorkspaceId(database, userId);
    if (!fallback) return refuse("no_workspace");
    workspaceId = fallback;
  }

  if (input.channelId) {
    const channel = await database.query.channels.findFirst({
      where: and(
        eq(channels.id, input.channelId),
        eq(channels.status, ChannelStatus.ACTIVE),
        channelVisibilityWhere(userId)
      ),
      columns: { id: true, workspaceId: true },
    });
    if (!channel) return refuse("channel_not_found");
    if (
      channel.workspaceId &&
      !(await isWorkspaceMember(database, channel.workspaceId, userId))
    ) {
      return refuse("channel_not_found");
    }
    return { ok: true, workspaceId, channelId: channel.id };
  }

  if (input.newChannelId) {
    const existing = await database.query.channels.findFirst({
      where: eq(channels.id, input.newChannelId),
      columns: {
        userId: true,
        workspaceId: true,
        channelType: true,
        status: true,
      },
    });
    if (!existing)
      return {
        ok: true,
        workspaceId,
        channelId: input.newChannelId,
        create: true,
      };
    return isOwnChatThread(existing, userId, workspaceId)
      ? { ok: true, workspaceId, channelId: input.newChannelId }
      : refuse("channel_not_found");
  }

  try {
    const orchestratorId = await getAgentIdBySlug("orchestrator");
    if (!orchestratorId) return refuse("no_default_agent");
    const personalChannel = await ensureAgentThread(userId, orchestratorId);
    return { ok: true, workspaceId, channelId: personalChannel.id };
  } catch (err) {
    logger.error(
      { err: err instanceof Error ? err.message : String(err) },
      "Failed to resolve the default agent thread"
    );
    return refuse("thread_failed");
  }
}

type ThreadRow = {
  userId: string;
  workspaceId: string | null;
  channelType: string;
  status: string;
};

/** The caller's own active AI thread in this workspace: the only channel a `newChannelId` may name again. */
function isOwnChatThread(
  row: ThreadRow,
  userId: string,
  workspaceId: string | null
): boolean {
  return (
    row.userId === userId &&
    row.workspaceId === workspaceId &&
    row.channelType === ChannelType.THREAD &&
    row.status === ChannelStatus.ACTIVE
  );
}

/** A thread's title: the first line of its first message, cut to 80 characters. */
export function chatThreadTitle(query: string): string {
  const line = query.trim().split("\n")[0]?.trim() ?? "";
  return line.length > 80 ? `${line.slice(0, 79)}…` : line || "New chat";
}

/**
 * Make the AI thread a `newChannelId` named (`resolveChatTarget` answered
 * `create: true`): the same row a person's "New chat" makes (`channels.createChannel`,
 * a THREAD in the workspace, owned by the caller), with the app's id. Two first
 * turns racing on one id make one row; false when the id was taken meanwhile by
 * a channel that is not the caller's own thread there (refused as not found).
 *
 * Also the person's NEW conversation (`channels.sendMessage` with
 * `newConversation`, a frame's question from ⌘K): then `workspaceId` may be
 * null (a pod-wide room, decision D3), the room names the agent that answers
 * it (`assignedAgentId`: a THREAD with none stays silent) and its project.
 */
export async function createChatThread(
  database: typeof Db,
  input: {
    id: string;
    userId: string;
    workspaceId: string | null;
    title: string;
    projectId?: string | null;
    assignedAgentId?: string | null;
    origin?: string;
  }
): Promise<boolean> {
  const [made] = await database
    .insert(channels)
    .values({
      id: input.id,
      userId: input.userId,
      workspaceId: input.workspaceId,
      ...(input.projectId ? { projectId: input.projectId } : {}),
      ...(input.assignedAgentId
        ? { assignedAgentId: input.assignedAgentId }
        : {}),
      channelType: ChannelType.THREAD,
      status: ChannelStatus.ACTIVE,
      title: input.title,
      metadata: { origin: input.origin ?? "app-chat" },
    })
    .onConflictDoNothing({ target: channels.id })
    .returning({ id: channels.id });
  if (made) return true;
  const row = await database.query.channels.findFirst({
    where: eq(channels.id, input.id),
    columns: {
      userId: true,
      workspaceId: true,
      channelType: true,
      status: true,
    },
  });
  return Boolean(row && isOwnChatThread(row, input.userId, input.workspaceId));
}
