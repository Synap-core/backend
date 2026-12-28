/**
 * Entities Router — Kind + Facets writes (Wave 3 router-decomposition).
 *
 * `attachFacet` / `updateFacet` / `detachFacet` — the ONE facet write door
 * (`FacetRepository`), never a direct `entity_facets` insert.
 */

import { z } from "zod";
import { podProcedure } from "../../trpc.js";
import {
  db,
  eq,
  and,
  isNull,
  getDb,
  eventRepository,
  FacetRepository,
  ProfileResolutionService,
  resolveWorkspacePlacement,
  FacetProfileKindError,
  FacetKindMismatchError,
  roleFacetIsPodWide,
  WORKSPACE_MEMBERSHIP_ROLE_CATEGORY,
} from "@synap/database";
import { entities, profiles } from "@synap/database/schema";
import { TRPCError } from "@trpc/server";
import { lifecycleConflictError } from "../../services/lifecycle/conflict.js";
import {
  checkPermissionOrPropose,
  proposedMessageFor,
} from "../../utils/permission-check.js";
import { auditLog } from "../../utils/audit-log.js";
import { resolveFanOutOrigin } from "../../utils/fan-out-origin.js";
import { commitEntityWrite } from "../../services/entities/entity-fact.js";
import { dispatchOwed } from "@synap/events";
import {
  roleRowInKeyReach,
  roleWriteGrantSpace,
  type RoleWriteDoor,
  type RoleWriteTarget,
} from "../../utils/role-write-grant.js";
import {
  moveStatus,
  statusMoveActorFor,
  type MoveStatusResult,
} from "../../services/lifecycle/move-status.js";
import { initialStatusFloor } from "../../services/lifecycle/initial-status-floor.js";
import { randomUUID } from "crypto";
import {
  moveHoldArgs,
  moveHoldInputShape,
} from "../../services/lifecycle/hold-input.js";
import { moveFactsWithoutMoveMessage } from "@synap-core/types/lifecycle";
import { createLogger } from "@synap-core/core";
import { stampFacetUpdate } from "../../services/proposals/stamp-materialized.js";
import { canWriteFacet } from "../../utils/facet-write-gate.js";
import { isAiWriteRequest } from "../../utils/ai-write.js";
import {
  isOthersUnplacedRecord,
  isWorkedOnRole,
  mayWorkOnRecord,
  ownerGivesRoleMessage,
  spaceToWorkFrom,
} from "../../utils/record-write-rule.js";
import { readOnlyRoleReason } from "../../utils/read-only-words.js";
import {
  entityWriteVisibleWhere,
  oweFacetFacts,
  resolveFacetProfileSlug,
  FACET_SOURCE_ENUM,
  AUTOMATION_CONTEXT_INPUT,
} from "./helpers.js";

const logger = createLogger({ module: "entities-facets" });

/**
 * A role write is bounded by the calling key's grant where the ROLE lives,
 * never on the parent's own workspace (D1, #134; founder decision 812ee060,
 * superseding D2): THE rule is `roleWriteGrantSpace` (utils/role-write-grant.ts
 * — a stamped role in its space and S's reach, a shared role in the spaces it
 * is granted to). Refuses before anything is written or filed; returns the
 * space the governed gate's grant rung re-checks. A no-op without a grant.
 */
async function assertRoleWriteGrant(
  door: RoleWriteDoor,
  target: RoleWriteTarget
): Promise<string | null> {
  const grant = await roleWriteGrantSpace(door, target, {
    subjectType: "facet",
    action: door,
    data: { entityId: target.entityId },
  });
  if ("denied" in grant) {
    throw new TRPCError({ code: "FORBIDDEN", message: grant.denied });
  }
  return grant.space;
}

export const facetProcs = {
  attachFacet: podProcedure
    .input(
      z.object({
        entityId: z.string().uuid(),
        profileSlug: z.string().optional(),
        profileId: z.string().uuid().optional(),
        /** Facet visibility lens. null = pod-wide; omitted = inherit parent. */
        workspaceId: z.string().uuid().nullable().optional(),
        /** Disambiguator when the same role attaches in multiple contexts. */
        contextEntityId: z.string().uuid().nullable().optional(),
        status: z.string().optional(),
        properties: z.record(z.string(), z.unknown()).optional(),
        source: FACET_SOURCE_ENUM,
        reasoning: z.string().optional(),
        agentUserId: z.string().uuid().optional(),
        automationContext: AUTOMATION_CONTEXT_INPUT,
      })
    )
    .mutation(async ({ input, ctx }) => {
      if (!input.profileSlug && !input.profileId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Either profileSlug or profileId must be provided",
        });
      }
      const correlationId = randomUUID();

      // Load the parent entity through the visibility floor — confirms it exists
      // and resolves its workspace for the governance + emit lens.
      const parent = await db.query.entities.findFirst({
        where: and(
          eq(entities.id, input.entityId),
          isNull(entities.deletedAt),
          entityWriteVisibleWhere(ctx.userId)
        ),
        columns: {
          id: true,
          userId: true,
          workspaceId: true,
          type: true,
          title: true,
        },
      });
      if (!parent) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Entity not found: ${input.entityId}`,
        });
      }
      // In no space, no role decides: its owner, or an editor of its project.
      if (
        parent.workspaceId === null &&
        !(await mayWorkOnRecord(parent, ctx.userId, "role.add"))
      ) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "Only the person this record belongs to, or somebody who may edit a project it is filed in, can add a role to it. Nothing was changed.",
        });
      }

      // Best-effort readable label for the context entity (disambiguator) —
      // surfaced on proposal cards alongside entityTitle.
      let contextEntityTitle: string | undefined;
      if (input.contextEntityId) {
        const contextEntity = await db.query.entities.findFirst({
          where: and(
            eq(entities.id, input.contextEntityId),
            isNull(entities.deletedAt),
            entityWriteVisibleWhere(ctx.userId)
          ),
          columns: { title: true },
        });
        if (!contextEntity) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: `Context entity not found: ${input.contextEntityId}`,
          });
        }
        contextEntityTitle = contextEntity.title ?? undefined;
      }

      // Facet lens follows the parent by default. But when the parent is
      // pod-wide (workspaceId null) and the caller didn't pin a lens, the role
      // itself may be enabled in exactly one workspace — derive that through the
      // one door (rung 2) so a pod-wide entity's role-hat still lands in the
      // domain that enabled it. Deterministic-only: no aiHint / no ASK, so an
      // ambiguous or unimplied role keeps the parent's pod-wide null lens (never
      // a silent guess on a governed write).
      let facetWorkspaceId: string | null;
      if (input.workspaceId !== undefined) {
        facetWorkspaceId = input.workspaceId;
      } else {
        // Resolve the role-profile ROW ONCE, and make the lens decision against
        // THAT row.
        //
        // When the caller pinned `profileId`, the pinned row IS the answer —
        // fetching its slug and then re-querying BY SLUG could decide against a
        // DIFFERENT row, because one slug can be carried by several rows
        // (`profile-repository.ts:164-170`). When only a slug is given, resolve
        // it through `profileRepo.getBySlug`, which applies the caller's
        // visibility floor AND the deterministic specificity sort — an
        // ORDER BY-less `findFirst` let an arbitrary twin win.
        let roleProfile: {
          id: string;
          slug: string;
          scope: string;
          roleCategory?: string | null;
          profileKind: string | null;
          isActive: boolean;
        } | null = null;
        if (input.profileId) {
          roleProfile =
            (await db.query.profiles.findFirst({
              where: eq(profiles.id, input.profileId),
              columns: {
                id: true,
                slug: true,
                scope: true,
                roleCategory: true,
                profileKind: true,
                isActive: true,
              },
            })) ?? null;
        } else {
          const profileRepo = new (
            await import("@synap/database")
          ).ProfileRepository(db);
          roleProfile = await profileRepo.getBySlug(
            input.profileSlug!,
            undefined,
            ctx.userId
          );
        }
        const facetSlug = roleProfile?.slug ?? input.profileSlug;
        // Only an ACTIVE role-profile drives the ontology pin; anything else
        // (a kind, a soft-deleted row) leaves the decision to placement below.
        const activeRole =
          roleProfile &&
          roleProfile.profileKind === "role" &&
          roleProfile.isActive
            ? roleProfile
            : null;
        // A CROSS-LENS role (a shared/system role-profile surfaced in MANY
        // workspaces) is pod-wide by nature — pinning it to the single lens the
        // caller happens to be a member of would defeat "visible in both". Keep
        // such a role pod-wide (workspace_id = NULL). Only a role that is
        // genuinely single-workspace (workspace-scoped, or shared+granted to
        // exactly one ws) is eligible for the rung-2 ontology pin.
        //
        // W2b ROLE PRINCIPLE: one role per name, pod-wide. A shared role (any
        // grant count — a grant added later must reach existing facets) or a
        // system role is pod-wide REGARDLESS of the parent's workspace: pinning
        // it to the parent's lens hid a client hat worn in CRM from Operations.
        // `FacetRepository.attach` enforces the same rule on the stored row
        // (storedFacetWorkspaceId); deciding it here too keeps the persisted
        // `resolvedWorkspaceId` and the governance lens honest.
        // Same rule as the write door (roleFacetIsPodWide): a per-workspace
        // membership role (team-member) follows its lens instead.
        const stayPodWide = roleFacetIsPodWide(activeRole);
        if (stayPodWide) {
          facetWorkspaceId = null;
        } else if (
          activeRole?.roleCategory === WORKSPACE_MEMBERSHIP_ROLE_CATEGORY
        ) {
          // Membership of a workspace: the lens IS the meaning — the parent's
          // workspace, else the caller's.
          facetWorkspaceId = parent.workspaceId ?? ctx.workspaceId ?? null;
        } else if (parent.workspaceId != null) {
          // A workspace-private role (or a non-role row) follows its parent.
          facetWorkspaceId = parent.workspaceId;
        } else if (!facetSlug) {
          facetWorkspaceId = null;
        } else {
          const facetPlacement = await resolveWorkspacePlacement(db, {
            userId: ctx.userId,
            facetSlugs: [facetSlug],
            ambientWorkspaceId: null,
          });
          // Only a definitive ontology pick (rung 2, single survivor) moves the
          // facet off pod-wide; candidates / no-signal keep the null lens.
          facetWorkspaceId =
            facetPlacement.rung === 2 ? facetPlacement.workspaceId : null;
        }
      }

      // Fast-fail BEFORE governance: a structurally impossible attach (target
      // profile isn't a role, or the role doesn't apply to this kind) must be
      // rejected here, not parked as a proposal that can never materialize.
      // FacetRepository remains the validation SSOT — this pre-check throws
      // the repository's own error classes so messages stay single-sourced.
      //
      // It judges the SAME ROW the executor will attach: `FacetRepository
      // .attach` resolves `resolveProfile(profileId ?? profileSlug, userId,
      // workspaceId ?? "")`, and this is that exact call. The old pre-check
      // read EVERY row carrying the slug (no visibility floor, no is_active,
      // no ORDER BY) and passed if ANY twin applied — so it could wave through
      // an attach the executor then refused, or name an arbitrary twin in the
      // error. Mirroring the executor keeps the two from disagreeing, whatever
      // tie-break `getBySlug` applies.
      // Lifecycle floor for a role BORN in a closing / person-only status
      // (tighten-only — `initial-status-floor.ts`).
      let initialLifecycleMove:
        { intoTerminal: boolean; humanOnly: boolean } | undefined;
      // Where `FacetRepository.attach` will STORE the row (a shared/system
      // role is pod-wide whatever lens was asked) — the grant's target, with
      // the role it resolves to.
      let storedFacetWorkspaceId = facetWorkspaceId;
      let roleProfileId: string | null = null;
      {
        const target = await new ProfileResolutionService(db).resolveProfile(
          input.profileId ?? input.profileSlug!,
          ctx.userId,
          facetWorkspaceId ?? ""
        );
        if (target) {
          roleProfileId = target.id;
          if (roleFacetIsPodWide(target)) storedFacetWorkspaceId = null;
          initialLifecycleMove = await initialStatusFloor({
            profileId: target.id,
            workspaceId: facetWorkspaceId,
            status: input.status,
            properties: input.properties,
          });
          if (target.profileKind !== "role") {
            throw new FacetProfileKindError(target.id, target.slug);
          }
          // Such a role lets the people of the spaces that use it correct the
          // record: a project's editors do not hand somebody else's out.
          if (
            isWorkedOnRole(target.slug) &&
            (await isOthersUnplacedRecord(parent, ctx.userId))
          ) {
            throw new TRPCError({
              code: "FORBIDDEN",
              message: await ownerGivesRoleMessage(parent, ctx.userId),
            });
          }
          const applicableKinds = target.applicableKinds ?? [];
          if (
            applicableKinds.length > 0 &&
            (!parent.type || !applicableKinds.includes(parent.type))
          ) {
            throw new FacetKindMismatchError(
              target.slug,
              parent.type ?? "(unknown)",
              applicableKinds
            );
          }
        }
        // Not resolvable → fall through; the repository reports NOT_FOUND from
        // the same resolution.
      }

      // The ACTOR, resolved once for this door.
      //
      // `input.agentUserId` is the agent's own inline door (hub/MCP).
      // `ctx.agentUserId` is the DELEGATED door: `applyProposalApproval` wires
      // `facetCaller: entityCaller`, i.e. the composite caller whose `userId`
      // is the APPROVER and whose `agentUserId` is the agent that authored the
      // proposal. Reading `input` alone made the two AUDIT EVENTS attribute an
      // agent's facet attach to the approving human — while the facet ROW below
      // named the agent. A row and its own events disagreeing about who acted
      // is exactly the fork this wave exists to close: fixed for relations,
      // missed here.
      //
      // ATTRIBUTION ONLY — deliberately NOT substituted into the permission
      // gate, where a re-gate would re-propose an already-approved write (the
      // same split `entities/create.ts` documents).
      const actingAgentUserId =
        input.agentUserId ?? ctx.agentUserId ?? undefined;

      const grantWorkspaceId = await assertRoleWriteGrant("attach", {
        entityId: input.entityId,
        facetId: null,
        profileId: roleProfileId,
        storedWorkspaceId: storedFacetWorkspaceId,
      });
      // The gate decides where it always has: the facet's space, else the lens.
      const governanceWorkspaceId = facetWorkspaceId ?? ctx.workspaceId ?? null;
      // A shared role sent with no lens names no space: its proposal and audit
      // are filed in the space the key's grant was checked in. Record only.
      const filedWorkspaceId =
        facetWorkspaceId ?? grantWorkspaceId ?? ctx.workspaceId ?? null;

      // ALREADY WORN. The entity already wears this role on the attach's key
      // (entity, role, context, stored lens): `FacetRepository.attach` would
      // hand the live row back UNCHANGED, dropping the `status`/`properties`
      // sent. Governing that first filed a proposal that wrote nothing, and
      // its approval read as success (an agent setting a lead's `nextAction`
      // through attach, 2026-10-27). Say so, before any audit or proposal: the
      // caller changes the role's fields through `updateFacet` with this id.
      //
      // The one attach that is NOT a no-op is kept: a shared role attached from
      // a SECOND lens (stored pod-wide, asked in a workspace) fills the keys the
      // live row lacks (`fillMissingProperties`, widen-only) — that still runs
      // the governed path below.
      if (roleProfileId) {
        const worn = await new FacetRepository(
          await getDb(),
          eventRepository
        ).findLiveMatch(
          input.entityId,
          roleProfileId,
          input.contextEntityId ?? null,
          storedFacetWorkspaceId
        );
        const wornProps = (worn?.properties ?? {}) as Record<string, unknown>;
        const fillsMissingKeys =
          storedFacetWorkspaceId !== facetWorkspaceId &&
          Object.keys(input.properties ?? {}).some((k) => !(k in wornProps));
        if (worn && !fillsMissingKeys) {
          return {
            status: "exists" as const,
            message:
              "The entity already has this role; nothing was written. To change the role's fields or status, update the facet (facetId).",
            facetId: worn.id,
            facet: worn,
          };
        }
      }

      // 1. .requested
      const requestedEvent = await auditLog({
        subjectType: "entity_facet",
        action: "attach",
        phase: "requested",
        subjectId: input.entityId,
        userId: ctx.userId,
        agentUserId: actingAgentUserId,
        workspaceId: filedWorkspaceId,
        correlationId,
        data: {
          entityId: input.entityId,
          profileSlug: input.profileSlug,
          profileId: input.profileId,
          contextEntityId: input.contextEntityId,
          status: input.status,
        },
      });

      // 2. Permission → subjectType "facet", action "attach" so the proposal row
      // gets targetType="facet"/proposalType="attach" (the executor's key).
      const perm = await checkPermissionOrPropose({
        userId: ctx.userId,
        agentUserId: input.agentUserId,
        workspaceId: governanceWorkspaceId,
        grantWorkspaceId,
        proposalWorkspaceId: filedWorkspaceId,
        subjectType: "facet",
        action: "attach",
        source: input.source,
        lifecycleMove: initialLifecycleMove,
        reasoning: input.reasoning,
        correlationId,
        requestedEventId: requestedEvent?.id,
        sessionId: ctx.sessionId ?? undefined,
        data: {
          entityId: input.entityId,
          entityTitle: parent.title,
          profileSlug: input.profileSlug,
          profileId: input.profileId,
          workspaceId: facetWorkspaceId,
          // I3: the facet lens follows the parent entity (facetWorkspaceId is
          // parent.workspaceId when the caller didn't override). Persist it as
          // the resolved placement — may be an explicit null for a pod-wide
          // parent — so the materializer never re-pins the facet to the ambient
          // governance workspace (the four-door bug, facet flavour).
          resolvedWorkspaceId: facetWorkspaceId,
          contextEntityId: input.contextEntityId ?? null,
          ...(contextEntityTitle ? { contextEntityTitle } : {}),
          status: input.status,
          properties: input.properties,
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
            "Facet attach proposed for review"
          ),
          facet: null as Record<string, unknown> | null,
          proposalId: perm.proposalId,
          proposalType: perm.proposalType,
          reviewUrl: perm.reviewUrl,
        };
      }

      // 3. Write — the ONE door.
      const database = await getDb();
      const attachOrigin = await resolveFanOutOrigin({
        origin: ctx.origin,
        proposalId: ctx.governanceProposalId,
        subjectType: "entity_facet",
      });
      const fact = { id: randomUUID(), at: new Date() };
      const { result: facet, afterCommit } = await commitEntityWrite(
        database,
        (tx, events) =>
          new FacetRepository(tx as unknown as typeof db, events).attach(
            {
              entityId: input.entityId,
              profileId: input.profileId,
              profileSlug: input.profileSlug,
              userId: ctx.userId,
              workspaceId: facetWorkspaceId,
              contextEntityId: input.contextEntityId ?? null,
              status: input.status,
              properties: input.properties,
              // Provenance (Wave B3) — the ACTOR, resolved from the input (the
              // agent's own inline door, which names itself) OR the context (the
              // DELEGATED door: `applyProposalApproval`'s composite caller, whose
              // `userId` is the APPROVER and whose `agentUserId` is the agent that
              // authored the proposal). Reading `input` alone stamped every
              // approved facet attach `created_by_kind = 'human'`, which is the
              // approver impersonating the agent. Attribution only — the governance
              // gate above deliberately keeps reading `input.agentUserId`, since
              // re-gating an already-approved write would re-propose it.
              agentUserId: actingAgentUserId,
              sourceProposalId: ctx.governanceProposalId,
              correlationId,
              // The door owes a NEW attach's facts itself (`registerRoleAttachFacts`),
              // for every path. This is what it cannot know on its own.
              emitContext: {
                fact,
                sessionId: ctx.sessionId ?? null,
                origin: attachOrigin,
                automationContext: input.automationContext,
                entityTitle: parent.title,
                contextEntityTitle: contextEntityTitle ?? null,
                fallbackWorkspaceId: governanceWorkspaceId,
              },
            },
            ctx.userId
          )
      );

      // 4. The log row takes the owed id, so the delivery adopts it.
      await auditLog({
        subjectType: "entity_facet",
        action: "attach",
        phase: "completed",
        subjectId: facet.id,
        userId: ctx.userId,
        agentUserId: actingAgentUserId,
        // Governance linkage (0231): auto-approve receipt (perm is granted here).
        proposalId: "granted" in perm ? perm.autoApprovedProposalId : undefined,
        workspaceId: governanceWorkspaceId,
        correlationId,
        data: { entityId: input.entityId, facetId: facet.id },
        id: fact.id,
        timestamp: fact.at,
      });
      await afterCommit();

      return {
        status: "attached" as const,
        message: "Facet attached",
        facetId: facet.id,
        facet,
      };
    }),

  /**
   * Update a facet's status/properties — Kind + Facets (Wave 1C).
   */
  updateFacet: podProcedure
    .input(
      z.object({
        facetId: z.string().uuid(),
        status: z.string().optional(),
        /** The role status the caller SAW — `expectedFrom` of the status move. */
        expectedStatus: z.string().nullable().optional(),
        /** With a pause: what it waits on, and when the move happened (W4). */
        ...moveHoldInputShape,
        properties: z.record(z.string(), z.unknown()).optional(),
        /** Overlay lens for property validation (defaults to the facet's stored ws). */
        workspaceId: z.string().uuid().nullable().optional(),
        source: FACET_SOURCE_ENUM,
        reasoning: z.string().optional(),
        agentUserId: z.string().uuid().optional(),
        automationContext: AUTOMATION_CONTEXT_INPUT,
      })
    )
    .mutation(async ({ input, ctx }) => {
      const correlationId = randomUUID();
      const database = await getDb();
      // Must be the shared singleton, not `new EventRepository(sql)` — a fresh
      // instance has no registered hooks, so emitCompleted()'s append silently
      // never reaches the realtime/materialization/sync hooks.
      const eventRepo = eventRepository;
      const facetRepo = new FacetRepository(database, eventRepo);

      // A workspace-scoped role is shared operational state (owner/admin/editor
      // of that workspace); a pod-wide role answers to the pod owner/admins.
      const existing = await facetRepo.getById(input.facetId);
      const mayWrite = existing
        ? await canWriteFacet(existing, ctx.userId, "role.change")
        : false;
      // A shared lead or client: also whoever may edit in a space that uses it,
      // and that space decides.
      const workedFrom =
        existing && !mayWrite
          ? await spaceToWorkFrom(
              existing.entityId,
              ctx.userId,
              "role.change",
              ctx.workspaceId ?? null,
              existing.id
            )
          : null;
      const readOnly =
        existing && !mayWrite && !workedFrom
          ? await readOnlyRoleReason(existing, ctx.userId)
          : null;
      if (readOnly)
        throw new TRPCError({ code: "FORBIDDEN", message: readOnly });
      if (
        !existing ||
        !(mayWrite || workedFrom) ||
        !(await roleRowInKeyReach(existing.id))
      ) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Facet not found: ${input.facetId}`,
        });
      }

      // Best-effort readable label for the parent entity — surfaced on
      // proposal/notification cards (which otherwise show raw entity ids).
      const parentForUpdate = await db.query.entities.findFirst({
        where: eq(entities.id, existing.entityId),
        columns: { title: true },
      });
      const grantWorkspaceId = await assertRoleWriteGrant("update", {
        entityId: existing.entityId,
        facetId: existing.id,
        profileId: existing.profileId,
        storedWorkspaceId: existing.workspaceId ?? null,
      });
      // The gate decides where it always has: the row's space, else the lens.
      const governanceWorkspaceId =
        existing.workspaceId ?? workedFrom ?? ctx.workspaceId ?? null;
      // A shared role's row names no space: its proposal and audit are filed in
      // the space the grant was checked in. Record only.
      const filedWorkspaceId =
        existing.workspaceId ??
        workedFrom ??
        grantWorkspaceId ??
        ctx.workspaceId ??
        null;

      // LIFECYCLE SPLIT (work model L2): a ROLE's status — `status`, or its
      // lifecycle property — is MOVED through the one door (`moveStatus`:
      // compare-and-set, the lifecycle floor, the transition event), first, so
      // a stale move rejects the whole call before anything is written.
      let statusMove: MoveStatusResult | undefined;
      const roleLifecycle = await new ProfileResolutionService(
        db
      ).getEffectiveLifecycle(
        existing.profileId,
        input.workspaceId ?? existing.workspaceId ?? null
      );
      if (roleLifecycle) {
        const slug = roleLifecycle.propertySlug;
        const fromProps = input.properties?.[slug];
        const to = input.status ?? fromProps;
        if (
          input.status !== undefined &&
          fromProps !== undefined &&
          fromProps !== input.status
        ) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `"status" and "${slug}" disagree; send the role's status once.`,
          });
        }
        if (input.properties && slug in input.properties) {
          const { [slug]: _moved, ...rest } = input.properties;
          input.properties = Object.keys(rest).length > 0 ? rest : undefined;
        }
        input.status = undefined;
        if (to !== undefined && to !== existing.status) {
          if (typeof to !== "string" || to === "") {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: `"${slug}" is this role's status and needs one of its status values.`,
            });
          }
          // The DELEGATED door (an approved proposal replayed through the
          // composite caller) carries the agent on `ctx` for ATTRIBUTION and an
          // approved proposal id: it is replayed, never re-governed.
          const mover = statusMoveActorFor(ctx, input);
          statusMove = await moveStatus({
            entityId: existing.entityId,
            facetId: existing.id,
            to,
            expectedFrom: input.expectedStatus,
            approvedProposalId: mover.approvedProposalId,
            actor: mover.actor,
            sessionId: ctx.sessionId ?? null,
            reason: input.reasoning ?? null,
            workspaceId: governanceWorkspaceId,
            ...moveHoldArgs(input),
          });
          if (statusMove.status === "conflict") {
            throw lifecycleConflictError(
              statusMove.expectedFrom,
              statusMove.actual
            );
          }
          if (statusMove.status === "refused") {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: statusMove.reason,
            });
          }
          if (statusMove.status === "denied") {
            throw new TRPCError({
              code: "FORBIDDEN",
              message: statusMove.reason,
            });
          }
        }
        if (input.properties === undefined) {
          const facetNow = await facetRepo.getById(input.facetId);
          if (statusMove?.status === "proposed") {
            return {
              status: "proposed" as const,
              message: proposedMessageFor(
                statusMove.proposalType,
                "Status change proposed for review"
              ),
              facet: null as Record<string, unknown> | null,
              proposalId: statusMove.proposalId,
              proposalType: statusMove.proposalType,
              reviewUrl: statusMove.reviewUrl,
              statusMove,
            };
          }
          return {
            status: "updated" as const,
            message: "Facet updated",
            facet: facetNow ?? existing,
            ...(statusMove ? { statusMove } : {}),
          };
        }
      }

      // A hold or a time with no status move would be dropped: refused.
      if (!statusMove && (input.hold || input.occurredAt)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: moveFactsWithoutMoveMessage(input),
        });
      }

      // 1. .requested
      const requestedEvent = await auditLog({
        subjectType: "entity_facet",
        action: "update",
        phase: "requested",
        subjectId: input.facetId,
        userId: ctx.userId,
        agentUserId: input.agentUserId,
        workspaceId: filedWorkspaceId,
        correlationId,
        data: { facetId: input.facetId, status: input.status },
      });

      // 2. Permission → targetType="facet"/proposalType="update".
      const perm = await checkPermissionOrPropose({
        userId: ctx.userId,
        agentUserId: input.agentUserId,
        workspaceId: governanceWorkspaceId,
        grantWorkspaceId,
        proposalWorkspaceId: filedWorkspaceId,
        subjectType: "facet",
        action: "update",
        source: input.source,
        // Somebody else's lead or client: an AI asks its person first.
        forcePropose: workedFrom !== null && isAiWriteRequest(input),
        reasoning: input.reasoning,
        correlationId,
        requestedEventId: requestedEvent?.id,
        sessionId: ctx.sessionId ?? undefined,
        data: {
          // entityId drives the proposal targetId (points the review card at the
          // parent entity); facetId is what the executor re-runs against.
          entityId: existing.entityId,
          entityTitle: parentForUpdate?.title,
          facetId: input.facetId,
          status: input.status,
          properties: input.properties,
          workspaceId: input.workspaceId ?? null,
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
            "Facet update proposed for review"
          ),
          facet: null as Record<string, unknown> | null,
          proposalId: perm.proposalId,
          proposalType: perm.proposalType,
          reviewUrl: perm.reviewUrl,
        };
      }

      // 3. Write. Read around it for the undo record: `existing` was read
      // before the gate, so another change could have landed since.
      const receiptId =
        "granted" in perm ? perm.autoApprovedProposalId : undefined;
      const undoBefore = receiptId
        ? await facetRepo.getById(input.facetId)
        : null;
      const roleSlug = await resolveFacetProfileSlug(existing.profileId);
      const updateOrigin = await resolveFanOutOrigin({
        origin: ctx.origin,
        proposalId: ctx.governanceProposalId,
        subjectType: "entity_facet",
      });
      // The change and what it says commit together (durable events).
      const updated = await commitEntityWrite(db, async (tx, events) => {
        const row = await new FacetRepository(
          tx as unknown as typeof db,
          events
        ).update(
          input.facetId,
          {
            status: input.status,
            properties: input.properties,
            workspaceId: input.workspaceId ?? undefined,
          },
          ctx.userId,
          existing.userId
        );
        const owed = await oweFacetFacts(tx, {
          action: "update",
          entityId: existing.entityId,
          facetId: row.id,
          profileSlug: roleSlug,
          status: row.status,
          changedKeys: [
            ...(input.status !== undefined ? ["status"] : []),
            ...(input.properties ? Object.keys(input.properties) : []),
          ],
          userId: ctx.userId,
          agentUserId: input.agentUserId,
          workspaceId: row.workspaceId ?? governanceWorkspaceId,
          sessionId: ctx.sessionId ?? null,
          entityTitle: parentForUpdate?.title,
          automationContext: input.automationContext,
          origin: updateOrigin,
        });
        return { row, owed };
      });
      await updated.afterCommit();
      const { row: facet, owed: updateFacts } = updated.result;

      // Only a change of fields: undo does not restore a role's status. A role
      // with a lifecycle had its status moved above, under a record of its own,
      // and `undoBefore` is read after that; without one, a write that set a
      // status too stays unstamped, and revert says so.
      if (receiptId && undoBefore && input.status === undefined) {
        // Best-effort: the write is committed; a failed stamp leaves the
        // receipt unstamped (revert then fails loud), never fails the write.
        try {
          await stampFacetUpdate({
            proposalId: receiptId,
            entityId: existing.entityId,
            facetId: facet.id,
            before: undoBefore.properties,
            after: facet.properties,
            database: await getDb(),
          });
        } catch (err) {
          logger.error(
            { err, proposalId: receiptId, facetId: facet.id },
            "[entities.updateFacet] undo record NOT stamped: this change cannot be undone"
          );
        }
      }

      // 4. The log row takes the owed id, so the delivery adopts it.
      await auditLog({
        subjectType: "entity_facet",
        action: "update",
        phase: "completed",
        subjectId: facet.id,
        userId: ctx.userId,
        agentUserId: input.agentUserId,
        workspaceId: filedWorkspaceId,
        correlationId,
        id: updateFacts[0].id,
        timestamp: updateFacts[0].at,
      });
      await dispatchOwed(updateFacts);

      return {
        status: "updated" as const,
        message: "Facet updated",
        facet,
        ...(statusMove ? { statusMove } : {}),
      };
    }),

  /**
   * Detach a facet (soft-delete) — Kind + Facets (Wave 1C).
   */
  detachFacet: podProcedure
    .input(
      z.object({
        facetId: z.string().uuid(),
        source: FACET_SOURCE_ENUM,
        reasoning: z.string().optional(),
        agentUserId: z.string().uuid().optional(),
        automationContext: AUTOMATION_CONTEXT_INPUT,
      })
    )
    .mutation(async ({ input, ctx }) => {
      const correlationId = randomUUID();
      const database = await getDb();
      // Must be the shared singleton, not `new EventRepository(sql)` — a fresh
      // instance has no registered hooks, so emitCompleted()'s append silently
      // never reaches the realtime/materialization/sync hooks.
      const eventRepo = eventRepository;
      const facetRepo = new FacetRepository(database, eventRepo);

      const existing = await facetRepo.getById(input.facetId);
      const mayWrite = existing
        ? await canWriteFacet(existing, ctx.userId, "role.remove")
        : false;
      const readOnly =
        existing && !mayWrite
          ? await readOnlyRoleReason(existing, ctx.userId, "take off")
          : null;
      if (readOnly)
        throw new TRPCError({ code: "FORBIDDEN", message: readOnly });
      if (!existing || !mayWrite || !(await roleRowInKeyReach(existing.id))) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Facet not found: ${input.facetId}`,
        });
      }

      // Best-effort readable label for the parent entity — surfaced on
      // proposal/notification cards (which otherwise show raw entity ids).
      const parentForDetach = await db.query.entities.findFirst({
        where: eq(entities.id, existing.entityId),
        columns: { title: true },
      });
      const grantWorkspaceId = await assertRoleWriteGrant("detach", {
        entityId: existing.entityId,
        facetId: existing.id,
        profileId: existing.profileId,
        storedWorkspaceId: existing.workspaceId ?? null,
      });
      // The gate decides where it always has: the row's space, else the lens.
      const governanceWorkspaceId =
        existing.workspaceId ?? ctx.workspaceId ?? null;
      // A shared role's row names no space: its proposal and audit are filed in
      // the space the grant was checked in. Record only.
      const filedWorkspaceId =
        existing.workspaceId ?? grantWorkspaceId ?? ctx.workspaceId ?? null;

      // 1. .requested
      const requestedEvent = await auditLog({
        subjectType: "entity_facet",
        action: "detach",
        phase: "requested",
        subjectId: input.facetId,
        userId: ctx.userId,
        agentUserId: input.agentUserId,
        workspaceId: filedWorkspaceId,
        correlationId,
        data: { facetId: input.facetId, entityId: existing.entityId },
      });

      // 2. Permission → targetType="facet"/proposalType="detach".
      const perm = await checkPermissionOrPropose({
        userId: ctx.userId,
        agentUserId: input.agentUserId,
        workspaceId: governanceWorkspaceId,
        grantWorkspaceId,
        proposalWorkspaceId: filedWorkspaceId,
        subjectType: "facet",
        action: "detach",
        source: input.source,
        reasoning: input.reasoning,
        correlationId,
        requestedEventId: requestedEvent?.id,
        sessionId: ctx.sessionId ?? undefined,
        data: {
          entityId: existing.entityId,
          entityTitle: parentForDetach?.title,
          facetId: input.facetId,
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
            "Facet detach proposed for review"
          ),
          proposalId: perm.proposalId,
          proposalType: perm.proposalType,
          reviewUrl: perm.reviewUrl,
        };
      }

      // 3. Write (soft-delete), with what it says in the same transaction.
      const roleSlug = await resolveFacetProfileSlug(existing.profileId);
      const detachOrigin = await resolveFanOutOrigin({
        origin: ctx.origin,
        proposalId: ctx.governanceProposalId,
        subjectType: "entity_facet",
      });
      const detached = await commitEntityWrite(db, async (tx, events) => {
        await new FacetRepository(tx as unknown as typeof db, events).detach(
          input.facetId,
          ctx.userId,
          existing.userId
        );
        return oweFacetFacts(tx, {
          action: "detach",
          entityId: existing.entityId,
          facetId: input.facetId,
          profileSlug: roleSlug,
          userId: ctx.userId,
          agentUserId: input.agentUserId,
          workspaceId: existing.workspaceId ?? governanceWorkspaceId,
          sessionId: ctx.sessionId ?? null,
          entityTitle: parentForDetach?.title,
          automationContext: input.automationContext,
          origin: detachOrigin,
        });
      });
      await detached.afterCommit();
      const detachFacts = detached.result;

      // 4. The log row takes the owed id, so the delivery adopts it.
      await auditLog({
        subjectType: "entity_facet",
        action: "detach",
        phase: "completed",
        subjectId: input.facetId,
        userId: ctx.userId,
        agentUserId: input.agentUserId,
        workspaceId: filedWorkspaceId,
        correlationId,
        id: detachFacts[0].id,
        timestamp: detachFacts[0].at,
      });
      await dispatchOwed(detachFacts);

      return { status: "detached" as const, message: "Facet detached" };
    }),
};
