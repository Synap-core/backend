/**
 * View Repository
 *
 * Handles all view CRUD operations with automatic event emission
 * Views include whiteboards, timelines, kanban boards, etc.
 */

import { eq, and } from "drizzle-orm";
import { getViewCategory } from "@synap-core/types/views";
import type { ViewTypeKey } from "@synap-core/types/renderables";
import { views } from "../schema/views.js";
import { BaseRepository, type EchoReceipt } from "./base-repository.js";
import type { EventRepository } from "./event-repository.js";
import type { View, NewView } from "../schema/views.js";

/**
 * View type: every key of the catalog (`VIEW_TYPE_KEYS`), plus any string a
 * caller already holds. Re-exported from database package for jobs/executors.
 */
export type ViewType = ViewTypeKey | (string & {});

export interface CreateViewInput {
  id?: string;
  type: string;
  name: string;
  description?: string;
  documentId?: string | null;
  yjsRoomId?: string;
  workspaceId?: string | null;
  projectId?: string | null;
  /** Shared with `projectId`'s members (0276); needs `projectId`. */
  exposedAt?: Date | null;
  exposedBy?: string | null;
  userId: string;
  // NEW: Scope profiles (required for structured views)
  scopeProfileIds?: string[];
  scopeMode?: "explicit" | "observed";
  // NEW: Consolidated query
  query?: Record<string, unknown>; // EntityQuery
  // NEW: Render config (overrides only)
  config?: Record<string, unknown>;
  // NEW: Embedded view IDs (for composite views)
  embeddedViewIds?: string[];
  // Optional metadata (e.g. homeScope: 'user' for user-scoped Home)
  metadata?: Record<string, unknown>;
}

export interface UpdateViewInput {
  type?: string;
  name?: string;
  description?: string;
  scopeProfileIds?: string[];
  scopeMode?: "explicit" | "observed";
  query?: Record<string, unknown>;
  config?: Record<string, unknown>;
  embeddedViewIds?: string[];
  schemaSnapshot?: Record<string, unknown>;
  snapshotUpdatedAt?: Date;
  metadata?: Record<string, unknown>;
}

export class ViewNotFoundError extends Error {
  override name = "ViewNotFoundError";
}
/** A board of records whose types are not here: it would show nothing. */
export class ViewShowsNothingError extends Error {
  override name = "ViewShowsNothingError";
}

export class ViewRepository extends BaseRepository<
  View,
  CreateViewInput,
  UpdateViewInput
> {
  constructor(db: any, eventRepo: EventRepository) {
    super(db, eventRepo, { subjectType: "view" });
  }

  /**
   * Create a new view
   * Emits: views.create.completed
   */
  async create(
    data: CreateViewInput,
    userId: string,
    echo?: EchoReceipt
  ): Promise<View> {
    // Category comes from the catalog: ONE derivation (getViewCategory)
    const category = getViewCategory(data.type);

    // Validate scopeProfileIds for structured views
    if (
      category === "structured" &&
      (!data.scopeProfileIds || data.scopeProfileIds.length === 0)
    ) {
      throw new ViewShowsNothingError(
        "scopeProfileIds is required for structured views"
      );
    }

    const [view] = await this.db
      .insert(views)
      .values({
        id: data.id,
        type: data.type,
        category,
        name: data.name,
        description: data.description,
        documentId: data.documentId,
        yjsRoomId: data.yjsRoomId,
        workspaceId: data.workspaceId,
        projectId: data.projectId,
        exposedAt: data.exposedAt,
        exposedBy: data.exposedBy,
        userId,
        // NEW: Scope profiles
        scopeProfileIds: data.scopeProfileIds,
        scopeMode: data.scopeMode || "explicit",
        // NEW: Consolidated query
        query: data.query || {},
        // NEW: Render config (overrides)
        config: data.config || {},
        // NEW: Embedded view IDs (for composite views)
        embeddedViewIds: data.embeddedViewIds || [],
        // Metadata (entity orders, homeScope, etc.)
        metadata: (data.metadata ?? {}) as Record<string, unknown>,
      } as NewView)
      .returning();

    // Emit completed event
    await this.emitCompleted("create", view, userId, echo);

    return view;
  }

  /**
   * Update an existing view
   * Emits: views.update.completed
   */
  async update(
    id: string,
    data: UpdateViewInput,
    /** Whose row it is. */
    userId: string,
    echo?: EchoReceipt,
    /** Who changes it, when the router already allowed somebody else to. */
    actorUserId: string = userId
  ): Promise<View> {
    const updateData: Partial<NewView> = {
      updatedAt: new Date(),
    };

    if (data.name !== undefined) updateData.name = data.name;
    // A new type recomputes the stored category: it is derived from the
    // type, never kept on its own.
    const nextCategory =
      data.type !== undefined ? getViewCategory(data.type) : undefined;
    if (data.type !== undefined) {
      updateData.type = data.type;
      updateData.category = nextCategory;
    }
    if (data.description !== undefined)
      updateData.description = data.description;
    if (data.scopeProfileIds !== undefined) {
      // Validate scopeProfileIds for structured views
      const view = await this.db.query.views.findFirst({
        where: eq(views.id, id),
      });
      if (
        view &&
        (nextCategory ?? getViewCategory(view.type)) === "structured" &&
        (!data.scopeProfileIds || data.scopeProfileIds.length === 0)
      ) {
        throw new Error("scopeProfileIds cannot be empty for structured views");
      }
      updateData.scopeProfileIds = data.scopeProfileIds;
    }
    if (data.scopeMode !== undefined) updateData.scopeMode = data.scopeMode;
    if (data.query !== undefined) updateData.query = data.query;
    if (data.config !== undefined) updateData.config = data.config;
    if (data.embeddedViewIds !== undefined)
      updateData.embeddedViewIds = data.embeddedViewIds;
    if (data.schemaSnapshot !== undefined)
      updateData.schemaSnapshot = data.schemaSnapshot;
    if (data.snapshotUpdatedAt !== undefined)
      updateData.snapshotUpdatedAt = data.snapshotUpdatedAt;
    if (data.metadata !== undefined)
      updateData.metadata = data.metadata as Record<string, unknown>;

    const [view] = await this.db
      .update(views)
      .set(updateData)
      .where(and(eq(views.id, id), eq(views.userId, userId)))
      .returning();

    if (!view) {
      throw new ViewNotFoundError("View not found");
    }

    // Emit completed event
    await this.emitCompleted("update", view, actorUserId, echo);

    return view;
  }

  /**
   * Deletes the view `id` owned by `ownerUserId` (emits
   * `views.delete.completed`). `actorUserId` (default: the owner) is who the
   * event names: a caller the router already allowed to delete someone else's
   * row (a project admin, for its board) passes itself.
   */
  async delete(
    id: string,
    ownerUserId: string,
    actorUserId: string = ownerUserId,
    echo?: EchoReceipt
  ): Promise<void> {
    const result = await this.db
      .delete(views)
      .where(and(eq(views.id, id), eq(views.userId, ownerUserId)))
      .returning({ id: views.id, workspaceId: views.workspaceId });

    if (result.length === 0) {
      throw new ViewNotFoundError("View not found");
    }

    // Emit completed event. Must carry workspaceId — the realtime bridge
    // drops workspace-scoped event types with no workspaceId in the payload.
    await this.emitCompleted(
      "delete",
      { id, workspaceId: result[0]!.workspaceId },
      actorUserId,
      echo
    );
  }
}
