/**
 * Profiles Router - Profile Management API
 *
 * Event-driven CRUD with 3-phase lifecycle for entity type profiles.
 * Profiles define entity types as configuration, not code.
 */

import { z } from "zod";
import { PROFILE_CONTENT_KINDS } from "@synap-core/types/renderables";
import {
  router,
  workspaceProcedure,
  protectedProcedure,
  podProcedure,
  podAdminProcedure,
  assertPodAdmin,
} from "../trpc.js";
import {
  changedPodWideProfileFields,
  profileOwnershipRequirement,
} from "../utils/profile-pod-wide-fields.js";
import {
  getDb,
  ProfileRepository,
  ProfilePropertyRepository,
  ProfileResolutionService,
  readUserRendererChoice,
  ProfileScope,
  ViewRepository,
  eventRepository,
  reservedProfileSlugReason,
  workspaces,
  eq,
  getActingAgentUserId,
  resolveProfileForApply,
  RENDERER_SURFACES,
  withCatalogPresentationStamp,
  getEffectiveCapabilityRenderer,
} from "@synap/database";
import { ANCHOR_KINDS, type AnchorKind } from "@synap-core/types/surfaces";
import {
  ATTACHED_LOOK_TARGET_KINDS,
  bindingProjectFor,
  perObjectTargetOfSubjectKind,
} from "../services/renderers/renderer-targets.js";
import {
  assertBindingProjectVisible,
  readableBindingProject,
} from "../services/profiles/renderer-binding-authz.js";
import { ProposedKindFieldSchema } from "../services/profiles/proposed-kind-field.js";
import type { RendererRef, ProfileRendererSource } from "@synap/database";
import { TRPCError } from "@trpc/server";
import { createLogger } from "@synap-core/core";
import {
  checkPermissionOrPropose,
  proposedMessageFor,
} from "../utils/permission-check.js";
import { withKindRelevance } from "../services/profiles/space-relevance.js";
import { setProfileRenderer } from "../services/profiles/set-profile-renderer.js";
import {
  assertMayPointAtView,
  isEverybodysLook,
  madeAsLookOf,
  mayReadLook,
} from "../services/profiles/kind-look.js";
import {
  assertRendererBindingTarget,
  assertRendererTargetVisible,
} from "../services/renderers/renderer-target-checks.js";
import { mergeApplicableKinds } from "../utils/merge-applicable-kinds.js";
import { parseProfilePresentation } from "@synap-core/types/presentation";
import { diffDescriptiveProfileFields } from "../services/profiles/profile-descriptive-update.js";
import {
  RENDERER_SCOPES,
  type RendererSlot,
} from "../services/profiles/renderer-slots.js";
import { RendererRefSchema } from "../services/profiles/renderer-ref-schema.js";
import { AccessContext, scopedDb } from "../access/index.js";
import { views } from "@synap/database/schema";
import {
  bindingProjectOf,
  rendererRefScopeViolation,
} from "../services/profiles/renderer-ref-scope.js";
import { auditLog } from "../utils/audit-log.js";
import { assertKeyMayWrite } from "../utils/assert-key-may-write.js";
import { assertProfileSchemaWrite } from "../utils/profile-schema-write-access.js";
import { assertWorkspaceWrite } from "../utils/workspace-write-access.js";
import { proposeProfileRetire } from "../services/pod-hygiene/retire-profile.js";
import { readAdminKindsOverview } from "../services/profiles/admin-kinds-overview.js";
import { randomUUID } from "crypto";
import type { DuplicateCheck } from "@synap-core/types/proposals";
import { findDuplicateCandidates } from "../services/duplicates/find-duplicate-candidates.js";

const logger = createLogger({ module: "profiles-router" });

/** The most kinds one `kindLooks` call resolves (one page of the list). */
const KIND_LOOKS_PAGE_MAX = 50;

/**
 * A profile's `uiHints` as create AND update accept it: `presentation` (how
 * the kind's entities are drawn) is judged by the ONE parser, so an invalid
 * declaration is refused with its issues by either door — a declaration the
 * renderers cannot read never reaches the row.
 */
const ProfileUiHintsInput = z
  .record(z.string(), z.unknown())
  .superRefine((hints, ctx) => {
    if (hints.presentation === undefined) return;
    const parsed = parseProfilePresentation(hints.presentation);
    if (!parsed.ok)
      for (const issue of parsed.issues)
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["presentation"],
          message: `${issue.path}: ${issue.message}`,
        });
  });

const ProfileScopeSchema = z.enum(["system", "shared", "workspace", "user"]);

/**
 * A POD-scope default ref for one slot (`profiles.update`). Refuses what the
 * shared placement rule refuses at pod scope (`source-app`), so this door can
 * never write what `setProfileRenderer` refuses.
 */
function podDefaultRendererRef(slot: RendererSlot) {
  return RendererRefSchema.superRefine((ref, ctx) => {
    const violation = rendererRefScopeViolation(ref, "pod", slot);
    if (violation) ctx.addIssue({ code: "custom", message: violation });
  });
}

/**
 * The ContentKinds a profile assigns a renderer to — the canonical taxonomy
 * that replaced the old list/detail/dashboard "slots".
 *   collection      ← old `list`
 *   entity-detail   ← old `detail`
 *   entity-profile  ← old `dashboard`
 *   entity-card     — NEW, no legacy slot (the small embeddable block)
 */
const ProfileContentKindSchema = z.enum(PROFILE_CONTENT_KINDS);
type ProfileContentKind = z.infer<typeof ProfileContentKindSchema>;

const PROFILE_CONTENT_KIND_TO_SLOT: Record<ProfileContentKind, RendererSlot> = {
  collection: "list",
  "entity-detail": "detail",
  "entity-card": "card",
  "entity-profile": "dashboard",
};

/** Which `renderer_bindings` row answered one content kind, or null. */
type BindingAnswer = { scope: string; subjectId: string | null } | null;

const EMPTY_BINDINGS: Record<ProfileContentKind, BindingAnswer> = {
  "entity-detail": null,
  "entity-card": null,
  "entity-profile": null,
  collection: null,
};

/** The row behind a resolution: the object's own (`subjectId`) or the kind's (null). */
function bindingOf(hit: {
  binding?: { scope: string; subjectId: string | null };
}): BindingAnswer {
  return hit.binding
    ? { scope: hit.binding.scope, subjectId: hit.binding.subjectId }
    : null;
}

/** A surface can be attached to this subject kind (`ANCHOR_KINDS`). */
function isAnchorKind(kind: string): kind is AnchorKind {
  return (ANCHOR_KINDS as readonly string[]).includes(kind);
}

/**
 * ONE capability's look in the shape of `getEffectiveRenderers`: its
 * page-set (`getEffectiveCapabilityRenderer`, the reader the desktop's
 * capability page and `RENDERER_STORE_READERS.capability_pages` use), its
 * `detail` page under `entity-detail` and its `dashboard` page under
 * `entity-profile`. The page-set's own default (`capability`) reads as `pod`:
 * it is seen in every space. A capability the caller cannot see (the one
 * prober, `assertRendererTargetVisible`) answers nothing bound.
 */
async function readCapabilityLooks(input: {
  db: Awaited<ReturnType<typeof getDb>>;
  capabilityId: string;
  userId: string | null | undefined;
  workspaceId: string | null;
  contentKind: ProfileContentKind | undefined;
}) {
  const visible = input.userId
    ? await assertRendererTargetVisible(
        { kind: "capability", id: input.capabilityId },
        input.userId
      ).then(
        () => true,
        (err: unknown) => {
          if (err instanceof TRPCError && err.code === "NOT_FOUND")
            return false;
          throw err;
        }
      )
    : false;
  const { pages, source } = visible
    ? await getEffectiveCapabilityRenderer(
        input.db,
        input.capabilityId,
        input.workspaceId
      )
    : { pages: [], source: "default" as const };
  const wanted = (kind: ProfileContentKind) =>
    !input.contentKind || input.contentKind === kind;
  const page = (slot: "detail" | "dashboard", kind: ProfileContentKind) =>
    wanted(kind) ? (pages.find((p) => p.slot === slot)?.ref ?? null) : null;
  const detail = page("detail", "entity-detail");
  const dashboard = page("dashboard", "entity-profile");
  const layer: ProfileRendererSource =
    source === "capability"
      ? "pod"
      : source === "workspace"
        ? "workspace"
        : "default";
  const sourceOf = (ref: RendererRef | null, kind: ProfileContentKind) =>
    !wanted(kind) ? null : ref ? layer : ("default" as const);
  return {
    "entity-detail": detail,
    "entity-card": null,
    "entity-profile": dashboard,
    collection: null,
    sources: {
      "entity-detail": sourceOf(detail, "entity-detail"),
      "entity-card": null,
      "entity-profile": sourceOf(dashboard, "entity-profile"),
      collection: null,
    },
    bindings: EMPTY_BINDINGS,
    userChoice: null,
    attached: null,
  };
}

/** May a person who may change this kind write over the view it points to? */
async function mayWriteLook(
  view: typeof views.$inferSelect,
  at: {
    profile: { workspaceId?: string | null };
    slug: string;
    userId: string;
  }
): Promise<boolean> {
  if (view.workspaceId === null) {
    return view.userId === at.userId || madeAsLookOf(view, at.slug);
  }
  if (view.workspaceId === at.profile.workspaceId) return true;
  try {
    await assertWorkspaceWrite(await getDb(), at.userId, {
      workspaceId: view.workspaceId,
    });
    return true;
  } catch (err) {
    if (err instanceof TRPCError && err.code === "FORBIDDEN") return false;
    throw err;
  }
}

export const profilesRouter = router({
  /**
   * List accessible profiles (system + workspace + user)
   */
  list: podProcedure
    .input(
      z
        .object({
          /** When true, excludes profiles marked hideFromCreate in uiHints (file, capture, anchor, etc.) */
          creatableOnly: z.boolean().optional(),
          /** Narrow an already-oriented read to these profile slugs. */
          profileSlugs: z.array(z.string().min(1).max(100)).optional(),
          /**
           * Label each row with its `relevance` in the current space (own |
           * used | other), in the same order. Opt-in: it costs one read of the
           * space's facts. Absent on a row = not told, never "other".
           */
          relevance: z.boolean().optional(),
        })
        .optional()
    )
    .query(async ({ input, ctx }) => {
      const db = await getDb();
      const profileRepo = new ProfileRepository(db);

      // podProcedure tolerates a workspace-less caller (pod-wide / cross-workspace
      // surfaces, onboarding). `?? ""` routes through getAccessibleProfiles'
      // workspace-less branch instead of binding null into a uuid column.
      //
      // That branch is NO LONGER "SYSTEM + USER only": it unions the caller's
      // member-workspace WORKSPACE + SHARED profiles as correlated semi-joins
      // (profile-repository.ts, `hasWorkspace === false`) — ONE query, and the
      // same union `listMulti` fans out per workspace. The predicate lives there
      // and is deliberately NOT re-derived here; `profiles` is intentionally
      // absent from the access registry (registry.ts) and reads through
      // ProfileRepository, not scopedDb.
      //
      // That branch now floors on the FULL canonical floor — member ∪ OWNED
      // (`workspaces.owner_id`) ∪ pod-visible — composed from the shared branch
      // builders exported by `user-visible-where.ts`, so there is one definition
      // of the floor rather than a re-derivation here. It used to be membership
      // alone, which hid a sovereign/single-user pod owner's own vocabulary at
      // pod altitude (that owner legitimately has no `workspace_members` row).
      let profiles = await profileRepo.getAccessibleProfiles(
        ctx.userId,
        ctx.workspaceId ?? "",
        input?.profileSlugs ? { slugs: input.profileSlugs } : undefined
      );

      if (input?.creatableOnly) {
        profiles = profiles.filter(
          (p) =>
            !(p.uiHints as Record<string, unknown> | null)?.hideFromCreate &&
            // Kind + Facets: an entity is never created AS a role — roles are
            // attached to an existing entity via attachFacet. Excluding them
            // here covers every creatable-profile consumer in one place.
            p.profileKind !== "role"
        );
      }

      const labelled = await withKindRelevance(
        ctx,
        input?.relevance ? (ctx.workspaceId ?? null) : null,
        profiles
      );
      return { profiles: labelled.profiles };
    }),

  /**
   * Get profile by slug or ID
   */
  get: podProcedure
    .input(
      z.object({
        identifier: z.string(), // slug or ID
        /**
         * Opt-in per-property FILL statistic, for a caller deriving a
         * projection (which columns to show, which fields to summarise).
         *
         * OPT-IN because it costs an extra aggregate; OFF by default so no
         * existing caller pays for it. The Hub REST `/discover?fill=true`
         * door serves the same shape — this is the tRPC twin, because the
         * browser and synap-app read THIS procedure, not that route. Without
         * it the projection door would be reachable from the UI while its
         * ranking signal was not: built, and severed.
         */
        fill: z.boolean().optional(),
      })
    )
    .query(async ({ input, ctx }) => {
      const db = await getDb();
      const resolutionService = new ProfileResolutionService(db);

      // podProcedure: ctx.workspaceId may be null (pod-wide / onboarding). Both
      // resolveProfile and getEffectiveProperties tolerate a null workspace lens
      // (null → base props, no workspace overlay) — same contract the workspace-
      // less `getEffectiveRenderers` already relies on.
      const profile = await resolutionService.resolveProfile(
        input.identifier,
        ctx.userId,
        ctx.workspaceId
      );

      if (!profile) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Profile not found: ${input.identifier}`,
        });
      }

      // Get effective properties through this workspace's lens
      // (base props + this workspace's overlays, no other workspace's overlays)
      const effectiveProperties =
        await resolutionService.getEffectiveProperties(
          profile.id,
          ctx.workspaceId
        );

      // Measured through THE one aggregate (`loadProfileFill` →
      // `loadEntityUsage`), never a second count beside it. A failed read
      // leaves `fill` UNDEFINED rather than emitting zeros: "nobody has filled
      // this" and "we could not measure it" are different facts, and a
      // consumer that cannot tell them apart will rank a healthy field last.
      let fill:
        Record<string, { filled: number; sampleSize: number }> | undefined;
      if (input.fill) {
        try {
          const [{ loadProfileFill }, { getUserAccessibleWorkspaceIds }] =
            await Promise.all([
              import("../services/discover/usage-aggregate.js"),
              import("./hub-protocol/rest/_shared.js"),
            ]);
          // The floor, computed the SAME way the REST door computes it: every
          // workspace this user can reach, narrowed to the requested lens when
          // one is pinned. Passing a caller-supplied id straight through would
          // let the count span workspaces the user cannot see.
          const accessible = await getUserAccessibleWorkspaceIds(ctx.userId);
          const lens = ctx.workspaceId
            ? accessible.filter((id) => id === ctx.workspaceId)
            : accessible;
          const measured = await loadProfileFill({
            userId: ctx.userId,
            profileId: profile.id,
            ...(ctx.workspaceId ? { workspaceId: ctx.workspaceId } : {}),
            workspaceIds: lens,
          });
          fill = Object.fromEntries(
            effectiveProperties.map((p) => [
              p.slug,
              {
                filled: measured.filledBySlug.get(String(p.slug)) ?? 0,
                sampleSize: measured.sampleSize,
              },
            ])
          );
        } catch (err) {
          logger.warn(
            { err, profileId: profile.id },
            "getEffectiveProperties: fill measurement failed; omitting"
          );
        }
      }

      return {
        profile,
        effectiveProperties,
        ...(fill ? { fill } : {}),
      };
    }),

  /**
   * Create a new profile
   */
  create: workspaceProcedure
    .input(
      z.object({
        slug: z
          .string()
          .min(1)
          .max(100)
          .regex(/^[a-z0-9-]+$/),
        displayName: z.string().min(1).max(200),
        parentProfileId: z.string().uuid().optional(),
        uiHints: ProfileUiHintsInput.optional(),
        /** Default property values applied to new entities of this type. */
        defaultValues: z.record(z.string(), z.unknown()).optional(),
        scope: ProfileScopeSchema.default("workspace"),
        /**
         * For scope="shared": list of workspace IDs to grant access to immediately.
         * The calling workspace is always included automatically.
         */
        allowedWorkspaceIds: z.array(z.string().uuid()).optional(),
        /** Whether entities of this type are pod-wide or workspace-scoped */
        entityScope: z.enum(["pod", "workspace"]).optional(),
        source: z.enum(["user", "ai", "intelligence", "system"]).optional(),
        reasoning: z.string().optional(),
        agentUserId: z.string().uuid().optional(),
        /**
         * Kind vs role profile. Omit → 'kind' (a normal entity type). 'role'
         * mints an attachable facet type (Kind + Facets) — requires
         * applicableKinds to declare which base kinds it can attach to.
         */
        profileKind: z.enum(["kind", "role"]).optional(),
        /** For profileKind='role': base-kind slugs this role can attach to. */
        applicableKinds: z.array(z.string()).optional(),
        /** Role-category grouping key (0222): clusters role-profiles so
         *  `entity.query { roleCategory }` matches every role in the category. */
        roleCategory: z.string().optional(),
        /**
         * Field defs that ride a NEW kind's PROPOSAL (ticket a375443d): the
         * `profile/create` executor creates them with the kind, so the
         * reviewer approves one proposal and the author never re-calls. Only
         * the GATED new-create branch reads it; when the create applies
         * directly (or the slug already exists) the caller writes its fields
         * through `createPropertyDef`, as `defineProfile` does.
         */
        deferredFields: z.array(ProposedKindFieldSchema).max(100).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const correlationId = randomUUID();
      const profileId = randomUUID();

      const db = await getDb();
      const profileRepo = new ProfileRepository(db);

      // Reserved slugs are refused BEFORE governance, not only at the
      // repository floor. `checkPermissionOrPropose` below would otherwise mint
      // a proposal for a write that can never be applied — the human reviews
      // and approves it, and the materializer then throws. Refusing here means
      // the caller (usually an agent, via MCP `synap_define_kind`) gets the
      // actionable message immediately, naming the door to use instead.
      const reservedReason = reservedProfileSlugReason(input.slug);
      if (reservedReason) {
        throw new TRPCError({ code: "BAD_REQUEST", message: reservedReason });
      }

      // Check for slug conflict within this workspace context.
      // Returns workspace-owned profile first, then shared/system if accessible.
      // A KIND is one row per slug: when this lens cannot see it but a pod-wide
      // (shared, not yet granted here) row holds it, that row IS the existing
      // kind — the branch below grants it. Creating instead would be refused by
      // the kind-twin floor in `ProfileRepository.create()`.
      const lensHit = await profileRepo.getBySlug(input.slug, ctx.workspaceId);
      const podWideKind =
        !lensHit && input.profileKind !== "role"
          ? await profileRepo.findActivePodWideKind(input.slug)
          : null;
      const existing =
        lensHit ??
        (podWideKind ? await profileRepo.getById(podWideKind.id) : null);
      if (existing) {
        logger.info(
          { slug: input.slug, existingId: existing.id },
          "Profile slug exists, returning existing"
        );
        // Grant access if this workspace doesn't already have it
        if (
          existing.scope === ProfileScope.SHARED ||
          input.scope === "shared"
        ) {
          // Re-declaring an existing kind opens it to THIS workspace: the
          // key's grant must allow defining a kind here — the workspace the
          // access row lands in — before it is written (S7).
          await assertKeyMayWrite({
            subjectType: "profile",
            action: "create",
            workspaceId: ctx.workspaceId,
            data: { id: existing.id },
          });
          await profileRepo.grantAccess(
            existing.id,
            ctx.workspaceId,
            ctx.userId
          );
        }
        // Slug-idempotent WIDEN: define_role on an existing role merges
        // applicableKinds (hats on any kind). Never shrinks. NULL stored
        // allowlist already means any kind — nothing to add.
        const widen =
          existing.profileKind === "role" &&
          input.applicableKinds &&
          input.applicableKinds.length > 0
            ? mergeApplicableKinds(
                existing.applicableKinds,
                input.applicableKinds
              )
            : { next: null, widened: false };
        const widened = widen.widened && !!widen.next;
        // Slug-idempotent DESCRIBE: a CHANGED name / description / icon /
        // default values on an existing kind or role is a governed update
        // through this same door (`profile-descriptive-update.ts`). Absent or
        // equal fields change nothing, so the common re-declare files nothing.
        const descriptive = diffDescriptiveProfileFields(
          {
            displayName: existing.displayName,
            uiHints: existing.uiHints as Record<string, unknown> | null,
            defaultValues: existing.defaultValues as Record<
              string,
              unknown
            > | null,
          },
          {
            displayName: input.displayName,
            uiHints: input.uiHints,
            defaultValues: input.defaultValues,
          }
        );
        const describes = descriptive.changed.length > 0;
        if (widened || describes) {
          // Same ownership floor as `profiles.update` — checked NOW, and again
          // as the approver when the approved proposal replays this door.
          if (
            describes &&
            profileOwnershipRequirement(existing).kind !== "pod-admin"
          ) {
            await assertProfileSchemaWrite(db, ctx.userId, existing, {
              level: "editor",
              actingWorkspaceId: ctx.workspaceId,
            });
          }
          const perm = await checkPermissionOrPropose({
            userId: ctx.userId,
            agentUserId: input.agentUserId,
            workspaceId: ctx.workspaceId,
            // The update lands on the EXISTING profile: the key's grant is
            // checked on its home (a system / unowned profile = pod scope).
            grantWorkspaceId: existing.workspaceId ?? null,
            subjectType: "profile",
            action: "create",
            source: input.source,
            reasoning: input.reasoning,
            data: {
              id: existing.id,
              slug: existing.slug,
              displayName:
                descriptive.patch.displayName ?? existing.displayName,
              profileKind: existing.profileKind ?? "kind",
              ...(widened
                ? { applicableKinds: widen.next, widenApplicableKinds: true }
                : {}),
              ...(describes
                ? {
                    // Replayed by the `profile/create` executor into THIS
                    // branch: the merged uiHints / the caller's default values
                    // re-diff to the same patch as the approver.
                    ...(descriptive.patch.uiHints
                      ? { uiHints: descriptive.patch.uiHints }
                      : {}),
                    ...(input.defaultValues && descriptive.patch.defaultValues
                      ? { defaultValues: input.defaultValues }
                      : {}),
                    updateExistingProfile: true,
                    changedFields: descriptive.changed,
                    previousDisplayName: existing.displayName,
                  }
                : {}),
            },
          });
          if ("denied" in perm && perm.denied) {
            throw new TRPCError({
              code: "FORBIDDEN",
              message: perm.reason,
            });
          }
          if ("proposalId" in perm) {
            return {
              profile: existing,
              existing: true,
              ...(widened ? { widened: true } : {}),
              ...(describes ? { changedFields: descriptive.changed } : {}),
              status: "proposed" as const,
              message: proposedMessageFor(
                perm.proposalType,
                describes
                  ? `Update of ${descriptive.changed.join(", ")} on the existing ${existing.profileKind === "role" ? "role" : "kind"} "${existing.slug}" proposed for review`
                  : "Role applicableKinds widen proposed for review"
              ),
              proposalId: perm.proposalId,
            };
          }
          const updated = await profileRepo.update(existing.id, {
            ...(widened ? { applicableKinds: widen.next! } : {}),
            ...descriptive.patch,
          });
          return {
            profile: updated,
            existing: true,
            ...(widened ? { widened: true } : {}),
            ...(describes ? { changedFields: descriptive.changed } : {}),
          };
        }
        return { profile: existing, existing: true };
      }

      /**
       * W2b ROLE PRINCIPLE — one role per name, pod-wide; never a twin.
       *
       * A ROLE whose slug exists elsewhere on the pod (invisible from this
       * workspace) is REUSED AND SHARED into this workspace — for every caller:
       * human, template-driven, and agent alike. A role is a
       * hat, and two `partner` hats are exactly how CRM's twin was born: facets
       * split across two profile ids and every lens saw half of them.
       *
       * The decision is the SAME one the template-apply door already makes
       * (`resolveProfileForApply`): a shared/system row is granted here; the
       * actor's own workspace-private row is promoted to shared; a same-slug
       * KIND, or a row that cannot be shared from here (another user's private
       * role, a held pod-wide seat), is refused with CONFLICT — never a twin.
       * Planned dry first so governance sees the share before anything is
       * written; the approve executor re-enters this door as the approver.
       * applicableKinds merge widen-only; fields then land as this workspace's
       * OVERLAY (define-profile.ts), never as base defs on the shared role.
       */
      if (input.profileKind === "role") {
        const shareOpts = {
          slug: input.slug,
          declaredScope: "shared",
          declaredKind: "role" as const,
          workspaceId: ctx.workspaceId,
          actorUserId: ctx.userId,
        };
        const plan = await resolveProfileForApply(profileRepo, {
          ...shareOpts,
          dryRun: true,
        });
        const refuseTwin = (why: string): never => {
          throw new TRPCError({
            code: "CONFLICT",
            message:
              `A role named "${input.slug}" cannot be created: ${why}. ` +
              `A role is one per name, pod-wide — reuse the existing one ` +
              `(attach it as a facet) or pick a distinct slug.`,
          });
        };
        if (plan.conflict) {
          refuseTwin(
            plan.conflict.retired
              ? "that slug belongs to a retired profile"
              : `a ${plan.conflict.existingKind} with that slug already exists on this pod`
          );
        }
        if (plan.promotionDeferred) {
          refuseTwin(
            "a role with that slug exists in a workspace it cannot be shared from here"
          );
        }
        if (plan.profile) {
          const planned = plan.profile;
          const { next: nextKinds, widened } = mergeApplicableKinds(
            planned.applicableKinds,
            input.applicableKinds
          );
          const perm = await checkPermissionOrPropose({
            userId: ctx.userId,
            agentUserId: input.agentUserId,
            workspaceId: ctx.workspaceId,
            // A shared role is one hat pod-wide: sharing / widening it is a
            // pod-scope write for the key's grant (S7, D2).
            grantWorkspaceId: null,
            subjectType: "profile",
            action: "create",
            source: input.source,
            reasoning: input.reasoning,
            data: {
              id: planned.id,
              slug: planned.slug,
              displayName: planned.displayName,
              profileKind: "role",
              scope: "shared",
              ...(widened && nextKinds ? { applicableKinds: nextKinds } : {}),
              shareExistingRole: true,
            },
          });
          if ("denied" in perm && perm.denied) {
            throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
          }
          if ("proposalId" in perm) {
            return {
              profile: planned,
              existing: true,
              shared: true,
              status: "proposed" as const,
              message: proposedMessageFor(
                perm.proposalType,
                `Sharing the existing role "${planned.slug}" into this workspace proposed for review`
              ),
              proposalId: perm.proposalId,
            };
          }
          const applied = await resolveProfileForApply(profileRepo, shareOpts);
          if (!applied.profile) {
            refuseTwin(
              "the existing role could not be shared into this workspace"
            );
          }
          let sharedRole = applied.profile!;
          if (widened && nextKinds) {
            sharedRole = await profileRepo.update(sharedRole.id, {
              applicableKinds: nextKinds,
            });
          }
          ProfileResolutionService.invalidateEntityScopeCache(input.slug);
          return {
            profile: sharedRole,
            existing: true,
            shared: true,
            promoted: applied.promoted,
            widened,
          };
        }
        // Nothing with this slug anywhere → fall through and create it.
      }

      /**
       * TWIN SLUG ACROSS WORKSPACES — the gap the check above cannot see.
       *
       * `getBySlug(slug, ctx.workspaceId)` only finds a profile VISIBLE from
       * the calling workspace. A profile with the same slug owned by a
       * DIFFERENT workspace is invisible here, so the create proceeds and the
       * pod ends up with two profiles carrying one slug.
       *
       * MEASURED (live, 2026-09-21): the pod has two `finding` profiles, both
       * `scope=workspace` — Research (2026-07-22, "a validated fact") and
       * Builder (2026-09-20, a defect report). Different concepts, one slug,
       * created exactly this way. Resolution then depends on the lens, which
       * is how 44 rows ended up split across two schemas.
       *
       * WHY NOT REUSE: the two really are different concepts. Silently
       * returning the Research profile would file defect reports against a
       * research kind. So the PERSON chooses (founder B2, 2026-10-21): an
       * agent's filing goes through the one duplicate door and is filed for
       * review with the existing kinds on its card (an agent kind is always a
       * proposal, AGENT_SCHEMA_DEFINITION); approving it is the reviewer's
       * "keep both". The approval replay refuses only a twin the reviewer was
       * never shown (a proposal filed before the door, or a twin that appeared
       * after it was filed).
       *
       * AI CALLERS ONLY. Two workspaces each
       * legitimately owning their own `deal` or `report` is normal
       * multi-tenancy, and a human or a template install doing that
       * deliberately must not be second-guessed. Reuses
       * `findActiveBySlugAnyScope` — the EXISTING pod-wide existence probe
       * (the same one the template-apply resolver uses to resolve-and-share
       * instead of minting a duplicate), never a second lookup.
       */
      // The AI signal is read AMBIENTLY first, for the same reason the delete
      // door does: `input.agentUserId` and `source` are both caller-supplied,
      // so an agent could omit them and walk past this guard. The ALS value is
      // set server-side at every key-auth entry point and cannot be dropped.
      //
      // An approved AGENT proposal counts too: the approve executor re-enters
      // this door as the human approver (no agentUserId, no ALS), so without
      // the provenance signal the twin check was skipped on exactly the path
      // that minted the live `finding` twin (ticket 5c3879d4: a replayed agent
      // proposal, approved by a human, created Builder's `finding` beside
      // Research's). Since B2 the replay refuses only a twin the reviewer was
      // never shown: the executor marks `duplicateReviewed` when the proposal
      // carried the existing kinds on its card.
      const isAiCaller =
        Boolean(getActingAgentUserId()) ||
        Boolean(input.agentUserId) ||
        input.source === "ai" ||
        input.source === "intelligence" ||
        (ctx as { profileProvenance?: { origin?: string } }).profileProvenance
          ?.origin === "agent";
      // The approval replay of an agent's proposal (see above) vs the
      // agent's own filing.
      const isApprovalReplay =
        (ctx as { profileProvenance?: { origin?: string } }).profileProvenance
          ?.origin === "agent";
      let kindDuplicate: DuplicateCheck | undefined;
      if (isAiCaller && !isApprovalReplay) {
        kindDuplicate = (
          await findDuplicateCandidates(db, {
            subject: "kind",
            userId: ctx.userId,
            slug: input.slug,
          })
        ).check;
      } else if (
        isApprovalReplay &&
        (ctx as { duplicateReviewed?: boolean }).duplicateReviewed !== true
      ) {
        const elsewhere = await profileRepo.findActiveBySlugAnyScope(
          input.slug
        );
        if (elsewhere.length > 0) {
          throw new TRPCError({
            code: "CONFLICT",
            message:
              `The kind "${input.slug}" already exists on this pod, owned by ` +
              `another workspace: ` +
              elsewhere
                .map(
                  (p) =>
                    `"${p.displayName}" (${p.id}, scope ${p.scope}` +
                    `${p.workspaceId ? `, workspace ${p.workspaceId}` : ""})`
                )
                .join(", ") +
              `. Creating a second one makes the slug resolve differently ` +
              `depending on the lens. Reject this proposal and reuse the ` +
              `existing kind, or ask the agent for a distinct slug.`,
          });
        }
      }

      // A role profile (attachable facet type) MUST declare which base kinds it
      // can attach to — otherwise it could never be attached to anything.
      if (
        input.profileKind === "role" &&
        (!input.applicableKinds || input.applicableKinds.length === 0)
      ) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "A role profile requires a non-empty applicableKinds (the base kinds it can attach to)",
        });
      }

      // Validate parent profile if provided
      if (input.parentProfileId) {
        const parent = await profileRepo.getById(input.parentProfileId);
        if (!parent) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `Parent profile not found: ${input.parentProfileId}`,
          });
        }

        // Check for inheritance cycles
        const resolutionService = new ProfileResolutionService(db);
        const hierarchy = await resolutionService.getProfileHierarchy(
          input.parentProfileId
        );
        const cycle = hierarchy.find((p) => p.slug === input.slug);
        if (cycle) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `Inheritance cycle detected: ${input.slug} would create a cycle`,
          });
        }
      }

      // 1. Emit .requested event
      const requestedEvent = await auditLog({
        subjectType: "profile",
        action: "create",
        phase: "requested",
        subjectId: profileId,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
        correlationId,
        data: {
          slug: input.slug,
          displayName: input.displayName,
          parentProfileId: input.parentProfileId,
          scope: input.scope,
        },
      });

      // A shared kind is also opened to every extra workspace named: the
      // key's grant must allow defining a kind in each (S7).
      if (input.scope === "shared") {
        for (const wsId of input.allowedWorkspaceIds ?? []) {
          await assertKeyMayWrite({
            subjectType: "profile",
            action: "create",
            workspaceId: wsId,
            data: { id: profileId },
          });
        }
      }

      // Each field riding the kind's proposal is a property_def write the
      // key must be allowed to make ITSELF, checked where it would land — a
      // base def is pod-wide schema (workspace NULL), only an overlay is this
      // space's — exactly as `createPropertyDef` checks it (S7). Without this a
      // key scoped to one space could land pod-wide fields through a kind
      // proposal. Refuses, never proposes (review of #199, M2).
      for (const field of input.deferredFields ?? []) {
        await assertKeyMayWrite({
          subjectType: "property_def",
          action: "create",
          workspaceId: field.overlay === true ? ctx.workspaceId : null,
          data: {
            slug: field.slug,
            valueType: field.valueType,
            overlay: field.overlay === true,
          },
        });
      }

      // 2. Permission check (may create proposal)
      const perm = await checkPermissionOrPropose({
        userId: ctx.userId,
        agentUserId: input.agentUserId,
        workspaceId: ctx.workspaceId,
        // Where the profile LANDS for the key's grant: a system or per-user
        // profile is owned by no workspace (pod scope), not the caller's lens.
        grantWorkspaceId:
          input.scope === "system" || input.scope === "user"
            ? null
            : ctx.workspaceId,
        subjectType: "profile",
        action: "create",
        source: input.source,
        reasoning: input.reasoning,
        correlationId,
        requestedEventId: requestedEvent?.id,
        data: {
          id: profileId,
          slug: input.slug,
          displayName: input.displayName,
          parentProfileId: input.parentProfileId,
          uiHints: input.uiHints,
          defaultValues: input.defaultValues,
          scope: input.scope,
          entityScope: input.entityScope,
          profileKind: input.profileKind,
          applicableKinds: input.applicableKinds,
          // Carried so the `profile/create` approve-executor materializes the
          // role's category — dropping it here approves a role that
          // `entity.query { roleCategory }` can never match.
          roleCategory: input.roleCategory,
          ...(input.deferredFields?.length
            ? { kindFields: input.deferredFields }
            : {}),
        },
        // The duplicate door's answer (B2): the existing kinds ride the card.
        ...(kindDuplicate
          ? {
              duplicateCheck: kindDuplicate,
              possibleDuplicate: kindDuplicate.status === "possible",
            }
          : {}),
      });

      if ("denied" in perm && perm.denied) {
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      }
      if ("proposalId" in perm) {
        return {
          profile: null as Record<string, unknown> | null,
          status: "proposed",
          message: proposedMessageFor(
            perm.proposalType,
            "Profile creation proposed for review"
          ),
          proposalId: perm.proposalId,
          ...(input.deferredFields?.length
            ? { fieldsIncluded: input.deferredFields.length }
            : {}),
        };
      }

      // 3. Materialize — inline DB write (auto-approved)
      let userId: string | undefined;
      let workspaceId: string | undefined;

      if (input.scope === "system") {
        userId = undefined;
        workspaceId = undefined;
      } else if (input.scope === "shared") {
        // Shared profiles are owned by the creating workspace
        workspaceId = ctx.workspaceId;
      } else if (input.scope === "workspace") {
        workspaceId = ctx.workspaceId;
      } else if (input.scope === "user") {
        userId = ctx.userId;
      }

      // Provenance (0263) is SERVER-decided, never a client input: the approve
      // executor sets `ctx.profileProvenance` when it materializes a proposal
      // (agent- or human-authored); every other caller reaching this direct
      // branch is a human (D6 floors every agent create to a proposal).
      const provenance = (
        ctx as {
          profileProvenance?: {
            origin: "agent" | "authored";
            ownerKind?: "proposal";
            ownerId?: string;
          };
        }
      ).profileProvenance;
      const profile = await profileRepo.create({
        id: profileId,
        slug: input.slug,
        origin: provenance?.origin ?? "authored",
        ...(provenance?.ownerKind && provenance.ownerId
          ? { ownerKind: provenance.ownerKind, ownerId: provenance.ownerId }
          : {}),
        displayName: input.displayName,
        parentProfileId: input.parentProfileId,
        uiHints: input.uiHints,
        defaultValues: input.defaultValues,
        scope: input.scope as ProfileScope,
        entityScope: input.entityScope,
        userId,
        workspaceId,
        ...(input.profileKind ? { profileKind: input.profileKind } : {}),
        ...(input.applicableKinds
          ? { applicableKinds: input.applicableKinds }
          : {}),
        ...(input.roleCategory != null
          ? { roleCategory: input.roleCategory }
          : {}),
      });

      // For shared profiles, grant access to the creating workspace + any extra workspaces
      if (input.scope === "shared") {
        await profileRepo.grantAccess(profile.id, ctx.workspaceId, ctx.userId);
        for (const wsId of input.allowedWorkspaceIds ?? []) {
          if (wsId !== ctx.workspaceId) {
            await profileRepo.grantAccess(profile.id, wsId, ctx.userId);
          }
        }
      }

      // No look is made for the kind here (founder, 7 Dec 2026): a new kind
      // gets no saved bento view, no `profileBentoViewIds` entry and no
      // sidebar item. Its look is created on purpose, as a surface
      // (synap_find_surfaces / synap_create_surface), and `resolveDashboard`
      // answers `{ viewId: null }` until then.

      // 4. Emit .completed event + side-effects
      auditLog({
        subjectType: "profile",
        action: "create",
        phase: "completed",
        subjectId: profile.id,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
        correlationId,
        data: {
          slug: profile.slug,
          displayName: profile.displayName,
          scope: input.scope,
        },
      });

      logger.info(
        { profileId: profile.id, slug: profile.slug, userId: ctx.userId },
        "Profile created"
      );

      return { profile };
    }),

  /**
   * Update a profile
   */
  update: workspaceProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        displayName: z.string().min(1).max(200).optional(),
        parentProfileId: z.string().uuid().optional().nullable(),
        uiHints: ProfileUiHintsInput.optional(),
        /** Default property values applied to new entities of this type. */
        defaultValues: z.record(z.string(), z.unknown()).optional(),
        /**
         * Change the profile scope. Caller must own the profile (workspaceId matches).
         * Changing to "shared" requires owning workspace context.
         * Changing from "shared" → other automatically revokes all existing grants.
         */
        scope: ProfileScopeSchema.optional(),
        /**
         * When changing scope to "shared": additional workspace IDs to grant access.
         * The owning workspace always keeps access.
         */
        allowedWorkspaceIds: z.array(z.string().uuid()).optional(),
        /** Whether entities of this type are pod-wide or workspace-scoped */
        entityScope: z.enum(["pod", "workspace"]).optional(),
        /**
         * Role hats: extra kind slugs MERGED into applicableKinds (widen only).
         */
        applicableKinds: z.array(z.string()).optional(),
        /**
         * System-default renderer for the LIST slot of this profile.
         * Pass `null` to clear the default (so the resolver returns the
         * hardcoded system fallback). See Profile Renderer North Star.
         */
        defaultListRenderer: podDefaultRendererRef("list")
          .nullable()
          .optional(),
        /** System-default renderer for the DETAIL slot. */
        defaultDetailRenderer: podDefaultRendererRef("detail")
          .nullable()
          .optional(),
        /** System-default renderer for the DASHBOARD slot (per-profile bento). */
        defaultDashboardRenderer: podDefaultRendererRef("dashboard")
          .nullable()
          .optional(),
        /**
         * Per-kind AI behavioral posture (base layer). `null` clears back to
         * code defaults. Workspace overlay: workspaces.settings.profileAiPosture.
         */
        aiPosture: z
          .object({
            explainWhy: z.boolean().optional(),
            openAfterCreate: z.boolean().optional(),
            attachOutputs: z.boolean().optional(),
            directives: z.array(z.string()).optional(),
            // An AI's near-twin of a record of this kind (decision a74280cf):
            // read by the duplicate door through `readNearTwinPosture`.
            nearTwin: z
              .object({
                refuseAt: z.number().gt(0).lte(1),
                adviseAt: z.number().gt(0).lte(1),
                logFrom: z.number().gt(0).lte(1).optional(),
                refuseOntoCategories: z.array(z.string()).optional(),
                bodyChars: z.number().int().min(0).max(5000).optional(),
                appendTo: z
                  .object({
                    property: z.string().min(1),
                    maxChars: z.number().int().positive(),
                  })
                  .optional(),
              })
              .refine((n) => n.adviseAt <= n.refuseAt, {
                message: "adviseAt must not be above refuseAt",
              })
              .optional(),
          })
          .nullable()
          .optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      const profileRepo = new ProfileRepository(db);
      const resolutionService = new ProfileResolutionService(db);

      // Verify profile exists and is accessible
      const existing = await resolutionService.resolveProfile(
        input.id,
        ctx.userId,
        ctx.workspaceId
      );

      if (!existing) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Profile not found: ${input.id}`,
        });
      }

      // POD-WIDE FIELD GATE. A profile row is shared across the whole pod, so
      // `scope`, `entityScope`, `aiPosture` and the three default renderers
      // change behaviour for EVERY workspace — see profile-pod-wide-fields.ts
      // for exactly which fields are gated, which are not, and why. Previously
      // only `scope` was checked here; the rest were written below with no gate
      // at all, so any member of any workspace that could see a shared/system
      // profile could flip pod-wide entity placement and agent posture.
      //
      // An OWNED profile (workspace / user / shared-with-a-home) is gated as a
      // whole on its owner, read from the loaded row — the old check compared
      // the owning workspace to the REQUEST's workspace, and left every
      // non-pod-wide field open to anyone who could resolve the profile.
      // A pod-owned profile (system / unowned shared) keeps cosmetic edits open
      // and requires pod admin only for the pod-wide fields.
      const changedPodWide = changedPodWideProfileFields(input, existing);
      if (profileOwnershipRequirement(existing).kind !== "pod-admin") {
        await assertProfileSchemaWrite(db, ctx.userId, existing, {
          level: "editor",
          actingWorkspaceId: ctx.workspaceId,
        });
      } else if (changedPodWide.length > 0) {
        // Throws FORBIDDEN "Pod admin access required" through the SAME check
        // podAdminProcedure uses.
        await assertPodAdmin(ctx.userId);
      }

      if (input.scope !== undefined && input.scope !== existing.scope) {
        // Downgrading from "shared" → revoke all existing grants
        if (existing.scope === "shared") {
          const grantedWorkspaces = await profileRepo.getGrantedWorkspaces(
            input.id
          );
          for (const wsId of grantedWorkspaces) {
            await profileRepo.revokeAccess(input.id, wsId);
          }
        }
      }

      // Check for inheritance cycles if parent is being changed
      if (input.parentProfileId !== undefined) {
        if (input.parentProfileId) {
          const parent = await profileRepo.getById(input.parentProfileId);
          if (!parent) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: `Parent profile not found: ${input.parentProfileId}`,
            });
          }

          // Check for cycles
          const hierarchy = await resolutionService.getProfileHierarchy(
            input.parentProfileId
          );
          const cycle = hierarchy.find((p) => p.id === input.id);
          if (cycle) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: `Inheritance cycle detected`,
            });
          }
        }
      }

      // POD-SCOPE RENDERER WRITE. `getEffectiveRenderer` layer 2 reads
      // `defaultRenderers[contentKind]` FIRST and only falls back to the legacy
      // singular column, so writing the column alone lands where the resolver
      // never looks once the map has an entry. Mirror `setProfileRenderer`
      // (services/profiles/set-profile-renderer.ts, scope: "pod") exactly:
      // update BOTH the map and the deprecated column, so the two pod-scope
      // doors stay equivalent.
      const existingDefaultRenderers = ((
        existing as { defaultRenderers?: Record<string, unknown> | null }
      ).defaultRenderers ?? {}) as Record<string, RendererRef | null>;
      const nextDefaultRenderers = { ...existingDefaultRenderers };
      let defaultRenderersChanged = false;
      const RENDERER_INPUT_TO_CONTENT_KIND = [
        ["defaultListRenderer", "collection"],
        ["defaultDetailRenderer", "entity-detail"],
        ["defaultDashboardRenderer", "entity-profile"],
      ] as const;
      for (const [field, contentKind] of RENDERER_INPUT_TO_CONTENT_KIND) {
        const ref = input[field];
        if (ref === undefined) continue;
        const now =
          existingDefaultRenderers[contentKind] ??
          (existing[field] as RendererRef | null);
        // Sent back as it was: nothing is pointed anywhere new.
        const same =
          ref?.kind === "view" &&
          now?.kind === "view" &&
          now.viewId === ref.viewId;
        if (!same)
          await assertMayPointAtView(ref, {
            slug: existing.slug,
            userId: ctx.userId,
          });
        defaultRenderersChanged = true;
        // `null` clears the binding entirely (resolver falls back to layer 3),
        // matching the `defaultListRenderer: null` semantics documented above.
        if (ref === null) delete nextDefaultRenderers[contentKind];
        else nextDefaultRenderers[contentKind] = ref;
      }

      let applicableKindsUpdate: string[] | undefined;
      if (input.applicableKinds !== undefined) {
        if (existing.profileKind !== "role") {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "applicableKinds can only be set on a role profile",
          });
        }
        const { next, widened } = mergeApplicableKinds(
          existing.applicableKinds,
          input.applicableKinds
        );
        if (widened && next) applicableKindsUpdate = next;
      }

      const updated = await profileRepo.update(input.id, {
        ...(defaultRenderersChanged
          ? { defaultRenderers: nextDefaultRenderers }
          : {}),
        displayName: input.displayName,
        parentProfileId: input.parentProfileId ?? undefined,
        // The catalog's presentation stamp is server-owned: a caller's full
        // uiHints replacement that omits it keeps the stored one.
        uiHints: withCatalogPresentationStamp(existing.uiHints, input.uiHints),
        defaultValues: input.defaultValues,
        scope: input.scope as ProfileScope | undefined,
        entityScope: input.entityScope,
        defaultListRenderer: input.defaultListRenderer,
        defaultDetailRenderer: input.defaultDetailRenderer,
        defaultDashboardRenderer: input.defaultDashboardRenderer,
        aiPosture: input.aiPosture,
        ...(applicableKindsUpdate
          ? { applicableKinds: applicableKindsUpdate }
          : {}),
      });

      // Invalidate entityScope cache when changed. A `scope` change (or new
      // grants) changes WHICH row `getBySlugForWorkspace` resolves for a
      // (slug, workspace) pair — and both 60s caches are keyed on exactly that
      // pair — so it invalidates them too.
      const resolutionChanged =
        (input.scope !== undefined && input.scope !== existing.scope) ||
        (input.scope === "shared" &&
          (input.allowedWorkspaceIds?.length ?? 0) > 0);
      if (input.entityScope !== undefined || resolutionChanged) {
        ProfileResolutionService.invalidateEntityScopeCache(existing.slug);
      }
      if (resolutionChanged) {
        ProfileResolutionService.invalidateAiPostureCache(existing.slug);
      }
      if (input.aiPosture !== undefined) {
        ProfileResolutionService.invalidateAiPostureCache(existing.slug);
      }

      // When upgrading to "shared" — grant access to owning workspace + extras.
      // The OWNING workspace is the row's, not the request's (a user-scoped
      // profile has none, so it falls back to where the caller acts).
      if (input.scope === "shared") {
        const owningWorkspaceId = existing.workspaceId ?? ctx.workspaceId;
        await profileRepo.grantAccess(input.id, owningWorkspaceId, ctx.userId);
        for (const wsId of input.allowedWorkspaceIds ?? []) {
          if (wsId !== owningWorkspaceId) {
            await profileRepo.grantAccess(input.id, wsId, ctx.userId);
          }
        }
      }

      logger.info(
        { profileId: updated.id, userId: ctx.userId, scope: updated.scope },
        "Profile updated"
      );

      return { profile: updated };
    }),

  /**
   * Delete a profile (soft delete)
   */
  delete: workspaceProcedure
    .input(
      z.object({
        id: z.string().uuid(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      const profileRepo = new ProfileRepository(db);
      const resolutionService = new ProfileResolutionService(db);

      // Verify profile exists and is accessible
      const existing = await resolutionService.resolveProfile(
        input.id,
        ctx.userId,
        ctx.workspaceId
      );

      if (!existing) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Profile not found: ${input.id}`,
        });
      }

      // Don't allow deleting system profiles
      if (existing.scope === "system") {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Cannot delete system profiles",
        });
      }

      await assertProfileSchemaWrite(db, ctx.userId, existing, {
        level: "editor",
        actingWorkspaceId: ctx.workspaceId,
      });

      await profileRepo.delete(input.id);

      // Invalidate entityScope cache for deleted profile
      ProfileResolutionService.invalidateEntityScopeCache(existing.slug);

      logger.info(
        { profileId: input.id, userId: ctx.userId },
        "Profile deleted"
      );

      return { success: true };
    }),

  /**
   * PROPOSE retiring a kind (pod hygiene D5/D7). Never writes the profile: it
   * files a `profile/retire` proposal a human approves, or — when the kind is
   * still in use — refuses and files a `profile/merge` suggestion instead.
   * Retire is soft (`isActive=false`) and reversible via `reactivate()`.
   */
  proposeRetire: workspaceProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        reason: z.string().max(2000).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      // Same visibility gate as `delete`: the caller's lens must see the row.
      const existing = await new ProfileResolutionService(db).resolveProfile(
        input.id,
        ctx.userId,
        ctx.workspaceId
      );
      if (!existing) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Profile not found: ${input.id}`,
        });
      }
      // The schema-write gate on the LOADED row, before anything is filed —
      // the same authority every profile schema write passes.
      await assertProfileSchemaWrite(db, ctx.userId, existing, {
        level: "editor",
        actingWorkspaceId: ctx.workspaceId,
      });
      return proposeProfileRetire({
        userId: ctx.userId,
        profileId: input.id,
        actingWorkspaceId: ctx.workspaceId,
        reason: input.reason,
      });
    }),

  /**
   * Get effective properties for a profile (with inheritance)
   */
  getEffectiveProperties: workspaceProcedure
    .input(
      z.object({
        profileId: z.string().uuid(),
      })
    )
    .query(async ({ input, ctx }) => {
      const db = await getDb();
      const resolutionService = new ProfileResolutionService(db);

      // Verify profile is accessible
      const profile = await resolutionService.resolveProfile(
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

      const effectiveProperties =
        await resolutionService.getEffectiveProperties(
          input.profileId,
          ctx.workspaceId
        );

      return { properties: effectiveProperties };
    }),

  /**
   * Get profile hierarchy (root → leaf)
   */
  getHierarchy: workspaceProcedure
    .input(
      z.object({
        profileId: z.string().uuid(),
      })
    )
    .query(async ({ input, ctx }) => {
      const db = await getDb();
      const resolutionService = new ProfileResolutionService(db);

      // Verify profile is accessible
      const profile = await resolutionService.resolveProfile(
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

      const hierarchy = await resolutionService.getProfileHierarchy(
        input.profileId
      );

      return { hierarchy };
    }),

  /**
   * Grant a workspace access to a shared profile.
   * Idempotent — safe to call multiple times.
   */
  grantAccess: workspaceProcedure
    .input(
      z.object({
        profileId: z.string().uuid(),
        targetWorkspaceId: z.string().uuid(),
        /** Why — shown to the reviewer when this becomes a proposal. */
        reasoning: z.string().max(2000).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      const profileRepo = new ProfileRepository(db);
      const resolutionService = new ProfileResolutionService(db);

      // Verify the profile exists and the calling workspace can see it
      const profile = await resolutionService.resolveProfile(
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
      if (profile.scope !== "shared") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Only shared profiles can have workspace access grants",
        });
      }
      // Only the profile's owner can grant access to others — decided on the
      // row's home workspace, not on the request's.
      await assertProfileSchemaWrite(db, ctx.userId, profile, {
        level: "editor",
        actingWorkspaceId: ctx.workspaceId,
      });

      // GOVERNED (R8a): a grant widens which workspaces may see and use this
      // kind — ADMIN-floored (`profile.grant_access`), so an agent always
      // proposes; a human editor of the home workspace is granted by the same
      // call. Approval replays this procedure (`executors/profile.ts`).
      const perm = await checkPermissionOrPropose({
        userId: ctx.userId,
        agentUserId: ctx.agentUserId ?? undefined,
        workspaceId: ctx.workspaceId,
        subjectType: "profile",
        action: "grant_access",
        reasoning: input.reasoning,
        data: {
          profileId: input.profileId,
          targetWorkspaceId: input.targetWorkspaceId,
          slug: profile.slug,
          displayName: profile.displayName,
        },
      });
      if ("denied" in perm && perm.denied) {
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      }
      if ("granted" in perm && !perm.granted) {
        return {
          success: false as const,
          status: "proposed" as const,
          proposalId: perm.proposalId,
          message: proposedMessageFor(
            perm.proposalType,
            "Sharing this kind with another workspace requires approval."
          ),
        };
      }

      await profileRepo.grantAccess(
        input.profileId,
        input.targetWorkspaceId,
        ctx.userId
      );
      // The grant changes which row the target workspace resolves for this
      // slug — the key both resolution caches are stored under.
      ProfileResolutionService.invalidateEntityScopeCache(profile.slug);
      ProfileResolutionService.invalidateAiPostureCache(profile.slug);

      logger.info(
        {
          profileId: input.profileId,
          targetWorkspaceId: input.targetWorkspaceId,
        },
        "Profile access granted"
      );

      return { success: true as const, status: "granted" as const };
    }),

  /**
   * List profiles across multiple workspaces.
   *
   * Unlike `list` (single-workspace header), this endpoint accepts an explicit
   * `workspaceIds` array and works without an active workspace header.
   * Always includes system profiles and the caller's user profiles.
   *
   * Security: `workspaceIds` filtered to workspaces the caller is a member of.
   * Omitting returns profiles from ALL user's workspaces.
   */
  listMulti: protectedProcedure
    .input(
      z.object({
        workspaceIds: z.array(z.string().uuid()).optional(),
      })
    )
    .query(async ({ input, ctx }) => {
      const { validateWorkspaceAccess } =
        await import("../utils/workspace-membership.js");

      const validatedIds = await validateWorkspaceAccess(
        ctx.userId,
        input.workspaceIds
      );

      const db = await getDb();
      const profileRepo = new ProfileRepository(db);

      // Union accessible profiles across all validated workspaces
      const seen = new Set<string>();
      const allProfiles = [];

      for (const wsId of validatedIds) {
        const profiles = await profileRepo.getAccessibleProfiles(
          ctx.userId,
          wsId
        );
        for (const p of profiles) {
          if (!seen.has(p.id)) {
            seen.add(p.id);
            allProfiles.push(p);
          }
        }
      }

      // If no workspace IDs available, still return system + user profiles
      if (validatedIds.length === 0) {
        const systemProfiles = await profileRepo.getAccessibleProfiles(
          ctx.userId,
          "" // empty string won't match workspace profiles, only system+user
        );
        for (const p of systemProfiles) {
          if (!seen.has(p.id)) {
            seen.add(p.id);
            allProfiles.push(p);
          }
        }
      }

      return { profiles: allProfiles };
    }),

  /**
   * Get all profiles sharing a given semantic slug across workspaces.
   *
   * Returns every workspace-scoped (or shared/system) profile tagged with
   * `semanticSlug`, filtered to workspaces the caller is a member of.
   * Use this to power cross-workspace views: "all tasks", "all projects", etc.
   */
  getBySemanticSlug: protectedProcedure
    .input(
      z.object({
        semanticSlug: z.string(),
        workspaceIds: z.array(z.string().uuid()).optional(),
      })
    )
    .query(async ({ input, ctx }) => {
      const { validateWorkspaceAccess } =
        await import("../utils/workspace-membership.js");

      const validatedIds = await validateWorkspaceAccess(
        ctx.userId,
        input.workspaceIds
      );

      const db = await getDb();
      const profileRepo = new ProfileRepository(db);
      const matchingProfiles = await profileRepo.getBySemanticSlug(
        input.semanticSlug,
        validatedIds.length > 0 ? validatedIds : undefined
      );

      return { profiles: matchingProfiles };
    }),

  /**
   * Revoke a workspace's access to a shared profile.
   */
  revokeAccess: workspaceProcedure
    .input(
      z.object({
        profileId: z.string().uuid(),
        targetWorkspaceId: z.string().uuid(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      const profileRepo = new ProfileRepository(db);
      const resolutionService = new ProfileResolutionService(db);

      const profile = await resolutionService.resolveProfile(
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
      if (profile.scope !== "shared") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Only shared profiles can have workspace access revoked",
        });
      }
      await assertProfileSchemaWrite(db, ctx.userId, profile, {
        level: "editor",
        actingWorkspaceId: ctx.workspaceId,
      });

      await profileRepo.revokeAccess(input.profileId, input.targetWorkspaceId);

      logger.info(
        {
          profileId: input.profileId,
          targetWorkspaceId: input.targetWorkspaceId,
        },
        "Profile access revoked"
      );

      return { success: true };
    }),

  /**
   * Reorder the properties of a profile by updating their displayOrder.
   * Accepts the full ordered list of property def IDs for the profile.
   */
  reorderProperties: workspaceProcedure
    .input(
      z.object({
        profileId: z.string().uuid(),
        /** Property def IDs in the desired display order */
        orderedPropertyDefIds: z.array(z.string().uuid()),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      const profilePropertyRepo = new ProfilePropertyRepository(db);

      // Verify profile exists and is accessible to this workspace
      const resolutionService = new ProfileResolutionService(db);
      const profile = await resolutionService.resolveProfile(
        input.profileId,
        ctx.userId,
        ctx.workspaceId
      );
      if (!profile) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Profile not found",
        });
      }

      // Reordering rewrites links (and upserts ones not yet linked) — the
      // profile's owner decides, never additive.
      await assertProfileSchemaWrite(db, ctx.userId, profile, {
        level: "editor",
        actingWorkspaceId: ctx.workspaceId,
      });

      // Update displayOrder for each property def link
      for (let i = 0; i < input.orderedPropertyDefIds.length; i++) {
        await profilePropertyRepo.link({
          profileId: input.profileId,
          propertyDefId: input.orderedPropertyDefIds[i],
          displayOrder: i,
        });
      }

      logger.info(
        {
          profileId: input.profileId,
          count: input.orderedPropertyDefIds.length,
          userId: ctx.userId,
        },
        "Profile properties reordered"
      );

      return { success: true };
    }),

  /**
   * Get the effective renderer for a profile in this workspace, by slot.
   *
   * Resolves via ProfileResolutionService.getEffectiveRenderer through the
   * chain: workspace overlay → profile system default → hardcoded fallback.
   *
   * Uses `podProcedure` so callers without an active workspace (Eve OS,
   * cross-pod surfaces) can still resolve — they skip the workspace overlay
   * and receive `profile default → fallback`. Studio/CRM pass their workspace
   * header as usual and get the full three-layer resolution.
   *
   * Omit `slot` to receive both slots in one round-trip — typical for
   * `<EntityRenderer>` mounting.
   *
   * The response also carries a sibling `sources` map (`"workspace"` |
   * `"profile"` | `"default"` per ContentKind) so callers can tell an EXPLICIT
   * binding apart from the hardcoded system fallback — layer 3 always returns a
   * ref, so the ref alone can't answer "is anything actually configured?".
   * Additive key: existing consumers that read `result[contentKind]` are
   * unaffected. With `subjectId` naming an entity the caller sees, `attached`
   * carries that entity's own look per slot (its attached surfaces), else
   * null.
   *
   * ONE READ FOR ANY RENDERER TARGET (wave eb60e1fd): `profileSlug` is the
   * stored subject kind and `subjectId` the object — `playbook`,
   * `automation`, `run`, `view`, a home's `workspace` or `project`
   * (`RENDERER_TARGETS`), or `capability` (answered from its page-set). For
   * an anchor kind (a playbook, a workspace, a project) `attached` carries
   * its `detail` look. `bindings` says, per content kind, which
   * `renderer_bindings` row answered (`scope`, and `subjectId`: the object's
   * own row, or null for the kind-wide row), null when no binding row did.
   * The existing door was extended rather than a twin added: the desktop
   * already reads per-object looks through it (`BoundObjectDetailCell`), and
   * every host already feeds its answer to the one resolution.
   *
   * A DOCUMENT's look (`RENDERER_TARGETS.document`, store `attaches`, Look
   * picker slice 3) is read by `target: {kind: 'document', id}` instead of
   * `profileSlug`: `document` is also an entity kind's slug, whose
   * bindings and records keep answering under `profileSlug: 'document'`. A
   * document has no binding, so the answer carries only `attached`. A
   * GOAL's Home is read the same way (`target: {kind: 'track', id}`): `track`
   * is an entity kind's slug too.
   *
   * Spec: synap-app/docs/architecture/profile-renderer.md
   */
  getEffectiveRenderers: podProcedure
    .input(
      z
        .object({
          /** A kind (or a per-object target's subject kind); omitted only with `target`. */
          profileSlug: z.string().optional(),
          /**
           * ONE object whose look is an attached surface and no subject kind
           * (a document, a goal): its `detail` look, answered as `attached`. Instead
           * of `profileSlug`.
           */
          target: z
            .object({
              kind: z.enum(ATTACHED_LOOK_TARGET_KINDS),
              id: z.string().uuid(),
            })
            .optional(),
          contentKind: ProfileContentKindSchema.optional(),
          // Explicit lens: undefined = use header (unchanged behavior); null =
          // pod-wide (no workspace overlay); string = that workspace's overlay.
          workspaceId: z.string().nullable().optional(),
          /**
           * ONE object's id, enabling the three `·object` rungs of
           * `renderer_bindings`. Omitted = per-KIND resolution only, byte-identical
           * to the behaviour before the table existed.
           *
           * The field name is the browser's: `BoundObjectDetailCell` sends
           * `{ profileSlug: objectKind, subjectId: objectId }`, and `subject_kind`
           * for a non-entity IS the object-nav kind string — which is why
           * `profileSlug` above passes an unresolved string straight through.
           */
          subjectId: z.string().optional(),
          /**
           * The project the host renders inside (0487), enabling the two
           * `project` rungs: inside a project its choice beats the space's.
           * Omitted = no project rungs, byte-identical to before. Honoured only
           * when the caller can read the project (the `projects` VisibilityRule);
           * a project they cannot see reads as no project context. A project's
           * Home (`profileSlug` `project`) always resolves in that project.
           */
          projectId: z.string().uuid().optional(),
        })
        .refine(
          (i) => (i.profileSlug === undefined) !== (i.target === undefined),
          {
            message: "Pass profileSlug or target, not both.",
          }
        )
    )
    .query(async ({ input, ctx }) => {
      // A document's look, a goal's Home: its attached `detail` surface, read on the
      // caller's floor. No binding, no "Open in" choice: nothing else is read.
      if (input.target) {
        const { readAnchorLooks } =
          await import("../services/surfaces/attach.js");
        return {
          "entity-detail": null,
          "entity-card": null,
          "entity-profile": null,
          collection: null,
          sources: {
            "entity-detail": null,
            "entity-card": null,
            "entity-profile": null,
            collection: null,
          },
          bindings: EMPTY_BINDINGS,
          userChoice: null,
          attached: await readAnchorLooks(AccessContext.from(ctx), {
            kind: input.target.kind,
            id: input.target.id,
          }),
        };
      }
      const db = await getDb();
      const resolutionService = new ProfileResolutionService(db);

      // Honor an explicit input lens (strict !== undefined so an explicit null
      // stays pod-wide and does NOT fall back to the header).
      const lensWorkspaceId =
        input.workspaceId !== undefined ? input.workspaceId : ctx.workspaceId;

      // Accept UUID or human-readable slug — resolve to canonical slug first.
      // The refine above: with no target, profileSlug is set.
      const inputSlug = input.profileSlug as string;
      const resolved = await resolutionService.resolveProfile(
        inputSlug,
        ctx.userId,
        lensWorkspaceId
      );
      const profileSlug = resolved?.slug ?? inputSlug;
      // The lens the bindings resolve in: the host's. A Home is no binding
      // (`RENDERER_TARGETS.home`, store `scope_home`): it is answered below
      // as the scope's `attached` look.
      const bindingLens = lensWorkspaceId ?? null;

      /**
       * The resolution lens. Both fields only ever ADD rungs, so a caller that
       * sends neither resolves exactly as before.
       *
       * THIS IS THE READ SIDE OF `renderer_bindings`. Until 2026-09-04 no
       * production caller passed it: the write door minted `user`- and
       * `object`-scoped bindings and the six-rung ladder existed, but every
       * caller passed three arguments, so five of the six rungs were
       * unreachable and a per-user or per-object binding could never win.
       */
      const scope = {
        userId: ctx.userId ?? null,
        subjectId: input.subjectId ?? null,
        projectId: await readableBindingProject(
          AccessContext.from(ctx),
          bindingProjectFor(profileSlug, input.subjectId, input.projectId)
        ),
      };

      // ONE capability's page-set (`RENDERER_TARGETS.capability`): its own
      // store, read here so a host reads the effective look of ANY renderer
      // target through this one door (`profileSlug` = the target's subject
      // kind, `subjectId` = the object). `detail` → `entity-detail`,
      // `dashboard` → `entity-profile` (`SLOT_TO_CONTENT_KIND`); the page-set's
      // own default (`capability`) is seen in every space, so it reads as
      // `pod`. A capability the caller cannot see answers nothing bound.
      if (profileSlug === "capability" && input.subjectId) {
        return readCapabilityLooks({
          db,
          capabilityId: input.subjectId,
          userId: ctx.userId,
          workspaceId: lensWorkspaceId ?? null,
          contentKind: input.contentKind,
        });
      }

      // Always return the full ContentKind-keyed map; when `contentKind` is
      // given, only that one is resolved (the rest stay null).
      const base: Record<ProfileContentKind, RendererRef | null> = {
        "entity-detail": null,
        "entity-card": null,
        "entity-profile": null,
        collection: null,
      };
      const baseSources: Record<
        ProfileContentKind,
        ProfileRendererSource | null
      > = {
        "entity-detail": null,
        "entity-card": null,
        "entity-profile": null,
        collection: null,
      };

      // The caller's own explicit choice for this kind's detail ("Open in"),
      // which `sources` cannot express: after an unbind it reads the same as a
      // user who never chose. A reconnect must not overwrite a non-null choice.
      const userChoice = ctx.userId
        ? await readUserRendererChoice(db, {
            userId: ctx.userId,
            subjectKind: profileSlug,
            contentKind: "entity-detail",
          })
        : null;

      // The object's OWN look (decision D2): the surfaces attached to the
      // named entity in its `detail` and `card` slots, read on the caller's
      // floors. The one resolution reads it ahead of the kind's binding
      // (`readAttachedLooks`); null = not answered (no entity named, or not
      // one the caller sees), and only then is the legacy mirror read.
      // Imported lazily, as `setEntityRenderer` imports it: the surfaces
      // service loads only when an object is named.
      //
      // A per-object renderer target (`perObjectTargetOfSubjectKind`: a
      // playbook, an automation, a run, a view, a home's `workspace` or
      // `project`) is no entity: its own look is the surface attached to it
      // when it is an anchor kind (a playbook, a workspace, a project:
      // `readAnchorLooks`), and none otherwise.
      const objectTarget = perObjectTargetOfSubjectKind(profileSlug);
      const attached = !input.subjectId
        ? null
        : objectTarget === null
          ? await (
              await import("../services/surfaces/attach.js")
            ).readEntityLooks(AccessContext.from(ctx), input.subjectId)
          : isAnchorKind(profileSlug)
            ? await (
                await import("../services/surfaces/attach.js")
              ).readAnchorLooks(AccessContext.from(ctx), {
                kind: profileSlug,
                id: input.subjectId,
              })
            : null;

      if (input.contentKind) {
        const target = await resolutionService.getEffectiveRendererWithSource(
          profileSlug,
          bindingLens,
          input.contentKind,
          scope
        );
        return {
          ...base,
          [input.contentKind]: target.ref,
          sources: { ...baseSources, [input.contentKind]: target.source },
          bindings: {
            ...EMPTY_BINDINGS,
            [input.contentKind]: bindingOf(target),
          },
          userChoice,
          attached,
        };
      }

      const [entityDetail, entityCard, entityProfile, collection] =
        await Promise.all([
          resolutionService.getEffectiveRendererWithSource(
            profileSlug,
            bindingLens,
            "entity-detail",
            scope
          ),
          resolutionService.getEffectiveRendererWithSource(
            profileSlug,
            bindingLens,
            "entity-card",
            scope
          ),
          resolutionService.getEffectiveRendererWithSource(
            profileSlug,
            bindingLens,
            "entity-profile",
            scope
          ),
          resolutionService.getEffectiveRendererWithSource(
            profileSlug,
            bindingLens,
            "collection",
            scope
          ),
        ]);
      return {
        "entity-detail": entityDetail.ref,
        "entity-card": entityCard.ref,
        "entity-profile": entityProfile.ref,
        collection: collection.ref,
        sources: {
          "entity-detail": entityDetail.source,
          "entity-card": entityCard.source,
          "entity-profile": entityProfile.source,
          collection: collection.source,
        },
        bindings: {
          "entity-detail": bindingOf(entityDetail),
          "entity-card": bindingOf(entityCard),
          "entity-profile": bindingOf(entityProfile),
          collection: bindingOf(collection),
        },
        userChoice,
        attached,
      };
    }),

  /**
   * Admin: every kind as pod admin's Kinds grid and a kind's page read it
   * (decision 8ec6b558): its declared lifecycle, its links to other kinds,
   * the spaces holding its records and the processes that work it. A
   * constant number of queries (`services/profiles/admin-kinds-overview.ts`).
   * tRPC only: the Hub has no admin twin.
   */
  adminKindsOverview: podAdminProcedure.query(() => readAdminKindsOverview()),

  /**
   * How a PAGE of kinds looks, for pod admin's Building blocks › In use (pod
   * admins only): each kind's card and detail renderer and where the choice
   * comes from (`user` › `workspace` › `pod` › `profile` › `default`), through
   * the ONE resolution `getEffectiveRenderers` uses
   * (`getEffectiveRendererWithSource`), so the page and every app agree.
   *
   * One call per page of kinds (at most `KIND_LOOKS_PAGE_MAX`), never one
   * per kind. A kind whose resolution fails is `failed` on its own row: one
   * failure never blanks the page. `workspaceId`: null = pod-wide (no space
   * rung), a uuid = that space's lens.
   */
  kindLooks: podAdminProcedure
    .input(
      z.object({
        profileSlugs: z
          .array(z.string().min(1).max(200))
          .min(1)
          .max(KIND_LOOKS_PAGE_MAX),
        workspaceId: z.string().uuid().nullable().default(null),
      })
    )
    .query(async ({ input, ctx }) => {
      const resolution = new ProfileResolutionService(await getDb());
      const scope = { userId: ctx.userId ?? null };
      const slugs = [...new Set(input.profileSlugs)];
      const settled = await Promise.allSettled(
        slugs.map((slug) =>
          Promise.all(
            (["entity-card", "entity-detail"] as const).map((contentKind) =>
              resolution.getEffectiveRendererWithSource(
                slug,
                input.workspaceId,
                contentKind,
                scope
              )
            )
          )
        )
      );
      return {
        looks: settled.map((s, i) => {
          const profileSlug = slugs[i]!;
          if (s.status === "rejected") {
            logger.warn(
              { profileSlug, err: String(s.reason) },
              "kindLooks: a kind's look could not be resolved"
            );
            return { profileSlug, status: "failed" as const };
          }
          const [card, detail] = s.value;
          return {
            profileSlug,
            status: "ok" as const,
            card: { ref: card.ref, source: card.source },
            detail: { ref: detail.ref, source: detail.source },
          };
        }),
      };
    }),

  /**
   * Set the per-workspace renderer override for a profile in this workspace.
   *
   * Edits `workspaces.settings.profileRenderers[slug][slot]`. Pass `ref: null`
   * to clear the overlay (so the resolver falls back to the profile default).
   *
   * This is the workspace-level write path. To change the profile's own
   * system default (visible to every workspace using it), use `update` with
   * `defaultListRenderer` / `defaultDetailRenderer`.
   *
   * Governance follows the authenticated actor from context. Trusted operators
   * apply immediately; agent/AI and under-authorized writes become the existing
   * `profile/renderer.set` proposal and materialize through the same service
   * after approval.
   */
  setProfileRendererOverride: workspaceProcedure
    .input(
      z
        .object({
          profileSlug: z.string(),
          contentKind: ProfileContentKindSchema,
          ref: RendererRefSchema.nullable(),
          // WHERE the binding is written: 'workspace' overlays this kind for this
          // workspace; 'pod' sets the profile-wide default across every workspace;
          // 'user' is MY personal override, invisible to everyone else;
          // 'project' is the project's choice (with `projectId`), read inside it.
          // Derived from RENDERER_SCOPES — never a hand-written copy.
          scope: z.enum(RENDERER_SCOPES).default("workspace"),
          /** The project of a `scope: 'project'` binding (0487). */
          projectId: z.string().uuid().optional(),
          /**
           * Bind for ONE object instead of the whole kind. A GOVERNED EXCEPTION:
           * the default is kind-level, and this reaches `renderer_bindings`
           * through the same `profile/renderer.set` gate as any other write.
           */
          subjectId: z.string().min(1).optional(),
          // WHICH HOST renders the binding. Omitted = the in-app surface;
          // 'mcp-app' picks the cell shown inside outside AI hosts.
          surface: z.enum(RENDERER_SURFACES).optional(),
        })
        .superRefine((value, refineCtx) => {
          // The shared placement rule, BEFORE governance — a misplaced
          // `source-app` must not be stored as a proposal only to fail on approval.
          const violation = rendererRefScopeViolation(
            value.ref,
            value.scope,
            PROFILE_CONTENT_KIND_TO_SLOT[value.contentKind]
          );
          if (violation) {
            refineCtx.addIssue({
              code: "custom",
              path: ["ref"],
              message: violation,
            });
          }
        })
    )
    .mutation(async ({ input, ctx }) => {
      const slot = PROFILE_CONTENT_KIND_TO_SLOT[input.contentKind];
      // The target rule every renderer door runs BEFORE its gate (the Hub
      // route does too): a view or playbook renderer names ONE object the
      // caller can open, any other kind is whole-kind only. Without it an
      // agent's whole-kind `view` binding was filed for approval.
      await assertRendererBindingTarget({
        profileSlug: input.profileSlug,
        slot,
        scope: input.scope,
        subjectId: input.subjectId,
        userId: ctx.userId,
      });
      // A project binding names a project the caller can SEE, before the gate
      // (the Hub door runs the same check); who may edit it is asked at the
      // write, as for the workspace scope.
      const bindingProjectId = bindingProjectOf({
        scope: input.scope,
        profileSlug: input.profileSlug,
        subjectId: input.subjectId,
        projectId: input.projectId,
      });
      if (bindingProjectId) {
        await assertBindingProjectVisible(ctx.userId, bindingProjectId);
      }
      const perm = await checkPermissionOrPropose({
        userId: ctx.userId,
        agentUserId: ctx.agentUserId ?? undefined,
        workspaceId: ctx.workspaceId,
        subjectType: "profile",
        action: "renderer.set",
        source: ctx.source ?? undefined,
        sourceMessageId: ctx.sourceMessageId ?? undefined,
        sessionId: ctx.sessionId ?? undefined,
        projectId: ctx.projectId ?? undefined,
        data: {
          profileSlug: input.profileSlug,
          slot,
          scope: input.scope,
          // Only present for the per-object exception, so a kind-level
          // proposal payload is byte-identical to what it was before.
          ...(input.subjectId ? { subjectId: input.subjectId } : {}),
          // Only present when non-default, so an in-app proposal payload is
          // byte-identical to what it was before 0299.
          ...(input.surface ? { surface: input.surface } : {}),
          // Only present for a project binding (0487), same reasoning.
          ...(bindingProjectId ? { projectId: bindingProjectId } : {}),
          ref: input.ref,
        },
      });

      if ("denied" in perm && perm.denied) {
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      }
      if ("proposalId" in perm) {
        return {
          success: false,
          status: "proposed" as const,
          proposalId: perm.proposalId,
        };
      }

      await setProfileRenderer({
        userId: ctx.userId,
        agentUserId: ctx.agentUserId ?? null,
        workspaceId: ctx.workspaceId,
        profileSlug: input.profileSlug,
        slot,
        ref: input.ref,
        scope: input.scope,
        ...(input.subjectId ? { subjectId: input.subjectId } : {}),
        ...(input.surface ? { surface: input.surface } : {}),
        ...(bindingProjectId ? { projectId: bindingProjectId } : {}),
      });

      logger.info(
        {
          profileSlug: input.profileSlug,
          contentKind: input.contentKind,
          cleared: input.ref === null,
          workspaceId: ctx.workspaceId,
        },
        "Profile renderer override updated"
      );

      return {
        success: true,
        status: "applied" as const,
        proposalId: null,
      };
    }),

  /**
   * Resolve a profile's dashboard — the ONE canonical READ path.
   *
   * Nothing is created here: a backend view is born on the FIRST user edit
   * (see `saveDashboard`). So this resolve is get-if-exists, NEVER
   * get-or-create:
   *
   *   1. The resolved `entity-profile` renderer, when it's a view ref → return it.
   *   2. A `workspace.settings.profileBentoViewIds[slug]` view → adopt +
   *      promote it. That map holds a bento the space's template declared for
   *      the kind, or, on pods made before 7 Dec 2026, the bento that
   *      `profiles.create` and `views.ensureProfileBento` made automatically
   *      (both removed).
   *   3. No view exists → return `{ viewId: null, config: null }`. No default
   *      look is created (founder, 7 Dec 2026): the kind starts with an
   *      invitation to create its look.
   *
   * `userAuthored` reflects `metadata.userAuthored` on the resolved view: true
   * once the user has edited it. A view adopted from the settings map is
   * returned as user-authored, including one made automatically on an older
   * pod: this door cannot tell them apart (their cleanup is an open decision).
   */
  resolveDashboard: workspaceProcedure
    .input(z.object({ profileSlug: z.string() }))
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      const profileRepo = new ProfileRepository(db);
      const resolutionService = new ProfileResolutionService(db);

      const profile = await resolutionService.resolveProfile(
        input.profileSlug,
        ctx.userId,
        ctx.workspaceId
      );
      if (!profile) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Profile '${input.profileSlug}' not found`,
        });
      }

      const loadView = (viewId: string) =>
        db.query.views.findFirst({ where: (v, { eq }) => eq(v.id, viewId) });

      // Reading a kind's look changes it for nobody but who could change it.
      const mayAdopt = async (): Promise<boolean> => {
        try {
          await assertProfileSchemaWrite(db, ctx.userId, profile, {
            level: "admin",
            actingWorkspaceId: ctx.workspaceId,
          });
          return true;
        } catch (err) {
          if (err instanceof TRPCError && err.code === "FORBIDDEN")
            return false;
          throw err;
        }
      };

      const promote = async (viewId: string) => {
        const ref = { kind: "view" as const, viewId };
        // `default_renderers['entity-profile']` is the source of truth; also
        // write the deprecated `default_dashboard_renderer` column for
        // back-compat during the ContentKind transition.
        const existingRenderers = (
          profile as {
            defaultRenderers?: Record<string, unknown> | null;
          }
        ).defaultRenderers;
        await profileRepo.update(profile.id, {
          defaultRenderers: {
            ...(existingRenderers ?? {}),
            "entity-profile": ref,
          },
          defaultDashboardRenderer: ref,
        });
      };

      let pointsElsewhere = false;

      // 1. Canonical: the resolved entity-profile renderer, when it's a view ref.
      const eff = await resolutionService.getEffectiveRenderer(
        input.profileSlug,
        ctx.workspaceId,
        "entity-profile"
      );
      if (eff && (eff as RendererRef).kind === "view") {
        const viewId = (eff as { viewId: string }).viewId;
        const view = await loadView(viewId);
        // A view pinned as the profile's `entity-profile` renderer exists only
        // because the user built it → it's user-authored (mirrors the legacy
        // branch below). The host renders it as the OVERRIDE, not the generator.
        if (view) {
          const shown = await mayReadLook(view, {
            slug: profile.slug,
            kindSpaceId: profile.workspaceId ?? null,
            userId: ctx.userId,
          });
          if (shown) return { viewId, config: view.config, userAuthored: true };
          // Not one this reader opens: this space's own look, if it has one.
          // The kind keeps the look it points to.
          pointsElsewhere = true;
          if (pointsElsewhere)
            return { viewId: null, config: null, userAuthored: false };
        }
      }

      // 2. Legacy adoption: workspace.settings.profileBentoViewIds[id].
      const ws = await db.query.workspaces.findFirst({
        where: eq(workspaces.id, ctx.workspaceId),
        columns: { settings: true },
      });
      // `create` wrote this map keyed by SLUG (`{ [slug]: bentoView.id }`)
      // until 7 Dec 2026 and writes nothing now; existing entries are still
      // adopted. Read by slug first; fall back to the profile id for any
      // older data that may have used the id as the key.
      const legacyMap = (
        ws?.settings as
          { profileBentoViewIds?: Record<string, string> } | null | undefined
      )?.profileBentoViewIds;
      const legacyId = legacyMap?.[profile.slug] ?? legacyMap?.[profile.id];
      if (legacyId) {
        // An id kept in the space's settings: only a view its reader may read.
        const view = await scopedDb(AccessContext.from(ctx)).findFirst<
          typeof views.$inferSelect
        >(views, { where: eq(views.id, legacyId) });
        if (view) {
          // It becomes the kind's only when everybody who has the kind sees it.
          if (
            !pointsElsewhere &&
            isEverybodysLook(view, {
              slug: profile.slug,
              kindSpaceId: profile.workspaceId ?? null,
            }) &&
            (await mayAdopt())
          )
            await promote(legacyId);
          // Adopted as user-authored: a template's bento, a user's, or one
          // made automatically on a pod older than 7 Dec 2026 (not told apart).
          return { viewId: legacyId, config: view.config, userAuthored: true };
        }
      }

      // 3. No persisted view → nothing is created here. The view is born on
      //    the first `saveDashboard`.
      return { viewId: null, config: null, userAuthored: false };
    }),

  /**
   * Persist a profile dashboard — the ONE canonical WRITE path (fired only by a
   * real user edit). Creates the profile-scoped bento view if it doesn't exist
   * yet (lazy birth), promotes it to the profile's `entity-profile` renderer,
   * and marks `metadata.userAuthored = true` so the resolve above renders it as
   * the OVERRIDE instead of re-generating a default.
   *
   * Scope mirrors the profile: pod-wide profile → workspace_id NULL (shared
   * across all workspaces); workspace profile → this workspace.
   */
  saveDashboard: workspaceProcedure
    .input(
      z.object({
        profileSlug: z.string(),
        config: z.record(z.string(), z.any()),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      // Shared singleton — see note above.
      const eventRepo = eventRepository;
      const viewRepo = new ViewRepository(db, eventRepo);
      const profileRepo = new ProfileRepository(db);
      const resolutionService = new ProfileResolutionService(db);

      const profile = await resolutionService.resolveProfile(
        input.profileSlug,
        ctx.userId,
        ctx.workspaceId
      );
      if (!profile) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Profile '${input.profileSlug}' not found`,
        });
      }
      // The look is the kind's: one every space reads is a pod admin's.
      await assertProfileSchemaWrite(db, ctx.userId, profile, {
        level: "admin",
        actingWorkspaceId: ctx.workspaceId,
      });

      const promote = async (viewId: string) => {
        const ref = { kind: "view" as const, viewId };
        const existingRenderers = (
          profile as { defaultRenderers?: Record<string, unknown> | null }
        ).defaultRenderers;
        await profileRepo.update(profile.id, {
          defaultRenderers: {
            ...(existingRenderers ?? {}),
            "entity-profile": ref,
          },
          defaultDashboardRenderer: ref,
        });
      };

      // Find an existing profile-scoped view via the renderer ref.
      const eff = await resolutionService.getEffectiveRenderer(
        input.profileSlug,
        ctx.workspaceId,
        "entity-profile"
      );
      const existingViewId =
        eff && (eff as RendererRef).kind === "view"
          ? (eff as { viewId: string }).viewId
          : null;
      const existingView = existingViewId
        ? await db.query.views.findFirst({
            where: (v, { eq }) => eq(v.id, existingViewId),
          })
        : null;
      // The right asked above is one over the kind, and a kind may point to
      // any view: one of another space, or somebody's personal one that was
      // never made as this look, is not written over. The look then gets a
      // view of its own.
      const isLook = existingView
        ? await mayWriteLook(existingView, {
            profile,
            slug: input.profileSlug,
            userId: ctx.userId,
          })
        : false;

      if (existingView && isLook) {
        const mergedMetadata = {
          ...((existingView.metadata as Record<string, unknown> | null) ?? {}),
          isProfileBento: true,
          profileSlug: input.profileSlug,
          userAuthored: true,
        };
        // Key the UPDATE on the view's OWN creator id, not ctx.userId. The view
        // may be a shared/pod-scoped profile dashboard (workspaceId NULL) first
        // authored by a different member; ViewRepository.update filters
        // `WHERE id = ? AND userId = ?`, so gating on ctx.userId would match no
        // row and silently drop a co-manager's edit. Authorization is
        // established above, on the kind.
        const updated = await viewRepo.update(
          existingView.id,
          {
            config: input.config as Record<string, unknown>,
            metadata: mergedMetadata,
          },
          existingView.userId
        );
        return { viewId: updated.id, config: updated.config };
      }

      // Lazy birth: create the profile-scoped bento view from the edited config.
      // A kind of no space has a look of no space: everybody who has it sees it.
      const viewWorkspaceId =
        profile.entityScope === "pod" || !profile.workspaceId
          ? null
          : ctx.workspaceId;
      const name = profile.displayName ?? input.profileSlug;
      const created = await viewRepo.create(
        {
          name,
          type: "bento",
          workspaceId: viewWorkspaceId,
          userId: ctx.userId,
          scopeProfileIds: [profile.id],
          config: input.config as Record<string, unknown>,
          metadata: {
            isProfileBento: true,
            profileSlug: input.profileSlug,
            userAuthored: true,
          },
        },
        ctx.userId
      );
      await promote(created.id);
      return { viewId: created.id, config: created.config };
    }),
});
