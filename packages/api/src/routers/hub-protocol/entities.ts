/**
 * Hub Protocol - Entities Router
 *
 * Thin wrapper around regular API endpoints.
 * Uses API key authentication but calls regular API internally
 * to ensure all operations go through the same event sourcing,
 * validation, security, and worker infrastructure.
 */

import {
  HUB_WRITE_SOURCES,
  readRequiredLinkCheck,
  requiredLinkWarnings,
  type DuplicateCheck,
} from "@synap-core/types/proposals";
import { z } from "zod";
import type { UnmodeledProperty } from "@synap/database";
import { router } from "../../trpc.js";
import { scopedProcedure } from "../../middleware/api-key-auth.js";
import { COUNT_MAX_PROFILE_SLUGS } from "../list-door-limits.js";
import { entitiesRouter as regularEntitiesRouter } from "../entities.js";
import {
  actingAgentUserId,
  createHubProtocolCallerContext,
  hubWriteSource,
} from "./utils.js";
import { DELETE_PACK_MAX_ITEMS } from "@synap-core/types/proposals/item-pack";
import { proposeEntityDeletions } from "../../services/entities/delete-pack.js";
import { assertMayActAs } from "./guard.js";
import { TRPCError } from "@trpc/server";
import {
  buildUpdateWriteReceipt,
  emptyEntityPatchMessage,
  isEmptyEntityPatch,
} from "./update-write-receipt.js";
import {
  entityListOrderBySchema,
  lastInteractionWindowFields,
} from "../../utils/entity-list-sort.js";
import { EntityListFiltersSchema } from "../../utils/entity-list-filters.js";
import { entityWindowInput } from "../entities/window.js";
import { emitChatEvent } from "../../utils/chat-realtime-broadcast.js";
import { lifecycleConflictOf } from "../../services/lifecycle/conflict.js";
import {
  UpdateEntitiesInputSchema,
  updateEntities,
} from "../../services/entities/update-entities.js";
import { deterministicUuidFromKey } from "../../utils/write-door-idempotency.js";
import { sessionSlotClaimWarning } from "../../services/focus-sessions/record-session-artifact.js";
import {
  moveHoldArgs,
  moveHoldInputShape,
} from "../../services/lifecycle/hold-input.js";

export const entitiesRouter = router({
  /**
   * Get entities for user
   * Requires: hub-protocol.read scope
   *
   * Calls regular API's list endpoint internally
   */
  getEntities: scopedProcedure(["hub-protocol.read"])
    .input(
      z.object({
        userId: z.string(),
        workspaceId: z.string().uuid().optional(),
        /** Profile slug filter (canonical). */
        profileSlug: z.string().optional(),
        /**
         * @deprecated Same as profileSlug — legacy query param name from when
         * entities used a `type` field before profiles were slug-based.
         */
        type: z.string().optional(),
        limit: z.number().optional(),
        offset: z.number().min(0).optional(),
        /**
         * Project focus lens — narrows to the project (its entity + everything
         * that belongs_to it). Pure-narrowing, orthogonal to workspaceId.
         * Forwarded to the regular `list` procedure (applies projectLensWhere).
         */
        projectId: z.string().uuid().optional(),
        /**
         * "Not in a project" — only the things filed into no live project.
         * Forwarded to the regular `list` (400 together with `projectId`).
         */
        withoutProject: z.boolean().optional(),
        /**
         * Scoped-by-default (PRODUCT DECISION): with a workspaceId set, only that
         * workspace's entities are returned. Pass true to also include pod-wide
         * (workspaceId IS NULL) globals — the legacy behavior. Forwarded to the
         * regular `list` procedure.
         */
        includePodWide: z.boolean().optional(),
        /**
         * Pod-wide (workspaceId IS NULL) rows only — the REST `scope=pod`.
         * Forwarded to the regular `list`, which applies it before any lens.
         */
        globalOnly: z.boolean().optional(),
        /** Kind + Facets filter — only entities carrying a live facet of this role-profile. */
        facetSlug: z.string().optional(),
        facetProfileId: z.string().uuid().optional(),
        /**
         * Kind + Facets, opt-in: each row also carries `facetSlugs` + `facets`
         * (slug + overlay `properties`/`status`), loaded in ONE batch under
         * the list's facet lens. Forwarded to the regular `list`.
         */
        includeFacets: z.boolean().optional(),
        /**
         * Creation-date window, half-open `[createdAfter, createdBefore)`.
         * Forwarded verbatim to the regular `list` procedure, which owns the
         * semantics (inclusive lower / exclusive upper, inverted window = 400).
         *
         * DECLARED HERE ON PURPOSE: this forwarder is a WHITELIST — zod strips
         * every key it does not name, so a param added only to `entities.list`
         * is silently dropped for every Hub and MCP caller, 200 OK and the
         * filter gone. That has already happened once on this router (`content`
         * on `createEntity`, essay dropped into a NULL documentId).
         */
        createdAfter: z.coerce.date().optional(),
        createdBefore: z.coerce.date().optional(),
        /** Sort, applied in SQL before paging. Forwarded verbatim to `list`. */
        orderBy: entityListOrderBySchema.optional(),
        /**
         * Last-interaction window + `includeNever`, forwarded verbatim to
         * `list` (declared here: this forwarder is a whitelist, see above).
         */
        ...lastInteractionWindowFields,
        /**
         * Column and property filters, forwarded verbatim to `list`, which
         * validates and compiles them (declared here: this forwarder is a
         * whitelist, see above).
         */
        filters: EntityListFiltersSchema.optional(),
      })
    )
    .query(async ({ input, ctx }) => {
      const workspaceId =
        input.workspaceId ??
        ((ctx as Record<string, unknown>).workspaceId as string | null) ??
        null;
      // Use input.userId (the real user) not ctx.userId (the API key owner "system")
      assertMayActAs(ctx, input.userId);
      const callerContext = await createHubProtocolCallerContext(
        input.userId,
        ctx.scopes || [],
        workspaceId
      );
      const caller = regularEntitiesRouter.createCaller(callerContext);

      const profileSlug = input.profileSlug ?? input.type;

      const result = await caller.list({
        profileSlug: profileSlug ?? undefined,
        limit: input.limit || 50,
        offset: input.offset ?? 0,
        ...(input.projectId ? { projectId: input.projectId } : {}),
        // "Not in a project" ignores the caller's active space (the regular
        // list does); only an EXPLICIT workspaceId narrows it, so forward
        // that one as the list's own input.
        ...(input.withoutProject
          ? {
              withoutProject: true,
              ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
            }
          : {}),
        ...(input.includePodWide !== undefined
          ? { includePodWide: input.includePodWide }
          : {}),
        ...(input.globalOnly ? { globalOnly: true } : {}),
        ...(input.facetSlug ? { facetSlug: input.facetSlug } : {}),
        ...(input.facetProfileId
          ? { facetProfileId: input.facetProfileId }
          : {}),
        ...(input.includeFacets ? { includeFacets: true } : {}),
        ...(input.createdAfter ? { createdAfter: input.createdAfter } : {}),
        ...(input.createdBefore ? { createdBefore: input.createdBefore } : {}),
        ...(input.orderBy ? { orderBy: input.orderBy } : {}),
        ...(input.lastInteractionAfter
          ? { lastInteractionAfter: input.lastInteractionAfter }
          : {}),
        ...(input.lastInteractionBefore
          ? { lastInteractionBefore: input.lastInteractionBefore }
          : {}),
        ...(input.includeNever ? { includeNever: true } : {}),
        ...(input.filters?.length ? { filters: input.filters } : {}),
      });

      return result.entities;
    }),

  /**
   * The cross-kind time window (decision 34706bfd): every record dated in
   * `[from, to)` in a space or a project, with which temporal field matched
   * and its role. Forwards to the regular `window` as the real user (the read
   * floor is theirs). Hub `GET /entities/window`, MCP `synap_get_entities`
   * with `window`.
   * Requires: hub-protocol.read scope
   */
  windowEntities: scopedProcedure(["hub-protocol.read"])
    .input(entityWindowInput.extend({ userId: z.string() }))
    .query(async ({ input, ctx }) => {
      assertMayActAs(ctx, input.userId);
      const callerContext = await createHubProtocolCallerContext(
        input.userId,
        ctx.scopes || [],
        input.workspaceId ?? null
      );
      return regularEntitiesRouter.createCaller(callerContext).window({
        workspaceId: input.workspaceId,
        projectId: input.projectId,
        from: input.from,
        to: input.to,
        statusCategory: input.statusCategory,
        timeZone: input.timeZone,
        limit: input.limit,
        detail: input.detail,
      });
    }),

  /**
   * "Not in a project" counts — forwards to the regular
   * `countWithoutProject` as the real user (the read floor is theirs).
   * Requires: hub-protocol.read scope
   */
  countWithoutProject: scopedProcedure(["hub-protocol.read"])
    .input(z.object({ userId: z.string() }))
    .query(async ({ input, ctx }) => {
      assertMayActAs(ctx, input.userId);
      const callerContext = await createHubProtocolCallerContext(
        input.userId,
        ctx.scopes || [],
        null
      );
      return regularEntitiesRouter
        .createCaller(callerContext)
        .countWithoutProject();
    }),

  /**
   * How many things the list would return, by kind or role, with no row read
   * (Hub `GET /entities/counts`). Each count is the regular `count` as the
   * real user: the SAME WHERE as `list` (read floor, lens, request grant,
   * filters), so a person never counts what they cannot read.
   * Requires: hub-protocol.read scope
   */
  countEntities: scopedProcedure(["hub-protocol.read"])
    .input(
      z.object({
        userId: z.string(),
        workspaceId: z.string().uuid().optional(),
        /** One count per slug (kind or role), in this order. Empty = one total. */
        profileSlugs: z.array(z.string().min(1)).max(COUNT_MAX_PROFILE_SLUGS),
        projectId: z.string().uuid().optional(),
        withoutProject: z.boolean().optional(),
        includePodWide: z.boolean().optional(),
        globalOnly: z.boolean().optional(),
        facetSlug: z.string().optional(),
        createdAfter: z.coerce.date().optional(),
        createdBefore: z.coerce.date().optional(),
        ...lastInteractionWindowFields,
        filters: EntityListFiltersSchema.optional(),
      })
    )
    .query(async ({ input, ctx }) => {
      assertMayActAs(ctx, input.userId);
      const callerContext = await createHubProtocolCallerContext(
        input.userId,
        ctx.scopes || [],
        input.workspaceId ?? null
      );
      const caller = regularEntitiesRouter.createCaller(callerContext);
      // The same forwarding as `getEntities` (a whitelist: a filter the list
      // takes and this door drops would count a wider population).
      const filters = {
        ...(input.projectId ? { projectId: input.projectId } : {}),
        ...(input.withoutProject
          ? {
              withoutProject: true,
              ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
            }
          : {}),
        ...(input.includePodWide !== undefined
          ? { includePodWide: input.includePodWide }
          : {}),
        ...(input.globalOnly ? { globalOnly: true } : {}),
        ...(input.facetSlug ? { facetSlug: input.facetSlug } : {}),
        ...(input.createdAfter ? { createdAfter: input.createdAfter } : {}),
        ...(input.createdBefore ? { createdBefore: input.createdBefore } : {}),
        ...(input.lastInteractionAfter
          ? { lastInteractionAfter: input.lastInteractionAfter }
          : {}),
        ...(input.lastInteractionBefore
          ? { lastInteractionBefore: input.lastInteractionBefore }
          : {}),
        ...(input.includeNever ? { includeNever: true } : {}),
        ...(input.filters?.length ? { filters: input.filters } : {}),
      };
      if (input.profileSlugs.length === 0) {
        const { total } = await caller.count(filters);
        return { total, byProfile: [] };
      }
      // One count per slug, one after the other: at most
      // COUNT_MAX_PROFILE_SLUGS small aggregate reads. An unknown slug throws
      // (404), never counts 0.
      const byProfile: Array<{ profileSlug: string; count: number }> = [];
      for (const profileSlug of input.profileSlugs) {
        const { total } = await caller.count({ ...filters, profileSlug });
        byProfile.push({ profileSlug, count: total });
      }
      return {
        total: byProfile.reduce((sum, r) => sum + r.count, 0),
        byProfile,
      };
    }),

  /**
   * Create entity
   * Requires: hub-protocol.write scope
   *
   * Calls regular API's create endpoint internally
   */
  createEntity: scopedProcedure(["hub-protocol.write"])
    .input(
      z.object({
        userId: z.string(),
        // profileSlug is canonical; type is a deprecated alias accepted for backward compat
        profileSlug: z.string().optional(),
        type: z.string().optional(),
        title: z.string(),
        description: z.string().optional(),
        properties: z.record(z.string(), z.unknown()).optional(),
        /**
         * Long-form markdown body. MUST be declared here (mirrors the tRPC
         * `entities.create` input) — zod strips undeclared keys, so an omitted
         * field silently DROPPED the body of every `POST /api/hub/entities`
         * call: 200 OK, `documentId = NULL`, essay gone. Forwarded to
         * `caller.create` below, where `EntityBodyService` materializes it
         * into a versioned document (or folds short content into
         * `properties.content`). Same class of bug already fixed for capture.
         */
        content: z.string().optional(),
        // File the entity into a project — threaded to checkPermissionOrPropose
        // so the proposal carries projectId and the materializer stamps the
        // belongs_to_project edge that project-scoped recall relies on.
        projectId: z.string().uuid().optional(),
        /**
         * EXPLICIT workspace target. When supplied, it pins the entity to this
         * workspace (rung-1 placement, wins over the profile's entityScope) — the
         * ONLY thing that should become `targetWorkspaceId`. Left unset by normal
         * agent creates, whose placement is derived from the profile's entityScope
         * (pod → NULL, workspace → the caller's ambient workspace). Never defaulted
         * from the ambient workspace — that was the four-door bug.
         */
        workspaceId: z.string().uuid().optional(),
        agentUserId: z.string().uuid().optional(),
        /**
         * The proposing agent's own rationale for this action. Surfaced in the
         * proposal inbox so reviewers see *why* the agent acted, instead of the
         * generic "AI proposal requires review" fallback.
         */
        reasoning: z.string().optional(),
        /**
         * Provenance tag. The KEY decides it (`hubWriteSource`): a person's
         * app sign-in writes as `"user"` and may narrow that with this
         * value; every other hub key is `"intelligence"`, whatever it sends.
         */
        source: z.enum(HUB_WRITE_SOURCES).optional(),
        aiMetadata: z
          .object({
            messageId: z.string().optional(),
            confidence: z.number().min(0).max(1).optional(),
            model: z.string().optional(),
            reasoning: z.string().optional(),
          })
          .optional(),
        /**
         * Kind + Facets: attach role-profiles to the entity in the SAME call, so
         * an agent can create an entity WITH its roles (e.g. a person who is a
         * client + investor) in one round-trip. Each is attached via the governed
         * `entities.attachFacet` door (fast-fail kind validation + proposal-gated
         * for agents) AFTER the entity materializes — dropped when the create
         * itself is proposal-gated (no id yet to attach to).
         */
        facets: z
          .array(
            z.object({
              slug: z.string(),
              properties: z.record(z.string(), z.unknown()).optional(),
            })
          )
          .optional(),
        /**
         * Strong `external_id` identity anchor (`provider:id`, e.g. `discord:123`).
         * Must be declared here or Zod's default `.strip()` drops it before the
         * real `entities.create` sees it — the bug that made connector dedup
         * silently no-op (email rode `properties`, which IS declared; external_id
         * had no home in this wrapper). Forwarded to `caller.create` below.
         */
        externalId: z.string().optional(),
        /**
         * The declared session-output slot this entity fulfils, exactly as
         * declared on `focus_sessions.expectedOutputs[].label`. Forwarded to
         * `entities.create`, which passes it to `recordSessionArtifact`. Never
         * guessed when absent.
         */
        expectedLabel: z.string().optional(),
        /**
         * Caller idempotency key (ticket 13a82f38): a retry of a create whose
         * answer was lost (a timeout, a 502) returns the first create instead
         * of writing a twin. Keyed on the ROW id, the `post_message` way: the
         * key derives the id the entity lands under (`proposedEntityId`), and
         * `entities.create` returns the caller's own live row under that id
         * rather than writing a second one. A pending proposal is matched by
         * the proposal door's own hash dedup.
         */
        idempotencyKey: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const agentUserId = await actingAgentUserId(ctx, input.agentUserId);
      const idempotencyKey = input.idempotencyKey?.trim();
      // Use the real user (input.userId), not ctx.userId (API key owner).
      //
      // `ambientWorkspaceId` is the caller's governance/ambient workspace — it
      // flows to entities.create as ctx.workspaceId (NOT as an explicit
      // targetWorkspaceId), so the mutation derives placement from the profile's
      // entityScope: pod-scope kinds land pod-wide (NULL), workspace-scope kinds
      // land in this ambient workspace. Only an EXPLICIT `input.workspaceId` pins.
      //
      // Ambient lens = URL/session pin only. Do NOT invent "most recently
      // updated membership" — that silent wrong-home was the #1 agent dump
      // footgun. Placement for kinds/roles is derived in entities.create via
      // resolveWorkspacePlacement (ontology rung) when ambient is absent.
      const ambientWorkspaceId: string | undefined =
        ctx.workspaceId ?? undefined;

      assertMayActAs(ctx, input.userId);
      const callerContext = await createHubProtocolCallerContext(
        input.userId,
        ctx.scopes || [],
        ambientWorkspaceId,
        ctx.sourceMessageId ?? undefined,
        ctx.sessionId ?? undefined,
        agentUserId
      );
      const caller = regularEntitiesRouter.createCaller(callerContext);

      const result = await caller.create({
        profileSlug: input.profileSlug ?? input.type,
        title: input.title,
        description: input.description,
        properties: input.properties,
        // Long-form body → linked document (versioned) via EntityBodyService,
        // inside the entities `create` door.
        // Must be forwarded or the create runs with documentId = NULL.
        ...(input.content ? { content: input.content } : {}),
        ...(input.projectId ? { projectId: input.projectId } : {}),
        // Only an EXPLICIT body workspaceId becomes a targetWorkspaceId (rung-1
        // pin). The ambient workspace is NEVER forced here — it already flows via
        // the caller ctx above, so pod-scope kinds resolve to NULL and
        // workspace-scope kinds to the ambient workspace (invariant I3).
        ...(input.workspaceId ? { targetWorkspaceId: input.workspaceId } : {}),
        // Agent's own rationale for the proposal inbox. Top-level `reasoning`
        // wins; fall back to the legacy `aiMetadata.reasoning` alias.
        reasoning: input.reasoning ?? input.aiMetadata?.reasoning,
        // Provenance from the key (hubWriteSource): the person for their own
        // app sign-in (a stated source only narrows it), else "intelligence".
        // "agent" is not a valid EventSource — agent identity is on agentUserId; see SynapEventSchema
        source: hubWriteSource(input.source),
        // Only pass agentUserId when explicitly provided — ctx.userId is the API key
        // owner ("system") which is not a valid UUID and would fail Zod validation.
        agentUserId,
        // Kind + Facets: the door owns facet-attach now (the ONE place) — it
        // attaches each role AFTER the entity materializes (or onto a dedup
        // match), through the governed `attachFacet` door, and reports a per-role
        // outcome. Map the hub's `{slug}` contract onto the door's `profileSlug`.
        ...(input.facets?.length
          ? {
              facets: input.facets.map((f) => ({
                profileSlug: f.slug,
                properties: f.properties,
              })),
            }
          : {}),
        // Strong external_id anchor → real entities.create registers it as an
        // identity signal so a repeat create with the same provider id dedups.
        ...(input.externalId ? { externalId: input.externalId } : {}),
        ...(input.expectedLabel ? { expectedLabel: input.expectedLabel } : {}),
        // Scoped to the owner: two people's keys never derive one id.
        ...(idempotencyKey
          ? {
              proposedEntityId: deterministicUuidFromKey(
                `create_entity:${input.userId}:${idempotencyKey}`
              ),
            }
          : {}),
      });
      // Emit session event so whiteboards in ambient mode can mirror new entities.
      if (result.status === "created" && result.id) {
        emitChatEvent({
          event: "ai:capture",
          data: {
            entityId: result.id,
            title: input.title,
            profileSlug: input.profileSlug ?? input.type ?? null,
          },
          userId: input.userId,
        });
      }

      // Kind + Facets: the door (entities.create) attached the roles and
      // returned a per-role outcome — forward it verbatim (it already reports
      // the proposal-gated "dropped" case). No duplicated attach here.
      const attachedFacets =
        (
          result as {
            facets?: Array<{
              slug: string;
              status: string;
              facetId?: string;
              proposalId?: string;
              error?: string;
            }>;
          }
        ).facets ?? [];

      // Unknown-property signal (`PropertyValidationService` → EntityRepository
      // → the created row). Keys the caller invented are STORED verbatim but not
      // modelled/queryable — forward them so the write receipt can tell the
      // agent instead of handing it a silent 200. The door's own envelope drops
      // everything it doesn't name, so this must be lifted explicitly; the
      // regular `entities.create` procedure forwards it at the TOP LEVEL.
      const resultShape = result as Record<string, unknown>;
      // WHERE THE ROW LANDED — or will land, on a proposal (the door's own
      // `effectiveWorkspaceId`, its materialize target); `null` = pod-wide.
      // The `workspaceId` echoed below is the governance lens, which a
      // pod-scope kind ignores: a caller told only that one reads its entity
      // as filed in a space it is not in (ticket d39eb826).
      const landed = resultShape.entity as
        | { workspaceId?: string | null; homeWorkspaceId?: string | null }
        | null
        | undefined;
      const entityWorkspaceId: string | null | undefined =
        result.status === "proposed"
          ? (resultShape.effectiveWorkspaceId as string | null | undefined)
          : landed
            ? (landed.workspaceId ?? null)
            : undefined;
      // …and, for a pod-wide row, the space it is filed FOR (0355): the
      // ambient lens above becomes its home, so that space's members see it
      // in that space's lists — no second move (ticket d39eb826).
      const entityHomeWorkspaceId: string | null | undefined =
        result.status === "proposed"
          ? (resultShape.effectiveHomeWorkspaceId as string | null | undefined)
          : landed
            ? (landed.homeWorkspaceId ?? null)
            : undefined;
      // A slot claim naming no output of the session: said, never silent
      // (ticket 228ebe4b) — the entity is created either way.
      const slotClaimWarning = await sessionSlotClaimWarning(
        ctx.sessionId,
        input.expectedLabel
      );
      // The links this kind's template marks required that the create left
      // out (D3.2: warned, never refused) — one `warnings[]` sentence each.
      const requiredLinks = readRequiredLinkCheck(resultShape);
      const warnings = [
        ...(slotClaimWarning ? [slotClaimWarning] : []),
        ...requiredLinkWarnings(requiredLinks),
      ];
      const rawUnmodeled = resultShape.unmodeled;
      const unmodeled = Array.isArray(rawUnmodeled)
        ? (rawUnmodeled as Array<{ key: string; didYouMean?: string }>)
        : [];

      return {
        status: result.status,
        message: result.message,
        id: result.id,
        proposalId: (result as { proposalId?: string }).proposalId,
        // Additive: signals the door merged onto an existing entity (strong
        // identity match) instead of creating a duplicate.
        ...((result as { deduplicated?: boolean }).deduplicated
          ? { deduplicated: true as const }
          : {}),
        // Forward the governance discriminator + review link from the inner
        // create so hub callers (Discord bridge, CLI, MCP) can surface a
        // clickable review URL. Undefined on the auto-approved / created path.
        proposalType: (result as { proposalType?: string }).proposalType,
        reviewUrl: (result as { reviewUrl?: string }).reviewUrl,
        // Stable entity ID exposed at propose-time for cross-write proposal
        // graphs. Only populated when the action was proposal-gated.
        proposedEntityId: (result as { proposedEntityId?: string })
          .proposedEntityId,
        // KEPT on today's held-writes pack: replayed once it is approved —
        // the caller must not resend it.
        ...((result as { deferred?: true }).deferred
          ? {
              deferred: true as const,
              ref: (result as { ref?: string }).ref,
            }
          : {}),
        // Echo the ambient workspace lens for the caller. NOTE: this is the
        // GOVERNANCE context, not necessarily the entity's placement — a
        // pod-scope kind lands at workspaceId=null even though the ambient lens
        // is non-null. The authoritative placement is on the returned entity.
        workspaceId: ambientWorkspaceId ?? null,
        // Where the entity itself lives (above). Omitted when the door named
        // no row.
        ...(entityWorkspaceId !== undefined ? { entityWorkspaceId } : {}),
        ...(entityHomeWorkspaceId !== undefined
          ? { entityHomeWorkspaceId }
          : {}),
        ...(warnings.length ? { warnings } : {}),
        ...(requiredLinks ? { requiredLinks } : {}),
        // Kind + Facets: the roles attached in this call (empty/omitted when none
        // were requested or the create was proposal-gated).
        ...(attachedFacets.length ? { facets: attachedFacets } : {}),
        // Property keys this write invented (stored, but not modelled). Omitted
        // when there are none, so the common envelope is byte-identical.
        ...(unmodeled.length ? { unmodeled } : {}),
        // The duplicate door's answer when it found something (B2): why an
        // agent's create waits for review, or a person's create's warning.
        ...(resultShape.duplicateCheck
          ? { duplicateCheck: resultShape.duplicateCheck as DuplicateCheck }
          : {}),
      };
    }),

  /**
   * Update up to 500 entities in ONE governed call (R1 batch writes).
   * Requires: hub-protocol.write scope
   *
   * A thin door over `updateEntities` (services/entities/update-entities.ts):
   * each item is written through `entities.update` or collected into ONE
   * review pack; the answer lists applied / proposed / denied / skipped.
   */
  updateEntities: scopedProcedure(["hub-protocol.write"])
    .input(
      UpdateEntitiesInputSchema.extend({
        userId: z.string(),
        // agentUserId: the per-human agent user acting on behalf of userId.
        agentUserId: z.string().uuid().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const agentUserId = await actingAgentUserId(ctx, input.agentUserId);
      assertMayActAs(ctx, input.userId);
      const callerContext = await createHubProtocolCallerContext(
        input.userId,
        ctx.scopes || [],
        ctx.workspaceId ?? undefined,
        ctx.sourceMessageId ?? undefined,
        ctx.sessionId ?? undefined,
        agentUserId
      );
      return updateEntities({
        ctx: callerContext,
        items: input.items,
        agentUserId,
        // "agent" is not a valid EventSource — agent identity is on agentUserId.
        source: hubWriteSource(),
        reasoning: input.reasoning,
        idempotencyKey: input.idempotencyKey,
        validate: input.validate,
      });
    }),

  /**
   * Update entity
   * Requires: hub-protocol.write scope
   *
   * Calls regular API's update endpoint internally
   */
  updateEntity: scopedProcedure(["hub-protocol.write"])
    .input(
      z.object({
        entityId: z.string().uuid(),
        userId: z.string(),
        title: z.string().optional(),
        preview: z.string().optional(),
        metadata: z.record(z.string(), z.any()).optional(),
        /**
         * Convert the entity to another KIND, keeping its id, links, document
         * and history (c-kind-convert). Always a proposal. Declared here
         * because this forwarder is a whitelist: zod strips an undeclared key.
         */
        profileSlug: z.string().min(1).optional(),
        /** Keys to remove from the entity's properties object. Applied before `metadata` merge. */
        deleteProperties: z.array(z.string()).optional(),
        // agentUserId: the per-human agent user acting on behalf of userId.
        agentUserId: z.string().uuid().optional(),
        /** The proposing agent's own rationale, surfaced in the proposal inbox. */
        reasoning: z.string().optional(),
        /**
         * Compare-and-set on the status: the status the caller SAW. A thing
         * that moved meanwhile answers `{ status: "conflict" }` with its
         * current status, and nothing is written.
         */
        expectedStatus: z.string().nullable().optional(),
        /** With a pause: what it waits on, and when the move happened (W4). */
        ...moveHoldInputShape,
        /**
         * Attach an EXISTING document as the entity's body — the re-attach
         * door for an orphaned document (decision B9g). Same procedure,
         * same governance as every other field: scope/ownership and the body
         * rule are checked by `entities.update`: a document from another
         * space is refused, and every attach files a proposal (a body is
         * shown to the record's readers). Undo puts the previous body back.
         */
        documentId: z.string().uuid().optional(),
        /** Required to replace a body the entity already has (else CONFLICT naming it). */
        replaceBody: z.boolean().optional(),
        /**
         * File a POD-WIDE record for a space (its home), or `null` to clear
         * it. Checked by `entities.update`: a pod-wide row only, a member who
         * may write in that space, under the key's grant; an agent's home is
         * always reviewed.
         */
        homeWorkspaceId: z.string().uuid().nullable().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const agentUserId = await actingAgentUserId(ctx, input.agentUserId);
      // Use the real user (input.userId), not ctx.userId (API key owner)
      assertMayActAs(ctx, input.userId);
      // EMPTY ≠ APPLIED (C5): a patch that would write nothing is refused,
      // never answered "Entity updated".
      if (isEmptyEntityPatch(input)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: emptyEntityPatchMessage(input.entityId),
        });
      }
      const callerContext = await createHubProtocolCallerContext(
        input.userId,
        ctx.scopes || [],
        ctx.workspaceId ?? undefined,
        ctx.sourceMessageId ?? undefined,
        ctx.sessionId ?? undefined,
        agentUserId
      );
      const caller = regularEntitiesRouter.createCaller(callerContext);

      let result: Awaited<ReturnType<typeof caller.update>>;
      try {
        result = await caller.update({
          id: input.entityId,
          title: input.title,
          description: input.preview,
          properties: input.metadata,
          deleteProperties: input.deleteProperties,
          ...(input.profileSlug ? { profileSlug: input.profileSlug } : {}),
          ...(input.documentId ? { documentId: input.documentId } : {}),
          ...(input.replaceBody ? { replaceBody: true } : {}),
          ...(input.homeWorkspaceId !== undefined
            ? { homeWorkspaceId: input.homeWorkspaceId }
            : {}),
          reasoning: input.reasoning,
          // "agent" is not a valid EventSource — agent identity is on agentUserId; see SynapEventSchema
          source: hubWriteSource(),
          agentUserId,
          ...(input.expectedStatus !== undefined
            ? { expectedStatus: input.expectedStatus }
            : {}),
          ...moveHoldArgs(input),
        });
      } catch (err) {
        // A stale status move is an answer the agent re-plans on, not a fault.
        const conflict = lifecycleConflictOf(err);
        if (conflict) return conflict;
        throw err;
      }

      if (result.status === "proposed" && result.proposalId) {
        const { buildProposalResponseFields, proposedMessageFor } =
          await import("../../utils/permission-check.js");
        const proposalType = (result as { proposalType?: string }).proposalType;
        // A write KEPT on today's held-writes pack (replayed on approval).
        const kept = result as { deferred?: true; ref?: string };
        const envelope = buildProposalResponseFields({
          proposalId: result.proposalId,
          subjectType: "entity",
          action: "update",
          data: { id: input.entityId, title: input.title },
        });
        return {
          status: result.status,
          message: proposedMessageFor(proposalType, result.message),
          proposalId: result.proposalId,
          proposalType,
          summary: envelope.summary,
          reasoning: envelope.reasoning,
          reviewPath: envelope.reviewPath,
          reviewUrl: envelope.reviewUrl,
          ...(kept.deferred ? { deferred: true as const, ref: kept.ref } : {}),
        };
      }

      // APPLIED: name what landed (C5) — the entity, the fields written and
      // their stored values, the status move's own outcome. The old answer
      // carried none of it (and an always-undefined `proposalId`).
      const applied = result as {
        written?: {
          title: string | null;
          preview: string | null;
          properties: unknown;
          documentId?: string | null;
          homeWorkspaceId?: string | null;
        };
        statusMove?: { status: string };
        unmodeled?: UnmodeledProperty[];
      };
      const written = applied.written;
      return {
        status: result.status,
        message: result.message,
        entityId: input.entityId,
        title: written?.title ?? null,
        ...(written
          ? {
              written: {
                title: written.title,
                description: written.preview,
                properties: written.properties,
                documentId: written.documentId ?? null,
                ...(written.homeWorkspaceId !== undefined
                  ? { homeWorkspaceId: written.homeWorkspaceId }
                  : {}),
              },
            }
          : {}),
        ...(applied.statusMove ? { statusMove: applied.statusMove } : {}),
        writeReceipt: buildUpdateWriteReceipt({
          entityId: input.entityId,
          patch: input,
          writtenProperties: written?.properties as
            Record<string, unknown> | undefined,
          statusMoveProposed: applied.statusMove?.status === "proposed",
          unmodeled: applied.unmodeled,
        }),
      };
    }),

  /**
   * Delete an entity.
   * Requires: hub-protocol.write scope.
   *
   * Thin wrapper over the regular entities.delete procedure so governance
   * (proposal-gated for agents) and the event chain are inherited. Closes the
   * gap where the hub could create/read/update entities but not delete them.
   */
  deleteEntity: scopedProcedure(["hub-protocol.write"])
    .input(
      z.object({
        entityId: z.string().uuid(),
        userId: z.string(),
        // agentUserId: the per-human agent user acting on behalf of userId.
        agentUserId: z.string().uuid().optional(),
        /** The proposing agent's own rationale, surfaced in the proposal inbox. */
        reasoning: z.string().optional(),
        /**
         * Delete for GOOD instead of to the trash (founder decision 3, 19 Dec
         * 2026). Never applies here: it files an `entity/purge` request
         * (`requestEntityPurge`) that only the person's approval runs.
         */
        permanent: z.boolean().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const agentUserId = await actingAgentUserId(ctx, input.agentUserId);
      // Use the real user (input.userId), not ctx.userId (API key owner).
      assertMayActAs(ctx, input.userId);
      const callerContext = await createHubProtocolCallerContext(
        input.userId,
        ctx.scopes || [],
        ctx.workspaceId ?? undefined,
        ctx.sourceMessageId ?? undefined,
        ctx.sessionId ?? undefined,
        agentUserId
      );
      const caller = regularEntitiesRouter.createCaller(callerContext);

      if (input.permanent === true) {
        // Always a pending proposal (or a refusal): never a delete here.
        const { requestEntityPurge } =
          await import("../../services/entities/request-purge.js");
        const purge = await requestEntityPurge({
          userId: input.userId,
          entityId: input.entityId,
          ...(input.reasoning ? { reasoning: input.reasoning } : {}),
          ...(agentUserId ? { agentUserId } : {}),
        });
        const { buildProposalResponseFields } =
          await import("../../utils/permission-check.js");
        const envelope = buildProposalResponseFields({
          proposalId: purge.proposalId,
          subjectType: "entity",
          action: "purge",
          data: {
            id: input.entityId,
            ...(purge.title ? { title: purge.title } : {}),
          },
        });
        return {
          status: purge.status,
          message: purge.message,
          proposalId: purge.proposalId,
          proposalType: purge.proposalType,
          permanent: true as const,
          summary: envelope.summary,
          reasoning: envelope.reasoning,
          reviewPath: envelope.reviewPath,
          reviewUrl: purge.reviewUrl ?? envelope.reviewUrl,
        };
      }

      const result = await caller.delete({
        id: input.entityId,
        reasoning: input.reasoning,
        // "agent" is not a valid EventSource — agent identity is on agentUserId; see SynapEventSchema
        source: hubWriteSource(),
        agentUserId,
      });

      // proposalId only exists on the proposed branch — narrow before access.
      if (
        result.status === "proposed" &&
        "proposalId" in result &&
        result.proposalId
      ) {
        const { buildProposalResponseFields, proposedMessageFor } =
          await import("../../utils/permission-check.js");
        const proposalType = (result as { proposalType?: string }).proposalType;
        const envelope = buildProposalResponseFields({
          proposalId: result.proposalId,
          subjectType: "entity",
          action: "delete",
          data: { id: input.entityId },
        });
        return {
          status: result.status,
          message: proposedMessageFor(proposalType, result.message),
          proposalId: result.proposalId,
          proposalType,
          summary: envelope.summary,
          reasoning: envelope.reasoning,
          reviewPath: envelope.reviewPath,
          reviewUrl: envelope.reviewUrl,
        };
      }

      return { status: result.status, message: result.message };
    }),

  /**
   * Ask to delete MANY entities with one approval.
   * Requires: hub-protocol.write scope
   *
   * A thin door over `proposeEntityDeletions` (services/entities/delete-pack.ts):
   * always ONE pending proposal, never a delete; records it cannot ask for are
   * left out and counted.
   */
  deleteEntities: scopedProcedure(["hub-protocol.write"])
    .input(
      z.object({
        entityIds: z.array(z.string().uuid()).min(1).max(DELETE_PACK_MAX_ITEMS),
        userId: z.string(),
        // agentUserId: the per-human agent user acting on behalf of userId.
        agentUserId: z.string().uuid().optional(),
        /** Why, in the person's words: shown to who reviews it. */
        reasoning: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const agentUserId = await actingAgentUserId(ctx, input.agentUserId);
      assertMayActAs(ctx, input.userId);
      const callerContext = await createHubProtocolCallerContext(
        input.userId,
        ctx.scopes || [],
        ctx.workspaceId ?? undefined,
        ctx.sourceMessageId ?? undefined,
        ctx.sessionId ?? undefined,
        agentUserId
      );
      return proposeEntityDeletions({
        ctx: callerContext,
        ids: input.entityIds,
        agentUserId,
        // "agent" is not a valid EventSource — agent identity is on agentUserId.
        source: hubWriteSource(),
        reasoning: input.reasoning,
      });
    }),

  /**
   * Attach a facet (role-profile) to an entity — Kind + Facets (Wave 1C).
   * Requires: hub-protocol.write scope. Thin wrapper over the regular
   * entities.attachFacet procedure so governance + the emit chain are inherited.
   */
  attachFacet: scopedProcedure(["hub-protocol.write"])
    .input(
      z.object({
        userId: z.string(),
        entityId: z.string().uuid(),
        profileSlug: z.string().optional(),
        profileId: z.string().uuid().optional(),
        workspaceId: z.string().uuid().nullable().optional(),
        contextEntityId: z.string().uuid().nullable().optional(),
        status: z.string().optional(),
        properties: z.record(z.string(), z.unknown()).optional(),
        agentUserId: z.string().uuid().optional(),
        reasoning: z.string().optional(),
        source: z.enum(HUB_WRITE_SOURCES).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const agentUserId = await actingAgentUserId(ctx, input.agentUserId);
      assertMayActAs(ctx, input.userId);
      const callerContext = await createHubProtocolCallerContext(
        input.userId,
        ctx.scopes || [],
        ctx.workspaceId ?? undefined,
        ctx.sourceMessageId ?? undefined,
        ctx.sessionId ?? undefined,
        agentUserId
      );
      const caller = regularEntitiesRouter.createCaller(callerContext);

      const result = await caller.attachFacet({
        entityId: input.entityId,
        profileSlug: input.profileSlug,
        profileId: input.profileId,
        ...(input.workspaceId !== undefined
          ? { workspaceId: input.workspaceId }
          : {}),
        ...(input.contextEntityId !== undefined
          ? { contextEntityId: input.contextEntityId }
          : {}),
        status: input.status,
        properties: input.properties,
        reasoning: input.reasoning,
        // "agent" is not a valid EventSource — agent identity is on agentUserId; see SynapEventSchema
        source: hubWriteSource(input.source),
        agentUserId,
      });

      return {
        status: result.status,
        message: result.message,
        facetId: (result as { facetId?: string }).facetId,
        proposalId: (result as { proposalId?: string }).proposalId,
        proposalType: (result as { proposalType?: string }).proposalType,
        reviewUrl: (result as { reviewUrl?: string }).reviewUrl,
      };
    }),

  /**
   * Update a facet's status/properties — Kind + Facets (Wave 1C).
   * Requires: hub-protocol.write scope.
   */
  updateFacet: scopedProcedure(["hub-protocol.write"])
    .input(
      z.object({
        userId: z.string(),
        facetId: z.string().uuid(),
        status: z.string().optional(),
        properties: z.record(z.string(), z.unknown()).optional(),
        workspaceId: z.string().uuid().nullable().optional(),
        agentUserId: z.string().uuid().optional(),
        reasoning: z.string().optional(),
        source: z.enum(HUB_WRITE_SOURCES).optional(),
        /** Compare-and-set on the role's status — see `updateEntity`. */
        expectedStatus: z.string().nullable().optional(),
        ...moveHoldInputShape,
      })
    )
    .mutation(async ({ input, ctx }) => {
      const agentUserId = await actingAgentUserId(ctx, input.agentUserId);
      assertMayActAs(ctx, input.userId);
      const callerContext = await createHubProtocolCallerContext(
        input.userId,
        ctx.scopes || [],
        ctx.workspaceId ?? undefined,
        ctx.sourceMessageId ?? undefined,
        ctx.sessionId ?? undefined,
        agentUserId
      );
      const caller = regularEntitiesRouter.createCaller(callerContext);

      let result: Awaited<ReturnType<typeof caller.updateFacet>>;
      try {
        result = await caller.updateFacet({
          facetId: input.facetId,
          status: input.status,
          properties: input.properties,
          ...(input.workspaceId !== undefined
            ? { workspaceId: input.workspaceId }
            : {}),
          reasoning: input.reasoning,
          // "agent" is not a valid EventSource — agent identity is on agentUserId; see SynapEventSchema
          source: hubWriteSource(input.source),
          agentUserId,
          ...(input.expectedStatus !== undefined
            ? { expectedStatus: input.expectedStatus }
            : {}),
          ...moveHoldArgs(input),
        });
      } catch (err) {
        const conflict = lifecycleConflictOf(err);
        if (conflict) return conflict;
        throw err;
      }

      return {
        status: result.status,
        message: result.message,
        proposalId: (result as { proposalId?: string }).proposalId,
        proposalType: (result as { proposalType?: string }).proposalType,
        reviewUrl: (result as { reviewUrl?: string }).reviewUrl,
      };
    }),

  /**
   * Detach a facet (soft-delete) — Kind + Facets (Wave 1C).
   * Requires: hub-protocol.write scope.
   */
  detachFacet: scopedProcedure(["hub-protocol.write"])
    .input(
      z.object({
        userId: z.string(),
        facetId: z.string().uuid(),
        agentUserId: z.string().uuid().optional(),
        reasoning: z.string().optional(),
        source: z.enum(HUB_WRITE_SOURCES).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const agentUserId = await actingAgentUserId(ctx, input.agentUserId);
      assertMayActAs(ctx, input.userId);
      const callerContext = await createHubProtocolCallerContext(
        input.userId,
        ctx.scopes || [],
        ctx.workspaceId ?? undefined,
        ctx.sourceMessageId ?? undefined,
        ctx.sessionId ?? undefined,
        agentUserId
      );
      const caller = regularEntitiesRouter.createCaller(callerContext);

      const result = await caller.detachFacet({
        facetId: input.facetId,
        reasoning: input.reasoning,
        // "agent" is not a valid EventSource — agent identity is on agentUserId; see SynapEventSchema
        source: hubWriteSource(input.source),
        agentUserId,
      });

      return {
        status: result.status,
        message: result.message,
        proposalId: (result as { proposalId?: string }).proposalId,
        proposalType: (result as { proposalType?: string }).proposalType,
        reviewUrl: (result as { reviewUrl?: string }).reviewUrl,
      };
    }),
});
