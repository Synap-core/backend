/**
 * Property Definitions Router - Property Management API
 *
 * Handles CRUD operations for property definitions.
 * Property definitions are reusable schemas for entity properties.
 */

import { holdsNoSeat } from "../access/pod-access.js";
import { z } from "zod";
import {
  router,
  protectedProcedure,
  workspaceProcedure,
  podProcedure,
} from "../trpc.js";
import {
  getDb,
  PropertyDefRepository,
  ProfileRepository,
  ProfileResolutionService,
  type PropertyValueType,
  eq,
  drizzleSql,
  checkLifecycleDefUpdate,
  lifecycleProfilesOfDef,
  reprojectLifecycleProfiles,
  assertNotLifecycleDef,
  changeLifecycleOptions,
  setLifecycleInitialStatus,
  LifecycleDefChangeError,
  TEMPORAL_ROLES,
  PROPERTY_ROLES,
  declarePropertyRole,
  type DeclareTemporalRoleResult,
} from "@synap/database";
import { entityPropertyIndex } from "@synap/database/schema";
// PropertySlugConflictError not used, removed
import { TRPCError } from "@trpc/server";
import { choiceOptionToneRefusal } from "@synap-core/types/property-render";
import { auditLog } from "../utils/audit-log.js";
import { assertWorkspaceWrite } from "../utils/workspace-write-access.js";
import { assertProfileSchemaWrite } from "../utils/profile-schema-write-access.js";
import { assertKeyMayWrite } from "../utils/assert-key-may-write.js";
import {
  proposePropertyDefRetire,
  resolvePropertyDefSchemaOwner,
} from "../services/pod-hygiene/retire-property-def.js";
import { createLogger } from "@synap-core/core";

const logger = createLogger({ module: "property-defs-router" });

/** A lifecycle-guard refusal as a typed CONFLICT (`reasonCode` on the wire). */
function asLifecycleConflict(err: unknown): unknown {
  if (!(err instanceof LifecycleDefChangeError)) return err;
  return new TRPCError({ code: "CONFLICT", message: err.message, cause: err });
}

const PropertyValueTypeSchema = z.enum([
  "string",
  "number",
  "boolean",
  "date",
  "entity_id",
  "array",
  "object",
  "secret",
]);

export const propertyDefsRouter = router({
  /**
   * List property definitions accessible to the calling workspace.
   *
   * Returns only defs whose profile is accessible to this workspace
   * (system profiles, workspace-owned profiles, shared profiles with access,
   * user profiles) plus globally-scoped defs (profileId IS NULL).
   *
   * Uses workspaceProcedure so ctx.workspaceId is available.
   */
  list: workspaceProcedure
    .input(
      z
        .object({
          /**
           * Optional targeted read for callers that need schemas for only a
           * few already-resolved profiles. Omit to preserve the full listing.
           */
          profileIds: z.array(z.string().uuid()).optional(),
        })
        .optional()
    )
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      const propertyDefRepo = new PropertyDefRepository(db);
      const profileRepo = new ProfileRepository(db);

      // Get profiles accessible to this workspace, then return their property defs
      // plus any global (profileId IS NULL) defs — filtered through this
      // workspace's lens so overlays owned by other workspaces don't leak.
      const requestedProfileIds = input?.profileIds;
      const accessibleProfiles = await profileRepo.getAccessibleProfiles(
        ctx.userId,
        ctx.workspaceId,
        requestedProfileIds ? { ids: requestedProfileIds } : undefined
      );
      const accessibleProfileIds = accessibleProfiles.map((p) => p.id);
      const profileIds = requestedProfileIds
        ? requestedProfileIds.filter((id) => accessibleProfileIds.includes(id))
        : accessibleProfileIds;

      const propertyDefs = await propertyDefRepo.listForProfiles(
        profileIds,
        ctx.workspaceId
      );

      return { propertyDefs };
    }),

  /**
   * Get property definition by slug — optionally scoped by profile + workspace.
   *
   * With Phase 2 layered schemas, the same slug can exist on multiple
   * rows (global, profile-base, workspace overlays). Callers should pass
   * `profileId` + `workspaceId` to target a specific scope. Omitting both
   * is legacy behaviour: returns the first match (typically the global/base
   * def), which is nondeterministic when overlays exist.
   *
   * Scope resolution for `workspaceScope`:
   *   • 'any'     → no workspace filter (legacy)
   *   • 'base'    → match only base defs (workspace_id IS NULL)
   *   • 'current' → match only overlays owned by the calling workspace
   */
  get: podProcedure
    .input(
      z.object({
        slug: z.string(),
        profileId: z.string().uuid().optional(),
        workspaceScope: z.enum(["any", "base", "current"]).default("any"),
      })
    )
    .query(async ({ input, ctx }) => {
      if (await holdsNoSeat(ctx))
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Property definition not found: ${input.slug}`,
        });
      const db = await getDb();
      const propertyDefRepo = new PropertyDefRepository(db);

      // Single-object read: only the 'current' scope needs a workspace, and it
      // needs it as an explicit part of the request — not as a hard precondition
      // on every call. 'any'/'base' resolve lens-free. (podProcedure still
      // validates membership when a lens IS present.)
      if (input.workspaceScope === "current" && !ctx.workspaceId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "workspaceScope 'current' requires an active workspace lens",
        });
      }

      const workspaceFilter =
        input.workspaceScope === "base"
          ? null
          : input.workspaceScope === "current"
            ? ctx.workspaceId
            : undefined;

      const propertyDef = await propertyDefRepo.getBySlug(
        input.slug,
        input.profileId,
        workspaceFilter
      );

      if (!propertyDef) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Property definition not found: ${input.slug}`,
        });
      }

      return { propertyDef };
    }),

  /**
   * Create a new property definition.
   *
   * Three ways to scope the new def (see Phase 2 / migration 0065):
   *   • `profileId` omitted               → global def (any profile)
   *   • `profileId` set, overlay = false  → profile-base def (every workspace
   *                                          that uses the profile renders it)
   *   • `profileId` set, overlay = true   → workspace overlay (only the
   *                                          calling workspace renders it)
   *
   * Use `overlay: true` from a UI flow like "Add a field just to this space"
   * to extend a pod-wide profile without leaking the field to other spaces.
   */
  create: workspaceProcedure
    .input(
      z.object({
        slug: z
          .string()
          .min(1)
          .max(100)
          .regex(/^[a-z0-9-]+$/),
        valueType: PropertyValueTypeSchema,
        constraints: z.record(z.string(), z.unknown()).optional(),
        uiHints: z.record(z.string(), z.unknown()).optional(),
        /** Profile UUID — scopes this def to a single profile. */
        profileId: z.string().uuid().optional(),
        /**
         * When true, the new def is an overlay owned by the calling workspace
         * and invisible to other workspaces. Requires `profileId` (overlays
         * without a profile are meaningless). Default false = base def.
         */
        overlay: z.boolean().default(false),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      const propertyDefRepo = new PropertyDefRepository(db);

      if (input.overlay && !input.profileId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "overlay=true requires profileId — overlays must attach to a profile",
        });
      }

      // A choice option's colour is a palette tone name (decision 2a): a word
      // no surface can draw is refused here, never stored.
      const createToneRefusal = choiceOptionToneRefusal(input.constraints);
      if (createToneRefusal) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: createToneRefusal,
        });
      }

      // A def naming a profile is written for THAT profile — gate on its owner
      // (read from the loaded row) before anything exists, including the
      // slug-conflict lookup below. A def alone attaches nothing to existing
      // entities, so it is additive: an editor may add one to a system kind.
      if (input.profileId) {
        const profile = await new ProfileResolutionService(db).resolveProfile(
          input.profileId,
          ctx.userId,
          ctx.workspaceId
        );
        if (!profile) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: `Profile not found: ${input.profileId}`,
          });
        }
        await assertProfileSchemaWrite(db, ctx.userId, profile, {
          level: "additive",
          actingWorkspaceId: ctx.workspaceId,
        });
      }

      const overlayWorkspaceId = input.overlay ? ctx.workspaceId : null;

      // The calling key's grant bounds the write where the def LANDS: a base
      // or global def is pod-wide schema (null), an overlay is this
      // workspace's. Reached ungoverned by `migration.migrate`; the governed
      // doors (`createAndLinkPropertyDef`) pass their own gate first (S7).
      await assertKeyMayWrite({
        subjectType: "property_def",
        action: "create",
        workspaceId: overlayWorkspaceId,
        data: { profileId: input.profileId },
      });

      // Return existing on slug conflict — match exactly the scope we're
      // about to create into (base vs this workspace's overlay). An overlay
      // in a different workspace is a distinct unique-index row and must
      // NOT be treated as "existing".
      const existing = await propertyDefRepo.getBySlug(
        input.slug,
        input.profileId,
        overlayWorkspaceId
      );
      if (existing) {
        logger.info(
          {
            slug: input.slug,
            existingId: existing.id,
            profileId: input.profileId,
            overlay: input.overlay,
          },
          "Property def slug exists in this scope, returning existing"
        );
        return { propertyDef: existing, existing: true };
      }

      const propertyDef = await propertyDefRepo.create({
        slug: input.slug,
        valueType: input.valueType as PropertyValueType,
        constraints: input.constraints,
        uiHints: input.uiHints,
        profileId: input.profileId,
        workspaceId: overlayWorkspaceId,
      });

      logger.info(
        {
          propertyDefId: propertyDef.id,
          slug: propertyDef.slug,
          profileId: propertyDef.profileId,
          overlayWorkspaceId,
          userId: ctx.userId,
        },
        "Property definition created"
      );

      return { propertyDef };
    }),

  /**
   * Update a property definition
   */
  update: protectedProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        slug: z
          .string()
          .min(1)
          .max(100)
          .regex(/^[a-z0-9-]+$/)
          .optional(),
        valueType: PropertyValueTypeSchema.optional(),
        constraints: z.record(z.string(), z.unknown()).optional(),
        uiHints: z.record(z.string(), z.unknown()).optional(),
        /**
         * A declared lifecycle's INITIAL status: the option key a new thing
         * or role starts in when its creator names none (`null` clears it).
         * Stored on the lifecycle link, never on the def
         * (`setLifecycleInitialStatus`); refused on a plain property.
         */
        initialStatus: z.string().min(1).nullable().optional(),
        /**
         * Say this DATE field is when `profileId`'s records happen (decision
         * 34706bfd): `at`, `start`, `end` or `due`; `null` clears it. Stored
         * on the kind's link to the field, never on the def, so it is decided
         * by the KIND's schema owner. Every record of the kind (and its
         * descendants) is re-indexed in the same transaction
         * (`declareTemporalRole`), so the time window finds them at once.
         */
        temporalRole: z
          .object({
            profileId: z.string().uuid(),
            role: z.enum(TEMPORAL_ROLES).nullable(),
          })
          .optional(),
        /**
         * Say what this field MEANS for `profileId` (founder decision D1):
         * any property role (`utils/property-role.ts`), `null` clears the
         * field's role. A date role is the same declaration as
         * `temporalRole` (its reindex included); `status` is refused (the
         * kind's lifecycle has its own door). Stored on the kind's link,
         * decided by the KIND's schema owner, like `temporalRole`. Give one
         * of the two, never both.
         */
        role: z
          .object({
            profileId: z.string().uuid(),
            role: z.enum(PROPERTY_ROLES).nullable(),
          })
          .optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      if (input.temporalRole && input.role) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "Give `role` or `temporalRole`, not both: `role` covers the date roles too.",
        });
      }
      // ONE role declaration, whichever spelling carried it.
      const roleDecl = input.role ?? input.temporalRole;
      const propertyDefRepo = new PropertyDefRepository(db);

      // Check if property definition exists
      const existing = await propertyDefRepo.getById(input.id);
      if (!existing) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Property definition not found: ${input.id}`,
        });
      }

      // A temporal role lives on ONE kind's link to the field: that kind's
      // schema owner decides it (a role on `signal_item.publishedAt` must not
      // need the pod admin because `publishedAt` is a global def).
      const changesDef =
        input.slug !== undefined ||
        input.valueType !== undefined ||
        input.constraints !== undefined ||
        input.uiHints !== undefined ||
        input.initialStatus !== undefined;
      if (roleDecl) {
        const roleProfile = await new ProfileRepository(db).getById(
          roleDecl.profileId
        );
        if (!roleProfile) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: `Profile not found: ${roleDecl.profileId}`,
          });
        }
        await assertProfileSchemaWrite(db, ctx.userId, roleProfile, {
          level: "editor",
          actingWorkspaceId: null,
        });
      }

      // Gate on the DEF's owner, read from the loaded row — never a request
      // value. A def's constraints / enum / valueType apply to every entity of
      // every profile that links it, so this is never additive:
      //   • overlay def (workspaceId set) → editor+ of THAT workspace;
      //   • base def on a profile        → that profile's owner (a system
      //                                    kind's base def ⇒ pod admin);
      //   • global def (no profile)      → pod admin.
      // The owner derivation is shared with the governed retirement below.
      if (changesDef || !roleDecl) {
        await assertProfileSchemaWrite(
          db,
          ctx.userId,
          await resolvePropertyDefSchemaOwner(db, existing),
          { level: "editor", actingWorkspaceId: null }
        );
      }

      // Check for slug conflict if slug is being changed.
      // Look up an exact replacement — same profile_id + same workspace_id
      // scope as the row being updated. Finding a row in the same scope
      // means the new slug would collide on the partial unique index.
      if (input.slug && input.slug !== existing.slug) {
        const conflict = await propertyDefRepo.getBySlug(
          input.slug,
          existing.profileId ?? undefined,
          existing.workspaceId ?? null
        );
        if (conflict && conflict.id !== existing.id) {
          throw new TRPCError({
            code: "CONFLICT",
            message: `Property definition slug already exists: ${input.slug}`,
          });
        }
      }

      // A def that IS a declared lifecycle: append-only through this door
      // (the hub door and the proposal executor both land here). A refusal
      // names the lifecycle door; a plain property keeps the legacy path.
      const updateToneRefusal = choiceOptionToneRefusal(input.constraints);
      if (updateToneRefusal) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: updateToneRefusal,
        });
      }
      const lifecycleProfiles = await lifecycleProfilesOfDef(db, existing.id);
      let constraints = input.constraints;
      let optionsChanged = false;
      if (lifecycleProfiles.length > 0) {
        try {
          const checked = checkLifecycleDefUpdate(existing, input);
          constraints = checked.constraints ?? constraints;
          optionsChanged = checked.optionsChanged;
        } catch (err) {
          throw asLifecycleConflict(err);
        }
      }

      const updated = changesDef
        ? await propertyDefRepo.update(input.id, {
            slug: input.slug,
            valueType: input.valueType as PropertyValueType | undefined,
            constraints,
            uiHints: input.uiHints,
          })
        : existing;
      // An appended option can already be held by rows (unclassified until
      // now): the columns re-derive from the projection.
      if (optionsChanged) {
        await reprojectLifecycleProfiles(db, lifecycleProfiles);
      }

      // After the def write, so an option appended in this same call may be
      // the initial. A refusal is the caller's error, never a silent skip.
      if (input.initialStatus !== undefined) {
        const initial = await setLifecycleInitialStatus(db, {
          propertyDefId: existing.id,
          initialStatus: input.initialStatus,
        });
        if (initial.status === "refused") {
          throw new TRPCError({ code: "BAD_REQUEST", message: initial.reason });
        }
      }

      // After the def write, so a field renamed in this same call is found by
      // its new slug. The door refuses a field the kind does not link, a
      // non-date field, or a role an ancestor gives another field.
      // Both spellings go through the ONE role door, which hands a date
      // role to `declareTemporalRole` unchanged.
      let roleResult: DeclareTemporalRoleResult | undefined;
      if (roleDecl) {
        roleResult = await declarePropertyRole(db, {
          profileId: roleDecl.profileId,
          propertySlug: updated.slug,
          role: roleDecl.role,
        });
        if (roleResult.status === "refused") {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: input.role
              ? `Role refused: ${roleResult.reason}`
              : `Temporal role refused: ${roleResult.reason}`,
          });
        }
      }

      logger.info(
        { propertyDefId: updated.id, userId: ctx.userId, role: roleResult },
        "Property definition updated"
      );

      return {
        propertyDef: updated,
        // The receipt under the spelling the caller used.
        ...(roleResult && input.role ? { role: roleResult } : {}),
        ...(roleResult && !input.role ? { temporalRole: roleResult } : {}),
      };
    }),

  /**
   * THE LIFECYCLE DOOR for what `update` refuses on a declared lifecycle:
   * recategorise, rename or retire an option. `options` is the complete new
   * list (each with a category); every key that disappears names where its
   * things move in `remap`. Rows move and the status columns re-project in one
   * transaction (`changeLifecycleOptions`). Same owner gate as `update`.
   */
  changeLifecycleOptions: protectedProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        options: z.array(z.record(z.string(), z.unknown())).min(1),
        remap: z.record(z.string(), z.string()).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      const existing = await new PropertyDefRepository(db).getById(input.id);
      if (!existing) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Property definition not found: ${input.id}`,
        });
      }
      await assertProfileSchemaWrite(
        db,
        ctx.userId,
        await resolvePropertyDefSchemaOwner(db, existing),
        { level: "editor", actingWorkspaceId: null }
      );
      const result = await changeLifecycleOptions(db, {
        propertyDefId: input.id,
        options: input.options,
        remap: input.remap,
      });
      if (result.status === "refused") {
        throw new TRPCError({ code: "BAD_REQUEST", message: result.reason });
      }
      logger.info(
        { propertyDefId: input.id, userId: ctx.userId, result },
        "Lifecycle options changed"
      );
      return result;
    }),

  /**
   * PROPOSE retiring a field (pod hygiene, mirrors `profiles.proposeRetire`).
   * Never writes the def: it files a `property_def/retire` proposal a human
   * approves — for a human caller too — or REFUSES when the field still holds
   * values. Reaches global and profile-base defs (which `delete` below denies
   * to everyone) under the same authority `update` applies. On approval the
   * def is deleted (no soft-delete column exists for defs).
   */
  proposeRetire: protectedProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        reason: z.string().max(2000).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      const existing = await new PropertyDefRepository(db).getById(input.id);
      if (!existing) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Property definition not found: ${input.id}`,
        });
      }
      // The schema-write gate on the LOADED row, before anything is filed —
      // the same authority `update` passes (and the service re-asserts it).
      await assertProfileSchemaWrite(
        db,
        ctx.userId,
        await resolvePropertyDefSchemaOwner(db, existing),
        { level: "editor", actingWorkspaceId: null }
      );
      return proposePropertyDefRetire({
        userId: ctx.userId,
        propertyDefId: input.id,
        agentUserId: ctx.agentUserId ?? null,
        reason: input.reason,
      });
    }),

  /**
   * Delete a property definition
   */
  delete: protectedProcedure
    .input(
      z.object({
        id: z.string().uuid(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      const propertyDefRepo = new PropertyDefRepository(db);

      // Check if property definition exists
      const existing = await propertyDefRepo.getById(input.id);
      if (!existing) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Property definition not found: ${input.id}`,
        });
      }

      // Gate against the ROW's workspace (never a request value). Global/base
      // defs (workspaceId null) are system-managed → denied here.
      await assertWorkspaceWrite(db, ctx.userId, {
        workspaceId: existing.workspaceId,
      });

      try {
        await assertNotLifecycleDef(db, [input.id]);
      } catch (err) {
        throw asLifecycleConflict(err);
      }

      // Prevent deletion if any entity is still using this property
      const usageResult = await db
        .select({ count: drizzleSql<number>`count(*)::int` })
        .from(entityPropertyIndex)
        .where(eq(entityPropertyIndex.propertyDefId, input.id));
      const usageCount = usageResult[0]?.count ?? 0;
      if (usageCount > 0) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: `Cannot delete property definition: it is used by ${usageCount} entity record(s). Remove those values first.`,
        });
      }

      await propertyDefRepo.delete(input.id);

      // The same event the approved retire writes: a deleted field leaves a
      // trace on both doors (nothing reads "never had it" from silence).
      void auditLog({
        subjectType: "property_def",
        action: "retire",
        phase: "completed",
        subjectId: input.id,
        userId: ctx.userId,
        workspaceId: existing.workspaceId,
        data: { slug: existing.slug, via: "propertyDefs.delete" },
      });

      logger.info(
        { propertyDefId: input.id, userId: ctx.userId },
        "Property definition deleted"
      );

      return { success: true };
    }),
});
