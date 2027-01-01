/**
 * The object's ONE linked channel, reached by a PERSON or an AGENT — the api
 * door over `ChannelRepository.ensureObjectChannel` (Documents v2, founder
 * model 2026-09-25: every document / entity has one conversation about it).
 *
 * The repository mints race-safely but cannot see the access layer, so every
 * caller that is not a system producer comes through HERE: the object is
 * loaded through its own read floor first (a document through
 * `loadReadableDocument`, an entity through the `entities` VisibilityRule),
 * and an unreadable or missing object answers NOT_FOUND — no id probing, and
 * no room is minted for an object the caller cannot see.
 *
 * The private "Ask AI about this" thread (founder decision V3) is a per-user
 * SUB_THREAD under the object room: private (sub-threads are owner-only in
 * `channelVisibilityWhere`), and AI replies land in it.
 */

import { TRPCError } from "@trpc/server";
import {
  db,
  and,
  desc,
  eq,
  gte,
  inArray,
  ChannelRepository,
  objectRoomLensIs,
  resolveProjectPlacement,
} from "@synap/database";
import {
  channels,
  ChannelStatus,
  ChannelType,
  entities,
  agents,
  projects,
  projectTracks,
  views,
  type Channel,
} from "@synap/database/schema";
import { AccessContext, scopedDb } from "../../access/index.js";
import {
  canEditDocument,
  loadReadableDocument,
} from "../../utils/document-edit-access.js";
import { assertWorkspaceWrite } from "../../utils/workspace-write-access.js";
import type { ObjectRoomType } from "../../utils/channel-visibility.js";
import { randomUUID } from "crypto";

export interface ObjectRef {
  type: ObjectRoomType;
  id: string;
}

type EntityRow = typeof entities.$inferSelect;

/**
 * Throw NOT_FOUND unless `userId` may read the object. Returns the object's
 * workspace (for a caller that needs to stamp one).
 */
export async function assertObjectReadable(
  userId: string,
  ref: ObjectRef
): Promise<{
  workspaceId: string | null;
  ownerId: string;
  title: string | null;
}> {
  if (ref.type === "track") {
    const reader = scopedDb(AccessContext.operator({ userId }));
    const goal = await reader.findFirst<typeof projectTracks.$inferSelect>(
      projectTracks,
      { where: eq(projectTracks.id, ref.id) }
    );
    const project = goal
      ? await reader.findFirst<typeof projects.$inferSelect>(projects, {
          where: eq(projects.id, goal.projectId),
        })
      : undefined;
    if (!goal || !project) {
      throw new TRPCError({ code: "NOT_FOUND", message: "Goal not found" });
    }
    return {
      workspaceId: project.workspaceId ?? null,
      ownerId: project.userId,
      title: goal.name,
    };
  }
  if (ref.type === "view") {
    const view = await scopedDb(AccessContext.operator({ userId })).findFirst<
      typeof views.$inferSelect
    >(views, { where: eq(views.id, ref.id) });
    if (!view) {
      throw new TRPCError({ code: "NOT_FOUND", message: "View not found" });
    }
    return {
      workspaceId: view.workspaceId ?? null,
      ownerId: view.userId,
      title: view.name,
    };
  }
  if (ref.type === "document") {
    const doc = await loadReadableDocument(userId, ref.id);
    if (doc.deletedAt) {
      throw new TRPCError({ code: "NOT_FOUND", message: "Document not found" });
    }
    return {
      workspaceId: doc.workspaceId ?? null,
      ownerId: doc.userId,
      title: doc.title ?? null,
    };
  }
  const entity = await scopedDb(
    AccessContext.operator({ userId })
  ).findFirst<EntityRow>(entities, { where: eq(entities.id, ref.id) });
  if (!entity || entity.deletedAt) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Entity not found" });
  }
  return {
    workspaceId: entity.workspaceId ?? null,
    ownerId: entity.userId,
    title: entity.title ?? null,
  };
}

/** May `userId` change the object (the editor floor)? */
export async function isObjectEditor(
  userId: string,
  object: ObjectRef
): Promise<boolean> {
  if (object.type === "document") {
    const doc = await loadReadableDocument(userId, object.id);
    return (await canEditDocument(userId, doc)).allowed;
  }
  const { workspaceId, ownerId } = await assertObjectReadable(userId, object);
  try {
    // A goal's floor is its project's, a view's its space's: the owner counts
    // only without a space (`tracks-service.assertProjectWrite`,
    // `assertViewAccess`).
    await assertWorkspaceWrite(db, userId, {
      workspaceId,
      ownerId: object.type !== "entity" && workspaceId ? undefined : ownerId,
    });
    return true;
  } catch (err) {
    if (err instanceof TRPCError && err.code === "FORBIDDEN") return false;
    throw err;
  }
}

/**
 * The object's SHARED room for a caller who may read the object (minted if
 * absent). Human and agent doors never pass a lens: comments always go here.
 */
export async function ensureObjectChannelFor(
  userId: string,
  ref: ObjectRef
): Promise<Channel> {
  await assertObjectReadable(userId, ref);
  const room = await new ChannelRepository(db).ensureObjectChannel(ref);
  if (!room) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Object not found" });
  }
  return room.channel;
}

/**
 * The object's SHARED room if one exists — NEVER mints (a read must not
 * write). Comments live only there; a workspace recap room (a lens) is not
 * it. The caller floors on the object first.
 */
export async function findObjectChannel(
  ref: ObjectRef
): Promise<Channel | null> {
  const row = await db.query.channels.findFirst({
    where: and(
      eq(channels.channelType, ChannelType.GROUP),
      eq(channels.status, ChannelStatus.ACTIVE),
      eq(channels.contextObjectType, ref.type),
      eq(channels.contextObjectId, ref.id),
      objectRoomLensIs(null)
    ),
  });
  return row ?? null;
}

/**
 * Archive the objects' rooms when the objects are HARD-deleted (lead default:
 * archive, never cascade — the conversation stays readable in history).
 * Idempotent. A soft-deleted entity keeps its room (a restore gets it back);
 * the comment doors refuse a deleted object meanwhile.
 */
export async function archiveObjectChannels(
  type: ObjectRef["type"],
  ids: readonly string[]
): Promise<void> {
  if (ids.length === 0) return;
  await db
    .update(channels)
    .set({ status: ChannelStatus.ARCHIVED, updatedAt: new Date() })
    .where(
      and(
        eq(channels.channelType, ChannelType.GROUP),
        eq(channels.status, ChannelStatus.ACTIVE),
        eq(channels.contextObjectType, type),
        inArray(channels.contextObjectId, [...ids])
      )
    );
}

/**
 * Open an object's rooms again when the object is RESTORED: the inverse of
 * {@link archiveObjectChannels}. Only the rooms its delete archived (at or
 * after `since`, when it was deleted): one a person had archived before stays.
 */
export async function reopenObjectChannels(
  type: ObjectRef["type"],
  id: string,
  since: Date
): Promise<void> {
  await db
    .update(channels)
    .set({ status: ChannelStatus.ACTIVE, updatedAt: new Date() })
    .where(
      and(
        eq(channels.channelType, ChannelType.GROUP),
        eq(channels.status, ChannelStatus.ARCHIVED),
        eq(channels.contextObjectType, type),
        eq(channels.contextObjectId, id),
        gte(channels.updatedAt, since)
      )
    );
}

async function orchestratorId(slug?: string): Promise<string | null> {
  const find = async (s: string) =>
    (
      await db
        .select({ id: agents.id })
        .from(agents)
        .where(and(eq(agents.slug, s), eq(agents.active, true)))
        .limit(1)
    )[0]?.id ?? null;
  return (slug ? await find(slug) : null) ?? (await find("orchestrator"));
}

/**
 * The caller's PRIVATE "Ask AI about this" thread for an object (decision V3):
 * a SUB_THREAD of the object room, owned by the caller, stamped with the object
 * so the thread context still hydrates it into the prompt.
 *
 * A legacy per-user THREAD about the same object (the pre-v2 key: user ×
 * workspace × object) is ADOPTED in place — re-parented under the room and
 * retyped — so nobody loses their history with the AI about this object.
 */
export async function ensurePrivateObjectThread(params: {
  userId: string;
  ref: ObjectRef;
  workspaceId?: string | null;
  projectId?: string | null;
  agentSlug?: string;
  /** Bounds the private thread's INSERT only (`resolveOrCreateChannel`). */
  beforeCreate?: (workspaceId: string | null) => Promise<void>;
}): Promise<Channel> {
  const { userId, ref } = params;
  const room = await ensureObjectChannelFor(userId, ref);

  const mine = await db.query.channels.findFirst({
    where: and(
      eq(channels.userId, userId),
      eq(channels.parentChannelId, room.id),
      eq(channels.channelType, ChannelType.SUB_THREAD),
      eq(channels.contextObjectType, ref.type),
      eq(channels.contextObjectId, ref.id),
      eq(channels.status, ChannelStatus.ACTIVE)
    ),
    orderBy: [desc(channels.updatedAt)],
  });
  if (mine) return mine;

  const legacy = await db.query.channels.findFirst({
    where: and(
      eq(channels.userId, userId),
      eq(channels.channelType, ChannelType.THREAD),
      eq(channels.contextObjectType, ref.type),
      eq(channels.contextObjectId, ref.id),
      eq(channels.status, ChannelStatus.ACTIVE)
    ),
    orderBy: [desc(channels.updatedAt)],
  });
  if (legacy) {
    const [adopted] = await db
      .update(channels)
      .set({
        channelType: ChannelType.SUB_THREAD,
        parentChannelId: room.id,
        updatedAt: new Date(),
      })
      .where(eq(channels.id, legacy.id))
      .returning();
    return adopted;
  }

  // PROJECT LENS — the thread about an entity belongs to that entity's project
  // (rung 4 with one bounded id); a document id is not an entity id.
  const placement = await resolveProjectPlacement(db, {
    userId,
    explicitProjectId: params.projectId ?? null,
    ...(ref.type === "entity" ? { relatedEntityIds: [ref.id] } : {}),
  });

  await params.beforeCreate?.(params.workspaceId ?? room.workspaceId ?? null);
  const [created] = await db
    .insert(channels)
    .values({
      id: randomUUID(),
      userId,
      workspaceId: params.workspaceId ?? room.workspaceId ?? null,
      projectId: placement.projectId,
      parentChannelId: room.id,
      branchPurpose: "Ask AI",
      assignedAgentId: await orchestratorId(params.agentSlug),
      channelType: ChannelType.SUB_THREAD,
      contextObjectType: ref.type,
      contextObjectId: ref.id,
      status: ChannelStatus.ACTIVE,
      metadata: { origin: "object-private-thread" },
    })
    .returning();
  return created;
}
