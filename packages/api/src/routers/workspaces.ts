/**
 * Workspaces Router - Multi-user workspace management
 *
 * Handles:
 * - Workspace CRUD (synchronous)
 * - Member management (synchronous)
 * - Invitation system
 *
 * Thin(ner) barrel: the workspace-CRUD cluster (create/list/get/update/
 * setPrimarySurface/setIntelligenceService/delete/archive/admin*) stays
 * PHYSICALLY in this file — it owns the client-safe settings projection that
 * `__tripwires__/settings-projection.test.ts` reads straight out of this
 * source file. The membership+invite cluster (`workspaces/invites.ts`), the
 * workspace-definition engine (`workspaces/definition-engine.ts` —
 * createFromDefinition/reconcileFromDefinition/applyDefinition/
 * resetEntities), and the MCP-server config cluster
 * (`workspaces/mcp-servers.ts`) were extracted verbatim during
 * router-decomposition Wave 6 — no logic changed. `workspacesRouter` below
 * is assembled by explicit property reference, in the ORIGINAL key order, so
 * the generated `workspaces:` type in api-types stays byte-identical.
 */

import { doorMeta } from "../access/door-rule.js";
import { z } from "zod";
import {
  router,
  protectedProcedure,
  podAdminProcedure,
  credentialProcedure,
} from "../trpc.js";
import {
  db,
  eq,
  and,
  isNull,
  desc,
  workspaces,
  workspaceMembers,
  livePodMemberWhere,
  intelligenceServices,
  getDb,
  eventRepository,
  ProfileResolutionService,
  WorkspaceRepository,
  assertWorkspaceIdentityFree,
  WorkspaceMemberRepository,
  drizzleSql,
  projectWorkspaceSettings,
  type WorkspaceDefinitionInput,
  holdEchoes,
  getWorkspaceMembership,
} from "@synap/database";
import type { LayerTwoBody } from "../services/template-apply/index.js";
import { cpCatalogCache } from "@synap/database/schema";
import { resolveWorkspaceTemplate } from "../services/capabilities/resolve-workspace-template.js";
import { adminSpaceRow } from "../services/workspace-admin-row.js";
import { declaredHomeOf } from "../services/workspace-declared-home.js";
import { officialCatalogCondition } from "../services/capabilities/catalog-cache-query.js";
import {
  readTemplateStanding,
  type EnsureTemplateResult,
} from "../services/ensure-template.js";
import { grantWriteDenial } from "../utils/grant-write-check.js";
import { TRPCError } from "@trpc/server";
import {
  checkPermissionOrPropose,
  previewPermissionDecision,
  proposedMessageFor,
} from "../utils/permission-check.js";
import {
  isPodAdmin,
  materializePodAdminsIntoWorkspace,
} from "../utils/workspace-role.js";
import { findUnsafeAutoApproveEntries } from "@synap/governance-policy";
import {
  assertUnchangedSinceBase,
  bagEditBase,
  mergeBagOnBase,
  splitBase,
  type EditBase,
} from "../services/proposals/edit-base.js";
import { auditLog } from "../utils/audit-log.js";
import { assertPackageTierAccess } from "../utils/tier-check.js";
import { invalidCatalogDefinition } from "../services/package-updates/refusals.js";
import {
  dispatchOwed,
  getBoss,
  oweEvent,
  type OweExecutor,
  type OwedEvent,
} from "@synap/events";
import { storage } from "@synap/storage";
import { workspaceRuntimePrimarySurfaceSchema } from "../schemas/workspace-primary-surface.js";
import {
  identityIconSchema,
  visualIdentitySchema,
} from "../schemas/visual-identity.js";
import { assertPrimarySurfaceOpens } from "../services/workspace-primary-surface-check.js";
import { normalizeHealthIgnore } from "../services/space-contract/space-health.js";
import {
  applyExtensionSwitch,
  planExtensionSwitch,
  readSpaceExtensions,
} from "../services/extensions/switch.js";
import { readDefaultHome } from "../services/extensions/default-home.js";
import { spacesWithinRequestGrant } from "../utils/grant-spaces.js";
import { userVisibleWhere } from "../utils/user-visible-where.js";
import { applyWorkspaceStartPage } from "../services/workspace-start-page.js";
import { purgeWorkspaceOwingFacts } from "../services/workspace-purge.js";
import { logger, isPodReadableWorkspace } from "./workspaces/helpers.js";
import {
  SERVER_OWNED_WORKSPACE_SETTINGS_KEYS,
  stripServerOwnedSettings,
  stripServerOwnedSettingsLeaves,
} from "../connectors/server-owned-settings.js";
import { inviteProcedures } from "./workspaces/invites.js";
import { definitionEngineProcedures } from "./workspaces/definition-engine.js";
import {
  applyTemplateForTrpc,
  installTarget,
  templateDoorReply,
  type TemplateDoorReply,
  type TrpcTemplateApplyInput,
} from "./workspaces/template-door.js";
import { mcpServersProcedures } from "./workspaces/mcp-servers.js";
import { briefProcedures } from "./workspaces/brief.js";
import { listProjectsUsingWorkspace } from "../utils/project-workspace.js";
import { podVisibleWorkspaceWhere } from "../utils/user-visible-where.js";
import {
  canArchiveWorkspace,
  setWorkspaceArchived,
  type ArchivedAutomationRef,
} from "../utils/workspace-archive.js";
import { AccessContext } from "../access/index.js";
import { readSpaceStats } from "../services/workspace-stats.js";
import { readAdminSpaceOverview } from "../services/workspace-admin-overview.js";
import { listReadableWorkspaces } from "../services/workspaces/readable-workspaces.js";

export { isPodReadableWorkspace } from "./workspaces/helpers.js";

/**
 * A space the person cannot see, a space the key's grant does not name and an
 * id that is nothing are ONE answer (no existence oracle): the person's floor
 * AND the key's grant, before anything else is said.
 */
async function assertSpaceVisible(
  workspaceId: string,
  userId: string
): Promise<void> {
  const [visible] =
    spacesWithinRequestGrant([workspaceId]).length > 0
      ? await db
          .select({ id: workspaces.id })
          .from(workspaces)
          .where(
            and(
              eq(workspaces.id, workspaceId),
              userVisibleWhere(workspaces.id, userId)
            )
          )
          .limit(1)
      : [];
  if (!visible) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Workspace not found" });
  }
}

const coreProcedures = {
  create: protectedProcedure
    .input(
      z.object({
        name: z.string().trim().min(1).max(100),
        description: z.string().optional(),
        settings: z.record(z.string(), z.unknown()).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const { randomUUID } = await import("crypto");
      const workspaceId = randomUUID();
      // Server-owned keys (controlPlane, nango, the template identity and
      // install state) are never client-writable. Every read below is of what
      // is STORED: a template identity is set by the ONE template apply
      // (`createFromDefinition` / `installFromCatalog` / the Hub apply), never
      // by a settings blob — this door used to identity-check, tier-check and
      // init a `packageSlug` it then stripped, leaving a space with no
      // template and no default views.
      const settings = stripServerOwnedSettings(input.settings || {});

      // 0. Identity (0308): a name another ACTIVE space holds is a typed 409
      // BEFORE governance, never a proposal that could only fail on approval.
      // A typed name is never suffixed.
      await assertWorkspaceIdentityFree(db, {
        name: input.name,
        packageSlug: null,
      });

      const { spaceDoublesProject, placeDoubleReply } =
        await import("../services/projects/place-double.js");
      const doubles = await spaceDoublesProject(db, {
        userId: ctx.userId,
        name: input.name,
      });

      // 1. Permission check (no workspaceId yet → auto-granted for personal)
      const perm = await checkPermissionOrPropose({
        userId: ctx.userId,
        subjectType: "workspaces",
        action: "create",
        data: {
          id: workspaceId,
          name: input.name,
          description: input.description,
        },
      });

      if ("denied" in perm && perm.denied) {
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      }
      if ("granted" in perm && !perm.granted) {
        return {
          status: "proposed" as const,
          proposalId: perm.proposalId,
          message: "Workspace creation requires approval.",
          ...placeDoubleReply(doubles),
        };
      }

      // 3. Direct DB operation
      const dbConn = await getDb();
      // Shared singleton — a fresh EventRepository has no registered hooks, so
      // its emitCompleted() append would silently never reach the
      // realtime/materialization/sync hooks.
      const eventRepo = eventRepository;

      // The row, the creator's seat and the fact commit together (durable
      // events W-d2).
      const echoes = holdEchoes(eventRepo);
      const { created, owed } = await dbConn.transaction(async (tx) => {
        const row = await new WorkspaceRepository(tx, echoes.repo).create(
          {
            id: workspaceId,
            name: input.name,
            ownerId: ctx.userId,
            ...(input.description ? { description: input.description } : {}),
            settings,
          },
          ctx.userId
        );

        // 2b. Auto-add creator as owner member
        await new WorkspaceMemberRepository(tx, echoes.repo).add(
          {
            workspaceId,
            userId: ctx.userId,
            role: "owner",
          },
          ctx.userId
        );

        // The new space's own id: `automation-trigger-match` takes only a
        // workspace-scoped event, so without it a trigger on "Space created"
        // fired for template-made spaces (template-door.ts) and never here.
        const owedFact = await oweEvent(tx, {
          subjectType: "workspace",
          action: "create",
          subjectId: workspaceId,
          userId: ctx.userId,
          workspaceId,
          data: {},
          delivery: "full",
        });
        return { created: row, owed: owedFact };
      });
      await echoes.flush();

      // 2c. Materialize pod owner/admins so they can administer this workspace's
      // shared entities inline. GATED to pod_visible/pod_joinable ONLY — a
      // private workspace is skipped (materializing there would widen its
      // reads). Best-effort: on failure the 0217 backfill / next trigger
      // reconciles, and the creator's owner row (above) already stands.
      if (isPodReadableWorkspace(settings)) {
        try {
          await materializePodAdminsIntoWorkspace(workspaceId);
        } catch (err) {
          logger.warn(
            { err, workspaceId },
            "Failed to materialize pod admins into new pod-visible workspace (non-fatal)"
          );
        }
      }

      // 3. Audit log
      auditLog({
        subjectType: "workspaces",
        action: "create",
        phase: "completed",
        subjectId: workspaceId,
        userId: ctx.userId,
        data: {
          id: workspaceId,
          name: input.name,
          description: input.description,
        },
      });

      // 4. Side-effects: the owed fact's delivery.
      await dispatchOwed(owed);

      // 5. Enqueue workspace-init for default whiteboard/views/commands
      try {
        const boss = getBoss();
        await boss.send("workspace-init", {
          workspaceId,
          userId: ctx.userId,
          templateName: settings.templateName as string | undefined,
        });
      } catch (err) {
        console.warn(
          "[workspaces.create] Failed to enqueue workspace-init (non-fatal):",
          err
        );
      }

      // 6. Universal base defaults at birth (boot re-converges them).
      const { reconcileBaseDefaults } =
        await import("../services/template-apply/base-defaults.js");
      await reconcileBaseDefaults({ workspaceId, userId: ctx.userId });

      return {
        status: "created" as const,
        workspaceId: created.id,
        message: "Workspace created successfully.",
        ...placeDoubleReply(doubles),
      };
    }),

  /**
   * List user's workspaces
   *
   * Filters out soft-archived workspaces by default. Pass `includeArchived: true`
   * to surface them (e.g. for the pod admin "archived" tab).
   */
  list: protectedProcedure
    .input(
      z
        .object({
          includeArchived: z.boolean().default(false),
          /** When provided, only return workspaces whose settings.appId matches. */
          appId: z.string().optional(),
        })
        .optional()
    )
    .query(async ({ ctx, input }) => {
      // THE listing (members + pod-visible, archived left out): shared with
      // the ⌘K space rows, so both name the same spaces.
      const listed = await listReadableWorkspaces(ctx.userId, {
        includeArchived: input?.includeArchived === true,
      });
      const appIdFilter = input?.appId;

      return listed
        .filter(
          ({ workspace }) =>
            !appIdFilter ||
            ((workspace.settings ?? {}) as Record<string, unknown>).appId ===
              appIdFilter
        )
        .map(
          ({
            workspace,
            ...seat
          }): typeof workspace & {
            role?: string;
            joinedAt?: Date;
            accessKind?: "member" | "pod_visible";
          } => ({
            // Every row hydrates EVERY column, and a pod-visible row is read by
            // a NON-MEMBER: project the settings blob down to the client-safe
            // allowlist before it ships (credentials included otherwise).
            ...projectWorkspaceSettings(workspace),
            ...seat,
          })
        )
        .sort((a, b) => a.name.localeCompare(b.name));
    }),

  /**
   * Per-space size + activity (founder decisions 3B + 2C) — a SEPARATE lazy
   * read so the ~70 `workspaces.list` consumers never pay the GROUP BY; only
   * Settings → Spaces asks. One row per listable space: `entityCount`,
   * `lastActivityAt` (last entity change) and, on an archived space,
   * `pausedRuleCount` (what a restore leaves paused).
   *
   * A `protectedProcedure`, NOT `workspaceProcedure`: the latter refuses an
   * archived space outright. Archived rows appear only to the people who may
   * restore them (owner / pod admin) and carry COUNTS only — no content read
   * inside an archived space is opened. Definition + floor: `workspace-stats.ts`.
   */
  stats: protectedProcedure.query(async ({ ctx }) =>
    readSpaceStats(ctx.userId, AccessContext.from(ctx))
  ),

  /**
   * Whether the caller is a pod member — a single LIVE `pod_members`
   * existence lookup for `ctx.userId` (a removed person's row is not one).
   *
   * This is the CANONICAL pod-membership signal and the durable replacement for
   * the pod-admin-membership PROXY the CRM Operations nav derived from
   * `workspaces.list` (a pod member holds a member row on the `pod-admin` system
   * workspace). Exposed as a dedicated boolean procedure rather than folded into
   * `workspaces.list`: that endpoint returns a bare array consumed as an array by
   * ~30 call sites, so it cannot carry a top-level sibling boolean without
   * breaking all of them. Read-only, fail-closed (false when no row).
   */
  isPodMember: protectedProcedure.query(async ({ ctx }) => {
    const row = await db.query.podMembers.findFirst({
      where: livePodMemberWhere(ctx.userId),
      columns: { id: true },
    });
    return !!row;
  }),

  /**
   * Get workspace details
   */
  get: protectedProcedure
    .input(z.object({ id: z.string().uuid() }))
    .query(async ({ input, ctx }) => {
      const workspace = await db.query.workspaces.findFirst({
        where: eq(workspaces.id, input.id),
      });

      if (!workspace) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Workspace not found",
        });
      }

      // Check user has access
      const membership = await db.query.workspaceMembers.findFirst({
        where: and(
          eq(workspaceMembers.workspaceId, input.id),
          eq(workspaceMembers.userId, ctx.userId)
        ),
      });

      // Pod-visible read access through the ONE door (Sites W2): the setting
      // alone is not enough — a guest or an unknown principal is not a pod
      // reader. Only probed for a non-member.
      const podReadable =
        !membership &&
        !!(await db.query.workspaces.findFirst({
          where: and(
            eq(workspaces.id, input.id),
            podVisibleWorkspaceWhere(ctx.userId)
          ),
          columns: { id: true },
        }));

      if (!membership && !podReadable) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Access denied" });
      }

      if (workspace.archivedAt != null) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "This workspace has been archived.",
        });
      }

      // Additive INDEX: projects that use this workspace. Floored to projects
      // the caller can see. Not an ACL.
      const usedByProjectIds = await listProjectsUsingWorkspace(
        db,
        input.id,
        ctx.userId
      );

      if (!membership && podReadable) {
        return {
          ...projectWorkspaceSettings(workspace),
          role: "viewer",
          accessKind: "pod_visible",
          usedByProjectIds,
        };
      }
      if (!membership) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Access denied" });
      }

      // A read writes nothing. Default views are NOT auto-created — the
      // frontend renders views ephemerally.
      //
      // The default WHITEBOARD is NOT auto-created here anymore. Each place has
      // ONE canonical board (the pod's is one per person), resolved lazily by
      // the one resolver (`services/whiteboards/scoped-board.ts`, behind tRPC
      // `views.resolveScopedSurface` and Hub `POST /boards/resolve`) on first
      // open or first placement. Per-workspace auto-created boards produced a
      // graveyard of empty `isMain` boards the canonical door never reached.
      // The universal `base` defaults are NOT reconciled here any more: a READ
      // wrote on every call (founder decision 2, 2026-10-13). They converge at
      // birth and at boot (`template-apply/base-defaults.ts`).

      // Return workspace. A place's board is resolved lazily on first use
      // (the one resolver), not eagerly stamped here.
      return {
        ...projectWorkspaceSettings(workspace),
        role: membership.role,
        accessKind: "member",
        usedByProjectIds,
      };
    }),

  /**
   * Update workspace
   */
  update: protectedProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        name: z.string().trim().min(1).max(100).optional(),
        description: z.string().optional(),
        settings: z.record(z.string(), z.unknown()).optional(),
        /**
         * The base a PROPOSED edit was filed on (`services/proposals/edit-base`),
         * stamped by the gate and replayed by the `workspaces/update` executor:
         * the approval writes only the settings keys the edit changed, onto the
         * current bag, each only if it still holds its base. `__`: server-
         * stamped, never drawn on the review card.
         */
        __editBase: z.record(z.string(), z.string()).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      // The space as it stands: the base a proposal is filed on, and what an
      // approved one is checked against (lost update, P8).
      const existingSpace = await db.query.workspaces.findFirst({
        where: eq(workspaces.id, input.id),
        columns: { name: true, description: true, settings: true },
      });
      if (input.__editBase && existingSpace) {
        input.settings = workspaceEditOnBase(
          existingSpace,
          input,
          input.__editBase
        );
      }

      // 0. Reject an autoApproveFor grant that could silently auto-approve a
      // destructive action (delete/archive/purge). The decideAgentPolicy()
      // hard floor is the read-side backstop; this keeps the persisted
      // settings.aiGovernance.autoApproveFor itself honest.
      const autoApproveFor = (
        input.settings?.aiGovernance as Record<string, unknown> | undefined
      )?.autoApproveFor;
      if (Array.isArray(autoApproveFor)) {
        if (!autoApproveFor.every((entry) => typeof entry === "string")) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "settings.aiGovernance.autoApproveFor must be a string[]",
          });
        }
        const unsafe = findUnsafeAutoApproveEntries(autoApproveFor as string[]);
        if (unsafe.length > 0) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "settings.aiGovernance.autoApproveFor may not auto-approve " +
              "destructive actions (delete/archive/purge). Rejected entries: " +
              unsafe.join(", "),
          });
        }
      }

      // 0a. Visual identity (decision 8ec6b558): `settings.identity` is the
      // project's colour slot + icon, validated by the ONE shared schema
      // before governance, so a proposal can never carry a value the
      // approval would store unchecked. `null` clears it.
      if (input.settings && "identity" in input.settings) {
        const parsed = visualIdentitySchema
          .nullable()
          .safeParse(input.settings.identity);
        if (!parsed.success) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `settings.identity is invalid: ${parsed.error.issues
              .map((issue) => issue.message)
              .join("; ")}`,
          });
        }
      }

      // 0b. Identity (0308): a rename onto a name another ACTIVE space holds
      // is refused as a typed 409 BEFORE governance — never filed as a
      // proposal that could only fail on approval.
      if (input.name) {
        await assertWorkspaceIdentityFree(db, {
          name: input.name,
          excludeId: input.id,
        });
      }

      // 1. Permission check
      const perm = await checkPermissionOrPropose({
        userId: ctx.userId,
        workspaceId: input.id,
        subjectType: "workspaces",
        action: "update",
        data: {
          id: input.id,
          name: input.name,
          description: input.description,
          // What the review shows is what approval can write: never a
          // server-owned key (the replay strips them through this door).
          settings: input.settings
            ? stripServerOwnedSettings(
                projectWorkspaceSettings({ settings: input.settings }).settings
              )
            : undefined,
          ...(existingSpace
            ? {
                __editBase:
                  input.__editBase ?? workspaceEditBase(existingSpace, input),
              }
            : {}),
        },
      });

      if ("denied" in perm && perm.denied) {
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      }
      if ("granted" in perm && !perm.granted) {
        return {
          status: "proposed" as const,
          proposalId: perm.proposalId,
          message: "Workspace update requires approval.",
        };
      }

      // 2. Direct DB operation
      const dbConn = await getDb();
      // Shared singleton — a fresh EventRepository has no registered hooks, so
      // its emitCompleted() append would silently never reach the
      // realtime/materialization/sync hooks.
      const eventRepo = eventRepository;

      // CONTRACT PHASE (Governance Convergence): never persist the
      // `settings.aiGovernance.autoApproveFor` JSONB sub-key. Strip it from what
      // we store while preserving every OTHER aiGovernance dial (governanceMode,
      // proposalApprovalPolicy, navigationPermissions, …) and every other
      // setting. The auto-approve grant lives ONLY in `governance_rules`, which
      // is written through its own doors (the Governance › Rules editor /
      // `governanceRules.create`, agent provisioning, the agent-users PATCH) —
      // NEVER through this workspace-settings path.
      // Server-owned leaves (`devplane.localTerminalEnabled`) are dropped
      // here; the server-owned top-level keys are carried over by the
      // repository (`preserveSettingsKeys` below).
      let settingsToPersist = input.settings
        ? stripServerOwnedSettingsLeaves(input.settings)
        : input.settings;
      const aiGovIn = input.settings?.aiGovernance;
      if (settingsToPersist && aiGovIn && typeof aiGovIn === "object") {
        const aiGov = { ...(aiGovIn as Record<string, unknown>) };
        delete aiGov.autoApproveFor;
        settingsToPersist = { ...settingsToPersist, aiGovernance: aiGov };
      }

      // `update` REPLACES settings and clients only ever see a projection
      // without (or a stale copy of) the server-owned keys — controlPlane,
      // nango, the template install record: the repository drops them from
      // the blob and carries the STORED values over in the same statement, so
      // a round-trip can neither erase nor plant them, and their promoted
      // columns (package_slug, provisioning_*) are never nulled by a save that
      // omitted them.
      // The write and its fact commit together (durable events W-d2).
      const echoes = holdEchoes(eventRepo);
      const owed = await dbConn.transaction(async (tx) => {
        await new WorkspaceRepository(tx, echoes.repo).update(
          input.id,
          {
            name: input.name || undefined,
            // Blank clears (null); absent leaves it untouched.
            ...(input.description !== undefined
              ? { description: input.description.trim() || null }
              : {}),
            settings: settingsToPersist || undefined,
            preserveSettingsKeys: SERVER_OWNED_WORKSPACE_SETTINGS_KEYS,
          },
          ctx.userId
        );
        return oweEvent(tx, {
          subjectType: "workspace",
          action: "update",
          subjectId: input.id,
          userId: ctx.userId,
          workspaceId: input.id,
          data: {},
          delivery: "full",
        });
      });
      await echoes.flush();

      // Workspace overlay of per-kind AI posture changed → drop cached merges
      if (input.settings && "profileAiPosture" in input.settings) {
        ProfileResolutionService.invalidateAiPostureCache();
      }

      // NOTE: there is deliberately NO `syncAutoApproveRules` mirror here. Post
      // W1.1 the JSONB `autoApproveFor` is display-only and is stripped above,
      // and no legitimate caller sends an auto-approve grant through
      // `workspaces.update` settings — the workspace rules are owned by the
      // Governance › Rules editor (`governanceRules.create`) and agent
      // provisioning. A REPLACE-semantics mirror here re-asserted whatever the
      // UI round-tripped from the frozen JSONB, silently clobbering rules
      // edited since via the rules door. `autoApproveFor` in the incoming
      // settings is validated (rung 0 above) then ignored.

      // 3. Audit log
      auditLog({
        subjectType: "workspaces",
        action: "update",
        phase: "completed",
        subjectId: input.id,
        userId: ctx.userId,
        workspaceId: input.id,
        data: {
          id: input.id,
          name: input.name,
          description: input.description,
          settings: input.settings
            ? projectWorkspaceSettings({ settings: input.settings }).settings
            : undefined,
        },
      });

      // 4. Side-effects: the owed fact's delivery.
      await dispatchOwed(owed);

      return {
        status: "updated" as const,
        message: "Workspace updated successfully.",
      };
    }),

  /**
   * Change only what opens first for a workspace.
   *
   * This deliberately avoids the generic settings replacement door: the
   * settings returned to clients omit server-only keys and cannot safely be
   * written back as a whole object.
   */
  setPrimarySurface: protectedProcedure
    .input(
      z.object({
        workspaceId: z.string().uuid(),
        primarySurface: workspaceRuntimePrimarySurfaceSchema.nullable(),
        /** Why, in the person's words — shown to the reviewer. */
        reasoning: z.string().max(2000).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const gateOpts = {
        userId: ctx.userId,
        // Named here too, not only by the request (`getActingAgentUserId`):
        // an agent's start page is always judged as the agent's.
        agentUserId: ctx.agentUserId ?? undefined,
        workspaceId: input.workspaceId,
        subjectType: "workspace" as const,
        action: "update" as const,
        ...(input.reasoning ? { reasoning: input.reasoning } : {}),
        data: {
          id: input.workspaceId,
          operation: "set_primary_surface",
          primarySurface: input.primarySurface,
        },
      };

      // Checked BEFORE the gate: a start page that cannot open in this space
      // is refused in the caller's own reply, never filed as a proposal that
      // would approve into a blank first screen. The check reads the space's
      // cells, so a caller the gate would deny is refused first and never
      // learns which cells the space holds (the views.create order).
      if (
        input.primarySurface?.kind === "cell" ||
        input.primarySurface?.kind === "view" ||
        input.primarySurface?.kind === "document"
      ) {
        const preview = await previewPermissionDecision(gateOpts);
        if (preview.decision === "deny") {
          throw new TRPCError({ code: "FORBIDDEN", message: preview.reason });
        }
        await assertPrimarySurfaceOpens(
          input.workspaceId,
          input.primarySurface,
          ctx.userId
        );
      }

      const perm = await checkPermissionOrPropose(gateOpts);

      if ("denied" in perm && perm.denied) {
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      }
      if ("granted" in perm && !perm.granted) {
        return {
          status: "proposed" as const,
          proposalId: perm.proposalId,
          message: "Workspace start change requires approval.",
        };
      }

      // The workspace's Home (the surface in its `detail` slot, the one Home
      // store; a website or an app is a link document): `workspace-start-page.ts`.
      // A Home change IS a space update: its fact is owed on the slot's own
      // transaction (durable events W-d, E-β2), so they commit together.
      const held: { owed?: OwedEvent } = {};
      await applyWorkspaceStartPage({
        workspaceId: input.workspaceId,
        primarySurface: input.primarySurface,
        userId: ctx.userId,
        agentUserId: ctx.agentUserId ?? null,
        alsoInTx: async (tx) => {
          held.owed = await oweEvent(tx as OweExecutor, {
            subjectType: "workspace",
            action: "update",
            subjectId: input.workspaceId,
            userId: ctx.userId,
            workspaceId: input.workspaceId,
            agentUserId: ctx.agentUserId ?? null,
            sessionId: ctx.sessionId ?? null,
            data: {},
            delivery: "full",
          });
        },
      });

      auditLog({
        subjectType: "workspaces",
        action: "update",
        phase: "completed",
        subjectId: input.workspaceId,
        userId: ctx.userId,
        workspaceId: input.workspaceId,
        data: {
          id: input.workspaceId,
          operation: "set_primary_surface",
          primarySurface: input.primarySurface,
        },
      });
      // Side-effects: the owed fact's delivery (never throws).
      if (held.owed) await dispatchOwed(held.owed);

      return {
        status: "updated" as const,
        message: "Workspace start updated.",
      };
    }),

  /**
   * Record (or, with `clear`, remove) a space health IGNORE: `settings.
   * healthIgnores[key] = { reason }`, the store `space-health.ts` reads. The
   * ONE writer of that key (it is server-owned: a settings save can neither
   * plant nor erase it). Same shape as `setPrimarySurface`: the ADMIN-floored
   * `workspace/update` gate (an agent proposes, the person approves), then ONE
   * atomic jsonb write (`WorkspaceRepository.setHealthIgnore`) that touches
   * only this key. The reason is required and trimmed (the reader refuses an
   * ignore without one); the key must be one the health check can produce.
   */
  setHealthIgnore: protectedProcedure
    .input(
      z.object({
        workspaceId: z.string().uuid(),
        /** A finding key or a check id, as `synap_diagnose` lists them. */
        key: z.string().max(200),
        /** Why this finding is accepted. Required unless `clear`. */
        reason: z.string().max(500).optional(),
        /** Remove the ignore instead of recording it. */
        clear: z.boolean().optional(),
        /** Why, in the person's words — shown to the reviewer. */
        reasoning: z.string().max(2000).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      await assertSpaceVisible(input.workspaceId, ctx.userId);

      const ignore = normalizeHealthIgnore(input);
      if ("refusal" in ignore) {
        throw new TRPCError({ code: "BAD_REQUEST", message: ignore.refusal });
      }

      const data = {
        id: input.workspaceId,
        operation: "set_health_ignore",
        key: ignore.key,
        reason: ignore.reason,
      };
      const perm = await checkPermissionOrPropose({
        userId: ctx.userId,
        workspaceId: input.workspaceId,
        subjectType: "workspace" as const,
        action: "update" as const,
        ...(input.reasoning ? { reasoning: input.reasoning } : {}),
        data,
      });

      if ("denied" in perm && perm.denied) {
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      }
      if ("granted" in perm && !perm.granted) {
        return {
          status: "proposed" as const,
          proposalId: perm.proposalId,
          message: proposedMessageFor(
            perm.proposalType,
            "Recording a health ignore requires approval."
          ),
        };
      }

      const dbConn = await getDb();
      // The write and its fact commit together (durable events W-d2).
      const echoes = holdEchoes(eventRepository);
      const owed = await dbConn.transaction(async (tx) => {
        await new WorkspaceRepository(tx, echoes.repo).setHealthIgnore(
          input.workspaceId,
          ignore.key,
          ignore.reason,
          ctx.userId
        );
        return oweEvent(tx, {
          subjectType: "workspace",
          action: "update",
          subjectId: input.workspaceId,
          userId: ctx.userId,
          workspaceId: input.workspaceId,
          data: {},
          delivery: "full",
        });
      });
      await echoes.flush();

      auditLog({
        subjectType: "workspaces",
        action: "update",
        phase: "completed",
        subjectId: input.workspaceId,
        userId: ctx.userId,
        workspaceId: input.workspaceId,
        data,
      });
      await dispatchOwed(owed);

      return {
        status: "updated" as const,
        message:
          ignore.reason === null
            ? "Health ignore removed."
            : "Health ignore recorded.",
      };
    }),

  /**
   * The space's extensions (templates composed onto it): on or off, what each
   * adds by name and count, what stays, its open sessions, and the installed
   * templates that require it. Read BEFORE switching one off. A space whose
   * own template is an overlay has no entry for it: it has no switch.
   */
  extensions: protectedProcedure
    .input(z.object({ workspaceId: z.string().uuid() }))
    .query(async ({ input, ctx }) => {
      await assertSpaceVisible(input.workspaceId, ctx.userId);
      return {
        extensions: await readSpaceExtensions(input.workspaceId, ctx.userId),
      };
    }),

  /**
   * What a space with no chosen Home shows: its extensions, each with one
   * first step and its records, its own types, and the extensions it could
   * add (`services/extensions/default-home.ts`).
   */
  defaultHome: protectedProcedure
    .input(z.object({ workspaceId: z.string().uuid() }))
    .query(async ({ input, ctx }) => {
      await assertSpaceVisible(input.workspaceId, ctx.userId);
      return readDefaultHome(input.workspaceId, ctx.userId);
    }),

  /**
   * Switch an extension off (its kinds and views hidden, its processes paused)
   * or back on (exactly what was hidden and paused, `services/extensions/
   * switch.ts`). No record or link is touched, and each is the other's undo.
   * Same gate as `setHealthIgnore`: the ADMIN-floored `workspace/update` (an
   * agent proposes, a person applies). Checked before the gate, so a switch
   * that cannot apply is refused in the caller's own reply; a caller the gate
   * denies is refused first and learns nothing of what the space holds.
   */
  setExtension: protectedProcedure
    .input(
      z.object({
        workspaceId: z.string().uuid(),
        /** The extension's template slug, as `workspaces.extensions` lists it. */
        slug: z.string().min(1).max(200),
        on: z.boolean(),
        /** Why, in the person's words: shown to the reviewer. */
        reasoning: z.string().max(2000).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      await assertSpaceVisible(input.workspaceId, ctx.userId);
      const { workspaceId, slug, on } = input;
      const gate = {
        userId: ctx.userId,
        workspaceId,
        subjectType: "workspace" as const,
        action: "update" as const,
        ...(input.reasoning ? { reasoning: input.reasoning } : {}),
        data: { id: workspaceId, operation: "set_extension", slug, on },
      };
      const allowed = await previewPermissionDecision(gate);
      if (allowed.decision === "deny") {
        throw new TRPCError({ code: "FORBIDDEN", message: allowed.reason });
      }
      const plan = await planExtensionSwitch(
        { workspaceId, slug, on },
        ctx.userId
      );
      const said = { warnings: plan.warnings, skipped: [] as string[] };
      if (plan.already) {
        return {
          status: "unchanged" as const,
          message: plan.preview,
          ...said,
        };
      }

      const perm = await checkPermissionOrPropose({
        ...gate,
        // The names and the preview are for the review card; the approval
        // reads `slug` and `on`, and plans again from the space as it is then.
        data: {
          ...gate.data,
          spaceName: plan.space.name,
          extensionName: plan.name,
          // Read by whoever reviews it: no other space is named.
          preview: [plan.preview, ...plan.sharedWarnings].join(" "),
        },
      });
      if ("denied" in perm && perm.denied) {
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      }
      if ("granted" in perm && !perm.granted) {
        return {
          status: "proposed" as const,
          proposalId: perm.proposalId,
          message: proposedMessageFor(
            perm.proposalType,
            "Switching an extension requires approval."
          ),
          ...said,
        };
      }

      const done = await applyExtensionSwitch(
        plan,
        { workspaceId, slug, on },
        ctx.userId
      );
      auditLog({
        subjectType: "workspaces",
        action: "update",
        phase: "completed",
        subjectId: workspaceId,
        userId: ctx.userId,
        workspaceId,
        data: gate.data,
      });
      return { ...done, warnings: plan.warnings };
    }),

  /**
   * Set (or, with `null`, clear) a space's icon: `settings.identity.icon`,
   * the one value the icon picker writes. `update` REPLACES the whole settings
   * blob, so this is the door that touches only that key
   * (`WorkspaceRepository.setIdentityIcon`). Same gate as `update`
   * (`workspace/update`: the person's own edit applies, an agent proposes);
   * the icon is checked by the ONE identity schema BEFORE the gate, so a
   * proposal can never carry a value the approval would refuse.
   */
  setIdentityIcon: protectedProcedure
    .input(
      z.object({
        workspaceId: z.string().uuid(),
        /** One emoji or `glyph:<lucide-name>`; `null` clears it. */
        icon: identityIconSchema.nullable(),
        /** Why, in the person's words: shown to the reviewer. */
        reasoning: z.string().max(2000).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const data = {
        id: input.workspaceId,
        operation: "set_identity_icon",
        icon: input.icon,
      };
      const perm = await checkPermissionOrPropose({
        userId: ctx.userId,
        workspaceId: input.workspaceId,
        subjectType: "workspace" as const,
        action: "update" as const,
        ...(input.reasoning ? { reasoning: input.reasoning } : {}),
        data,
      });
      if ("denied" in perm && perm.denied) {
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      }
      if ("granted" in perm && !perm.granted) {
        return {
          status: "proposed" as const,
          proposalId: perm.proposalId,
          message: proposedMessageFor(
            perm.proposalType,
            "Changing the icon requires approval."
          ),
        };
      }

      const dbConn = await getDb();
      // The write and its fact commit together (durable events W-d2).
      const echoes = holdEchoes(eventRepository);
      const owed = await dbConn.transaction(async (tx) => {
        await new WorkspaceRepository(tx, echoes.repo).setIdentityIcon(
          input.workspaceId,
          input.icon,
          ctx.userId
        );
        return oweEvent(tx, {
          subjectType: "workspace",
          action: "update",
          subjectId: input.workspaceId,
          userId: ctx.userId,
          workspaceId: input.workspaceId,
          data: {},
          delivery: "full",
        });
      });
      await echoes.flush();

      auditLog({
        subjectType: "workspaces",
        action: "update",
        phase: "completed",
        subjectId: input.workspaceId,
        userId: ctx.userId,
        workspaceId: input.workspaceId,
        data,
      });
      await dispatchOwed(owed);

      return {
        status: "updated" as const,
        message: input.icon === null ? "Icon cleared." : "Icon set.",
      };
    }),

  /**
   * Set intelligence service for workspace (owner/admin only)
   */
  setIntelligenceService: protectedProcedure
    .input(
      z.object({
        workspaceId: z.string().uuid(),
        serviceId: z.string().nullable(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const membership = await db.query.workspaceMembers.findFirst({
        where: and(
          eq(workspaceMembers.workspaceId, input.workspaceId),
          eq(workspaceMembers.userId, ctx.userId)
        ),
      });

      if (!membership) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Access denied",
        });
      }

      if (membership.role !== "owner" && membership.role !== "admin") {
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "Only workspace owner or admin can change intelligence service",
        });
      }

      const workspace = await db.query.workspaces.findFirst({
        where: eq(workspaces.id, input.workspaceId),
      });

      if (!workspace) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Workspace not found",
        });
      }

      if (input.serviceId && input.serviceId !== "default") {
        const service = await db.query.intelligenceServices.findFirst({
          where: and(
            eq(intelligenceServices.serviceId, input.serviceId),
            eq(intelligenceServices.status, "active")
          ),
        });
        if (!service) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Intelligence service not found or not active",
          });
        }
      }

      // 1. Permission check. The gate `data` IS the proposal payload the
      // `workspace/update` executor replays on approval — it must carry the
      // chosen service (`null` = reset to the pod default) under a named
      // `operation`, or the bare `{ id }` lands on the rename branch and an
      // approved pin changes nothing.
      const perm = await checkPermissionOrPropose({
        userId: ctx.userId,
        workspaceId: input.workspaceId,
        subjectType: "workspaces",
        action: "update",
        data: {
          id: input.workspaceId,
          operation: "set_intelligence_service",
          intelligenceServiceId: input.serviceId,
        },
      });

      if ("denied" in perm && perm.denied) {
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      }
      if ("granted" in perm && !perm.granted) {
        return {
          status: "proposed" as const,
          proposalId: perm.proposalId,
          message: "Intelligence service update requires approval.",
        };
      }

      // 2. Atomic settings patch — no read needed
      const dbConn = await getDb();
      // Shared singleton — a fresh EventRepository has no registered hooks, so
      // its emitCompleted() append would silently never reach the
      // realtime/materialization/sync hooks.
      const eventRepo = eventRepository;

      // The write and its fact commit together (durable events W-d2).
      const echoes = holdEchoes(eventRepo);
      const owed = await dbConn.transaction(async (tx) => {
        const workspaceRepo = new WorkspaceRepository(tx, echoes.repo);
        if (input.serviceId) {
          await workspaceRepo.mergeSettings(
            input.workspaceId,
            { intelligenceServiceId: input.serviceId },
            ctx.userId
          );
        } else {
          // `null` = follow the pod default: REMOVE the key. `mergeSettings` can
          // only add keys (`settings || patch`, and JSON drops an `undefined`),
          // so `{ intelligenceServiceId: undefined }` was a silent no-op that
          // answered "updated" while the space stayed pinned. Same
          // strip-and-replace as `intelligenceRegistry.disconnectFromWorkspace`.
          const { intelligenceServiceId: _cleared, ...rest } =
            (workspace.settings as Record<string, unknown> | null) ?? {};
          // The server-owned keys (the template state among them) are carried
          // over from the STORED row inside the same UPDATE, so a template write
          // landing between the read above and this replace is never reverted.
          await workspaceRepo.update(
            input.workspaceId,
            {
              settings: rest,
              preserveSettingsKeys: SERVER_OWNED_WORKSPACE_SETTINGS_KEYS,
            },
            ctx.userId
          );
        }
        return oweEvent(tx, {
          subjectType: "workspace",
          action: "update",
          subjectId: input.workspaceId,
          userId: ctx.userId,
          workspaceId: input.workspaceId,
          data: {},
          delivery: "full",
        });
      });
      await echoes.flush();

      // 3. Audit log
      auditLog({
        subjectType: "workspaces",
        action: "update",
        phase: "completed",
        subjectId: input.workspaceId,
        userId: ctx.userId,
        workspaceId: input.workspaceId,
        data: {
          id: input.workspaceId,
          intelligenceServiceId: input.serviceId,
        },
      });

      // 4. Side-effects: the owed fact's delivery.
      await dispatchOwed(owed);

      return {
        status: "updated" as const,
        message: "Intelligence service updated successfully.",
      };
    }),

  /**
   * Open a space to everyone on the pod, or close it again (its owner or
   * admin, or a pod owner or admin). Open = `settings.workspaceVisibility`
   * "pod_visible": every pod member reads the space and a pod invite seats
   * the people it brings in it. Closed = "members". Closing removes nobody:
   * member rows are not touched. Only that one key is written (never a
   * settings replace), and the pod's own spaces are refused.
   */
  setPodVisibility: protectedProcedure
    .input(z.object({ workspaceId: z.string().uuid(), open: z.boolean() }))
    .mutation(async ({ input, ctx }) => {
      const workspace = await db.query.workspaces.findFirst({
        where: eq(workspaces.id, input.workspaceId),
        columns: { id: true, ownerId: true, settings: true, systemSlug: true },
      });
      if (!workspace) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Workspace not found",
        });
      }
      const membership = await getWorkspaceMembership(
        db,
        input.workspaceId,
        ctx.userId
      );
      const mayChange =
        workspace.ownerId === ctx.userId ||
        membership?.role === "owner" ||
        membership?.role === "admin" ||
        (await isPodAdmin(ctx.userId));
      if (!mayChange) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Only the space's owner or admin can open or close it",
        });
      }
      const stored = (workspace.settings ?? {}) as Record<string, unknown>;
      if (stored.systemSlug || workspace.systemSlug) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "The pod's own spaces cannot be opened to the pod.",
        });
      }

      // A private or link-shared space keeps that value: opening would
      // overwrite it and closing would write "members" over it.
      if (
        stored.workspaceVisibility === "private" ||
        stored.workspaceVisibility === "public_link"
      ) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "A private or link-shared space cannot be opened to the pod.",
        });
      }

      const workspaceVisibility = input.open ? "pod_visible" : "members";
      const perm = await checkPermissionOrPropose({
        userId: ctx.userId,
        workspaceId: input.workspaceId,
        subjectType: "workspaces",
        action: "update",
        data: {
          id: input.workspaceId,
          operation: "set_pod_visibility",
          open: input.open,
        },
      });
      if ("denied" in perm && perm.denied) {
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      }
      if ("granted" in perm && !perm.granted) {
        return {
          status: "proposed" as const,
          proposalId: perm.proposalId,
          message: proposedMessageFor(
            perm.proposalType,
            "Opening or closing a space requires approval."
          ),
        };
      }

      // Already open (pod_joinable stays as it is): nothing to write.
      const now = stored.workspaceVisibility;
      const alreadyOpen = now === "pod_visible" || now === "pod_joinable";
      if (alreadyOpen === input.open) {
        return { status: "updated" as const, message: "No change." };
      }

      const dbConn = await getDb();
      const echoes = holdEchoes(eventRepository);
      const owed = await dbConn.transaction(async (tx) => {
        await new WorkspaceRepository(tx, echoes.repo).mergeSettings(
          input.workspaceId,
          { workspaceVisibility },
          ctx.userId
        );
        return oweEvent(tx, {
          subjectType: "workspace",
          action: "update",
          subjectId: input.workspaceId,
          userId: ctx.userId,
          workspaceId: input.workspaceId,
          data: {},
          delivery: "full",
        });
      });
      await echoes.flush();
      auditLog({
        subjectType: "workspaces",
        action: "update",
        phase: "completed",
        subjectId: input.workspaceId,
        userId: ctx.userId,
        workspaceId: input.workspaceId,
        data: { id: input.workspaceId, workspaceVisibility },
      });
      await dispatchOwed(owed);
      return {
        status: "updated" as const,
        message: input.open ? "Space opened to the pod." : "Space closed.",
      };
    }),

  /**
   * Delete workspace
   */
  delete: protectedProcedure
    .meta(
      doorMeta({
        class: "governed",
        act: "record.delete",
        target: { on: "row", table: "workspaces", field: "id" },
      })
    )
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ input, ctx }) => {
      // 1. Permission check
      const perm = await checkPermissionOrPropose({
        userId: ctx.userId,
        workspaceId: input.id,
        subjectType: "workspaces",
        action: "delete",
        data: { id: input.id },
      });

      if ("denied" in perm && perm.denied) {
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      }
      if ("granted" in perm && !perm.granted) {
        return {
          status: "proposed" as const,
          proposalId: perm.proposalId,
          message: "Workspace deletion requires approval.",
        };
      }

      // 2. Direct DB operation
      const dbConn = await getDb();
      // Shared singleton — a fresh EventRepository has no registered hooks, so
      // its emitCompleted() append would silently never reach the
      // realtime/materialization/sync hooks.
      const eventRepo = eventRepository;

      // The delete and its fact commit together (durable events W-d2): the
      // repository's own transaction runs as a savepoint of this one.
      const echoes = holdEchoes(eventRepo);
      const owed = await dbConn.transaction(async (tx) => {
        await new WorkspaceRepository(tx, echoes.repo).delete(
          input.id,
          ctx.userId
        );
        return oweEvent(tx, {
          subjectType: "workspace",
          action: "delete",
          subjectId: input.id,
          userId: ctx.userId,
          workspaceId: input.id,
          data: {},
          delivery: "full",
        });
      });
      await echoes.flush();

      // 3. Audit log
      auditLog({
        subjectType: "workspaces",
        action: "delete",
        phase: "completed",
        subjectId: input.id,
        userId: ctx.userId,
        workspaceId: input.id,
        data: { id: input.id },
      });

      // 4. Side-effects: the owed fact's delivery.
      await dispatchOwed(owed);

      return {
        status: "deleted" as const,
        message: "Workspace deleted successfully.",
      };
    }),

  /**
   * Soft-archive (or restore) a workspace — GOVERNED.
   *
   * Sets `workspaces.archived_at = now()`. The row stays in the DB and is
   * filtered out of `list` queries unless `includeArchived: true` is passed.
   * Restore by calling `archive` again with `restore: true`.
   *
   * Authorization floor: pod admin OR the workspace owner. (Workspace admins do
   * NOT qualify — owners-only matches the pod-admin destructive-action gate.)
   *
   * GOVERNANCE — one door for everyone: after the floor, EVERY caller goes
   * through `checkPermissionOrPropose` (`workspaces` + `archive` | `restore`).
   * `archive` is a DESTRUCTIVE_ACTIONS verb (rung 2.5) and `restore` is
   * ADMIN-floored, so an AGENT always proposes (approval replays this
   * procedure via `executors/workspace.ts`); a human owner / pod admin gets
   * `granted` from the same call and archives directly. A pod admin who is not
   * a member of the workspace is gated at pod scope (`workspaceId: null`) —
   * the owner/pod-admin floor above is the membership check for that case.
   *
   * ARCHIVE pauses the workspace's scoped automations (and names them in the
   * result); RESTORE re-enables nothing and lists the ones still paused by the
   * archive so a surface can offer re-enabling. See `utils/workspace-archive.ts`.
   */
  archive: protectedProcedure
    .input(
      z.object({
        workspaceId: z.string().uuid(),
        restore: z.boolean().default(false),
        /** Why — shown to the reviewer when this becomes a proposal. */
        reasoning: z.string().max(2000).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const workspace = await db.query.workspaces.findFirst({
        where: eq(workspaces.id, input.workspaceId),
      });
      if (!workspace) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Workspace not found",
        });
      }

      // System workspaces (pod-admin, etc.) must never be archived.
      const settingsRecord = (workspace.settings ?? {}) as Record<
        string,
        unknown
      >;
      if (settingsRecord.systemSlug || workspace.systemSlug) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "System workspaces cannot be archived.",
        });
      }

      // Authorization: workspace owner OR pod admin — the ONE rule, shared
      // with the stats read that previews a restore (`canArchiveWorkspace`).
      if (!(await canArchiveWorkspace(workspace, ctx.userId))) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "Only the workspace owner or a pod admin can archive a workspace.",
        });
      }

      // Already in the requested state → calm no-op (no proposal, no write).
      const alreadyThere = input.restore
        ? workspace.archivedAt == null
        : workspace.archivedAt != null;
      if (alreadyThere) {
        return {
          ...projectWorkspaceSettings(workspace),
          status: input.restore ? ("restored" as const) : ("archived" as const),
          unchanged: true as const,
          pausedAutomations: [] as ArchivedAutomationRef[],
          pausedByArchive: [] as ArchivedAutomationRef[],
        };
      }

      const memberRow = await db.query.workspaceMembers.findFirst({
        where: and(
          eq(workspaceMembers.workspaceId, input.workspaceId),
          eq(workspaceMembers.userId, ctx.userId)
        ),
        columns: { id: true },
      });
      const perm = await checkPermissionOrPropose({
        userId: ctx.userId,
        agentUserId: ctx.agentUserId ?? undefined,
        workspaceId: memberRow ? input.workspaceId : null,
        subjectType: "workspaces",
        action: input.restore ? "restore" : "archive",
        reasoning: input.reasoning,
        // NO `restore` flag: the ACTION already says archive vs restore (the
        // executor keys on `workspace/archive` | `workspace/restore`), and a
        // payload flag rendered on the review card as a stray "Restore: false".
        data: {
          id: input.workspaceId,
          name: workspace.name,
        },
      });
      if ("denied" in perm && perm.denied) {
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      }
      if ("granted" in perm && !perm.granted) {
        return {
          status: "proposed" as const,
          proposalId: perm.proposalId,
          message: proposedMessageFor(
            perm.proposalType,
            input.restore
              ? "Restoring this workspace requires approval."
              : "Archiving this workspace requires approval."
          ),
        };
      }

      const result = await setWorkspaceArchived(await getDb(), {
        workspaceId: input.workspaceId,
        archive: !input.restore,
      });

      auditLog({
        subjectType: "workspaces",
        action: input.restore ? "unarchive" : "archive",
        phase: "completed",
        subjectId: input.workspaceId,
        userId: ctx.userId,
        workspaceId: input.workspaceId,
        data: {
          id: input.workspaceId,
          archivedAt: result.archivedAt?.toISOString() ?? null,
          pausedAutomationIds: result.pausedAutomations.map((a) => a.id),
        },
      });

      // Client-safe projection: `settings` can carry credentials (the old
      // `.returning()` row leaked them raw).
      return {
        ...projectWorkspaceSettings(workspace),
        archivedAt: result.archivedAt,
        status: input.restore ? ("restored" as const) : ("archived" as const),
        pausedAutomations: result.pausedAutomations,
        pausedByArchive: result.pausedByArchive,
      };
    }),

  /**
   * Admin: get any workspace by ID (pod-admin only, no membership required)
   */
  adminGet: podAdminProcedure
    .input(z.object({ id: z.string().uuid() }))
    .query(async ({ input }) => {
      const workspace = await db.query.workspaces.findFirst({
        where: eq(workspaces.id, input.id),
      });

      if (!workspace) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Workspace not found",
        });
      }

      // Independent reads, together; a failed one fails the answer.
      const [memberCount, declaredHome] = await Promise.all([
        db
          .select({ count: drizzleSql<number>`count(*)::int` })
          .from(workspaceMembers)
          .where(eq(workspaceMembers.workspaceId, input.id)),
        // The Home the INSTALLED template declared (the picker's suggestion),
        // never the `layout.primarySurface` mirror: null when unknown.
        declaredHomeOf(workspace),
      ]);

      return {
        ...adminSpaceRow(workspace),
        memberCount: memberCount[0]?.count ?? 0,
        declaredHome,
        // Admins have no role in the workspace (they're managing it externally)
        role: "admin" as const,
      };
    }),

  /**
   * Admin: list ALL workspaces on the pod (pod-admin only)
   */
  adminListAll: podAdminProcedure.query(async () => {
    const allWorkspaces = await db.query.workspaces.findMany({
      orderBy: [desc(workspaces.createdAt)],
    });

    const counts = await db
      .select({
        workspaceId: workspaceMembers.workspaceId,
        count: drizzleSql<number>`count(*)::int`,
      })
      .from(workspaceMembers)
      .groupBy(workspaceMembers.workspaceId);

    const countMap = new Map(counts.map((c) => [c.workspaceId, c.count]));

    return allWorkspaces.map((ws) => ({
      ...adminSpaceRow(ws),
      memberCount: countMap.get(ws.id) ?? 0,
    }));
  }),

  /**
   * Admin: every space on the pod as a grid card reads it (decision
   * 8ec6b558): identity, intent label, member / entity / kind counts, last
   * activity, the projects that use it and its source edges. A SEPARATE read
   * from `adminListAll` (five pickers and the search modal read that one and
   * must not pay the grouped count). Four queries whatever the number of
   * spaces (`services/workspace-admin-overview.ts`).
   */
  adminOverview: podAdminProcedure.query(() => readAdminSpaceOverview()),

  /**
   * The same cards for anyone signed in, floored on the caller (decision
   * 8ec6b558: a pod member's Spaces grid): only the spaces they may see
   * (`userVisibleWhere`), the entities they may read there, the projects they
   * may see and edges between visible spaces (`readAdminSpaceOverview`'s
   * viewer branch). `adminOverview` stays the pod admin's whole-pod read.
   */
  overview: protectedProcedure.query(({ ctx }) =>
    readAdminSpaceOverview({ userId: ctx.userId })
  ),

  /**
   * Admin: force-delete any workspace (pod-admin only)
   *
   * Blocked for system workspaces (systemSlug set in settings).
   * Requires the caller to pass the workspace name for confirmation
   * (verified server-side to prevent accidental bulk deletions).
   */
  adminDelete: podAdminProcedure
    .meta(
      doorMeta({
        class: "admin",
        act: "record.delete",
        target: { on: "row", table: "workspaces", field: "workspaceId" },
      })
    )
    .input(
      z.object({
        workspaceId: z.string().uuid(),
        confirmName: z.string(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const workspace = await db.query.workspaces.findFirst({
        where: eq(workspaces.id, input.workspaceId),
        columns: { id: true, name: true, settings: true },
      });

      if (!workspace) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Workspace not found",
        });
      }

      const settings = (workspace.settings ?? {}) as Record<string, unknown>;
      if (settings.systemSlug) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "System workspaces cannot be deleted from the Pod Console.",
        });
      }

      if (workspace.name !== input.confirmName) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Workspace name does not match. Deletion cancelled.",
        });
      }

      // Purge workspace-scoped content (entities/relations/proposals/documents)
      // and delete the workspace row in ONE transaction, owing the facts of
      // what went (`purgeWorkspaceOwingFacts`). Pod-wide rows (workspaceId IS
      // NULL) are intentionally left untouched, and a kind they or another
      // space use moves to another space (`keepKindsUsedElsewhere`).
      const { purged, owed } = await purgeWorkspaceOwingFacts({
        workspaceId: input.workspaceId,
        userId: ctx.userId,
      });

      // Post-commit cleanup of out-of-DB state (best-effort; never block delete).
      let blobsDeleted = 0;
      for (const key of purged.storageKeys) {
        try {
          await storage.delete(key);
          blobsDeleted++;
        } catch (err) {
          logger.warn(
            { err, key },
            "Workspace purge: MinIO blob delete failed"
          );
        }
      }
      // De-index the removed entities and documents, and the space's own
      // delete: the owed facts' delivery (never throws).
      await dispatchOwed(owed);

      auditLog({
        subjectType: "workspaces",
        action: "admin_delete",
        phase: "completed",
        subjectId: input.workspaceId,
        userId: ctx.userId,
        workspaceId: input.workspaceId,
        data: {
          id: input.workspaceId,
          name: workspace.name,
          adminForced: true,
          purged: {
            entities: purged.entityIds.length,
            documents: purged.documentIds.length,
            relations: purged.relationsDeleted,
            proposals: purged.proposalsDeleted,
            blobs: blobsDeleted,
          },
        },
      });

      logger.warn(
        {
          workspaceId: input.workspaceId,
          deletedBy: ctx.userId,
          purged: {
            entities: purged.entityIds.length,
            documents: purged.documentIds.length,
            relations: purged.relationsDeleted,
            proposals: purged.proposalsDeleted,
            blobs: blobsDeleted,
          },
        },
        "Admin force-deleted workspace + purged scoped content"
      );

      return {
        status: "deleted" as const,
        message: "Workspace deleted.",
        purged: {
          entities: purged.entityIds.length,
          documents: purged.documentIds.length,
          relations: purged.relationsDeleted,
          proposals: purged.proposalsDeleted,
          blobs: blobsDeleted,
        },
      };
    }),
};

/**
 * The base of a space edit as the space stands now: its name and description
 * when written, and every client-owned settings key (stored or written).
 */
function workspaceEditBase(
  existing: { name: string; description: string | null; settings: unknown },
  input: {
    name?: string;
    description?: string;
    settings?: Record<string, unknown>;
  }
): EditBase {
  const serverOwned = new Set<string>(SERVER_OWNED_WORKSPACE_SETTINGS_KEYS);
  const settingsKeys = [
    ...Object.keys((existing.settings ?? {}) as object),
    ...Object.keys(input.settings ?? {}),
  ].filter((k) => !serverOwned.has(k));
  return {
    ...(input.name !== undefined
      ? bagEditBase("space", existing, ["name"])
      : {}),
    ...(input.description !== undefined
      ? bagEditBase("space", existing, ["description"])
      : {}),
    ...(input.settings
      ? bagEditBase("settings", existing.settings, settingsKeys)
      : {}),
  };
}

/**
 * Check an approved space edit against its base (CONFLICT when a field or a
 * settings key it changes moved since) and return the settings to write: the
 * CURRENT bag with only the keys the edit changed.
 */
function workspaceEditOnBase(
  existing: { name: string; description: string | null; settings: unknown },
  input: { settings?: Record<string, unknown> },
  base: EditBase
): Record<string, unknown> | undefined {
  const { bag, rest } = splitBase(base, "settings");
  assertUnchangedSinceBase("space", { space: existing }, rest);
  if (!input.settings) return input.settings;
  const merged = mergeBagOnBase(
    "settings",
    existing.settings,
    input.settings,
    bag
  );
  if (!merged.ok) {
    throw new TRPCError({
      code: "CONFLICT",
      message: `STALE_REVISION: this space changed since the edit was proposed (${merged.changed.join(", ")}). Not overwritten: ask for the change again against the current version.`,
    });
  }
  return merged.bag;
}

export const workspacesRouter = router({
  create: coreProcedures.create,
  list: coreProcedures.list,
  isPodMember: coreProcedures.isPodMember,
  stats: coreProcedures.stats,
  get: coreProcedures.get,
  update: coreProcedures.update,
  setPrimarySurface: coreProcedures.setPrimarySurface,
  setHealthIgnore: coreProcedures.setHealthIgnore,
  extensions: coreProcedures.extensions,
  setExtension: coreProcedures.setExtension,
  defaultHome: coreProcedures.defaultHome,
  setIdentityIcon: coreProcedures.setIdentityIcon,
  setIntelligenceService: coreProcedures.setIntelligenceService,
  setPodVisibility: coreProcedures.setPodVisibility,
  updateBrief: briefProcedures.updateBrief,
  delete: coreProcedures.delete,
  archive: coreProcedures.archive,
  adminGet: coreProcedures.adminGet,
  adminListAll: coreProcedures.adminListAll,
  adminOverview: coreProcedures.adminOverview,
  overview: coreProcedures.overview,
  adminDelete: coreProcedures.adminDelete,
  addMember: inviteProcedures.addMember,
  listMembers: inviteProcedures.listMembers,
  removeMember: inviteProcedures.removeMember,
  backfillTeamPersonBridge: inviteProcedures.backfillTeamPersonBridge,
  updateMemberRole: inviteProcedures.updateMemberRole,
  createInvite: inviteProcedures.createInvite,
  podInviteSpaces: inviteProcedures.podInviteSpaces,
  listMyInvites: inviteProcedures.listMyInvites,
  listInvites: inviteProcedures.listInvites,
  acceptInvite: inviteProcedures.acceptInvite,
  revokeInvite: inviteProcedures.revokeInvite,
  regenerateInvite: inviteProcedures.regenerateInvite,
  changeOwner: inviteProcedures.changeOwner,
  ownerChange: inviteProcedures.ownerChange,
  setPodAdmin: inviteProcedures.setPodAdmin,
  listPodMembers: inviteProcedures.listPodMembers,
  listAllInvites: inviteProcedures.listAllInvites,
  removeFromPod: inviteProcedures.removeFromPod,
  preflightFromDefinition: definitionEngineProcedures.preflightFromDefinition,
  createFromDefinition: definitionEngineProcedures.createFromDefinition,
  reconcileFromDefinition: definitionEngineProcedures.reconcileFromDefinition,
  previewInvite: inviteProcedures.previewInvite,
  inviteAccountStatus: inviteProcedures.inviteAccountStatus,
  rejectInvite: inviteProcedures.rejectInvite,
  getMcpServers: mcpServersProcedures.getMcpServers,
  updateMcpServers: mcpServersProcedures.updateMcpServers,
  applyDefinition: definitionEngineProcedures.applyDefinition,
  resetEntities: definitionEngineProcedures.resetEntities,
});

/**
 * The body of `installFromCatalog`, shared with `ensureTemplate` so both reach
 * the ONE template apply (directly — no longer through
 * `createFromDefinition` via `createCaller`). Resolves the FRESHEST package
 * cache-first via `resolveWorkspaceTemplate` (the SAME resolver the apply's
 * own re-sync reads), parses it through the Hub door's schema (its defaults:
 * statuses → active, exactly like `market.install`), and applies it: the
 * catalog package is layer 1 AND layer 2, the slug is the identity, the
 * version is stamped only on convergence. Governance: the caller's tRPC
 * auth + the tier gate here (the human door; `ensureTemplate` gates an agent
 * before it gets here).
 */
/**
 * The catalog's definition of a workspace template, as the pod applies it:
 * resolved (cache first), stamped with its slug and catalog version, and
 * checked against `PackageApplySchema`. A definition that does not fit is the
 * typed `INVALID_CATALOG_DEFINITION` refusal naming the template and each
 * failing field (never a bare "invalid definition"). Shared by the person's
 * apply below and an agent's update request (`package-updates/apply-whole.ts`),
 * so both read one body.
 */
export async function resolveCatalogTemplateBody(
  userId: string,
  slug: string
): Promise<{
  pkg: Record<string, unknown>;
  body: import("zod").infer<
    (typeof import("./hub-protocol/rest/packages.js"))["PackageApplySchema"]
  >;
  version: string | undefined;
}> {
  const resolved = await resolveWorkspaceTemplate(slug);
  if (!resolved) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: `Unknown workspace template: ${slug}`,
    });
  }
  await assertPackageTierAccess(userId, slug);
  const pkg = {
    ...resolved.packageDefinition,
    _meta: {
      ...(resolved.packageDefinition._meta ?? {}),
      slug,
      ...(resolved.version ? { version: resolved.version } : {}),
    },
  };
  // Dynamic import: the Hub packages route pulls a large graph.
  const { PackageApplySchema } =
    await import("./hub-protocol/rest/packages.js");
  const parsed = PackageApplySchema.safeParse(pkg);
  if (!parsed.success) {
    logger.error(
      { slug, issues: parsed.error.issues },
      "installFromCatalog: catalog package failed validation"
    );
    throw invalidCatalogDefinition(slug, parsed.error);
  }
  return { pkg, body: parsed.data, version: resolved.version };
}

export async function installTemplateFromCatalog(
  ctx: { userId: string; agentUserId?: string | null },
  input: {
    slug: string;
    workspaceId?: string;
    proposalId?: string;
    /** See `ApplyTemplateInput.itemChoicesMade`. */
    itemChoicesMade?: boolean;
    /** See `ApplyTemplateInput.withinSpace`. */
    withinSpace?: TrpcTemplateApplyInput["withinSpace"];
    /** The version a person chose over what the space has (`FromCatalog`). */
    chosenVersion?: string;
  }
): Promise<TemplateDoorReply> {
  const { pkg, body, version } = await resolveCatalogTemplateBody(
    ctx.userId,
    input.slug
  );
  const applied = await applyTemplateForTrpc({
    userId: ctx.userId,
    agentUserId: ctx.agentUserId ?? undefined,
    source: "trpc.installFromCatalog",
    definition: pkg as unknown as WorkspaceDefinitionInput,
    layerTwoBody: body as unknown as LayerTwoBody,
    targetWorkspaceId: await installTarget(input.workspaceId, input.slug),
    // The server resolved this body from the catalog: its version names it.
    catalogVersion: version,
    fromCatalog: input.chosenVersion ? { chosen: input.chosenVersion } : true,
    itemChoicesMade: input.itemChoicesMade,
    withinSpace: input.withinSpace,
    identity: {
      packageSlug: input.slug,
      proposalId: input.proposalId,
      workspaceName: (pkg as { workspaceName?: string }).workspaceName,
      templateId: input.slug,
      createdBy: "user",
    },
  });
  return templateDoorReply(applied);
}

/** `ensureTemplate`'s refusal when a space the caller can't see holds it. */
const TEMPLATE_HELD_OUT_OF_SIGHT =
  "This template is already installed on this pod, in a space you can't see. Ask the person who runs that space to add you to it.";

/**
 * Workspace CATALOG router — browse + slug-install the ONE marketplace catalog
 * of WORKSPACE templates, for pod-connected SDK / embedded apps that hold a
 * catalog slug rather than a hand-built definition.
 *
 * A SEPARATE router (merged into the `workspaces` namespace in `root.ts`).
 * It was split out so `installFromCatalog` could call `workspacesRouter`'s
 * own `createFromDefinition` through `createCaller`; it now calls the ONE
 * template apply directly, and stays split so the generated namespace
 * does not move.
 */
export const workspaceCatalogRouter = router({
  /**
   * Where every space the caller can reach stands with its template — THE
   * pod's answer (`listWorkspaceTemplateHealth`: drifted, the apply state, the
   * proposals it waits on, the pod's one sentence for an unfinished apply),
   * the same rows MCP `template_health` and Hub `GET /workspaces` serve. A
   * client draws "update available / not finished / waiting on approval"
   * from this, never from its own version compare (review U1: the browser
   * forked the drift rule and could not see an unfinished space).
   *
   * `driftedOnly` / `driftedCount` / `total` mirror the MCP `template_health`
   * reply on purpose (one shape for both reads of the same rows); the
   * browser reads only `.workspaces` today.
   */
  templateHealth: protectedProcedure
    .input(
      z
        .object({
          /** Only the spaces that are drifted (behind, or not finished). */
          driftedOnly: z.boolean().optional(),
        })
        .optional()
    )
    .query(async ({ ctx, input }) => {
      const { getUserWorkspaceIds } =
        await import("../utils/workspace-membership.js");
      const { listWorkspaceTemplateHealth } =
        await import("../services/template-health.js");
      // Access-scope FIRST (member ∪ pod-visible — the ONE predicate the Hub
      // `/workspaces` projection and MCP use); the service never widens the
      // lens it is handed.
      const all = await listWorkspaceTemplateHealth(
        await getUserWorkspaceIds(ctx.userId),
        ctx.userId
      );
      return {
        workspaces: input?.driftedOnly ? all.filter((w) => w.drifted) : all,
        driftedCount: all.filter((w) => w.drifted).length,
        total: all.length,
      };
    }),

  /**
   * Browse the pod's installable WORKSPACE templates — read from the pod-local
   * `cp_catalog_cache` (kind='template'), the SAME stale-while-revalidate store
   * `resolveWorkspaceTemplate` resolves an install from (synced every ~10 min by
   * the `cp-catalog-sync` job) — NOT a second catalog store. Metadata only: the
   * CP list route omits the (large) definition body by design, so the full body
   * is resolved cache-first at install time by `installFromCatalog`.
   */
  listInstallableTemplates: protectedProcedure
    .input(
      z
        .object({
          /** Case-insensitive substring match over slug / name / description. */
          query: z.string().optional(),
          limit: z.number().int().min(1).max(200).optional(),
        })
        .optional()
    )
    .query(async ({ input }) => {
      const rows = await db
        .select({
          slug: cpCatalogCache.slug,
          name: cpCatalogCache.name,
          description: cpCatalogCache.description,
          version: cpCatalogCache.version,
          tier: cpCatalogCache.tier,
          vendor: cpCatalogCache.vendor,
          tags: cpCatalogCache.tags,
        })
        .from(cpCatalogCache)
        // Retired templates are known (template health), never installable.
        .where(
          and(
            // Official catalog only — added sources browse in the marketplace.
            officialCatalogCondition(),
            eq(cpCatalogCache.kind, "template"),
            isNull(cpCatalogCache.retiredAt)
          )
        )
        .orderBy(desc(cpCatalogCache.syncedAt));

      const q = input?.query?.trim().toLowerCase();
      const filtered = q
        ? rows.filter(
            (r) =>
              r.slug.toLowerCase().includes(q) ||
              r.name.toLowerCase().includes(q) ||
              (r.description ?? "").toLowerCase().includes(q)
          )
        : rows;

      return {
        templates: input?.limit ? filtered.slice(0, input.limit) : filtered,
      };
    }),

  /**
   * Install a WORKSPACE template BY SLUG — the slug-based counterpart to
   * `createFromDefinition` for callers (the SDK / an embedded app) that hold a
   * catalog slug, not a hand-built definition. Resolves the FRESHEST package
   * cache-first and applies it through the ONE template apply
   * (`installTemplateFromCatalog`): same lookup, plan, layers and stamp as
   * every other door; the tier gate runs first. A pod admin's door: a
   * template reaches the whole pod, so anyone else is refused here and asks
   * through `ensureTemplate` (`install: true`) or the Marketplace, which file
   * the request a pod admin approves (`applyTemplateForTrpc`).
   */
  installFromCatalog: credentialProcedure
    .input(
      z.object({
        slug: z.string().min(1),
        /** Install ONTO an existing workspace instead of creating a new one. */
        workspaceId: z.string().uuid().optional(),
        /** Stable idempotency key, forwarded verbatim to the shared engine. */
        proposalId: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => installTemplateFromCatalog(ctx, input)),

  /**
   * TEMPLATE-LIFECYCLE Contract B — "this app runs on template X": is it on
   * the pod, and (with `install`) put it there through governance. Answers
   * `installed` / `missing` / `proposed` / `installing` / `retired` / `exists`
   * (a domain twin, one space per domain) / `not_in_catalog` (only after a
   * complete catalog sync) / `unknown`. See `services/ensure-template.ts`.
   *
   * The install is governed by the ONE gate: an agent or app key, and a
   * person who is not a pod admin (a template reaches the whole pod, finding
   * e5d12f7d), get a reviewable proposal (approved through the
   * `workspace/create` executor, which replays the catalog definition); a pod
   * admin installs directly through `installFromCatalog`. The definition is
   * ALWAYS the catalog's.
   *
   * The answer is floored: a space the person or the key's grant can't see is
   * never named, and a holder hidden that way is never installed over.
   */
  ensureTemplate: credentialProcedure
    .input(
      z.object({
        slug: z.string().min(1),
        install: z.boolean().optional(),
        /** Why the app needs it — shown on the proposal a reviewer reads. */
        reason: z.string().max(500).optional(),
      })
    )
    .mutation(async ({ input, ctx }): Promise<EnsureTemplateResult> => {
      const slug = input.slug.trim();
      const standing = await readTemplateStanding(slug, ctx.userId);
      if (standing.status !== "available") return standing;
      if (!input.install) {
        return { status: "missing", template: standing.template };
      }

      const resolved = await resolveWorkspaceTemplate(slug);
      if (!resolved) return { status: "unknown" };
      const definition = {
        ...resolved.packageDefinition,
        _meta: {
          ...(resolved.packageDefinition._meta ?? {}),
          slug,
          ...(resolved.version ? { version: resolved.version } : {}),
        },
      };
      const agentUserId = ctx.agentUserId ?? undefined;
      // Same proposal payload the Hub `/packages/apply` door files, so the
      // `workspace/create` approve executor materializes it AND runs its
      // post-workspace layers (`source: "packages.apply"`).
      const data = {
        name: standing.template.name,
        definition,
        templateId: slug,
        packageSlug: slug,
        packageVersion: resolved.version,
        proposalId: slug,
        createdBy: "provisioning",
        source: "packages.apply",
        bodyFromCatalog: true,
        via: "workspaces.ensureTemplate",
        ...(input.reason ? { reason: input.reason } : {}),
      };
      // A space the caller may not see holds the template or is its domain
      // twin (the standing read hid it). Decided pod-wide: nothing is
      // installed or filed. A scoped key gets the refusal the gate's rung 0
      // gives it for any install, so it learns nothing it could not see.
      if (standing.heldOutOfSight) {
        const denied = await grantWriteDenial({
          subjectType: "workspace",
          action: "create",
          workspaceId: null,
          data,
        });
        throw new TRPCError(
          denied
            ? { code: "FORBIDDEN", message: denied }
            : { code: "CONFLICT", message: TEMPLATE_HELD_OUT_OF_SIGHT }
        );
      }
      const perm = await checkPermissionOrPropose({
        userId: ctx.userId,
        agentUserId,
        workspaceId: null,
        subjectType: "workspace",
        action: "create",
        data,
      });
      if ("denied" in perm && perm.denied) {
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      }
      if ("proposalId" in perm && perm.proposalId && !perm.granted) {
        return {
          status: "proposed",
          proposalId: perm.proposalId,
          reviewUrl: perm.reviewUrl,
        };
      }

      const installed = await installTemplateFromCatalog(ctx, { slug });
      // The answer is the ONE standing read of what the apply left — its
      // stamp, drift and lifecycle — never a version this door assumes. Not
      // "installed" yet (layer 2 unfinished) reads as installing.
      const after = await readTemplateStanding(slug, ctx.userId);
      if (after.status === "installed") return after;
      return { status: "installing", workspaceId: installed.workspaceId };
    }),
});
