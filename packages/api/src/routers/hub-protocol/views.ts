/**
 * Hub Protocol - Views Router
 *
 * Governance:
 *   - listViews:   auto-approved (read), the VISIBLE floor (viewReadableWhere)
 *   - createView:  auto-approved (view.create in DEFAULT_AUTO_APPROVE)
 *   - updateView:  generates proposal (requires user review)
 *   - deleteView:  NOT exposed — agents cannot delete views
 */

import { AccessContext, scopedDb } from "../../access/index.js";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { router } from "../../trpc.js";
import { scopedProcedure } from "../../middleware/api-key-auth.js";
import { viewsRouter as regularViewsRouter } from "../views.js";
import { actingAgentUserId, createHubProtocolCallerContext } from "./utils.js";
import {
  checkPermissionOrPropose,
  proposedMessageFor,
} from "../../utils/permission-check.js";
import { getDb, and, desc, drizzleSql, eq } from "@synap/database";
import { views } from "@synap/database/schema";
import {
  bentoBlockArrangeErrors,
  listRenderables,
  placeableInstalledKeys,
  renderableArrangeError,
} from "../../services/cells/renderables.js";
import {
  countHiddenViews,
  viewsShownWhere,
} from "../../services/extensions/hidden.js";
import { recordSessionArtifact } from "../../services/focus-sessions/record-session-artifact.js";
import { viewAnchorMetadataProblem } from "../../services/surfaces/attach.js";
import {
  ViewContentSchema,
  assertPipelineHasLifecycle,
  assertValidRendererRef,
  describeViewConfigErrors,
  getViewCategory,
} from "../views.js";
import { validateViewConfig } from "@synap-core/types";
import { boardReferences } from "@synap-core/types/whiteboard";
import { assertWritableBoard } from "../../services/whiteboards/writable-board.js";

// Re-export for external use
export { ViewContentSchema, getViewCategory };

/** A single widget placement in the bento grid */
const BentoWidgetInputSchema = z.object({
  /** Cell key — any registered widget type (stat-card, entity-list, etc.) */
  key: z.string().min(1),
  /** Widget configuration (profileSlug, aggregation, chartType, etc.) */
  config: z.record(z.string(), z.unknown()).optional(),
  /** Legacy props — merged into config for backward compat */
  props: z.record(z.string(), z.unknown()).optional(),
  /** Grid column (0-11, 12-column grid) */
  x: z.number().int().min(0).max(11),
  /** Grid row (0-based) */
  y: z.number().int().min(0),
  /** Width in grid columns (1-12) */
  w: z.number().int().min(1).max(12),
  /** Height in grid rows (row height = 60px) */
  h: z.number().int().min(1),
});

/**
 * A view config an update may write: valid for the view's type (the same
 * schema and renderer-ref check `views.update` runs) and, for a bento, every
 * widget block it adds or changes placeable from this workspace's catalog
 * (the arrange gate; a block kept unchanged from `stored` is not re-judged),
 * and for a pipeline a kind that declares a lifecycle (the create rule).
 * Throws BAD_REQUEST naming every failing field or block, PRECONDITION_FAILED
 * with the next step for a pipeline of a kind with no lifecycle.
 */
async function assertViewConfigPlaceable(
  viewType: string,
  config: Record<string, unknown>,
  workspaceId: string,
  stored: Record<string, unknown> | null
): Promise<void> {
  const validation = validateViewConfig(viewType, config);
  if (!validation.valid) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: describeViewConfigErrors(validation.errors),
      cause: validation.errors,
    });
  }
  assertValidRendererRef(config);
  if (viewType === "pipeline") {
    await assertPipelineHasLifecycle(config, workspaceId);
  }
  if (viewType === "bento") {
    const errors = await bentoBlockArrangeErrors(config, workspaceId, stored);
    if (errors.length > 0) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: `Bento update rejected unknown or under-specified cells (keys come from synap_list_cells):\n- ${errors.join("\n- ")}`,
      });
    }
  }
}

export const hubViewsRouter = router({
  /**
   * List the views the caller can SEE: the same floor as the
   * operator `views.list` (`viewReadableWhere`: a workspace view by
   * membership, a pod-personal view by its owner, a view exposed to one of
   * the caller's projects), not only the views they created — an owner-only
   * list hid a co-worker's board, so "list before you create" could not hold.
   * `workspaceId` and `projectId` narrow.
   * Requires: hub-protocol.read scope
   */
  listViews: scopedProcedure(["hub-protocol.read"])
    .input(
      z.object({
        userId: z.string(),
        workspaceId: z.string().uuid().nullable().optional(),
        projectId: z.string().uuid().optional(),
        profileId: z.string().uuid().optional(),
        type: z.string().optional(),
        /**
         * Answer `{ views, hiddenByExtensions }`: how many more match but are
         * left out because the extension that brought them is off.
         */
        withHidden: z.boolean().optional(),
      })
    )
    .query(async ({ input, ctx }) => {
      // The access layer applies the visible floor (the `views` rule,
      // `viewReadableWhere`) and the calling key's grant (`view` subject,
      // narrow-only); the filters below only narrow inside it.
      const scoped = scopedDb(
        AccessContext.from(ctx as Parameters<typeof AccessContext.from>[0])
      );
      const asked = and(
        input.workspaceId
          ? eq(views.workspaceId, input.workspaceId)
          : undefined,
        input.projectId ? eq(views.projectId, input.projectId) : undefined,
        input.type ? eq(views.type, input.type) : undefined,
        input.profileId
          ? drizzleSql`${views.scopeProfileIds} @> ARRAY[${input.profileId}]::uuid[]`
          : undefined
      );
      const rows = await scoped.findMany<Record<string, unknown>>(views, {
        where: and(asked, await viewsShownWhere()),
        orderBy: [desc(views.updatedAt)],
      });
      if (!input.withHidden) return rows;
      return {
        views: rows,
        hiddenByExtensions: await countHiddenViews(
          and(scoped.predicate(views), asked)
        ),
      };
    }),

  /**
   * Create a view
   * Requires: hub-protocol.write scope
   * Governance: view.create is auto-approved by DEFAULT_AUTO_APPROVE whitelist
   */
  createView: scopedProcedure(["hub-protocol.write"])
    .input(
      z.object({
        userId: z.string(),
        workspaceId: z.string().uuid().nullable().optional(),
        name: z.string().min(1).max(100),
        type: z.string().min(1),
        /** Required for structured views (list, kanban, table, etc.) */
        profileId: z.string().uuid().optional(),
        config: z.record(z.string(), z.any()).optional(),
        metadata: z.record(z.string(), z.any()).optional(),
        /**
         * Canvas seed content for a whiteboard/mindmap, validated downstream by
         * `ViewContentSchema`. Forwarded to `views.create`, which writes it to
         * the new document's MinIO object — the ONE server-side path that can
         * put shapes on a board. Without this forward an agent key could create
         * an empty board and nothing else, because every non-tRPC door dropped
         * the field silently.
         */
        initialContent: z.any().optional(),
        agentUserId: z.string().uuid().optional(),
        reasoning: z.string().optional(),
        /**
         * The declared session-output slot this view fulfils, exactly as
         * declared on `focus_sessions.expectedOutputs[].label`. Forwarded to
         * `recordSessionArtifact` below, never guessed when absent.
         */
        expectedLabel: z.string().optional(),
        /** Pin the view to a project (W2a) — see `views.create`. */
        projectId: z.string().uuid().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      // An agent door never stamps the metadata that anchors a view (a home,
      // a scoped board, a session's board, an entity's bento).
      const anchorProblem = viewAnchorMetadataProblem(input.metadata);
      if (anchorProblem) {
        throw new TRPCError({ code: "BAD_REQUEST", message: anchorProblem });
      }
      const agentUserId = await actingAgentUserId(ctx, input.agentUserId);
      const userId = ctx.userId!;
      // The session handle rides on the caller context so `views.create`'s
      // governance gate resolves the caller's slot claim against the session
      // row — without it an approval stamped the first open view slot.
      const callerContext = await createHubProtocolCallerContext(
        userId,
        ctx.scopes || [],
        input.workspaceId ?? null,
        ctx.sourceMessageId ?? undefined,
        ctx.sessionId ?? undefined,
        agentUserId
      );
      const caller = regularViewsRouter.createCaller(callerContext);

      const result = await caller.create({
        workspaceId: input.workspaceId ?? undefined,
        name: input.name,
        type: input.type,
        scopeProfileIds: input.profileId ? [input.profileId] : undefined,
        config: input.config,
        metadata: input.metadata,
        initialContent: input.initialContent,
        source: "intelligence",
        agentUserId,
        reasoning: input.reasoning,
        expectedLabel: input.expectedLabel,
        ...(input.projectId ? { projectId: input.projectId } : {}),
      });

      // OUTPUT LEDGER. `views.create` records a view it CREATES; this also
      // covers the view it hands back as already existing (its idempotent
      // name+type return records nothing). The recorder is idempotent on
      // session+kind+refId+expectedLabel, so the created case writes one row.
      // Never recorded on the proposal-gated path (`result.view` is `null`
      // there) — nothing has been created yet for the session to have produced.
      if (
        ctx.sessionId &&
        result &&
        typeof result === "object" &&
        "view" in result &&
        result.view &&
        typeof result.view === "object" &&
        "id" in result.view
      ) {
        const createdView = result.view as { id: string; name?: string };
        await recordSessionArtifact({
          sessionId: ctx.sessionId,
          workspaceId: input.workspaceId ?? null,
          userId,
          kind: "view",
          refId: createdView.id,
          title: createdView.name ?? input.name,
          agentUserId,
          expectedLabel: input.expectedLabel,
        });
      }

      return result;
    }),

  /**
   * Update a view (name and/or config)
   * Requires: hub-protocol.write scope
   * Governance: view.update is NOT auto-approved — generates a proposal
   */
  updateView: scopedProcedure(["hub-protocol.write"])
    .input(
      z.object({
        userId: z.string(),
        viewId: z.string().uuid(),
        workspaceId: z.string().uuid().optional(),
        name: z.string().min(1).max(100).optional(),
        config: z.record(z.string(), z.any()).optional(),
        metadata: z.record(z.string(), z.any()).optional(),
        agentUserId: z.string().uuid().optional(),
        reasoning: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const anchorProblem = viewAnchorMetadataProblem(input.metadata);
      if (anchorProblem) {
        throw new TRPCError({ code: "BAD_REQUEST", message: anchorProblem });
      }
      const agentUserId = await actingAgentUserId(ctx, input.agentUserId);
      const userId = ctx.userId!;
      let workspaceId = input.workspaceId ?? ctx.workspaceId ?? undefined;
      const db = await getDb();
      const view = await db.query.views.findFirst({
        where: and(eq(views.id, input.viewId), eq(views.userId, userId)),
        columns: { workspaceId: true, type: true, config: true },
      });
      if (!view) {
        throw new TRPCError({ code: "NOT_FOUND", message: "View not found" });
      }
      if (workspaceId && workspaceId !== view.workspaceId) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "View does not belong to the requested workspace",
        });
      }
      workspaceId = view.workspaceId ?? undefined;
      if (!workspaceId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "workspaceId is required for view updates",
        });
      }

      // VALIDATE BEFORE THE GATE (the views.create rule): an agent's update
      // is a proposal, and an approved `view/update` is applied by the
      // materializer, which validates nothing. A config checked only at apply
      // time is the "unapprovable proposal" class; checked here, the author
      // gets every error in its own reply and no proposal is filed.
      if (input.config) {
        await assertViewConfigPlaceable(
          view.type,
          input.config,
          workspaceId,
          view.config as Record<string, unknown> | null
        );
      }

      // Governance check — view.update is NOT in auto-approve whitelist
      const perm = await checkPermissionOrPropose({
        userId,
        agentUserId,
        workspaceId,
        subjectType: "view",
        action: "update",
        source: "intelligence",
        reasoning: input.reasoning,
        sourceMessageId: ctx.sourceMessageId ?? undefined,
        sessionId: ctx.sessionId ?? undefined,
        data: {
          id: input.viewId,
          name: input.name,
          config: input.config,
          metadata: input.metadata,
        },
      });

      if ("denied" in perm && perm.denied) {
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      }
      if ("proposalId" in perm) {
        return {
          status: "proposed" as const,
          message: proposedMessageFor(
            perm.proposalType,
            "View update proposed for review"
          ),
          proposalId: perm.proposalId,
          summary: perm.summary,
          reasoning: perm.reasoning,
          reviewPath: perm.reviewPath,
          reviewUrl: perm.reviewUrl,
          view: null,
        };
      }

      // The session handle rides along as on create, so the view's fact
      // names the session the write belongs to (`viewFactReceipt`).
      const callerContext = await createHubProtocolCallerContext(
        userId,
        ctx.scopes || [],
        workspaceId,
        ctx.sourceMessageId ?? undefined,
        ctx.sessionId ?? undefined,
        agentUserId
      );
      const caller = regularViewsRouter.createCaller(callerContext);

      const result = await caller.update({
        id: input.viewId,
        name: input.name,
        config: input.config,
        // Note: views.update does not accept metadata — use views.save for content/metadata
      });

      return result;
    }),

  /**
   * Arrange cells in a bento dashboard
   * Requires: hub-protocol.write scope
   * Governance: bento.arrange is AUTO-APPROVED — agents can freely arrange layouts.
   *
   * The 12-column grid uses a 60px row height. Cells are referenced by their
   * registered cell key (entity-detail, channel-feed, view, document, agent-activity).
   */
  arrangeBento: scopedProcedure(["hub-protocol.write"])
    .input(
      z.object({
        userId: z.string(),
        workspaceId: z.string().uuid(),
        /** Target bento view to update */
        viewId: z.string().uuid(),
        /** New widget layout — replaces existing bento blocks */
        widgets: z.array(BentoWidgetInputSchema).min(1),
        agentUserId: z.string().uuid().optional(),
        reasoning: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const agentUserId = await actingAgentUserId(ctx, input.agentUserId);
      const userId = ctx.userId!;
      const db = await getDb();
      const view = await db.query.views.findFirst({
        where: and(
          eq(views.id, input.viewId),
          eq(views.workspaceId, input.workspaceId),
          eq(views.userId, userId)
        ),
        columns: { id: true },
      });
      if (!view) {
        throw new TRPCError({ code: "NOT_FOUND", message: "View not found" });
      }
      // Permission check — bento.arrange is in DEFAULT_AUTO_APPROVE
      const perm = await checkPermissionOrPropose({
        userId,
        agentUserId,
        workspaceId: input.workspaceId,
        subjectType: "bento",
        action: "arrange",
        source: "intelligence",
        reasoning: input.reasoning,
        sourceMessageId: ctx.sourceMessageId ?? undefined,
        sessionId: ctx.sessionId ?? undefined,
        data: { viewId: input.viewId, widgetCount: input.widgets.length },
      });

      if ("denied" in perm && perm.denied) {
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      }
      if ("proposalId" in perm) {
        // This shouldn't happen since bento.arrange is auto-approved,
        // but handle gracefully if governance settings override the whitelist.
        return {
          status: "proposed" as const,
          message: proposedMessageFor(
            perm.proposalType,
            "Bento arrangement proposed for review"
          ),
          proposalId: perm.proposalId,
          summary: perm.summary,
          reasoning: perm.reasoning,
          reviewPath: perm.reviewPath,
          reviewUrl: perm.reviewUrl,
        };
      }

      // Validate against the ONE catalog door: every agent-placeable built-in
      // (curated requiredConfig) plus the cell:/generated: cells that exist in
      // this workspace. See services/cells/renderables.ts.
      const installed = placeableInstalledKeys(
        await listRenderables(input.workspaceId)
      );
      const invalid = input.widgets
        .map((w) =>
          renderableArrangeError(
            w.key,
            { ...(w.props ?? {}), ...(w.config ?? {}) },
            installed
          )
        )
        .filter((msg): msg is string => !!msg);
      if (invalid.length > 0) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `Bento arrange rejected unknown or under-specified cells:\n- ${invalid.join("\n- ")}`,
        });
      }

      // Merge config + props (config takes priority, props is legacy fallback)
      const blocks = input.widgets.map((w, i) => ({
        id: `cell-${i}-${Date.now()}`,
        kind: "widget" as const,
        widgetType: w.key,
        config: { ...(w.props ?? {}), ...(w.config ?? {}) },
        pos: { x: w.x, y: w.y, w: w.w, h: w.h },
      }));

      // Update the view config
      await db
        .update(views)
        .set({
          config: { blocks },
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(views.id, input.viewId),
            eq(views.workspaceId, input.workspaceId),
            eq(views.userId, userId)
          )
        );

      return {
        status: "ok" as const,
        viewId: input.viewId,
        widgetCount: blocks.length,
        message: `Arranged ${blocks.length} cell${blocks.length !== 1 ? "s" : ""} in dashboard`,
      };
    }),

  /**
   * Update whiteboard content (shapes/elements/storage)
   * Requires: hub-protocol.write scope
   * Governance: view.updateContent is NOT auto-approved — generates a proposal
   */
  updateContent: scopedProcedure(["hub-protocol.write"])
    .input(
      z.object({
        userId: z.string(),
        viewId: z.string().uuid(),
        store: z.record(z.string(), z.unknown()).optional(),
        elements: z.array(z.unknown()).optional(),
        embeddedEntities: z.array(z.string().uuid()).optional(),
        version: z.number().int().positive(),
        /**
         * The board's `contentVersion` as the caller read it: a board changed
         * since is refused (CONFLICT) at filing AND at approval, never
         * overwritten (`assertBoardUnchanged`).
         */
        baseContentVersion: z.string().min(1).max(64).optional(),
        agentUserId: z.string().uuid().optional(),
        reasoning: z.string().optional(),
        workspaceId: z.string().uuid().optional(),
        /**
         * The declared session-output slot this update fulfils, exactly as
         * declared on `focus_sessions.expectedOutputs[].label`. Forwarded to
         * `recordSessionArtifact` below, never guessed when absent.
         */
        expectedLabel: z.string().optional(),
        /** Pin the update to a project (W2a) — see `views.updateContent`. */
        projectId: z.string().uuid().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const agentUserId = await actingAgentUserId(ctx, input.agentUserId);
      const userId = ctx.userId!;
      let workspaceId = input.workspaceId ?? ctx.workspaceId ?? undefined;
      const db = await getDb();
      const view = await db.query.views.findFirst({
        where: and(eq(views.id, input.viewId), eq(views.userId, userId)),
        columns: {
          workspaceId: true,
          type: true,
          documentId: true,
          yjsRoomId: true,
          name: true,
        },
      });
      if (!view) {
        throw new TRPCError({ code: "NOT_FOUND", message: "View not found" });
      }
      if (workspaceId && workspaceId !== view.workspaceId) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "View does not belong to the requested workspace",
        });
      }
      workspaceId = view.workspaceId ?? undefined;
      if (!workspaceId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "workspaceId is required for view updates",
        });
      }

      // Ensure this is a canvas view
      const expectedCategory = getViewCategory(view.type);
      if (expectedCategory !== "canvas") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `View type '${view.type}' does not support content updates`,
        });
      }

      const content = {
        version: input.version,
        category: "canvas",
        ...(input.store !== undefined ? { store: input.store } : {}),
        ...(input.elements !== undefined ? { elements: input.elements } : {}),
        ...(input.embeddedEntities !== undefined
          ? { embeddedEntities: input.embeddedEntities }
          : {}),
      };

      // Validate content structure
      const parseResult = ViewContentSchema.safeParse(content);
      if (!parseResult.success) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Invalid view content structure",
          cause: parseResult.error,
        });
      }

      // Ensure content category matches view type
      if (parseResult.data.category !== expectedCategory) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `View type '${view.type}' requires '${expectedCategory}' content, got '${parseResult.data.category}'`,
        });
      }

      // So is content no board could be opened from: the caller hears it now,
      // not whoever approves the request.
      assertWritableBoard(content);
      const { assertNotEmptiedUnasked } = await import("../views.js");
      await assertNotEmptiedUnasked(view, content);

      // A board changed since the caller read it is refused BEFORE anything
      // is filed or written (and again at the write, and at approval).
      if (input.baseContentVersion !== undefined) {
        const { assertBoardUnchanged } = await import("../views.js");
        await assertBoardUnchanged(view, input.baseContentVersion);
      }

      // Governance check — view.updateContent is NOT in auto-approve whitelist
      const perm = await checkPermissionOrPropose({
        userId,
        agentUserId,
        workspaceId,
        subjectType: "view",
        action: "updateContent",
        source: "intelligence",
        reasoning: input.reasoning,
        sourceMessageId: ctx.sourceMessageId ?? undefined,
        sessionId: ctx.sessionId ?? undefined,
        // The slot this update fulfils — the same label the artifact records.
        expectedLabel: input.expectedLabel,
        data: {
          id: input.viewId,
          version: input.version,
          // What waits for review holds references, as what it becomes.
          store: input.store ? boardReferences(input.store) : undefined,
          embeddedEntities: input.embeddedEntities,
          ...(input.baseContentVersion !== undefined
            ? { baseContentVersion: input.baseContentVersion }
            : {}),
        },
      });

      if ("denied" in perm && perm.denied) {
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      }
      if ("proposalId" in perm) {
        return {
          status: "proposed" as const,
          message: proposedMessageFor(
            perm.proposalType,
            "View content update proposed for review"
          ),
          proposalId: perm.proposalId,
          summary: perm.summary,
          reasoning: perm.reasoning,
          reviewPath: perm.reviewPath,
          reviewUrl: perm.reviewUrl,
          view: null,
        };
      }

      const callerContext = await createHubProtocolCallerContext(
        userId,
        ctx.scopes || [],
        workspaceId,
        ctx.sourceMessageId ?? undefined,
        undefined,
        agentUserId
      );
      const caller = regularViewsRouter.createCaller(callerContext);

      const result = await caller.updateContent({
        viewId: input.viewId,
        store: input.store,
        embeddedEntities: input.embeddedEntities,
        version: input.version,
        ...(input.baseContentVersion !== undefined
          ? { baseContentVersion: input.baseContentVersion }
          : {}),
      });

      // OUTPUT LEDGER — record that this view content was updated for the session
      if (
        ctx.sessionId &&
        result &&
        typeof result === "object" &&
        "viewId" in result &&
        result.viewId
      ) {
        await recordSessionArtifact({
          sessionId: ctx.sessionId,
          workspaceId: input.workspaceId ?? null,
          userId,
          kind: "view",
          refId: result.viewId,
          title: `${view.name} (content update)`,
          agentUserId,
          expectedLabel: input.expectedLabel,
        });
      }

      return result;
    }),
});
