/**
 * Hub Protocol - Profiles & Property Defs Router
 *
 * Exposes entity schema management to Intelligence Hub agents.
 * Profiles define entity types; property defs define custom fields.
 *
 * Governance:
 *   - META-MODEL writes PROPOSE by default. `profile.create`, `profile.update`,
 *     `property_def.create` and `property_def.update` are DELIBERATELY ABSENT
 *     from DEFAULT_AUTO_APPROVE (containment-asymmetry pass): a kind/role row is
 *     pod-wide (`entityScope` defaults to 'pod') and a base property def
 *     (workspace_id NULL) extends a shared kind for every workspace at once, and
 *     — unlike `automation.create`, which auto-approves BUT lands INERT as a
 *     draft — these tables have NO inert state to land in. So an agent caller
 *     gets `status: 'proposed'`; operators apply directly.
 *   - `view.create` REMAINS auto-approved (presentational, per-workspace,
 *     reversible, high volume).
 *   - Widening is user-editable without a code change: a `governance_rules` row
 *     at action granularity (rung 2.8) can restore `auto` for a trusted agent.
 *   - Every write is gated through `checkPermissionOrPropose`, so a workspace
 *     that opts into stricter review is honored rather than silently bypassed.
 *   - No delete endpoints exposed to agents.
 */

import { z } from "zod";
import { PROFILE_CONTENT_KINDS } from "@synap-core/types/renderables";
import { TRPCError } from "@trpc/server";
import type { RendererRef } from "@synap/database";
import {
  db,
  eq,
  propertyDefs,
  PropertyValueType,
  slugifyPropertyKey,
  RENDERER_SURFACES,
  TEMPORAL_ROLES,
  PROPERTY_ROLES,
} from "@synap/database";
import { router } from "../../trpc.js";
import { scopedProcedure } from "../../middleware/api-key-auth.js";
import { carryPodService } from "../../access/pod-access.js";
import { profilesRouter as regularProfilesRouter } from "../profiles.js";
import { ProposedKindFieldSchema } from "../../services/profiles/proposed-kind-field.js";
import { propertyDefsRouter as regularPropertyDefsRouter } from "../property-defs.js";
import { actingAgentUserId, createHubProtocolCallerContext } from "./utils.js";
import { assertMayActAs } from "./guard.js";
import { checkPermissionOrPropose } from "../../utils/permission-check.js";
import { setProfileRenderer } from "../../services/profiles/set-profile-renderer.js";
import { bindingProjectOf } from "../../services/profiles/renderer-ref-scope.js";
import { assertBindingProjectVisible } from "../../services/profiles/renderer-binding-authz.js";
import {
  assertCellBindable,
  assertRendererBindingTarget,
  buildCellRendererRef,
  cellRendererRefFor,
} from "../../services/renderers/renderer-target-checks.js";
import {
  RENDERER_SCOPES,
  RENDERER_SLOTS,
} from "../../services/profiles/renderer-slots.js";
import {
  createAndLinkPropertyDef,
  type CreateAndLinkPropertyDefInput,
} from "../../services/profiles/create-and-link-property-def.js";
import { updatePropertyDef as updatePropertyDefApply } from "../../services/profiles/update-property-def.js";

/** The `property_defs.value_type` PG enum values, as strings. */
const PROPERTY_VALUE_TYPE_VALUES: string[] = Object.values(PropertyValueType);

/** Moved to the shared renderer-target module; re-exported for its callers. */
export { buildCellRendererRef };

const ProfileRendererContentKindSchema = z.enum(PROFILE_CONTENT_KINDS);

/**
 * A GRANTED property-def create, applied: the shared create+link path, and
 * the honest receipt for it. One field of `createPropertyDef`, and each field
 * of `createPropertyDefs` when its one gate granted the batch.
 */
async function applyGrantedPropertyDef(input: CreateAndLinkPropertyDefInput) {
  const { propertyDef, link, existing, ignored, globalField } =
    await createAndLinkPropertyDef(input);

  // HONESTY FLOOR: `property-defs.create` is slug-idempotent and NOT
  // convergent — on a slug hit it returns the stored row untouched. Saying
  // "applied" there is a receipt for a write that did not happen, and it is
  // exactly the path the two-phase define flow tells agents to re-walk
  // ("re-call with the same slug once approved"). Report `unchanged`, and
  // name every declared def field that was ignored — declared value AND
  // stored value, so the caller can read the divergence from the receipt
  // alone. Convergence (silently updating the stored def) is deliberately
  // NOT implemented: the founder's rule is no silent convergence, but the
  // thing must stay editable through a door — so the receipt NAMES that
  // door (`updatePropertyDef` below) and the def's id.
  if (existing && globalField?.outcome === "reused") {
    // The slug matched a pod-wide field and the declaration agreed with it:
    // the kind now uses that shared field. Said, never implied.
    return {
      status: "unchanged" as const,
      proposalId: null,
      propertyDef,
      link,
      ignored,
      globalField,
      message: `Reused global field '${input.slug}' (id ${propertyDef.id}): a pod-wide field with this slug matched your declaration, so this kind now uses it. It is shared with every kind that uses it, so never change it for this kind alone. To give this kind its own field instead, declare a different slug.${
        ignored.length > 0
          ? ` NOT applied: ${ignored
              .map(
                (i) =>
                  `${i.field}: you declared ${JSON.stringify(i.declared)}, the shared field holds ${JSON.stringify(i.stored)}`
              )
              .join("; ")}.`
          : ""
      }`,
    };
  }

  if (existing) {
    return {
      status: "unchanged" as const,
      proposalId: null,
      propertyDef,
      link,
      ignored,
      message:
        ignored.length > 0
          ? `A property def '${input.slug}' (id ${propertyDef.id}) already exists in this scope and its DEFINITION was left as-is. NOT written: ${ignored
              .map(
                (i) =>
                  `${i.field} — you declared ${JSON.stringify(i.declared)}, the pod holds ${JSON.stringify(i.stored)}`
              )
              .join(
                "; "
              )}. This door never converges. To apply those changes, use the EDIT door: hub \`profiles.updatePropertyDef\` / \`PATCH /api/hub/property-defs/${propertyDef.id}\` (governed — an agent caller gets a proposal). The profile link WAS re-applied, so required/defaultValue/displayOrder did take effect.`
          : `A property def '${input.slug}' (id ${propertyDef.id}) already exists in this scope and matched this declaration; its definition was left as-is. To change it later, use the edit door \`profiles.updatePropertyDef\` / \`PATCH /api/hub/property-defs/${propertyDef.id}\`.`,
    };
  }

  return {
    status: "applied" as const,
    proposalId: null,
    propertyDef,
    link,
    // The slug matched a pod-wide field whose type or allowed values differ:
    // this kind got its OWN field, and the shared one was left alone.
    ...(globalField?.outcome === "shadowed"
      ? {
          globalField,
          message: `Created this kind's own field '${input.slug}'. A pod-wide field with this slug exists (id ${globalField.id}) but differs: ${(
            globalField.conflicts ?? []
          )
            .map(
              (i) =>
                `${i.field}: you declared ${JSON.stringify(i.declared)}, the shared field holds ${JSON.stringify(i.stored)}`
            )
            .join(
              "; "
            )}. The shared field and the kinds that use it were not changed.`,
        }
      : {}),
  };
}

export const hubProfilesRouter = router({
  /**
   * List profiles accessible in a workspace
   * Requires: hub-protocol.read scope
   */
  listProfiles: scopedProcedure(["hub-protocol.read"])
    .input(
      z.object({
        userId: z.string(),
        /** Omit for the caller's pod/base profile floor (no workspace overlay lens). */
        workspaceId: z.string().uuid().nullable().optional(),
        /** Narrow an already-oriented read to these profile slugs. */
        profileSlugs: z.array(z.string().min(1).max(100)).max(50).optional(),
      })
    )
    .query(async ({ input, ctx }) => {
      // The REST door accepts `userId` for legacy clients, but reads must stay
      // on the authenticated API-key owner. Reusing a body/query user id here
      // would let a caller reconstruct another user's caller context.
      const userId = ctx.userId;
      if (!userId) {
        throw new TRPCError({ code: "UNAUTHORIZED" });
      }
      const callerContext = await createHubProtocolCallerContext(
        userId,
        ctx.scopes || [],
        input.workspaceId ?? null
      );
      const caller = regularProfilesRouter.createCaller(
        carryPodService(ctx, callerContext)
      );
      return caller.list(
        input.profileSlugs ? { profileSlugs: input.profileSlugs } : undefined
      );
    }),

  /**
   * Read one profile and its effective property schema through an explicit
   * workspace lens. No workspace means base definitions only; it is never
   * replaced with a default workspace.
   */
  getProfile: scopedProcedure(["hub-protocol.read"])
    .input(
      z.object({
        userId: z.string(),
        workspaceId: z.string().uuid().nullable().optional(),
        identifier: z.string().min(1).max(100),
      })
    )
    .query(async ({ input, ctx }) => {
      const userId = ctx.userId;
      if (!userId) throw new TRPCError({ code: "UNAUTHORIZED" });
      const callerContext = await createHubProtocolCallerContext(
        userId,
        ctx.scopes || [],
        input.workspaceId ?? null
      );
      const caller = regularProfilesRouter.createCaller(
        carryPodService(ctx, callerContext)
      );
      return caller.get({ identifier: input.identifier });
    }),

  /**
   * Create a profile (entity type definition)
   * Requires: hub-protocol.write scope
   * Governance: PROPOSES for agent callers — `profile.create` is deliberately
   * NOT in DEFAULT_AUTO_APPROVE (a kind/role is pod-wide structure with no
   * inert state to land in). The `profile/create` proposal executor
   * materializes an approved proposal through the same path used here.
   */
  createProfile: scopedProcedure(["hub-protocol.write"])
    .input(
      z.object({
        userId: z.string(),
        workspaceId: z.string().uuid(),
        slug: z
          .string()
          .min(1)
          .max(100)
          // `_` only names a kind that already exists: `profiles.create`
          // refuses a new one.
          .regex(/^[a-z0-9_-]+$/),
        displayName: z.string().min(1).max(200),
        description: z.string().optional(),
        defaultValues: z.record(z.string(), z.unknown()).optional(),
        parentProfileId: z.string().uuid().optional(),
        uiHints: z.record(z.string(), z.unknown()).optional(),
        reasoning: z.string().optional(),
        agentUserId: z.string().uuid().optional(),
        /** Kind vs role profile. Omit → 'kind'. 'role' mints a facet type. */
        profileKind: z.enum(["kind", "role"]).optional(),
        /** For profileKind='role': base-kind slugs this role can attach to. */
        applicableKinds: z.array(z.string()).optional(),
        /** Role-category grouping key (0222): clusters role-profiles so
         *  `entity.query { roleCategory }` matches every role in the category. */
        roleCategory: z.string().optional(),
        /**
         * Where entities of this type live. OMIT to let the one door
         * (`resolveEntityScope`, profile-repository.ts) decide: a kind with no
         * declared scope lands 'pod' (kinds are pod-wide), a role lands
         * 'workspace'. Declare 'workspace' explicitly only for an app-specific
         * kind. 'pod' on a role is rejected by that resolver.
         */
        entityScope: z.enum(["pod", "workspace"]).optional(),
        /** Field defs that ride the kind's proposal when the create is gated
         *  (see `profiles.create` `deferredFields`). */
        deferredFields: z.array(ProposedKindFieldSchema).max(100).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const agentUserId = await actingAgentUserId(ctx, input.agentUserId);
      assertMayActAs(ctx, input.userId);
      const callerContext = await createHubProtocolCallerContext(
        input.userId,
        ctx.scopes || [],
        input.workspaceId,
        ctx.sourceMessageId ?? undefined,
        undefined,
        agentUserId
      );
      const caller = regularProfilesRouter.createCaller(callerContext);

      return caller.create({
        slug: input.slug,
        displayName: input.displayName,
        defaultValues: input.defaultValues,
        parentProfileId: input.parentProfileId,
        uiHints: input.uiHints,
        reasoning: input.reasoning,
        scope: "workspace",
        source: "intelligence",
        agentUserId,
        ...(input.profileKind ? { profileKind: input.profileKind } : {}),
        ...(input.applicableKinds
          ? { applicableKinds: input.applicableKinds }
          : {}),
        ...(input.roleCategory != null
          ? { roleCategory: input.roleCategory }
          : {}),
        // Passed through ONLY when declared — an omitted entityScope must reach
        // `resolveEntityScope` as undefined so the kind→pod / role→workspace
        // doctrine default applies instead of a value invented here.
        ...(input.entityScope ? { entityScope: input.entityScope } : {}),
        ...(input.deferredFields?.length
          ? { deferredFields: input.deferredFields }
          : {}),
      });
    }),

  /**
   * List property definitions for a workspace (optionally filtered by profileId)
   * Requires: hub-protocol.read scope
   */
  listPropertyDefs: scopedProcedure(["hub-protocol.read"])
    .input(
      z.object({
        userId: z.string(),
        workspaceId: z.string().uuid(),
        profileId: z.string().uuid().optional(),
        /** Target several already-resolved profiles without loading all schemas. */
        profileIds: z.array(z.string().uuid()).max(50).optional(),
      })
    )
    .query(async ({ input, ctx }) => {
      // See listProfiles: `input.userId` is legacy transport data, never the
      // authorization identity for a read.
      const userId = ctx.userId;
      if (!userId) {
        throw new TRPCError({ code: "UNAUTHORIZED" });
      }
      const callerContext = await createHubProtocolCallerContext(
        userId,
        ctx.scopes || [],
        input.workspaceId
      );
      const caller = regularPropertyDefsRouter.createCaller(callerContext);
      const profileIds =
        input.profileIds ?? (input.profileId ? [input.profileId] : undefined);
      const result = await caller.list(profileIds ? { profileIds } : undefined);
      // Preserve the legacy single-profile response shape for existing callers.
      if (input.profileId && !input.profileIds) {
        return {
          propertyDefs: result.propertyDefs.filter(
            (d: any) => d.profileId === input.profileId
          ),
        };
      }
      return result;
    }),

  /**
   * Get the effective renderer for a profile in a workspace, by content kind.
   * External agents (Eve, IS) use this to discover how to surface an
   * entity profile without going through tRPC. Requires hub-protocol.read.
   *
   * Returns all content kinds when omitted. Resolution mirrors the regular
   * tRPC procedure (workspace overlay → profile default → hardcoded fallback).
   */
  getEffectiveRenderers: scopedProcedure(["hub-protocol.read"])
    .input(
      z.object({
        userId: z.string(),
        workspaceId: z.string().uuid(),
        profileSlug: z.string(),
        contentKind: ProfileRendererContentKindSchema.optional(),
        /** One object's id — enables the `·object` rungs of `renderer_bindings`.
         *  Forwarded verbatim so this door resolves what the tRPC door does. */
        subjectId: z.string().optional(),
        /** The project the host renders inside — enables the `project` rungs
         *  (0487). Forwarded verbatim, like `subjectId`. */
        projectId: z.string().uuid().optional(),
      })
    )
    .query(async ({ input, ctx }) => {
      const userId = ctx.userId;
      if (!userId) {
        throw new TRPCError({ code: "UNAUTHORIZED" });
      }
      const callerContext = await createHubProtocolCallerContext(
        userId,
        ctx.scopes || [],
        input.workspaceId
      );
      const caller = regularProfilesRouter.createCaller(callerContext);
      return caller.getEffectiveRenderers({
        profileSlug: input.profileSlug,
        contentKind: input.contentKind,
        subjectId: input.subjectId,
        projectId: input.projectId,
      });
    }),

  /**
   * Bind a cell as a profile's renderer (list | detail | card | dashboard).
   * Requires: hub-protocol.write scope.
   *
   * The `slot` and `scope` enums are DERIVED from `RENDERER_SLOTS` /
   * `RENDERER_SCOPES` in the write service, never hand-written here — a
   * hand-mirrored copy is what kept `card` unreachable from this door while the
   * backend had had four slots all along.
   *
   * GOVERNANCE (locked): binding an AI-generated cell as a durable renderer is
   * consequential, so this routes through `checkPermissionOrPropose` with the
   * `profile` / `renderer.set` action — which is DELIBERATELY absent from
   * DEFAULT_AUTO_APPROVE, as every `profile` / `property_def` meta-model write
   * now is (containment-asymmetry pass). Agent callers therefore get
   * `status: 'proposed'` (awaiting review); operators get `status: 'applied'`.
   * The `profile/renderer.set` proposal executor materializes an approved
   * proposal via the SAME `setProfileRenderer` service used here.
   *
   * scope 'workspace' (default) writes the per-workspace overlay; scope 'pod'
   * writes the profile's system default (visible in every workspace); scope
   * 'project' (with `projectId`) is that project's choice, read inside it.
   */
  setRenderer: scopedProcedure(["hub-protocol.write"])
    .input(
      z.object({
        userId: z.string(),
        workspaceId: z.string().uuid().optional(),
        profileSlug: z.string().min(1),
        slot: z.enum(RENDERER_SLOTS),
        /** The cell to bind. Omit it with `clear: true` to unbind the slot. */
        cellKey: z.string().min(1).optional(),
        /** Unbind whatever this slot holds at this scope (no `cellKey`). */
        clear: z.boolean().optional(),
        props: z.record(z.string(), z.unknown()).optional(),
        scope: z.enum(RENDERER_SCOPES).optional(),
        /**
         * Bind for ONE object instead of the whole kind. A GOVERNED EXCEPTION —
         * it reaches the store through the same `profile/renderer.set` gate,
         * so an agent's per-object binding arrives as a proposal like any other.
         */
        subjectId: z.string().min(1).optional(),
        /** WHICH HOST renders it; omitted = in-app. 'mcp-app' = outside AI hosts. */
        surface: z.enum(RENDERER_SURFACES).optional(),
        /** The project of a `scope: 'project'` binding (0487). */
        projectId: z.string().uuid().optional(),
        agentUserId: z.string().uuid().optional(),
        reasoning: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const agentUserId = await actingAgentUserId(ctx, input.agentUserId);
      // Identity floor: `input.userId` is the acting identity fed to
      // checkPermissionOrPropose and the setProfileRenderer write — a hub PAT may
      // act only as its own owner.
      assertMayActAs(ctx, input.userId);
      const scope = input.scope ?? "workspace";
      const workspaceId = input.workspaceId ?? null;
      if (input.clear ? input.cellKey !== undefined : !input.cellKey) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "Pass a cellKey to bind, or clear: true (and no cellKey) to unbind.",
        });
      }

      // The target checks every renderer door runs BEFORE the gate, so a
      // person never approves a binding that cannot serve: a per-object
      // target (a playbook, a view) names one object the caller can open,
      // any other kind is whole-kind only. The write door runs the same rule.
      await assertRendererBindingTarget({
        profileSlug: input.profileSlug,
        slot: input.slot,
        scope,
        subjectId: input.subjectId,
        userId: input.userId,
      });
      // A project binding names a project the caller can SEE, before the gate:
      // no proposal is filed against a foreign project. Its workspace is the
      // grant subject, as a workspace binding's own workspace is. Who may EDIT
      // the project is asked at the write, as for the workspace scope.
      const projectId = bindingProjectOf({
        scope,
        profileSlug: input.profileSlug,
        subjectId: input.subjectId,
        projectId: input.projectId,
      });
      const projectHome = projectId
        ? await assertBindingProjectVisible(input.userId, projectId)
        : null;
      let ref: RendererRef | null = null;
      if (input.cellKey) {
        await assertCellBindable({
          cellKey: input.cellKey,
          workspaceId,
          userId: input.userId,
        });
        ref = await cellRendererRefFor(input.cellKey, input.props, workspaceId);
      }

      const perm = await checkPermissionOrPropose({
        userId: input.userId,
        agentUserId,
        workspaceId,
        // A `pod` / `user` binding is not a workspace's overlay: for the key's
        // grant it is pod scope, whatever workspace was named (S7).
        // A `project` binding is its project's: the project's workspace.
        grantWorkspaceId:
          scope === "workspace"
            ? workspaceId
            : scope === "project"
              ? (projectHome?.workspaceId ?? null)
              : null,
        subjectType: "profile",
        action: "renderer.set",
        source: "intelligence",
        reasoning: input.reasoning,
        data: {
          profileSlug: input.profileSlug,
          slot: input.slot,
          scope,
          // Only present for the per-object exception, so a kind-level
          // proposal payload is byte-identical to what it was before.
          ...(input.subjectId ? { subjectId: input.subjectId } : {}),
          ...(input.surface ? { surface: input.surface } : {}),
          // Only present for a project binding, so every other payload is
          // byte-identical to what it was before 0487.
          ...(projectId ? { projectId } : {}),
          ref,
        },
      });

      if ("denied" in perm && perm.denied) {
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      }
      if ("proposalId" in perm) {
        return {
          status: "proposed" as const,
          proposalId: perm.proposalId,
        };
      }

      // Granted (operator) → apply immediately via the shared write path.
      await setProfileRenderer({
        userId: input.userId,
        workspaceId,
        profileSlug: input.profileSlug,
        slot: input.slot,
        ref,
        scope,
        ...(input.subjectId ? { subjectId: input.subjectId } : {}),
        ...(input.surface ? { surface: input.surface } : {}),
        ...(projectId ? { projectId } : {}),
      });
      return { status: "applied" as const, proposalId: null };
    }),

  /**
   * Create a property definition for a profile, and link it into
   * `profile_properties` so it actually renders (a property def is invisible
   * to a profile until linked — see `createAndLinkPropertyDef`).
   *
   * Requires: hub-protocol.write scope
   *
   * GOVERNANCE: routed through `checkPermissionOrPropose` with
   * `subjectType: 'property_def'`, `action: 'create'` — mirrors the
   * `entity/create` gate exactly. `property_def.create` is deliberately NOT in
   * DEFAULT_AUTO_APPROVE (a base property def carries workspace_id NULL and so
   * extends a shared kind for EVERY workspace at once, with no inert state to
   * land in), so an agent caller gets `status: 'proposed'`; operators apply
   * directly. On approval, the `property_def/create` proposal executor
   * materializes via the SAME `createAndLinkPropertyDef` helper used here.
   *
   * Phase 2 layered schemas: pass `overlay: true` with a `workspaceId` to
   * create a workspace-scoped overlay field (invisible to other workspaces).
   * Default behaviour creates a "base" def visible to every workspace that
   * uses the profile. Agents adding a custom field to a shared profile
   * (Person, Task, …) should prefer overlays to avoid cross-workspace leaks.
   */
  createPropertyDef: scopedProcedure(["hub-protocol.write"])
    .input(
      z.object({
        userId: z.string(),
        workspaceId: z.string().uuid(),
        profileId: z.string().uuid().optional(),
        slug: z
          .string()
          .min(1)
          .max(100)
          .regex(/^[a-z0-9-]+$/),
        /** Value type: text, number, boolean, date, select, multi_select, relation, url, email */
        valueType: z.string().min(1),
        constraints: z.record(z.string(), z.unknown()).optional(),
        uiHints: z.record(z.string(), z.unknown()).optional(),
        agentUserId: z.string().uuid().optional(),
        reasoning: z.string().optional(),
        /**
         * When true, create a workspace-scoped overlay (invisible to other
         * workspaces). Default false = base def.
         */
        overlay: z.boolean().optional(),
        /** profile_properties link options. */
        required: z.boolean().optional(),
        defaultValue: z.unknown().optional(),
        displayOrder: z.number().int().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const agentUserId = await actingAgentUserId(ctx, input.agentUserId);
      // Identity floor: `input.userId` is the acting identity fed to
      // checkPermissionOrPropose and the createAndLinkPropertyDef write
      // (auto-approved → a live schema write into the target workspace) — a hub
      // PAT may act only as its own owner.
      assertMayActAs(ctx, input.userId);
      const overlay = input.overlay === true;
      const valueType = input.valueType as
        | "string"
        | "number"
        | "boolean"
        | "object"
        | "array"
        | "date"
        | "secret"
        | "entity_id";

      const perm = await checkPermissionOrPropose({
        userId: input.userId,
        agentUserId,
        workspaceId: input.workspaceId,
        // Where the def LANDS for the key's grant: a base def is pod-wide
        // schema (stored workspace NULL), only an overlay is this space's (S7).
        grantWorkspaceId: overlay ? input.workspaceId : null,
        subjectType: "property_def",
        action: "create",
        source: "intelligence",
        reasoning: input.reasoning,
        data: {
          profileId: input.profileId,
          slug: input.slug,
          valueType,
          constraints: input.constraints,
          uiHints: input.uiHints,
          overlay,
          workspaceId: input.workspaceId,
          required: input.required,
          defaultValue: input.defaultValue,
          displayOrder: input.displayOrder,
        },
      });

      if ("denied" in perm && perm.denied) {
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      }
      if ("proposalId" in perm) {
        return {
          status: "proposed" as const,
          proposalId: perm.proposalId,
        };
      }

      // Granted (operator, or agent within DEFAULT_AUTO_APPROVE) → apply
      // immediately via the shared create+link path.
      return applyGrantedPropertyDef({
        userId: input.userId,
        workspaceId: input.workspaceId,
        profileId: input.profileId,
        slug: input.slug,
        valueType,
        constraints: input.constraints,
        uiHints: input.uiHints,
        overlay,
        required: input.required,
        defaultValue: input.defaultValue,
        displayOrder: input.displayOrder,
      });
    }),

  /**
   * Create SEVERAL property definitions on ONE existing profile, through ONE
   * gate (ticket a375443d). `synap_define_kind` re-called on an approved kind
   * with 19 fields used to file 19 `property_def/create` proposals, one
   * click each, and an agent ran into its proposal limit after 16. Now the
   * batch is one `property_def/create` decision whose data carries the fields
   * (`kindFields`, the shape a new kind's carried fields already use):
   *   - granted → each field applies at once through the same create+link
   *     path and receipt as `createPropertyDef`, one ledger entry per field
   *     (a failed field never undoes its siblings — unchanged from the
   *     per-field door);
   *   - proposed → ONE proposal; its approval applies every field or none
   *     (`createAndLinkPropertyDefs`, from the `property_def/create`
   *     executor).
   * Same action key as one field, so a governance rule that grants or holds
   * `property_def.create` decides a batch the same way. The gate reads the
   * batch whole: any base (non-overlay) field makes it pod-wide schema for the
   * key's grant, and any required/default link onto a pod-admin kind routes
   * it to a pod admin (permission-check 4d).
   *
   * Requires: hub-protocol.write scope
   */
  createPropertyDefs: scopedProcedure(["hub-protocol.write"])
    .input(
      z.object({
        userId: z.string(),
        workspaceId: z.string().uuid(),
        profileId: z.string().uuid(),
        /** The kind's display name, for the sentence the reviewer reads. */
        profileName: z.string().max(200).optional(),
        fields: z.array(ProposedKindFieldSchema).min(1).max(100),
        agentUserId: z.string().uuid().optional(),
        reasoning: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const agentUserId = await actingAgentUserId(ctx, input.agentUserId);
      // Identity floor, as on `createPropertyDef`.
      assertMayActAs(ctx, input.userId);
      const slugs = input.fields.map((f) => f.slug);
      const twice = slugs.filter((slug, i) => slugs.indexOf(slug) !== i);
      if (twice.length > 0) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `fields: ${[...new Set(twice)].join(", ")} named more than once.`,
        });
      }
      const allOverlay = input.fields.every((f) => f.overlay === true);

      const perm = await checkPermissionOrPropose({
        userId: input.userId,
        agentUserId,
        workspaceId: input.workspaceId,
        grantWorkspaceId: allOverlay ? input.workspaceId : null,
        subjectType: "property_def",
        action: "create",
        source: "intelligence",
        reasoning: input.reasoning,
        data: {
          profileId: input.profileId,
          workspaceId: input.workspaceId,
          ...(input.profileName ? { targetName: input.profileName } : {}),
          kindFields: input.fields,
        },
      });

      if ("denied" in perm && perm.denied) {
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      }
      if ("proposalId" in perm) {
        return {
          status: "proposed" as const,
          proposalId: perm.proposalId,
          proposalType: perm.proposalType,
          ...(perm.deferred ? { deferred: true as const } : {}),
          fields: slugs,
        };
      }

      const properties: Array<Record<string, unknown>> = [];
      for (const field of input.fields) {
        try {
          properties.push({
            slug: field.slug,
            ...(await applyGrantedPropertyDef({
              userId: input.userId,
              workspaceId: input.workspaceId,
              profileId: input.profileId,
              slug: field.slug,
              valueType:
                field.valueType as CreateAndLinkPropertyDefInput["valueType"],
              constraints: field.constraints,
              uiHints: field.uiHints,
              overlay: field.overlay === true,
              required: field.required,
              defaultValue: field.defaultValue,
              displayOrder: field.displayOrder,
            })),
          });
        } catch (err) {
          properties.push({
            slug: field.slug,
            status: "error",
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
      return { status: "applied" as const, proposalId: null, properties };
    }),

  /**
   * EDIT an existing property definition — the agent-reachable half of the
   * edit door. `propertyDefs.update` (tRPC) has always existed for a signed-in
   * human; nothing on the Hub/agent surface could reach it, and the create door
   * is slug-idempotent, NEVER convergent. So a declaration that differed from a
   * stored def had no door at all: `createPropertyDef` reports `unchanged` and
   * points HERE rather than silently converging (a deliberate product decision
   * — no silent convergence).
   *
   * Requires: hub-protocol.write scope
   *
   * GOVERNANCE: `checkPermissionOrPropose` with `subjectType: 'property_def'`,
   * `action: 'update'`. That key is deliberately ABSENT from
   * DEFAULT_AUTO_APPROVE (it was a dead key until this door — see the
   * META-MODEL note in packages/governance-policy), so an agent caller gets
   * `status: 'proposed'` BY DEFAULT: narrowing a def's constraints or changing
   * its valueType re-interprets EVERY existing row of every profile that links
   * it, which is structural, not additive. NOT a floor: a `governance_rules`
   * row the owner wrote for `property_def.update` (rung 2.8) widens it to
   * `applied` — observed 2026-10-13, when a Claude-code rule auto-applied an
   * edit to the GLOBAL `source` def. Only rung 2.07 (`podAdminSchemaChange`,
   * create-with-required/default on a pod-admin kind by a non-admin) is
   * unwidenable here. On approval the `property_def/update`
   * executor materializes through the SAME `updatePropertyDef` helper used
   * below, so proposal and direct-apply can never drift.
   *
   * The row's own ownership rule is NOT re-implemented here: the shared helper
   * delegates to `propertyDefs.update`, which gates on the LOADED row (overlay
   * → that workspace's editor, base def → the profile's owner, global → pod
   * admin) and re-checks slug conflicts.
   */
  updatePropertyDef: scopedProcedure(["hub-protocol.write"])
    .input(
      z.object({
        userId: z.string(),
        workspaceId: z.string().uuid(),
        propertyDefId: z.string().uuid(),
        /** Rename. Normalised through the ONE slugifier before it is stored. */
        slug: z.string().min(1).max(100).optional(),
        valueType: z.string().min(1).optional(),
        constraints: z.record(z.string(), z.unknown()).optional(),
        uiHints: z.record(z.string(), z.unknown()).optional(),
        /**
         * A declared lifecycle's INITIAL status: the option a new thing or
         * role starts in when its creator names none (`null` clears it).
         * Applied through the lifecycle door (`setLifecycleInitialStatus`).
         */
        initialStatus: z.string().min(1).nullable().optional(),
        /**
         * Say this DATE field is when one kind's records happen (`at`,
         * `start`, `end`, `due`; `null` clears it), so the time window counts
         * it. Applied through the temporal-role door (`declareTemporalRole`),
         * which re-indexes the kind's records.
         */
        temporalRole: z
          .object({
            profileId: z.string().uuid(),
            role: z.enum(TEMPORAL_ROLES).nullable(),
          })
          .optional(),
        /**
         * Say what this field MEANS for one kind (founder decision D1): any
         * property role, `null` clears it. A date role is the same
         * declaration as `temporalRole`; `status` is refused (the
         * lifecycle's own door). Applied through `declarePropertyRole`.
         */
        role: z
          .object({
            profileId: z.string().uuid(),
            role: z.enum(PROPERTY_ROLES).nullable(),
          })
          .optional(),
        agentUserId: z.string().uuid().optional(),
        reasoning: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const agentUserId = await actingAgentUserId(ctx, input.agentUserId);
      // Identity floor — same rule as createPropertyDef: a hub PAT may act
      // only as its own owner.
      assertMayActAs(ctx, input.userId);

      const slug =
        input.slug !== undefined
          ? slugifyPropertyKey(input.slug) || input.slug
          : undefined;

      // An update naming NOTHING would apply nothing and report success — the
      // exact receipt lie this whole door exists to retire.
      if (
        slug === undefined &&
        input.valueType === undefined &&
        input.constraints === undefined &&
        input.uiHints === undefined &&
        input.initialStatus === undefined &&
        input.temporalRole === undefined &&
        input.role === undefined
      ) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "Nothing to update: pass at least one of slug, valueType, constraints, uiHints, initialStatus, temporalRole, role.",
        });
      }
      if (input.temporalRole !== undefined && input.role !== undefined) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "Give `role` or `temporalRole`, not both: `role` covers the date roles too.",
        });
      }

      // Same reason as createPropertyDef: an unknown valueType string reaches
      // the PG enum cast and fails with an error the agent cannot act on.
      if (
        input.valueType !== undefined &&
        !PROPERTY_VALUE_TYPE_VALUES.includes(input.valueType)
      ) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `Unsupported valueType '${input.valueType}'. Valid: ${PROPERTY_VALUE_TYPE_VALUES.join(", ")}.`,
        });
      }
      const valueType = input.valueType as
        | "string"
        | "number"
        | "boolean"
        | "object"
        | "array"
        | "date"
        | "secret"
        | "entity_id"
        | undefined;

      // The key's grant is checked on the def's OWN scope (an overlay's
      // workspace; a base / global def is pod-wide), never the named one (S7).
      const storedDef = await db.query.propertyDefs.findFirst({
        where: eq(propertyDefs.id, input.propertyDefId),
        columns: { workspaceId: true },
      });

      const perm = await checkPermissionOrPropose({
        userId: input.userId,
        agentUserId,
        workspaceId: input.workspaceId,
        grantWorkspaceId: storedDef?.workspaceId ?? null,
        subjectType: "property_def",
        action: "update",
        source: "intelligence",
        reasoning: input.reasoning,
        data: {
          propertyDefId: input.propertyDefId,
          workspaceId: input.workspaceId,
          ...(slug !== undefined ? { slug } : {}),
          ...(valueType !== undefined ? { valueType } : {}),
          ...(input.constraints !== undefined
            ? { constraints: input.constraints }
            : {}),
          ...(input.uiHints !== undefined ? { uiHints: input.uiHints } : {}),
          ...(input.initialStatus !== undefined
            ? { initialStatus: input.initialStatus }
            : {}),
          ...(input.temporalRole !== undefined
            ? { temporalRole: input.temporalRole }
            : {}),
          ...(input.role !== undefined ? { role: input.role } : {}),
        },
      });

      if ("denied" in perm && perm.denied) {
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      }
      if ("proposalId" in perm) {
        return {
          status: "proposed" as const,
          proposalId: perm.proposalId,
        };
      }

      const { propertyDef } = await updatePropertyDefApply({
        userId: input.userId,
        workspaceId: input.workspaceId,
        propertyDefId: input.propertyDefId,
        ...(slug !== undefined ? { slug } : {}),
        ...(valueType !== undefined ? { valueType } : {}),
        ...(input.constraints !== undefined
          ? { constraints: input.constraints }
          : {}),
        ...(input.uiHints !== undefined ? { uiHints: input.uiHints } : {}),
        ...(input.initialStatus !== undefined
          ? { initialStatus: input.initialStatus }
          : {}),
        ...(input.temporalRole !== undefined
          ? { temporalRole: input.temporalRole }
          : {}),
        ...(input.role !== undefined ? { role: input.role } : {}),
      });

      return {
        status: "applied" as const,
        proposalId: null,
        propertyDef,
      };
    }),
});
