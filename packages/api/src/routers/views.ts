/**
 * Views Router - Production-Ready
 *
 * Handles:
 * - View CRUD (whiteboards, timelines, kanban, etc.)
 * - Content loading/saving
 * - Integration with documents table
 * - Query execution with filters and sorts
 * - Manual entity ordering
 *
 * Architecture: Synchronous CRUD
 * - All write operations are direct DB calls
 * - Audit logging via events table (fire-and-forget)
 * - Side-effects (search indexing, webhooks) via pg-boss queue
 */

import { z } from "zod";
import { decodeHtmlEntities } from "@synap-core/types/text";
import { VIEW_TYPE_KEYS } from "@synap-core/types/renderables";
import { createLogger } from "@synap-core/core";
import { router, protectedProcedure } from "../trpc.js";
import { viewsShownWhere } from "../services/extensions/hidden.js";
import { viewsAdminList } from "./views-admin-list.js";
import { storage } from "@synap/storage";
import {
  db,
  eq,
  and,
  desc,
  sql as pgSql,
  sqlTemplate as sql,
  inArray,
  or,
  isNull,
  getTableColumns,
  asc,
  type SQL,
  views,
  documents,
  documentVersions,
  entities,
  profiles,
  liveRelationWhere,
  relations,
  profileScopeConditions,
  loadFacetSlugsBatch,
  ViewFilterCompiler,
  type StatusFilterSubject,
  PropertyMergingService,
  ViewDefaultColumnsService,
  getDb,
  eventRepository,
  ViewRepository,
  storedVersionValues,
  uploadDocumentVersionSnapshot,
  projectMembers,
  resourceShares,
  listableEntityWhere,
  holdEchoes,
  getRequestGrant,
  type EchoReceipt,
  isHiddenFieldError,
  assertFieldVisible,
  getRequestViewerMask,
} from "@synap/database";
import { TRPCError } from "@trpc/server";
import { auditLog } from "../utils/audit-log.js";
import { assertKeyMayWrite } from "../utils/assert-key-may-write.js";
import { assertTeamRoleMayWrite } from "../utils/team-role-write-check.js";
import { deleteDocumentAndBlobs } from "../utils/delete-document-and-blobs.js";
import { dispatchOwed, oweEvent } from "@synap/events";
import { teamRoleAllows, getWorkspaceMembership } from "@synap/database";
import {
  checkPermissionOrPropose,
  previewPermissionDecision,
  proposedMessageFor,
} from "../utils/permission-check.js";
import { randomUUID } from "crypto";
import { paginatedInput, buildPaginatedResponse } from "../utils/pagination.js";
import { resolveFacetVisibilityScope } from "../utils/workspace-membership.js";
import { workspaceLensWhere } from "../utils/user-visible-where.js";
import { projectLensWhere, accessScopeWhere } from "../utils/project-scope.js";
import { relationFilterFloor } from "../access/entity-read-floor.js";
import { withReaderDays } from "../utils/entity-list-filters.js";
import { membersOfWhere, readMembersOf } from "../utils/members-of-scope.js";
import { escapeLikePattern } from "../utils/like-pattern.js";
import {
  viewPinFor,
  metadataKeepingSharePin,
  withoutSharePin,
} from "../utils/view-share-pin.js";
import {
  viewReadableWhere,
  exposedViewMemberWhere,
} from "../utils/view-visibility.js";
import {
  isProjectBoard,
  isProjectBoardEditor,
  isProjectBoardManager,
} from "../utils/project-board.js";
import { recordSessionArtifact } from "../services/focus-sessions/record-session-artifact.js";
import { revokeRows } from "../services/sharing/page-share-rows.js";
import { loadVisibleProject } from "../services/projects/load-visible-project.js";
import {
  ScopedBoardError,
  resolveScopedSurface,
} from "../services/whiteboards/scoped-board.js";
import { boardPlaceOf, boardRoomId } from "@synap-core/types/whiteboard";

/** Every view the caller may read, no lens — the one predicate (view-visibility.ts). */
function viewVisibleWhere(userId: string) {
  return viewReadableWhere(userId, undefined);
}

type ViewAccessRow = {
  id?: string;
  workspaceId: string | null;
  userId: string;
  projectId?: string | null;
  exposedAt?: Date | null;
  type?: string;
  metadata?: unknown;
};

/**
 * The ONE row-level access predicate for a single, already-loaded view — the
 * imperative twin of `viewVisibleWhere` above, and now the only place any
 * `views.*` door decides "may this caller act on this view?".
 *
 * - workspace-scoped view (`views.workspaceId` set) → the workspace membership
 *   ladder, via `teamRoleAllows` at the requested level. UNCHANGED.
 * - pod-wide view (`views.workspaceId` NULL) → its OWNER and nobody else.
 *   `views.userId` is `notNull` (schema: "Creator"), so this is a total,
 *   single-identity predicate that cannot be satisfied by a null match.
 *
 * WHY this exists: `get` and `getContent` already carried the pod-wide owner
 * branch, while `save` / `update` / `delete` / `reorderEntity` /
 * `getAvailableColumns` hard-threw FORBIDDEN "View must belong to a workspace".
 * So a user's own pod-wide view was READABLE and permanently UNEDITABLE and
 * UNDELETABLE — the same read-aware / write-blind split that broke pod-wide
 * proposal approval. Two independently-maintained gates disagreeing is the
 * defect; folding both into one function is what stops it recurring.
 *
 * This can NEVER over-admit: for a workspace view it calls exactly the
 * `teamRoleAllows` the call sites called before, and for a pod-wide view it
 * admits strictly ONE user (the creator) where the old write doors admitted
 * NOBODY and the old read doors already admitted exactly that same one user.
 *
 * EXPOSED views (Sites W2): a READ of a view whose `exposedAt` and `projectId`
 * are set is admitted for any member (guest included) of that project — the
 * imperative twin of `exposedViewMemberWhere`. Exposure never grants a WRITE.
 * A caller that loads the row without `exposedAt`/`projectId` gets the old,
 * narrower answer (the branch cannot fire), never a wider one.
 *
 * "write-content" is drawing on a canvas: the write floor, widened for a
 * project's OWN board to the project's writing members
 * (`utils/project-board.ts`). "write" (rename, re-scope, metadata, delete)
 * is never widened.
 */
export async function assertViewAccess(
  view: ViewAccessRow,
  callerUserId: string,
  requiredPermission: "read" | "write" | "write-content" | "delete"
): Promise<void> {
  await assertViewFloor(view, callerUserId, requiredPermission);
  if (requiredPermission === "read") return;
  // The person's TEAM ROLE answers a write too, as it does for records: a
  // role that names views lists `view.update` / `view.delete`; one that
  // names none follows its base, which the floor above enforced.
  await assertTeamRoleMayWrite(
    callerUserId,
    {
      subjectType: "view",
      action: requiredPermission === "delete" ? "delete" : "update",
      workspaceId: view.workspaceId,
      ...(view.id ? { data: { id: view.id } } : {}),
    },
    // Drawing on a canvas is live work: only a change of the view itself.
    requiredPermission === "write" ? { cannotAsk: VIEW_ASKS_ON_PROJECT } : {}
  );
}

/** Why a view made in a project is not changed by a role that asks first. */
export const VIEW_ASKS_ON_PROJECT =
  "Your role on this project asks first before changing things, and a change to a view cannot wait for a yes. Nothing was changed: somebody whose role changes things in this project can do it.";

/** The membership floor of a view (see `assertViewAccess`). */
async function assertViewFloor(
  view: ViewAccessRow,
  callerUserId: string,
  requiredPermission: "read" | "write" | "write-content" | "delete"
): Promise<void> {
  if (
    requiredPermission === "write-content" &&
    view.type &&
    (await isProjectBoardEditor(callerUserId, { ...view, type: view.type }))
  ) {
    return;
  }
  if (requiredPermission === "read" && view.exposedAt && view.projectId) {
    const [membership] = await db
      .select({ id: projectMembers.id })
      .from(projectMembers)
      .where(
        and(
          eq(projectMembers.projectId, view.projectId),
          eq(projectMembers.userId, callerUserId)
        )
      )
      .limit(1);
    if (membership) return;
  }
  if (!view.workspaceId) {
    if (view.userId !== callerUserId) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "Insufficient permissions",
      });
    }
    return;
  }

  const permResult = await teamRoleAllows({
    db,
    userId: callerUserId,
    workspaceId: view.workspaceId,
    act: requiredPermission === "read" ? null : "record.change",
  });
  if (!permResult.allowed) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: permResult.reason || "Insufficient permissions",
    });
  }
}

function viewLensWhere(
  userId: string,
  lens?: string | null,
  opts?: { includePodWide?: boolean }
) {
  if (lens === undefined) return viewVisibleWhere(userId);
  if (lens === null)
    return and(isNull(views.workspaceId), eq(views.userId, userId))!;
  const workspaceBranch = workspaceLensWhere(views.workspaceId, userId, lens);
  if (!opts?.includePodWide) return workspaceBranch;
  return or(
    and(isNull(views.workspaceId), eq(views.userId, userId)),
    workspaceBranch
  )!;
}

// The entity floor for VIEW content — routed through the one door, identical to
// `entities.ts` `entityLensWhere`, so a structured view (kanban/gallery/table/
// feed/bento) resolves entities with the SAME visibility as `entities.list`:
// role-as-lens (facetLens) + full exposure (project + visible_to). Previously
// hand-rolled with owner-only pod-wide + project-only exposure, so a role-shared
// entity was invisible in a co-member's view while showing in their list.
export function entityLensWhereForViews(
  userId: string,
  lens: string | null | undefined,
  includePodWide: boolean
) {
  return accessScopeWhere({
    workspaceIdColumn: entities.workspaceId,
    entityIdColumn: entities.id,
    ownerColumn: entities.userId,
    userId,
    workspaceLens: lens,
    facetLens: true,
    includeGlobalsInLens: includePodWide,
  });
}

// Proper package imports
import {
  ViewContentSchema,
  getViewCategory,
  validateViewConfig,
  ViewTypeEnum,
  type ViewMetadata,
  type SortRule,
  type EntityQuery,
  ViewFiltersSchema,
  sanitizeStoredViewFilters,
  resolveIncomingViewFilters,
  type DroppedViewFilter,
  type ViewFilter,
} from "@synap-core/types";

const logger = createLogger({ module: "views" });

/** `views.execute`: the largest page a caller may ask for, and the deepest offset. */
const VIEW_EXECUTE_MAX_LIMIT = 500;
const VIEW_EXECUTE_MAX_OFFSET = 100_000;

/**
 * Validate filters a client sends back for a view (a save, or ephemeral
 * execute filters) against the view's STORED filters: stored rows that
 * predate the grammar are repaired or dropped (logged + returned), never
 * allowed to block the call; a NEW filter outside the grammar is BAD_REQUEST.
 * See `resolveIncomingViewFilters` (`@synap-core/types/views`).
 */
function resolveViewFiltersOrThrow(
  viewId: string,
  incoming: readonly unknown[],
  storedFilters: unknown
): { filters: ViewFilter[]; dropped: DroppedViewFilter[] } {
  const { filters, dropped, rejected } = resolveIncomingViewFilters(
    incoming,
    storedFilters
  );
  const [first] = rejected;
  if (first) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `Invalid filter ${JSON.stringify(first.filter)}: ${first.reason}`,
      cause: rejected,
    });
  }
  warnDroppedFilters(viewId, dropped);
  return { filters, dropped };
}

function warnDroppedFilters(
  viewId: string,
  dropped: readonly DroppedViewFilter[]
): void {
  if (dropped.length === 0) return;
  logger.warn(
    { viewId, dropped },
    "view filters: dropped stored filters that predate the filter grammar"
  );
}

/**
 * The ONLY two renderer bindings a view may store.
 *
 * `config.rendererRef` is the sovereign per-view renderer binding read by the
 * render chokepoint (`StructuredViewRenderer`). Until now the door accepted
 * `config` as an opaque `z.record(z.string(), z.any())`, so ANY `RendererTarget`
 * shape could be persisted — including `{ kind: "iframe-srcdoc", srcdoc }`,
 * which names raw HTML to mount. Only a FRONTEND gate kept a tampered binding
 * inert; nothing stopped it from being STORED.
 *
 * These two are what the picker (`ViewConfigInspector.handleRendererChange`)
 * actually writes, and the only two the chokepoint honours for a view. Every
 * other `RendererTarget` kind (`iframe-srcdoc`, `host-app`, `view`, …) is
 * rejected at the door — a view binding has no use for them.
 *
 * NOT `.strict()`: unknown sibling keys are tolerated so a future additive field
 * doesn't 400 an otherwise valid binding. The narrow is on the DISCRIMINANT and
 * the identifying key, which is what decides what gets mounted.
 */
const ViewRendererRefSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("cell"),
    cellKey: z.string().min(1).max(200),
    contractVersion: z.string().max(32).optional(),
    props: z.record(z.string(), z.unknown()).optional(),
    title: z.string().max(200).optional(),
  }),
  z.object({
    kind: z.literal("view-adapter"),
    adapterKey: z.string().min(1).max(200),
    contractVersion: z.string().max(32).optional(),
    title: z.string().max(200).optional(),
  }),
]);

/**
 * Reject a view config carrying a renderer binding that is not one of the two
 * legal shapes. Checks BOTH the flat `config.rendererRef` the picker writes and
 * a nested `config.render.rendererRef`, since the chokepoint maps
 * `view.config → RenderSettings` and either nesting could reach it.
 * Absent binding ⇒ no-op, so every existing config still validates.
 */
/**
 * A view-config failure, as a sentence that NAMES the failing fields.
 *
 * It used to be the constant "Invalid view config" with the real ZodError
 * hidden on `cause`, which nothing surfaces. A proposal that failed this way
 * stored exactly that constant as its `rejectionReason` and an `errorClass` of
 * `validation` with no `missingFields` — so neither the reviewer nor the
 * authoring agent could tell WHICH field was wrong (measured live on proposals
 * 73af3b54 / a75b63d1, "Invalid view config", 2026-09-22).
 *
 * A missing key is phrased `<path> is required` on purpose: that is the
 * in-house phrasing `missingFieldsFromMessage` parses, so the failure record
 * gains `missingFields` for free and the repair affordance lights up.
 */
export { ViewContentSchema, getViewCategory };

export function describeViewConfigErrors(error: unknown): string {
  const issues =
    error && typeof error === "object" && "issues" in error
      ? ((error as { issues?: unknown }).issues ?? [])
      : [];
  if (!Array.isArray(issues) || issues.length === 0) {
    return "Invalid view config";
  }
  const parts: string[] = [];
  for (const raw of issues.slice(0, 5)) {
    const issue = raw as {
      path?: unknown[];
      message?: string;
      code?: string;
      received?: string;
    };
    const path = Array.isArray(issue.path) ? issue.path.join(".") : "";
    if (!path) {
      parts.push(issue.message ?? "invalid");
      continue;
    }
    const missing =
      issue.code === "invalid_type" && issue.received === "undefined";
    // QUOTED on purpose. `missingFieldsFromMessage` refuses an UNQUOTED
    // all-lowercase token (it would parse "field" out of "At least one state
    // field is required"), so a plain path like `blocks` would be dropped.
    // Quoting is the documented way to be seen, and it reads better too.
    parts.push(missing ? `"${path}" is required` : `${path}: ${issue.message}`);
  }
  const more = issues.length > 5 ? ` (and ${issues.length - 5} more)` : "";
  return `Invalid view config — ${parts.join("; ")}${more}`;
}

/**
 * A PIPELINE view is a kind's (or role's) declared lifecycle drawn as columns:
 * it stores only `config.profileSlug`, and the board reads its statuses from
 * the declaration at render time (`resolveProfileLifecycle`, the ONE
 * resolution the board uses). A kind with no declared lifecycle has no columns,
 * so its pipeline is refused here, before the gate, with the next step —
 * never filed as a proposal that would approve into an empty board. Run on
 * CREATE and on every UPDATE that writes a pipeline's config or switches a
 * view to `pipeline` (this router's `update`, Hub `views.updateView` and so
 * MCP `synap_update_view`).
 */
export async function assertPipelineHasLifecycle(
  config: Record<string, unknown> | undefined,
  workspaceId: string | null
): Promise<void> {
  const profileSlug =
    typeof config?.profileSlug === "string" ? config.profileSlug.trim() : "";
  if (!profileSlug) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        'Invalid view config — "profileSlug" is required: a pipeline draws one kind or role that declares a lifecycle (config: { profileSlug: "deal" }).',
    });
  }
  const { resolveProfileLifecycle } =
    await import("../services/lifecycle/board-lens.js");
  try {
    await resolveProfileLifecycle(profileSlug, workspaceId);
  } catch (err) {
    if (err instanceof TRPCError && err.code === "PRECONDITION_FAILED") {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message:
          `"${profileSlug}" declares no lifecycle, so a pipeline of it would have no columns. ` +
          `Declare its lifecycle first (agents: synap_declare_lifecycle { profileId: <the "${profileSlug}" profile id>, property, options: [{ key, category }] }), ` +
          `then save the pipeline view.`,
        cause: err,
      });
    }
    throw err;
  }
}

export function assertValidRendererRef(config: Record<string, unknown>): void {
  const nested = config.render;
  const candidates: unknown[] = [config.rendererRef];
  if (nested && typeof nested === "object" && !Array.isArray(nested)) {
    candidates.push((nested as Record<string, unknown>).rendererRef);
  }
  for (const candidate of candidates) {
    if (candidate === undefined || candidate === null) continue;
    const parsed = ViewRendererRefSchema.safeParse(candidate);
    if (!parsed.success) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message:
          'Invalid renderer binding: config.rendererRef must be { kind: "cell", cellKey } or { kind: "view-adapter", adapterKey }.',
        cause: parsed.error,
      });
    }
  }
}

/**
 * Load the existing view a create would DUPLICATE, keyed on the view's app-level
 * identity: **(workspaceId, lower(name), type)**, unpinned (`project_id IS NULL`).
 *
 * WHY THIS KEY — `views` has NO name-uniqueness index (only
 * `views_scoped_surface_uniq_idx`, which constrains MARKED canonical surfaces on
 * `(type, workspace_id, project_id)`), and no soft-delete/archive column, so a
 * duplicate create genuinely materialises a clone. The key mirrors the two
 * places the codebase already treats a view as identified:
 *   - `reconcile-workspace-from-definition.ts` matches on (workspaceId, name);
 *   - the scoped-surface unique index includes `type` and the project scope.
 * `type` is kept in the key because a "Tasks" kanban and a "Tasks" table are
 * legitimately different surfaces; the project pin is part of the key (W2a: the
 * door now accepts `projectId`), so a project-pinned view is never handed back
 * for an unpinned create, nor the reverse. Name match is case-insensitive, oldest-wins — the same
 * rule `findNonArchivedPlaybookByName` uses.
 *
 * FOLLOW-UP (deliberately NOT in this wave): a partial unique index on
 * (workspace_id, lower(name), type) WHERE project_id IS NULL would make this a
 * DB-enforced invariant, but existing pods almost certainly already hold
 * duplicates, so it needs a soft-reconcile migration of its own.
 */
async function findViewByIdentity(
  database: Awaited<ReturnType<typeof getDb>>,
  workspaceId: string | null,
  projectId: string | null,
  name: string,
  type: string
) {
  const [row] = await database
    .select()
    .from(views)
    .where(
      and(
        workspaceId
          ? eq(views.workspaceId, workspaceId)
          : isNull(views.workspaceId),
        projectId ? eq(views.projectId, projectId) : isNull(views.projectId),
        eq(views.type, type),
        sql`lower(${views.name}) = lower(${name})`
      )
    )
    .orderBy(asc(views.createdAt), asc(views.id))
    .limit(1);
  return row ?? null;
}

/**
 * THE ONE `events` ROW of a view's fact (durable events W-a, the project
 * doors' echo adoption): the repository's echo is appended under the owed
 * fact's id and time, so the owed delivery adopts it instead of a second
 * row. Live 17 Dec 2026: every create or rename of a view in a space landed
 * TWO rows of one fact, the echo (its own id, no `workspace_id`) beside an
 * audit row under the owed id, and neither named the agent or its session.
 * The echo now carries what the audit row did: the space, the session the
 * write belongs to (`ctx.sessionId`, the verified handle), the agent that
 * made it (`ctx.agentUserId`, set by the key doors, never the body), the
 * correlation and the app whose key wrote it.
 */
export function viewFactReceipt(
  ctx: { agentUserId?: string | null; sessionId?: string | null },
  workspaceId: string | null | undefined,
  correlationId?: string
): EchoReceipt {
  return {
    id: randomUUID(),
    at: new Date(),
    workspaceId: workspaceId ?? null,
    sessionId: ctx.sessionId ?? null,
    agentUserId: ctx.agentUserId ?? null,
    correlationId: correlationId ?? null,
    appId: getRequestGrant()?.clientId ?? null,
  };
}

/** The owed fact's own columns, from the same receipt as its echo. */
const owedOf = (fact: EchoReceipt) => ({
  id: fact.id,
  at: fact.at,
  agentUserId: fact.agentUserId ?? null,
  sessionId: fact.sessionId ?? null,
});

/**
 * Refuse a whole-board write when the board changed since the caller read it:
 * its content version now (the open room's records first, else the saved
 * file, `loadBoardRecords`) must be `base`. A board whose content cannot be
 * read is refused too: an unverified write could overwrite what it cannot see.
 */
export async function assertBoardUnchanged(
  view: Pick<typeof views.$inferSelect, "type" | "documentId" | "yjsRoomId">,
  base: string
): Promise<void> {
  if (view.type !== "whiteboard") {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `baseContentVersion is checked on a whiteboard; this view is a ${view.type}.`,
    });
  }
  const { boardContentVersion } =
    await import("../services/whiteboards/board-scene.js");
  let current = boardContentVersion({});
  if (view.documentId) {
    const { loadBoardRecords, BoardSceneReadError } =
      await import("../services/whiteboards/read-board-scene.js");
    try {
      const read = await loadBoardRecords(
        view.yjsRoomId ?? boardRoomId(view.documentId),
        view.documentId
      );
      current = boardContentVersion(read.records);
    } catch (err) {
      if (err instanceof BoardSceneReadError) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: `board_unreadable: the board's current content could not be read (${err.reason}: ${err.message}), so whether it changed since you read it is unknown. Nothing was written; retry shortly.`,
        });
      }
      throw err;
    }
  }
  if (current !== base) {
    throw new TRPCError({
      code: "CONFLICT",
      message: `board_changed: the board changed since you read it (you sent baseContentVersion ${base}; currentContentVersion: ${current}). Nothing was written. Read it again (synap_read_board), keep what was added, and send its contentVersion as baseContentVersion.`,
    });
  }
}

/** Why an untrusted framed view's `create_view` is refused (frame contract 76). */
export const UNTRUSTED_VIEW_CREATE_VIEW =
  "This view is not trusted to make a view for you: make it from Views.";

export const viewsRouter = router({
  /**
   * Create a new view (Synchronous: Direct DB insert)
   */
  create: protectedProcedure
    .input(
      z.object({
        workspaceId: z.string().uuid().optional(),
        name: z.string().min(1).max(100),
        description: z.string().optional(),
        // Specific validation for view types and custom constraints
        // Uses ViewTypeEnum from @synap-core/types for single source of truth
        type: ViewTypeEnum,
        // NEW: Scope profiles (required for structured views)
        scopeProfileIds: z.array(z.string().uuid()).optional(),
        scopeMode: z.enum(["explicit", "observed"]).optional(),
        // NEW: Consolidated query
        query: z
          .object({
            // The ONE view-filter grammar; legacy aliases (`eq`…) normalise.
            filters: ViewFiltersSchema.optional(),
            sorts: z.array(z.any()).optional(),
            search: z.string().optional(),
            limit: z.number().optional(),
            offset: z.number().optional(),
            groupBy: z.string().optional(),
            // A FIXED-SET view (an import group's List): `execute` narrows to
            // exactly these rows, ANDed with the caller's visibility floor.
            entityIds: z.array(z.string().uuid()).max(5000).optional(),
          })
          .optional(),
        // NEW: Render config (overrides only)
        config: z.record(z.string(), z.any()).optional(),
        // NEW: Embedded view IDs (for composite views)
        embeddedViewIds: z.array(z.string().uuid()).optional(),
        // Optional metadata (e.g. homeScope: 'user' for user-scoped Home)
        metadata: z.record(z.string(), z.any()).optional(),
        // Legacy: initialContent (for canvas views)
        initialContent: z.any().optional(),
        source: z.enum(["user", "ai", "intelligence", "system"]).optional(),
        reasoning: z.string().optional(),
        agentUserId: z.string().uuid().optional(),
        // Approve executor re-runs this door with the reserved proposal.targetId
        // so /open/view/<targetId> is the same row the reviewer approved.
        id: z.string().uuid().optional(),
        /**
         * The declared session-output slot this view fulfils, exactly as
         * declared on `focus_sessions.expectedOutputs[].label`. Forwarded to
         * `recordSessionArtifact` below and to the governance gate (the slot
         * an approval stamps), never guessed when absent.
         *
         * The Hub twin (`hub-protocol/views.ts createView`) DELEGATES here with
         * its session handle and this label, then records the artifact too —
         * the recorder is idempotent on `session+kind+refId+expectedLabel`, so
         * a created view gets one row.
         */
        expectedLabel: z.string().min(1).max(500).optional(),
        /**
         * PIN the view to a project (W2a): `execute` then narrows its rows to
         * the project's members (`belongs_to_project`). With NO workspace the
         * view reads the caller's full visible access narrowed to the project
         * — a project spans workspaces. The project must be visible to the
         * caller (`loadVisibleProject`), or the create is NOT_FOUND.
         */
        projectId: z.string().uuid().optional(),
        /**
         * The FRAMED VIEW asking (frame contract 76: the command bar makes a
         * view, `create_view`), as pod admin's frame host stamps it: an
         * IDENTITY, never a trust claim. Its trust is resolved from the pod's
         * own rows (`resolveViewTrust`); an untrusted view writes nothing.
         */
        viewContext: z
          .object({
            viewId: z.string().uuid().optional(),
            typeKey: z.string().max(200).optional(),
          })
          .optional(),
      })
    )
    .mutation(async ({ input: stamped, ctx }) => {
      const { viewContext, ...input } = stamped;
      // An untrusted framed view writes nothing: refused BEFORE a pin, an
      // audit row or a proposal is made (the same check as `library.add`).
      // A pod-wide view skips the governance gate below, so this is the one
      // check that holds there too.
      if (viewContext) {
        const { resolveViewTrust } =
          await import("../services/view-trust-service.js");
        const trust = await resolveViewTrust(
          viewContext,
          ctx.userId,
          input.workspaceId ?? ctx.workspaceId ?? null
        );
        if (!trust.trusted) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: UNTRUSTED_VIEW_CREATE_VIEW,
          });
        }
      }
      // Decode an agent's XML-escaped name once, at the one create door —
      // see `entities/create.ts` for the full rationale.
      if (input.name) input.name = decodeHtmlEntities(input.name);
      const correlationId = randomUUID();
      const { randomUUID: genId } = await import("crypto");
      const reservedViewId = input.id ?? genId();

      // Resolve placement: omitted workspace means an intentional pod-wide view.
      const effectiveWorkspaceId = input.workspaceId ?? ctx.workspaceId ?? null;

      // A project pin is refused for a project the caller cannot see — the
      // same floor as every single-project read. Checked before the gate, so
      // no proposal is filed for a pin approval could never honour.
      const pinnedProjectId = input.projectId ?? null;
      if (
        pinnedProjectId &&
        !(await loadVisibleProject(await getDb(), pinnedProjectId, ctx.userId))
      ) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Project not found",
        });
      }

      // No workspace and no project: a pod-wide view, which the governance
      // gate below never sees. The calling key's grant still bounds it — as
      // pod scope, so a key pinned to a space fails closed (S7).
      if (!effectiveWorkspaceId && !pinnedProjectId) {
        await assertKeyMayWrite({
          subjectType: "view",
          action: "create",
          workspaceId: null,
          data: { id: reservedViewId },
        });
        // A pod-wide view passes no gate: the team role answers here.
        await assertTeamRoleMayWrite(ctx.userId, {
          subjectType: "view",
          action: "create",
          workspaceId: null,
          data: { id: reservedViewId },
        });
      }

      // Emit .requested before the proposal gate so pending proposals are tied
      // to a real event-chain node.
      const requestedEvent = await auditLog({
        subjectType: "view",
        action: "create",
        phase: "requested",
        subjectId: correlationId,
        userId: ctx.userId,
        workspaceId: effectiveWorkspaceId,
        correlationId,
        data: { name: input.name, type: input.type, id: reservedViewId },
      });

      // If workspace available, check permissions (including AI proposal gate).
      // A project-pinned view with no workspace is gated too: it reads across
      // the project's workspaces, so it is never an ungoverned agent write.
      if (effectiveWorkspaceId || pinnedProjectId) {
        const gateOpts = {
          userId: ctx.userId,
          agentUserId: input.agentUserId,
          workspaceId: effectiveWorkspaceId ?? undefined,
          ...(pinnedProjectId ? { projectId: pinnedProjectId } : {}),
          subjectType: "view" as const,
          action: "create" as const,
          source: input.source,
          reasoning: input.reasoning,
          correlationId,
          requestedEventId: requestedEvent?.id,
          sessionId: ctx.sessionId ?? undefined,
          // The slot this view fulfils — the claim the approval stamps by,
          // the same label the artifact below records.
          expectedLabel: input.expectedLabel,
          // FULL create payload — a review that only stored {name,type} produced
          // an empty bento on approve (config dropped; executor minted a new id).
          data: {
            id: reservedViewId,
            name: input.name,
            type: input.type,
            description: input.description,
            scopeProfileIds: input.scopeProfileIds,
            scopeMode: input.scopeMode,
            query: input.query,
            config: input.config,
            embeddedViewIds: input.embeddedViewIds,
            metadata: input.metadata,
            initialContent: input.initialContent,
            ...(pinnedProjectId ? { projectId: pinnedProjectId } : {}),
          },
        };

        // IDEMPOTENCY ABOVE THE PROPOSE PATH (AI callers only).
        //
        // Unlike playbooks/automations there is no unique index here, so an
        // approved duplicate materialises a real clone view — and on the propose
        // path an agent re-running the same intent filed a fresh proposal every
        // time (payload dedup can't collapse them; only the NAME is stable).
        //
        // ORDER IS LOAD-BEARING: dry-run the SAME governance door first and
        // re-throw a deny exactly as the real gate would, BEFORE the existence
        // lookup — a caller who may not write must never learn whether the view
        // exists. HUMAN callers are untouched (a person may legitimately want a
        // second view with the same name), so this only short-circuits AI writes.
        const isAiCaller =
          Boolean(input.agentUserId) ||
          input.source === "ai" ||
          input.source === "intelligence";
        if (isAiCaller) {
          const preview = await previewPermissionDecision(gateOpts);
          if (preview.decision === "deny") {
            throw new TRPCError({ code: "FORBIDDEN", message: preview.reason });
          }
          const existingView = await findViewByIdentity(
            await getDb(),
            effectiveWorkspaceId,
            pinnedProjectId,
            input.name,
            input.type
          );
          if (existingView) {
            return {
              view: existingView,
              documentId: existingView.documentId,
              status: "created",
            };
          }
        }

        // ── VALIDATE THE PAYLOAD BEFORE THE GATE ────────────────────────
        // These three checks used to sit BELOW `checkPermissionOrPropose`,
        // which RETURNS on the propose branch — so for an agent they never ran
        // at propose time. The proposal was filed, the caller was told
        // "proposed", and the payload was first validated when a HUMAN pressed
        // approve, where it threw and the row went APPROVAL_FAILED. That is the
        // whole "unapprovable proposal" class: proposals 73af3b54 / a75b63d1 /
        // b919206e all failed this way (2026-09-22).
        //
        // Hoisted, the agent gets the error SYNCHRONOUSLY in its own tool
        // response — it can fix and re-send immediately, no proposal is filed,
        // no human is involved, and the review queue never sees a row that
        // could not have applied. Every check here is pure (input + schemas),
        // so it reads nothing and leaks nothing about stored data.
        const categoryForValidation = getViewCategory(input.type);

        if (categoryForValidation === "structured") {
          if (!input.scopeProfileIds || input.scopeProfileIds.length === 0) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "scopeProfileIds is required for structured views",
            });
          }
        }

        if (input.initialContent && categoryForValidation === "canvas") {
          const parseResult = ViewContentSchema.safeParse(input.initialContent);
          if (!parseResult.success) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "Invalid view content structure",
              cause: parseResult.error,
            });
          }
          if (parseResult.data.category !== categoryForValidation) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: `View type '${input.type}' requires '${categoryForValidation}' content, got '${parseResult.data.category}'`,
            });
          }
        }

        if (input.config) {
          const validation = validateViewConfig(input.type, input.config);
          if (!validation.valid) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: describeViewConfigErrors(validation.errors),
              cause: validation.errors,
            });
          }
          assertValidRendererRef(input.config);
        }

        if (input.type === "pipeline") {
          await assertPipelineHasLifecycle(input.config, effectiveWorkspaceId);
        }

        const perm = await checkPermissionOrPropose(gateOpts);

        if ("denied" in perm && perm.denied) {
          throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
        }
        if ("proposalId" in perm) {
          return {
            view: null as Record<string, unknown> | null,
            documentId: null as string | null,
            status: "proposed" as const,
            message: proposedMessageFor(
              perm.proposalType,
              "View creation proposed for review"
            ),
            proposalId: perm.proposalId,
          };
        }
      }

      // Compute category from view type (payload was validated above the gate).
      const category = getViewCategory(input.type);

      const viewId = reservedViewId;

      // Canvas views (whiteboard, mindmap) need a document for Yjs + MinIO + versioning.
      // Structured and bento views store their config directly in views.config (JSONB) —
      // no document needed.
      let docId: string | null = null;
      if (category === "canvas") {
        const initialContent = input.initialContent || {};
        const contentStr = JSON.stringify(initialContent);
        const contentBuffer = Buffer.from(contentStr, "utf-8");

        const ext = "json";
        const storageKey = storage.buildPath(
          ctx.userId,
          input.type,
          viewId,
          ext
        );
        const uploadResult = await storage.upload(storageKey, contentBuffer, {
          contentType: "application/json",
        });

        docId = genId();
        const versionId = randomUUID();
        const snapshot = await uploadDocumentVersionSnapshot({
          userId: ctx.userId,
          documentId: docId,
          versionId,
          documentType: input.type,
          mimeType: "application/json",
          content: contentStr,
        });

        const [doc] = await db
          .insert(documents)
          .values({
            id: docId,
            userId: ctx.userId,
            workspaceId: effectiveWorkspaceId ?? undefined,
            type: input.type,
            title: input.name,
            storageUrl: uploadResult.url,
            storageKey: uploadResult.path,
            size: uploadResult.size,
            mimeType: "application/json",
            currentVersion: 1,
            lastSavedVersion: 1,
          })
          .returning();

        await db.insert(documentVersions).values({
          id: versionId,
          documentId: doc.id,
          version: 1,
          ...storedVersionValues(snapshot),
          author: "user",
          authorId: ctx.userId,
          message: "Initial version",
        });
      }

      // Create view
      const baseMetadata = {
        entityCount: 0,
        createdBy: ctx.userId,
        ...withoutSharePin(input.metadata ?? {}),
      };

      // Canvas views need a yjsRoomId for Yjs collaboration
      const yjsRoomId = docId ? `whiteboard-${docId}` : undefined;

      const dbInstance = await getDb();
      const eventRepo = eventRepository;

      // The row and its fact commit together (durable events W-d2).
      const echoes = holdEchoes(eventRepo);
      const fact = viewFactReceipt(ctx, effectiveWorkspaceId, correlationId);
      const { createdView, owed } = await dbInstance.transaction(async (tx) => {
        const viewRepo = new ViewRepository(tx, echoes.repo);
        const row = await viewRepo.create(
          {
            id: viewId,
            type: input.type,
            name: input.name,
            description: input.description,
            documentId: docId,
            yjsRoomId,
            workspaceId: effectiveWorkspaceId,
            projectId: pinnedProjectId,
            userId: ctx.userId,
            scopeProfileIds: input.scopeProfileIds,
            scopeMode: input.scopeMode || "explicit",
            query: (input.query || {}) as Record<string, unknown>,
            config: (input.config || {}) as Record<string, unknown>,
            embeddedViewIds: input.embeddedViewIds || [],
            metadata: baseMetadata,
          },
          ctx.userId,
          fact
        );
        const owedFact = await oweEvent(tx, {
          ...owedOf(fact),
          subjectType: "view",
          action: "create",
          subjectId: viewId,
          userId: ctx.userId,
          workspaceId: effectiveWorkspaceId ?? null,
          data: {
            id: viewId,
            type: input.type,
            name: input.name,
          },
          delivery: "full",
        });
        return { createdView: row, owed: owedFact };
      });
      // The echo IS the fact's one events row (the owed id): the delivery
      // below adopts it (`viewFactReceipt`).
      await echoes.flush();

      // Side-effects (search indexing, webhooks): the owed fact's delivery.
      await dispatchOwed(owed);

      // OUTPUT LEDGER — the same writer the Hub twin and `entities.create` use.
      // `ctx.sessionId` is the VERIFIED header handle (`resolveHubSessionHeader`
      // rejects a session that is not the caller's); absent ⇒ the recorder
      // no-ops on its first line and nothing is written.
      await recordSessionArtifact({
        sessionId: ctx.sessionId,
        workspaceId: effectiveWorkspaceId,
        userId: ctx.userId,
        kind: "view",
        refId: createdView.id,
        title: createdView.name ?? input.name,
        agentUserId: input.agentUserId,
        expectedLabel: input.expectedLabel,
      });

      return { view: createdView, documentId: docId, status: "created" };
    }),

  /**
   * List views
   */
  list: protectedProcedure
    .input(
      paginatedInput.extend({
        /** Strict workspace lens. Pod-wide views are excluded by default. */
        workspaceIds: z.array(z.string().uuid()).optional(),
        /** Explicit lens. `null` returns pod-wide/user-owned views only. */
        workspaceId: z.string().uuid().nullable().optional(),
        /** Compatibility escape hatch. Keep false for clean workspace lenses. */
        includePodWide: z.boolean().optional().default(false),
        // Every catalog view type (derived — a new view type is filterable
        // by existing), plus "all".
        type: z.enum([...VIEW_TYPE_KEYS, "all"]).optional(),
        /** When true, exclude views that were auto-created by bento block picker */
        excludeAutoCreated: z.boolean().optional(),
        /**
         * Only views whose config names this kind/role (`config.profileSlug`
         * — a pipeline view's board, an intent surface). Pair with
         * `type: "pipeline"` to find a kind's saved surfaces in a lens.
         */
        profileSlug: z.string().min(1).optional(),
      })
    )
    .query(async ({ input, ctx }) => {
      const workspaceCondition =
        input.workspaceIds && input.workspaceIds.length > 0
          ? and(
              inArray(views.workspaceId, input.workspaceIds),
              viewVisibleWhere(ctx.userId)
            )
          : input.workspaceId !== undefined
            ? or(
                viewLensWhere(ctx.userId, input.workspaceId, {
                  includePodWide: input.includePodWide,
                }),
                // Views EXPOSED to a project the caller is a member of, under
                // the same lens (Sites W2).
                exposedViewMemberWhere(ctx.userId, input.workspaceId)
              )
            : ctx.workspaceId
              ? or(
                  viewLensWhere(ctx.userId, ctx.workspaceId, {
                    includePodWide: input.includePodWide,
                  }),
                  exposedViewMemberWhere(ctx.userId, ctx.workspaceId)
                )
              : viewVisibleWhere(ctx.userId);

      const results = await db.query.views.findMany({
        where: and(
          workspaceCondition,
          await viewsShownWhere(),
          input.type && input.type !== "all"
            ? eq(views.type, input.type)
            : undefined,
          input.excludeAutoCreated
            ? sql`(${views.metadata}->>'autoCreated') IS DISTINCT FROM 'true'`
            : undefined,
          input.profileSlug
            ? sql`${views.config}->>'profileSlug' = ${input.profileSlug}`
            : undefined
        ),
        orderBy: [desc(views.updatedAt)],
        limit: input.limit + 1,
        offset: input.offset,
      });

      return buildPaginatedResponse(results, input);
    }),

  /** Pod admin › Display: every view of the pod, every space. */
  adminList: viewsAdminList,

  /**
   * Get Home bento view for a workspace (workspace-level, user-level, or effective).
   * - effective: user home if exists, else workspace home
   * - workspace: base home (admin-only edit)
   * - user: current user's home (null if not created)
   */
  getHome: protectedProcedure
    .input(
      z.object({
        workspaceId: z.string().uuid(),
        scope: z.enum(["workspace", "user", "effective"]).default("effective"),
      })
    )
    .query(async ({ input, ctx }) => {
      const permResult = await teamRoleAllows({
        db,
        userId: ctx.userId,
        workspaceId: input.workspaceId,
        act: null,
      });
      if (!permResult.allowed)
        throw new TRPCError({
          code: "FORBIDDEN",
          message: permResult.reason ?? "Insufficient permissions",
        });

      const homeScope = (m: unknown) =>
        (m as Record<string, string> | null)?.homeScope;

      if (input.scope === "user" || input.scope === "effective") {
        const bentoViews = await db.query.views.findMany({
          where: and(
            eq(views.workspaceId, input.workspaceId),
            eq(views.type, "bento"),
            eq(views.userId, ctx.userId)
          ),
        });
        const userHome = bentoViews.find(
          (v) => homeScope(v.metadata) === "user"
        );
        if (userHome) return { view: userHome };
        if (input.scope === "user") return { view: null };
      }

      const bentoViews = await db.query.views.findMany({
        where: and(
          eq(views.workspaceId, input.workspaceId),
          eq(views.type, "bento")
        ),
      });
      const workspaceHome = bentoViews.find(
        (v) => homeScope(v.metadata) === "workspace"
      );
      return { view: workspaceHome ?? null };
    }),

  /**
   * Resolve the canonical SCOPED SURFACE for a lens (workspace / project /
   * session), auto-creating it if it doesn't exist yet.
   *
   * A scoped surface is the ONE canonical whiteboard / home / bento per place —
   * marked with `metadata.scopedSurface === true` and unique per
   * (type, workspace_id, project_id), plus the owner for the pod place (one pod
   * board per person), via `views_scoped_surface_uniq_idx` (0166, 0573).
   * Ordinary user boards carry no marker and are unconstrained.
   *
   * Access and the find live in `resolveScopedSurface`
   * (`services/whiteboards/scoped-board.ts`): the space must be readable, the
   * project visible; session is ephemeral and lives in `metadata.sessionId`.
   *
   * FIXES the bug where a whiteboard showed nothing under a project lens: the
   * caller now resolves/creates a project-scoped board instead of dereferencing a
   * workspace-only id that doesn't exist for that lens.
   */
  resolveScopedSurface: protectedProcedure
    .input(
      z.object({
        type: z.string().min(1),
        workspaceId: z.string().uuid().optional(),
        projectId: z.string().uuid().optional(),
        sessionId: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      // ONE resolver (`services/whiteboards/scoped-board.ts`), shared with
      // Hub `POST /boards/resolve` and the place door by place. This door
      // keeps making the surface on visit (the desktop app and the web canvas
      // rely on it); a lazy read is the Hub door's `create: false`.
      try {
        return await resolveScopedSurface({
          userId: ctx.userId,
          type: input.type,
          place: boardPlaceOf(input),
          sessionId: input.sessionId ?? null,
        });
      } catch (err) {
        if (err instanceof ScopedBoardError) {
          throw new TRPCError({
            code:
              err.reason === "forbidden"
                ? "FORBIDDEN"
                : err.reason === "not_found"
                  ? "NOT_FOUND"
                  : "CONFLICT",
            message: err.message,
          });
        }
        throw err;
      }
    }),

  /**
   * Get view with content
   */
  get: protectedProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        // Default true keeps the existing wire. Compact /open only needs
        // metadata and must not pull MinIO / document_versions.
        includeContent: z.boolean().optional().default(true),
      })
    )
    .query(async ({ input, ctx }) => {
      const view = await db.query.views.findFirst({
        where: eq(views.id, input.id),
      });

      if (!view) {
        throw new TRPCError({ code: "NOT_FOUND", message: "View not found" });
      }

      await assertViewAccess(view, ctx.userId, "read");

      // Load content: whiteboards from MinIO (canonical), others from document_versions
      let content = {};
      if (input.includeContent !== false && view.documentId) {
        const doc = await db.query.documents.findFirst({
          columns: { workingState: false },
          where: eq(documents.id, view.documentId),
        });

        if (doc?.storageKey && view.type === "whiteboard") {
          // Whiteboard: MinIO is canonical source (Yjs writeState saves here)
          try {
            const buffer = await storage.downloadBuffer(doc.storageKey);
            content = JSON.parse(buffer.toString("utf-8"));
          } catch {
            content = {};
          }
        } else {
          // Other view types: load from document_versions
          const latestVersion = await db.query.documentVersions.findFirst({
            where: eq(documentVersions.documentId, view.documentId),
            orderBy: [desc(documentVersions.version)],
          });
          if (latestVersion) {
            try {
              content = JSON.parse(latestVersion.content);
            } catch {
              content = {};
            }
          }
        }
      }

      return { view, content };
    }),

  /**
   * Execute view query and return entities
   */
  execute: protectedProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        projectId: z.string().uuid().optional(),
        /**
         * EPHEMERAL filters: when present, they REPLACE the view's stored
         * `query.filters` for this execution only — nothing is persisted.
         * The client holds the full effective set (starting from the stored
         * filters) and sends it; "Save to view" is a separate `views.update`.
         * Scope, lens and access are unchanged: filters only narrow within them.
         * Validated in the handler against the stored filters
         * (`resolveViewFiltersOrThrow`), so an old stored row the client
         * echoes back cannot fail the run.
         */
        filters: z.array(z.unknown()).optional(),
        /**
         * EPHEMERAL page: when present, they replace the stored query's
         * `limit` / `offset` for this execution only (the stored pair is
         * pagination, not part of what the view shows). `hasMore` in the
         * answer says whether a next page exists.
         */
        limit: z.number().int().min(1).max(VIEW_EXECUTE_MAX_LIMIT).optional(),
        offset: z.number().int().min(0).max(VIEW_EXECUTE_MAX_OFFSET).optional(),
        /**
         * `false`: the rows without the relations between them (the lean
         * answer a frame's view tile reads: about 37% of a 100-row page was
         * relations no tile draws, report 1eb818d9 #13). Not read is not
         * empty: the answer then carries NO `relations` key. Default: read.
         */
        includeRelations: z.boolean().optional(),
        /**
         * NARROW, never replace (frame contract 54, plan dedcc7ab): a host's
         * search and filters ANDed onto the view's RESOLVED filters (stored,
         * or the ephemeral `filters` above) inside the same access scope. They
         * can only remove rows; the stored filters are never dropped, and no
         * scope, lens or visibility condition is touched. `search` is a
         * literal text match on title or preview (wildcards escaped).
         */
        narrow: z
          .object({
            search: z.string().trim().min(1).max(200).optional(),
            filters: ViewFiltersSchema.max(10).optional(),
          })
          .optional(),
      })
    )
    .query(async ({ input, ctx }) => {
      const view = await db.query.views.findFirst({
        where: eq(views.id, input.id),
      });

      if (!view) {
        throw new TRPCError({ code: "NOT_FOUND", message: "View not found" });
      }
      await assertViewAccess(view, ctx.userId, "read");

      const category = getViewCategory(view.type);

      // Canvas views: Return document content
      if (category === "canvas") {
        let content = {};
        if (view.documentId) {
          const latestVersion = await db.query.documentVersions.findFirst({
            where: eq(documentVersions.documentId, view.documentId),
            orderBy: [desc(documentVersions.version)],
          });
          if (latestVersion) {
            try {
              content = JSON.parse(latestVersion.content);
            } catch {
              content = {};
            }
          }
        }

        return { view, content, entities: [], relations: [] };
      }

      // Structured views: Execute query from new query structure
      if (!view.scopeProfileIds || view.scopeProfileIds.length === 0) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "View is missing scopeProfileIds — set them when creating the view (the profile scope determines which entities the view queries).",
        });
      }

      // NEW: Use consolidated query structure
      const query = (view.query as EntityQuery) || {};
      const {
        filters: storedFilters = [],
        sorts = [],
        search,
        limit: storedLimit = 100,
        offset: storedOffset = 0,
      } = query;
      // A stored pair predates the zod door (JSONB): read as a whole number,
      // so `limit + 1` below is arithmetic, never string concatenation.
      const whole = (v: unknown, fallback: number) => {
        const n = Number(v);
        return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : fallback;
      };
      const limit = input.limit ?? whole(storedLimit, 100);
      const offset = input.offset ?? whole(storedOffset, 0);

      // Hidden fields (team roles, step 5): a view that sorts or groups by a
      // field hidden from the viewer is refused, named (the order and the
      // groups would tell the value). Its filters are refused at compile.
      const viewerMask = getRequestViewerMask();
      if (viewerMask) {
        const ordered = [
          ...(sorts as SortRule[]).map((s) => ({
            field: s.field,
            act: "sort by",
          })),
          ...(typeof (query as { groupBy?: unknown }).groupBy === "string"
            ? [
                {
                  field: (query as { groupBy: string }).groupBy,
                  act: "group by",
                },
              ]
            : []),
        ].filter((o) => typeof o.field === "string");
        if (ordered.length > 0) {
          const kinds = (
            await db
              .select({ slug: profiles.slug })
              .from(profiles)
              .where(inArray(profiles.id, view.scopeProfileIds))
          ).map((r) => r.slug);
          for (const { field, act } of ordered)
            assertFieldVisible(
              viewerMask,
              kinds,
              field.startsWith("properties.")
                ? field.slice("properties.".length)
                : field,
              act
            );
        }
      }

      // Ephemeral filters (input) replace the stored ones for this run. Stored
      // rows predate the zod door: they are REPAIRED into the grammar where
      // the meaning is unambiguous, and what cannot be repaired is dropped,
      // logged and returned as `droppedFilters` — one old row never fails
      // the whole view.
      const { filters: resolvedFilters, dropped: droppedFilters } =
        input.filters
          ? resolveViewFiltersOrThrow(input.id, input.filters, storedFilters)
          : sanitizeStoredViewFilters(storedFilters);
      if (!input.filters) warnDroppedFilters(input.id, droppedFilters);
      // The host's narrow is APPENDED to what resolved (compileFilters ANDs
      // the list): the stored filters stay, the narrow only removes rows.
      const filters: ViewFilter[] = [
        ...(resolvedFilters ?? []),
        ...(input.narrow?.filters ?? []),
      ];

      const conditions: any[] = [];

      const lensWorkspaceId = view.workspaceId ?? null;
      // A PROJECT-PINNED view (W2a) narrows to its project whatever the input
      // says; an input projectId can only narrow further (both are ANDed). A pin
      // made by SHARING narrows only who the share admits (`viewPinFor`).
      const pinnedProjectId = await viewPinFor(view, ctx.userId);
      // Pinned + no workspace ⇒ the caller's FULL visible access narrowed to
      // the project (a project spans workspaces) — the same rule as
      // `entities.list` with a project lens (entities/read.ts). Without a pin,
      // a null-workspace view stays pod-personal.
      const projectWide = pinnedProjectId !== null && lensWorkspaceId === null;
      const facetVisibilityScope = await resolveFacetVisibilityScope(
        ctx.userId,
        projectWide ? undefined : lensWorkspaceId
      );
      // includePodWide MUST be true: pod-scoped entities (person/company and any
      // profile whose entityScope is 'pod') live with workspaceId IS NULL and are
      // visible in EVERY workspace. A workspace-scoped view narrows to its own
      // workspace AND those pod-wide rows (owner floor applies); the view's
      // kind/facet scopeCondition below narrows further. Hardcoding false dropped
      // every pod-wide person/company from every workspace view post-cutover.
      conditions.push(
        lensWorkspaceId
          ? entityLensWhereForViews(ctx.userId, lensWorkspaceId, true)
          : entityLensWhereForViews(
              ctx.userId,
              projectWide ? undefined : null,
              true
            )
      );
      // THE listing rule (probe + demo rows). A project lens — the view's pin
      // or the caller's — is the demo toggle: a demo project's view shows it.
      conditions.push(
        listableEntityWhere({
          projectLens: [pinnedProjectId, input.projectId].filter(
            (p): p is string => !!p
          ),
        })
      );

      // LIVE SET — a List built from a Library group names its container
      // (`config.membersOf`): it shows the container's CURRENT members (a
      // `parent_of` edge each), so a rebuild that attaches a new member grows
      // the List without editing it. It SUPERSEDES the fixed set below (the
      // members the List was born with), which would otherwise freeze it.
      // ANDed with the floor above — it only narrows.
      const membersOf = readMembersOf(view.config);
      if (membersOf) {
        conditions.push(membersOfWhere(entities.id, membersOf));
      }

      // FIXED SET — a view created over named things (`query.entityIds`, e.g.
      // an import group's List) shows exactly those, never more. ANDed with
      // the floor above, so a stored id the caller cannot see stays hidden.
      // An explicit empty set shows nothing (it is not "no constraint").
      if (!membersOf && Array.isArray(query.entityIds)) {
        const fixedIds = query.entityIds.filter(
          (id): id is string => typeof id === "string" && id.length > 0
        );
        conditions.push(
          fixedIds.length > 0 ? inArray(entities.id, fixedIds) : sql`false`
        );
      }

      // Project lens — the view's pin and/or the input's; each only narrows
      // (the `belongs_to_project` predicate, ANDed with the floor above).
      for (const projectId of new Set(
        [pinnedProjectId, input.projectId].filter((p): p is string => !!p)
      )) {
        conditions.push(projectLensWhere(entities.id, projectId));
      }

      // Filter by scope profiles — polymorphic (Kind + Facets). A scope id can
      // name either a primary `kind` (match entities.profileId) or an
      // attachable `role`/facet (match via facetRoleExists). `convertToFacet`
      // flips profile_kind in place, so the same stored scopeProfileIds must
      // resolve to the same entities before and after conversion — hence the
      // per-id kind lookup + polymorphic helper rather than a blanket
      // inArray(entities.profileId, …). The facet branch is lensed by the
      // view's own owner (ctx.userId) + workspace (lensWorkspaceId).
      // Whose status a `status` / `statusCategory` filter reads: a role in
      // the scope reads its facet (under the scope's own lens), a kind the
      // entity column (`StatusFilterSubject`).
      let statusSubject: StatusFilterSubject | undefined;
      if (view.scopeProfileIds && view.scopeProfileIds.length > 0) {
        const scopeProfiles = await db.query.profiles.findMany({
          where: inArray(profiles.id, view.scopeProfileIds),
          columns: { id: true, profileKind: true },
        });
        const scopeCondition = profileScopeConditions(
          db,
          scopeProfiles,
          facetVisibilityScope
        );
        // All scope ids resolved to nothing (deleted profiles) → match no rows
        // rather than leaving the scope unfiltered.
        conditions.push(scopeCondition ?? pgSql`false`);
        const roleIds = scopeProfiles
          .filter((p) => p.profileKind === "role")
          .map((p) => p.id);
        const kindIds = scopeProfiles
          .filter((p) => p.profileKind !== "role")
          .map((p) => p.id);
        if (roleIds.length > 0) {
          statusSubject = {
            roleProfileIds: roleIds,
            facetScope: facetVisibilityScope,
            ...(kindIds.length > 0
              ? { kindScope: inArray(entities.profileId, kindIds) }
              : {}),
          };
        }
      }

      // Pre-resolve property definitions (avoid N+1), scoped to the
      // calling workspace's lens so other workspaces' overlays don't leak
      // into this view's compiled filters / column defaults.
      const dbInstance = await getDb();
      const propertyMerging = new PropertyMergingService(dbInstance);
      const mergedProperties =
        await propertyMerging.mergePropertiesFromProfiles(
          view.scopeProfileIds,
          dbInstance,
          lensWorkspaceId
        );

      // Build property metadata map (def IDs + indexed flag) for the
      // filter compiler — one merge, no double work in compileFilter.
      const propertyMetaMap = new Map<
        string,
        { propertyDefIds: string[]; indexed: boolean }
      >();
      for (const [slug, prop] of mergedProperties) {
        propertyMetaMap.set(slug, {
          propertyDefIds: prop.propertyDefIds,
          indexed: prop.indexed,
        });
      }

      // Apply custom filters (using ViewFilterCompiler with multi-profile support)
      if (filters && filters.length > 0) {
        const filterCompiler = new ViewFilterCompiler(dbInstance);
        try {
          const compiledFilters = await filterCompiler.compileFilters(
            // A day relative to today is the viewer's day, in their zone.
            await withReaderDays(filters, ctx.userId),
            view.scopeProfileIds,
            propertyMetaMap,
            ctx.workspaceId,
            statusSubject,
            relationFilterFloor(ctx.userId)
          );

          if (compiledFilters) {
            conditions.push(compiledFilters);
          }
        } catch (error) {
          throw new TRPCError({
            // A hidden field is a refusal, not a bad filter (team roles, step 5).
            code: isHiddenFieldError(error) ? "FORBIDDEN" : "BAD_REQUEST",
            message: error instanceof Error ? error.message : "Invalid filter",
            cause: error,
          });
        }
      }

      // Apply full-text search
      if (search) {
        conditions.push(
          sql`(${entities.title} ILIKE ${`%${search}%`} OR ${entities.preview} ILIKE ${`%${search}%`})`
        );
      }
      // The host's search: its OWN condition next to the stored one (both
      // ANDed), escaped so "50%" matches literally.
      if (input.narrow?.search) {
        const narrowed = `%${escapeLikePattern(input.narrow.search)}%`;
        conditions.push(
          sql`(${entities.title} ILIKE ${narrowed} OR ${entities.preview} ILIKE ${narrowed})`
        );
      }

      // Build order by clauses with STRICT validation
      const orderByClause: any[] = [];
      if (sorts && sorts.length > 0) {
        for (const sort of sorts as SortRule[]) {
          // STRICT POLICY: Validate sort field
          if (sort.field.startsWith("properties.")) {
            const propertySlug = sort.field.split(".")[1];
            const property = mergedProperties.get(propertySlug);

            if (!property) {
              throw new TRPCError({
                code: "BAD_REQUEST",
                message: `Property "${propertySlug}" not found in scope profiles`,
              });
            }

            // STRICT: Must be indexed
            if (!property.indexed) {
              throw new TRPCError({
                code: "BAD_REQUEST",
                message: `Cannot sort by "${propertySlug}" - not indexed. Only indexed properties or core fields can be sorted.`,
              });
            }

            // STRICT: Must exist in all profiles
            if (property.profiles.length !== view.scopeProfileIds.length) {
              throw new TRPCError({
                code: "BAD_REQUEST",
                message: `Cannot sort by "${propertySlug}" - property not present in all scope profiles. Sort requires property to exist in all profiles.`,
              });
            }
          }

          const sortClause = buildSortClause(sort);
          if (sortClause) {
            orderByClause.push(sortClause);
          }
        }
      }

      // Execute query
      let fetchedEntities = await db
        .select()
        .from(entities)
        .where(and(...conditions))
        .orderBy(
          ...(orderByClause.length > 0
            ? orderByClause
            : [desc(entities.createdAt)]),
          // A unique last key: rows that tie on the sort (one import shares
          // one created_at) keep one order, so no page skips or repeats them.
          asc(entities.id)
        )
        // One row past the page: it says whether a next page exists, and
        // is never returned.
        .limit(limit + 1)
        .offset(offset);
      const hasMore = fetchedEntities.length > limit;
      if (hasMore) fetchedEntities = fetchedEntities.slice(0, limit);

      // Apply manual ordering if present (from metadata)
      const metadata = view.metadata as ViewMetadata | undefined;
      const entityOrders = metadata?.entityOrders;
      if (entityOrders && Object.keys(entityOrders).length > 0) {
        fetchedEntities = fetchedEntities.sort((a, b) => {
          const aOrder = entityOrders[a.id] ?? Infinity;
          const bOrder = entityOrders[b.id] ?? Infinity;
          return aOrder - bOrder;
        });
      }

      const facetSlugsByEntity = await loadFacetSlugsBatch(
        db,
        fetchedEntities.map((entity) => entity.id),
        facetVisibilityScope
      );
      const annotatedEntities = fetchedEntities.map((entity) => ({
        ...entity,
        facetSlugs: facetSlugsByEntity.get(entity.id) ?? [],
      }));

      // The relations BETWEEN the page's rows (unless the caller asked the
      // lean page). Both ends in the page, so both ends are rows the reader's
      // floor already returned: a relation from a row to something the
      // reader cannot read (its id, kind, type, metadata, space, author)
      // never leaves here (finding cc957f47; it was `source OR target`).
      const entityIds = fetchedEntities.map((e) => e.id);
      const withRelations = input.includeRelations !== false;
      const fetchedRelations =
        withRelations && entityIds.length > 0
          ? await db
              .select()
              .from(relations)
              .where(
                and(
                  inArray(relations.sourceEntityId, entityIds),
                  inArray(relations.targetEntityId, entityIds),
                  liveRelationWhere()
                )
              )
          : [];

      // Compute default columns from scope profiles
      const defaultColumnsService = new ViewDefaultColumnsService();
      const defaultColumns = defaultColumnsService.computeTableColumns(
        mergedProperties,
        view.scopeProfileIds.length
      );

      // Apply column overrides from config
      const config = (view.config as Record<string, unknown>) || {};
      const finalColumns = defaultColumnsService.applyColumnOverrides(
        defaultColumns,
        {
          hiddenColumns: config.hiddenColumns as string[] | undefined,
          visibleColumns: config.visibleColumns as string[] | undefined,
          columnOrder: config.columnOrder as string[] | undefined,
          columnWidths: config.columnWidths as
            Record<string, number> | undefined,
        }
      );

      return {
        view,
        query,
        config: view.config || {},
        entities: annotatedEntities,
        ...(withRelations ? { relations: fetchedRelations } : {}),
        columns: finalColumns,
        // Filters that did not apply (stored rows outside the grammar). A
        // dropped filter WIDENS the result, so a surface must say so.
        droppedFilters,
        // A next page exists (`offset + limit` onward).
        hasMore,
      };
    }),

  /**
   * Save view content
   */
  save: protectedProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        content: z.any(),
        metadata: z.record(z.string(), z.any()).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const view = await db.query.views.findFirst({
        where: eq(views.id, input.id),
      });

      if (!view) {
        throw new TRPCError({ code: "NOT_FOUND", message: "View not found" });
      }
      // `metadata` here REPLACES the row's (it holds what makes a board the
      // project's): only the content alone is open to a board's members.
      await assertViewAccess(
        view,
        ctx.userId,
        input.metadata ? "write" : "write-content"
      );
      // Validate content structure
      const parseResult = ViewContentSchema.safeParse(input.content);
      if (!parseResult.success) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Invalid view content structure",
          cause: parseResult.error,
        });
      }

      // Ensure content category matches view type
      const expectedCategory = getViewCategory(view.type);
      if (parseResult.data.category !== expectedCategory) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `View type '${view.type}' requires '${expectedCategory}' content, got '${parseResult.data.category}'`,
        });
      }

      // Save content to storage + create version snapshot
      if (view.documentId) {
        const doc = await db.query.documents.findFirst({
          columns: { workingState: false },
          where: eq(documents.id, view.documentId),
        });

        const contentStr = JSON.stringify(input.content);

        // Whiteboards: always push to MinIO (canonical source for Yjs)
        if (doc?.storageKey && view.type === "whiteboard") {
          await storage.upload(
            doc.storageKey,
            Buffer.from(contentStr, "utf-8"),
            { contentType: "application/json" }
          );
        }

        const newVersion = (doc?.currentVersion || 0) + 1;
        const versionId = randomUUID();
        const snapshot = await uploadDocumentVersionSnapshot({
          userId: ctx.userId,
          documentId: view.documentId,
          versionId,
          documentType: doc?.type ?? view.type,
          mimeType: doc?.mimeType || "application/json",
          content: contentStr,
        });

        await db.insert(documentVersions).values({
          id: versionId,
          documentId: view.documentId,
          version: newVersion,
          ...storedVersionValues(snapshot),
          author: "user",
          authorId: ctx.userId,
          message: "Manual save",
        });

        await db
          .update(documents)
          .set({
            currentVersion: newVersion,
            lastSavedVersion: newVersion,
            updatedAt: new Date(),
          })
          .where(eq(documents.id, view.documentId));
      }

      // Update view metadata
      if (input.metadata) {
        await db
          .update(views)
          .set({
            metadata: metadataKeepingSharePin(input.metadata),
            updatedAt: new Date(),
          })
          .where(eq(views.id, input.id));
      }

      return { success: true };
    }),
  /**
   * Update view metadata (Synchronous: Direct DB update)
   */
  update: protectedProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        name: z.string().min(1).max(100).optional(),
        description: z.string().optional(),
        // NEW: Scope profiles
        scopeProfileIds: z.array(z.string().uuid()).optional(),
        scopeMode: z.enum(["explicit", "observed"]).optional(),
        // NEW: Consolidated query
        query: z
          .object({
            // Validated in the handler against the view's STORED filters
            // (`resolveViewFiltersOrThrow`): the ONE grammar for new filters,
            // repair-or-drop for stored rows that predate it.
            filters: z.array(z.unknown()).optional(),
            sorts: z.array(z.any()).optional(),
            search: z.string().optional(),
            limit: z.number().optional(),
            offset: z.number().optional(),
            groupBy: z.string().optional(),
          })
          .optional(),
        // NEW: Render config (overrides only)
        config: z.record(z.string(), z.any()).optional(),
        // NEW: Embedded view IDs (for composite views)
        embeddedViewIds: z.array(z.string().uuid()).optional(),
        // NEW: Schema snapshot
        schemaSnapshot: z.record(z.string(), z.any()).optional(),
        snapshotUpdatedAt: z.date().optional(),
        // Optional metadata patch — MERGED onto the existing view metadata
        // (e.g. { userAuthored: true } when the user first edits a generated
        // default bento). Never replaces the whole metadata object.
        metadata: z.record(z.string(), z.any()).optional(),
        // View type (for switching between types)
        // Uses ViewTypeEnum from @synap-core/types for single source of truth
        type: ViewTypeEnum.optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      if (input.name) input.name = decodeHtmlEntities(input.name);
      const view = await db.query.views.findFirst({
        where: eq(views.id, input.id),
      });

      if (!view) {
        throw new TRPCError({ code: "NOT_FOUND", message: "View not found" });
      }
      await assertViewAccess(view, ctx.userId, "write");

      let droppedFilters: DroppedViewFilter[] = [];
      if (input.query?.filters) {
        const resolved = resolveViewFiltersOrThrow(
          input.id,
          input.query.filters,
          (view.query as { filters?: unknown } | null)?.filters
        );
        input.query.filters = resolved.filters;
        droppedFilters = resolved.dropped;
      }

      // Workspace Home (metadata.homeScope === 'workspace') is editable only by admin/owner
      const metadata = (view.metadata as Record<string, unknown>) || {};
      if (view.workspaceId && metadata.homeScope === "workspace") {
        const member = await getWorkspaceMembership(
          db,
          view.workspaceId,
          ctx.userId
        );
        const role = member?.role;
        if (role !== "admin" && role !== "owner")
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "Only workspace admins can edit the workspace Home",
          });
      }

      // Validate config against view type schema (use input.type or existing view.type)
      const viewType = input.type || view.type;
      if (input.config) {
        const validation = validateViewConfig(viewType, input.config);
        if (!validation.valid) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: describeViewConfigErrors(validation.errors),
            cause: validation.errors,
          });
        }
        assertValidRendererRef(input.config);
      }
      // A pipeline draws its kind's declared lifecycle: an update that writes
      // its config, or turns a view into a pipeline, is held to the same rule
      // as create (the config it will have: the new one, else the stored one).
      if (viewType === "pipeline" && (input.config || input.type)) {
        await assertPipelineHasLifecycle(
          (input.config ?? view.config) as Record<string, unknown> | undefined,
          view.workspaceId
        );
      }

      // Direct DB update via ViewRepository: the write and its fact commit
      // together (durable events W-d2).
      const dbInstance = await getDb();
      const eventRepo = eventRepository;

      const echoes = holdEchoes(eventRepo);
      const fact = viewFactReceipt(ctx, view.workspaceId);
      const { updatedView, owed } = await dbInstance.transaction(async (tx) => {
        const viewRepo = new ViewRepository(tx, echoes.repo);
        const row = await viewRepo.update(
          input.id,
          {
            name: input.name,
            type: input.type,
            description: input.description,
            scopeProfileIds: input.scopeProfileIds,
            scopeMode: input.scopeMode,
            // The update door does not take `entityIds`: a fixed-set view keeps
            // its members across a filter/sort edit instead of silently
            // widening to the whole kind.
            query: input.query
              ? ({
                  ...(Array.isArray(
                    (view.query as { entityIds?: unknown } | null)?.entityIds
                  )
                    ? {
                        entityIds: (view.query as { entityIds: unknown[] })
                          .entityIds,
                      }
                    : {}),
                  ...input.query,
                } as Record<string, unknown>)
              : undefined,
            config: input.config as Record<string, unknown> | undefined,
            embeddedViewIds: input.embeddedViewIds,
            schemaSnapshot: input.schemaSnapshot as
              Record<string, unknown> | undefined,
            snapshotUpdatedAt: input.snapshotUpdatedAt,
            // Merge the metadata patch onto existing metadata (never replace).
            metadata: input.metadata
              ? (metadataKeepingSharePin({
                  ...metadata,
                  ...input.metadata,
                }) as unknown as Record<string, unknown>)
              : undefined,
          },
          ctx.userId,
          fact
        );
        const owedFact = await oweEvent(tx, {
          ...owedOf(fact),
          subjectType: "view",
          action: "update",
          subjectId: input.id,
          userId: ctx.userId,
          workspaceId: view.workspaceId ?? null,
          data: {
            id: input.id,
            name: input.name || view.name,
          },
          delivery: "full",
        });
        return { updatedView: row, owed: owedFact };
      });
      await echoes.flush();

      // The echo flushed above IS the fact's one events row (the owed id).

      // Side-effects (search indexing, webhooks): the owed fact's delivery.
      await dispatchOwed(owed);

      return {
        status: "updated",
        message: "View updated",
        view: updatedView,
        // Stored filters the grammar could not repair, removed by this save.
        droppedFilters,
      };
    }),

  /**
   * Update view content (Synchronous: Direct DB update with Yjs broadcast)
   */
  updateContent: protectedProcedure
    .input(
      z.object({
        viewId: z.string().uuid(),
        store: z.record(z.string(), z.unknown()).optional(),
        elements: z.array(z.unknown()).optional(),
        embeddedEntities: z.array(z.string().uuid()).optional(),
        /** The content FORMAT version: always 1 (it protects nothing). */
        version: z.number().int().positive(),
        /**
         * Optimistic concurrency: the board's `contentVersion` as the caller
         * read it (`synap_read_board`, Hub `GET /whiteboards/:id/scene`). When
         * given, a board that changed since is refused (CONFLICT, with the
         * current version), never overwritten.
         */
        baseContentVersion: z.string().min(1).max(64).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const view = await db.query.views.findFirst({
        where: eq(views.id, input.viewId),
      });

      if (!view) {
        throw new TRPCError({ code: "NOT_FOUND", message: "View not found" });
      }

      await assertViewAccess(view, ctx.userId, "write-content");

      if (input.baseContentVersion !== undefined) {
        await assertBoardUnchanged(view, input.baseContentVersion);
      }

      // Ensure this is a canvas view
      const expectedCategory = getViewCategory(view.type);
      if (expectedCategory !== "canvas") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `View type '${view.type}' does not support content updates`,
        });
      }

      // Prepare content to save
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

      // Save content to storage + create version snapshot
      let doc = null;
      let newVersion = 0;
      if (view.documentId) {
        doc = await db.query.documents.findFirst({
          columns: { workingState: false },
          where: eq(documents.id, view.documentId),
        });

        const contentStr = JSON.stringify(content);

        // Whiteboards: always push to MinIO (canonical source for Yjs)
        if (doc?.storageKey && view.type === "whiteboard") {
          await storage.upload(
            doc.storageKey,
            Buffer.from(contentStr, "utf-8"),
            { contentType: "application/json" }
          );
        }

        newVersion = (doc?.currentVersion || 0) + 1;
        const versionId = randomUUID();
        const snapshot = await uploadDocumentVersionSnapshot({
          userId: ctx.userId,
          documentId: view.documentId,
          versionId,
          documentType: doc?.type ?? view.type,
          mimeType: doc?.mimeType || "application/json",
          content: contentStr,
        });

        await db.insert(documentVersions).values({
          id: versionId,
          documentId: view.documentId,
          version: newVersion,
          ...storedVersionValues(snapshot),
          author: "user",
          authorId: ctx.userId,
          message: "Content update",
        });

        await db
          .update(documents)
          .set({
            currentVersion: newVersion,
            lastSavedVersion: newVersion,
            updatedAt: new Date(),
          })
          .where(eq(documents.id, view.documentId));
      }

      let broadcastSuccess = false;
      try {
        if (ctx.socketIO && doc) {
          const roomId = `whiteboard-${view.documentId}`;
          const presenceNamespace = ctx.socketIO.of("/presence");
          presenceNamespace.to(`view:${roomId}`).emit("yjs:reload", {
            viewId: view.id,
            documentId: view.documentId,
            version: newVersion, // Use the new version we just set
            timestamp: Date.now(),
          });
          broadcastSuccess = true;
        }
      } catch (error) {
        console.warn(
          "[views.updateContent] Failed to broadcast reload:",
          error
        );
      }

      const { boardContentVersion } =
        await import("../services/whiteboards/board-scene.js");
      return {
        success: true,
        viewId: view.id,
        version: newVersion, // Return the new version
        // The board's content version now: the base of the next write.
        contentVersion: boardContentVersion(input.store ?? {}),
        broadcastSuccess,
        status: "updated",
      };
    }),

  /**
   * Delete view (Synchronous: Direct DB delete)
   */
  delete: protectedProcedure
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ input, ctx }) => {
      const view = await db.query.views.findFirst({
        where: eq(views.id, input.id),
      });

      if (!view) {
        throw new TRPCError({ code: "NOT_FOUND", message: "View not found" });
      }
      // A project's own board is deleted by the project's owner or an admin,
      // whoever opened it (`utils/project-board.ts`): only there does the
      // delete reach a row the caller does not own. Every other view passes
      // its write floor AND stays owner-only: the repository deletes the
      // caller's own row, so a space writer gets "not found" for a
      // colleague's view (as before #2606).
      const projectBoard = isProjectBoard(view);
      if (projectBoard) {
        if (!(await isProjectBoardManager(ctx.userId, view))) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "Only the project's owner or an admin deletes its board",
          });
        }
        await assertTeamRoleMayWrite(ctx.userId, {
          subjectType: "view",
          action: "delete",
          workspaceId: view.workspaceId,
          data: { id: view.id },
        });
      } else {
        await assertViewAccess(view, ctx.userId, "delete");
      }

      // Delete view via ViewRepository
      const dbInstance = await getDb();
      // Shared singleton — a fresh EventRepository has no registered hooks, so
      // its emitCompleted() append would silently never reach the
      // realtime/materialization/sync hooks.
      const eventRepo = eventRepository;

      // The delete and its fact commit together (durable events W-d2).
      const echoes = holdEchoes(eventRepo);
      const fact = viewFactReceipt(ctx, view.workspaceId);
      const owed = await dbInstance.transaction(async (tx) => {
        // A project board: the row's owner scopes the delete, the caller
        // (its project's manager) is the actor. Any other view: the caller's
        // own row only.
        await new ViewRepository(tx, echoes.repo).delete(
          input.id,
          projectBoard ? view.userId : ctx.userId,
          ctx.userId,
          fact
        );
        // Copies of it sent to people stop with it.
        await revokeRows(
          tx,
          eq(resourceShares.resourceId, input.id),
          ctx.userId
        );
        return oweEvent(tx, {
          ...owedOf(fact),
          subjectType: "view",
          action: "delete",
          subjectId: input.id,
          userId: ctx.userId,
          workspaceId: view.workspaceId ?? null,
          data: { id: input.id },
          delivery: "full",
        });
      });
      await echoes.flush();

      // Also delete the associated document — through the ONE door, which removes
      // the row AND its storage objects. A bare `db.delete(documents)` here used to
      // orphan the board's entire tldraw snapshot in MinIO, plus every version blob
      // (the `document_versions` CASCADE drops the rows holding those keys first).
      // After the commit: a blob delete cannot roll back.
      if (view.documentId) {
        await deleteDocumentAndBlobs(view.documentId);
      }

      // The echo flushed above IS the fact's one events row (the owed id).

      // Side-effects (search de-index, webhooks): the owed fact's delivery.
      await dispatchOwed(owed);

      return { success: true, status: "deleted" };
    }),

  /**
   * Reorder entity in view (manual ordering)
   */
  reorderEntity: protectedProcedure
    .input(
      z.object({
        viewId: z.string().uuid(),
        entityId: z.string().uuid(),
        beforeEntityId: z.string().uuid().optional(),
        afterEntityId: z.string().uuid().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const view = await db.query.views.findFirst({
        where: eq(views.id, input.viewId),
      });

      if (!view) {
        throw new TRPCError({ code: "NOT_FOUND", message: "View not found" });
      }

      await assertViewAccess(view, ctx.userId, "write");

      // Get current entity orders
      const metadata = (view.metadata as ViewMetadata) || {};
      const entityOrders = metadata.entityOrders || {};

      // Calculate new order using fractional indexing
      let newOrder: number;

      if (input.beforeEntityId && input.afterEntityId) {
        const beforeOrder = entityOrders[input.beforeEntityId] ?? 0;
        const afterOrder = entityOrders[input.afterEntityId] ?? beforeOrder + 2;
        newOrder = (beforeOrder + afterOrder) / 2;
      } else if (input.beforeEntityId) {
        const beforeOrder = entityOrders[input.beforeEntityId] ?? 0;
        newOrder = beforeOrder + 1;
      } else if (input.afterEntityId) {
        const afterOrder = entityOrders[input.afterEntityId] ?? 1;
        newOrder = afterOrder / 2;
      } else {
        const maxOrder = Math.max(
          ...(Object.values(entityOrders) as number[]),
          0
        );
        newOrder = maxOrder + 1;
      }

      // Update entity order
      entityOrders[input.entityId] = newOrder;

      // Update view metadata
      await db
        .update(views)
        .set({
          metadata: metadataKeepingSharePin({ ...metadata, entityOrders }),
          updatedAt: new Date(),
        })
        .where(eq(views.id, input.viewId));

      return {
        success: true,
        newOrder,
      };
    }),

  /**
   * Get available columns for a view (from scope profiles)
   */
  getAvailableColumns: protectedProcedure
    .input(z.object({ id: z.string().uuid() }))
    .query(async ({ input, ctx }) => {
      const view = await db.query.views.findFirst({
        where: eq(views.id, input.id),
      });

      if (!view) {
        throw new TRPCError({ code: "NOT_FOUND", message: "View not found" });
      }

      await assertViewAccess(view, ctx.userId, "read");

      // Only structured views have columns
      if (getViewCategory(view.type) !== "structured") {
        return { columns: [] };
      }

      if (!view.scopeProfileIds || view.scopeProfileIds.length === 0) {
        return { columns: [] };
      }

      // Merge properties from scope profiles — through the calling
      // workspace's lens so default columns don't include another
      // workspace's overlay props.
      const dbInstance = await getDb();
      const propertyMerging = new PropertyMergingService(dbInstance);
      const mergedProperties =
        await propertyMerging.mergePropertiesFromProfiles(
          view.scopeProfileIds,
          dbInstance,
          ctx.workspaceId
        );

      // Compute default columns
      const defaultColumnsService = new ViewDefaultColumnsService();
      const columns = defaultColumnsService.computeTableColumns(
        mergedProperties,
        view.scopeProfileIds.length
      );

      return { columns };
    }),
});

/**
 * Build a sort clause from a SortRule
 */
function buildSortClause(sort: SortRule): SQL | null {
  const { field, direction } = sort;
  const isPropertyField = field.startsWith("properties.");

  if (isPropertyField) {
    const propertyKey = field.split(".")[1];
    const propertiesCol = entities.properties; // Use properties instead of metadata

    // Sort by JSON field text value
    return direction === "asc"
      ? sql`${propertiesCol}->>${propertyKey} ASC`
      : sql`${propertiesCol}->>${propertyKey} DESC`;
  } else {
    const entityColumns = getTableColumns(entities);
    if (field in entityColumns) {
      const column = entityColumns[field as keyof typeof entityColumns];
      return direction === "asc" ? asc(column) : desc(column);
    }
    return null;
  }
}
