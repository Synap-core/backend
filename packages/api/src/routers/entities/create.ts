/**
 * Entities Router — create (Wave 3 router-decomposition).
 *
 * `create` (identity-resolve/dedup + placement + facet-attach) and
 * `batchCreate` (bulk provisioning). `create` self-references the exported
 * `entitiesRouter` (via `createCaller`) for its internal facet-attach and
 * dedup-enrich round-trips — imported from the barrel, used only inside
 * async handler bodies (never at module-eval time), so the ESM circular
 * import with `entities.ts` resolves fine.
 */

import {
  PROPOSAL_SOURCES,
  type DuplicateCheck,
} from "@synap-core/types/proposals";
import { z } from "zod";
import { TITLE_HARD_MAX, titleTooLongReason } from "@synap-core/types/titles";
import { decodeHtmlEntities } from "@synap-core/types/text";
import { podProcedure } from "../../trpc.js";
import { isSpaceWriteRole } from "@synap-core/types/workspaces";
import {
  eq,
  desc,
  and,
  or,
  isNull,
  inArray,
  getDb,
  ProfileResolutionService,
  PropertyValidationService,
  PropertyValidationError,
  misnamedLifecycleKeys,
  validateEntityCreateProperties,
  eventRepository,
  EntityRepository,
  EntityBodyService,
  FacetRepository,
  drizzleSql,
  type LinkEndpointType,
  type LinkType,
  linkEntityToProject,
  stampProvenance,
  assertNoUnfiledAskDefinition,
  inlineBodyText,
  getActingAgentUserId,
  extractIdentitySignals,
  registerIdentitySignals,
  resolveWorkspacePlacement,
  acceptEntityCreatePlacement,
  getWorkspaceMembership,
  type EntityCreatePlacement,
  resolveKindWritePin,
  resolveProjectPlacement,
  isDomainHomeWorkspace,
  DOMAIN_INTO_NON_DOMAIN_HOME_MESSAGE,
  shouldRejectJunkTitle,
  buildJunkTitleMessage,
  buildWeakEntityDedupMessage,
  buildWeakDedupCause,
  ENTITY_JUNK_TITLE_CODE,
  reservedEntityKindReason,
  pickUnderlyingKind,
  promoteMultiKindRoleCreate,
  isProfileKindTwinError,
  retireProposalsSatisfiedBy,
  entityFactWorkspaceId,
} from "@synap/database";
import { reconcileKindWithPlacement } from "./kind-placement.js";
import {
  findDuplicateCandidates,
  toDuplicateCheck,
} from "../../services/duplicates/find-duplicate-candidates.js";
import { checkRequiredLinksForCreate } from "../../services/links/required-links.js";
import { entities, workspaces, links } from "@synap/database/schema";
import { shouldMaterializeAsDocument } from "@synap-core/types/documents";
import { TRPCError } from "@trpc/server";
import {
  checkPermissionOrPropose,
  proposedMessageFor,
} from "../../utils/permission-check.js";
import { resolveViewTrust } from "../../services/view-trust-service.js";
import { getAgentFocusProjectId } from "../../services/agent-identity-service.js";
import { initialCreateStatusFloor } from "../../services/lifecycle/initial-status-floor.js";
import { auditLog } from "../../utils/audit-log.js";
import { markProposalNotificationsActioned } from "../../notifications/mark-proposal-notifications-actioned.js";
import { assertKeyMayWrite } from "../../utils/assert-key-may-write.js";
import { resolveFanOutOrigin } from "../../utils/domain-mutation.js";
import {
  dispatchOwed,
  emitSideEffects,
  getBoss,
  oweEvent,
  type OwedEvent,
} from "@synap/events";
import {
  commitEntityWrite,
  entityFactReceipt,
  owedOfReceipt,
} from "../../services/entities/entity-fact.js";
import { randomUUID } from "crypto";
import { syncPropertyToRelations } from "../../utils/property-relation-sync.js";
import { BELONGS_TO_PROJECT } from "../../utils/project-scope.js";
import { ownerPrivateVisibleWhere } from "../../utils/user-visible-where.js";
import { idempotencyWindowSeconds } from "../../utils/write-door-idempotency.js";
import { createLogger } from "@synap-core/core";
import { entityWriteVisibleWhere, toApiEntity } from "./helpers.js";
import { assertDocumentAttachable } from "./mutate.js";
import { isAiWriteRequest } from "../../utils/ai-write.js";
import { entitiesRouter } from "../entities.js";
import { entityBodyDocumentIdFrom } from "../../utils/store-entity-source-blob.js";
import { computeEntityPropertyDiff } from "../../utils/entity-property-diff.js";
import { recordSessionArtifact } from "../../services/focus-sessions/record-session-artifact.js";
import { stampAutoApprovedCreate } from "../../services/proposals/stamp-materialized.js";
import { kindForCreate } from "../../services/profiles/kind-for-create.js";
import { heldMediaLinksSchema } from "../../services/media-copy/held-media-links.js";

const logger = createLogger({ module: "entities-router" });

export const createProcs = {
  create: podProcedure
    .input(
      z.object({
        profileSlug: z.string().optional(),
        profileId: z.string().uuid().optional(),
        title: z.string().max(TITLE_HARD_MAX, titleTooLongReason()).optional(),
        description: z.string().optional(),
        properties: z.record(z.string(), z.unknown()).optional(),
        documentId: z.string().uuid().optional(),
        content: z.string().optional(),
        /** When true, entity has no workspace — visible everywhere */
        global: z.boolean().optional().default(false),
        /** Override the target workspace for this entity (defaults to current workspace). */
        targetWorkspaceId: z.string().uuid().optional(),
        /**
         * The space a POD-WIDE entity is filed FOR (0355) — its members may
         * read it. Defaults to the caller's workspace; a door that writes
         * with a null caller lens on purpose (governed file entity, proposal
         * approval) names it here. Never pins: it is recorded only when the
         * row lands pod-wide, and the caller must be a member of it.
         */
        homeWorkspaceId: z.string().uuid().optional(),
        /**
         * Explicit workspace-scope request: pin this entity to the active
         * workspace, OVERRIDING a profile's pod-default `entityScope`. Set by
         * imports (and any caller that must isolate data to one workspace).
         * Normal interactive creation leaves this false so pod-default profiles
         * keep their global person/company graph un-fragmented.
         */
        workspaceScoped: z.boolean().optional().default(false),
        /**
         * Source of action for AI governance + downstream audit/event tagging.
         * Hub Protocol callers may pass connector-specific values (e.g.
         * "openwebui-pipeline", "extension") so the proposal layer
         * carries accurate provenance. Permission gating is unchanged: the
         * legacy AI gate only branches on "ai"/"intelligence"; everything else
         * falls through to the agentUserId / role-based path.
         */
        source: z.enum(PROPOSAL_SOURCES).optional(),
        /** AI reasoning for proposals */
        reasoning: z.string().optional(),
        /** Agent user ID when action is performed by an AI agent */
        agentUserId: z.string().uuid().optional(),
        /**
         * Caller-requested review: force this create through the proposal path
         * even when it would otherwise auto-approve (the update door's
         * `forcePropose`, same rule). Set by the design door when the outer
         * capability gate asked for review (`design.apply`, a self-gated verb).
         * Never DOWNGRADES governance; honored on the agent and AI paths only.
         */
        forcePropose: z.boolean().optional(),
        /**
         * Host-stamped identity of a framed view originating this write.
         *
         * SECURITY: this is the view's IDENTITY, not a trust assertion. Trust is
         * re-resolved server-side from `views.userId` / `widget_definitions.trust_level`
         * via `resolveViewTrust()`. A view that cannot be positively proven trusted
         * is routed to a proposal. Never accept a `trusted` boolean from the client.
         * Set by the React host (BrowserViewFrameCell), NOT by the sandboxed iframe.
         */
        viewContext: z
          .object({
            viewId: z.string().uuid().optional(),
            typeKey: z.string().optional(),
          })
          .optional(),
        /**
         * Stable entity ID assigned at propose-time so AI agents can reference
         * this entity in cross-write proposal graphs before its proposal is
         * approved. When set, the approval handler reuses this ID instead of
         * generating a fresh one. Ignored on the non-proposed (direct write)
         * path since a UUID is already generated inline — this input param is
         * for the proposal approval round-trip only.
         */
        proposedEntityId: z.string().uuid().optional(),
        /**
         * Active project lens (or surface override). When set, the created entity
         * is filed into this project (`belongs_to_project`) — the project mirror
         * of `workspaceId`. On the proposal path it rides `proposals.project_id`;
         * on the granted inline path it is stamped directly below.
         */
        projectId: z.string().uuid().nullish(),
        /**
         * Kind + Facets: role-profiles to attach to this entity in the SAME
         * call (mirrors the hub `createEntity` contract), so a caller can create
         * an entity WITH its roles (a person who is a client + investor) in one
         * round-trip. Each is attached AFTER the entity materializes via the
         * governed `attachFacet` door (fast-fail kind validation, proposal-gated
         * for agents). Dropped when the create itself is proposal-gated (no id to
         * attach to yet) — surfaced explicitly in the response, never silently.
         */
        facets: z
          .array(
            z.object({
              profileSlug: z.string(),
              status: z.string().optional(),
              properties: z.record(z.string(), z.unknown()).optional(),
              /** Disambiguator when the same role attaches in multiple contexts. */
              contextEntityId: z.string().uuid().nullish(),
            })
          )
          .optional(),
        /**
         * APPROVAL REPLAY ONLY — set by the approval executors (`entity/create`
         * and the composite materializer), never by a tool or a client. The
         * REVIEWER owns a same-name twin (founder B2b): `ask_reviewer` refuses
         * a twin record with `ENTITY_WEAK_DEDUP` + candidates so the reviewer
         * picks a verb (keep both / use existing / fill empty / use these
         * values); `keep_both` is the reviewer's `separate`. Ignored on an
         * agent's own filing (`agentUserId` set): its twin is a proposal.
         * Absent ⇒ a person's or the system's create: warned, never blocked.
         */
        approvalDuplicate: z.enum(["ask_reviewer", "keep_both"]).optional(),
        /**
         * APPROVAL REPLAY ONLY, with `ask_reviewer` — the twin records the
         * review card SHOWED for this create (the proposal's persisted
         * `duplicateCheck`). A plain approve with no verb on a twin the
         * reviewer saw is "approve as proposed" = keep both (FB1020
         * BLOCKER-2: without it a capture naming any existing record could
         * only be rejected). A twin NOT shown (it appeared after filing)
         * still refuses, so the card asks. Ignored on an AI's own filing.
         */
        approvalReviewedTwinIds: z.array(z.string().uuid()).max(100).optional(),
        /**
         * Strong cross-source identity anchor for this subject, as `provider:id`
         * (e.g. `discord:123…`). Registered as an `external_id` identity signal
         * on the resolved entity so a later create with the SAME value dedups
         * onto it — the strong atom the property auto-extractor cannot derive for
         * an opaque connector id. Also fed into identity resolution below, so a
         * repeat create with the same anchor auto-resolves (link, don't create).
         */
        externalId: z.string().optional(),
        /**
         * The declared session-output slot this entity fulfils, exactly as
         * declared on `focus_sessions.expectedOutputs[].label`. Forwarded to
         * `recordSessionArtifact` alongside the `session --produced--> entity`
         * link below. Never guessed when absent.
         */
        expectedLabel: z.string().optional(),
        /**
         * The links the one media door asked for a held FILE
         * (`hold-external-media.ts`). Stored on the proposal when this create
         * is proposed, and made by the `entity/create` executor on approval,
         * as the approver, through the governed relations door
         * (`applyHeldMediaLinksOnApproval`). Ignored on a create that lands
         * now: the door makes its links itself.
         */
        heldMediaLinks: heldMediaLinksSchema.optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      // Some LLM agents XML-escape their own MCP/Hub-REST tool-call arguments,
      // so a plain-text title like `R&D Notes` can arrive as `R&amp;D Notes`.
      // Decode ONCE, here, before dedup matching, `checkPermissionOrPropose`
      // (whose stored `data.title` becomes the pending proposal's display
      // name), and the eventual insert all read `input.title` — this is the
      // one door both MCP (`mcp/handlers/entity.ts`) and Hub REST
      // (`hub-protocol/rest/entities.ts`) call through. A no-op for a human's
      // literal "R&D" (no well-formed entity sequence to match).
      if (input.title) input.title = decodeHtmlEntities(input.title);
      // Strong `external_id` identity anchor (opaque connector id, `provider:id`).
      // Not derived from any property, so `extractIdentitySignals` can't produce
      // it — build it once here and fold it into both the dedup lookup and the
      // post-create signal registration below (the ONE signal door).
      const externalIdSignal = input.externalId?.trim()
        ? [{ type: "external_id", value: input.externalId.trim() }]
        : [];
      // The minted id IS the id the entity lands under (the repository pins it
      // below), so a `proposedEntityId` handed to an agent resolves once the
      // proposal is approved. A caller-named id that already names a row:
      //  - the caller's own live entity ⇒ this create already landed (an
      //    approval replayed after a later step failed): return it, never a
      //    second row, never a primary-key crash;
      //  - any other row (another person's, or a deleted one) ⇒ not ours to
      //    reuse: mint a fresh id, and say nothing about that row.
      let entityId = input.proposedEntityId ?? randomUUID();
      if (input.proposedEntityId) {
        const database = await getDb();
        const [taken] = await database
          .select({ id: entities.id })
          .from(entities)
          .where(eq(entities.id, input.proposedEntityId))
          .limit(1);
        if (taken) {
          const [landed] = await database
            .select()
            .from(entities)
            .where(
              and(
                eq(entities.id, input.proposedEntityId),
                isNull(entities.deletedAt),
                entityWriteVisibleWhere(ctx.userId)
              )
            )
            .limit(1);
          if (landed) {
            return {
              status: "created",
              message: "Entity already created under this id — returning it",
              id: landed.id,
              entity: toApiEntity(landed),
              // Additive: nothing new was written (same flag the strong
              // identity merge uses; the approval executor reads an equal id
              // as its own earlier create, not a merge).
              deduplicated: true,
              facets: [],
            };
          }
          entityId = randomUUID();
        }
      }
      const correlationId = randomUUID();
      /**
       * The ACTOR — the agent whose work this write is, as distinct from
       * `ctx.userId`, the human who AUTHORIZED it (RFC 8693 delegation, never
       * impersonation).
       *
       * Two ways it arrives, and both must be honoured:
       *  · `input.agentUserId` — the agent's own inline door (hub/MCP), where
       *    the caller names itself explicitly.
       *  · `ctx.agentUserId`   — the DELEGATED door: `applyProposalApproval`
       *    builds an internal composite caller whose `userId` is the APPROVER
       *    and whose `agentUserId` is `proposal.agentUserId` (the agent that
       *    authored the proposal). It cannot use `input.agentUserId`, because
       *    `materializeCompositeGraph` builds the create input from the
       *    proposal's ops, not from the caller.
       *  · neither — the agent acting in this request (the key-auth doors'
       *    ambient principal): a composite caller such as the capture graph
       *    carries no `agentUserId` of its own (ticket 63a0c0d8).
       *
       * Used for ATTRIBUTION ONLY. Deliberately NOT substituted into
       * `checkPermissionOrPropose` (a re-gate would re-propose an already-
       * approved write), nor into the retry-safe agent dedup below (whose
       * idempotency window is a property of the inline door), nor into the
       * declared-focus project lookup (an approved proposal already resolved
       * its project). Those three keep reading `input.agentUserId`.
       */
      const actingAgentUserId =
        input.agentUserId ?? ctx.agentUserId ?? getActingAgentUserId();
      // ONE provenance stamp for everything this write creates — the entity
      // row AND its body document — so an agent-written body is never
      // recorded under the human's name (ticket 7b49aaae).
      const writeProvenance = stampProvenance({
        userId: ctx.userId,
        agentUserId: actingAgentUserId,
        sourceProposalId: ctx.governanceProposalId,
        correlationId,
      });
      // An entity body files no question: an agent's `content` holding a
      // question DEFINITION is refused here, before dedup and the gate, so no
      // proposal carries it raw (at approval, a proposal filed before this
      // is refused the same way). `ask-definition-guard.ts`.
      // `properties.content` is the inline body: guarded the same way.
      assertNoUnfiledAskDefinition(
        [input.content ?? "", inlineBodyText(input.properties)],
        actingAgentUserId ?? null,
        ctx.governanceProposalId ? "approval" : "write",
        "body"
      );
      const governanceWorkspaceId =
        input.targetWorkspaceId ?? ctx.workspaceId ?? null;

      if (input.targetWorkspaceId) {
        const { validateWorkspaceAccess } =
          await import("../../utils/workspace-membership.js");
        const allowedWorkspaceIds = await validateWorkspaceAccess(ctx.userId, [
          input.targetWorkspaceId,
        ]);
        if (!allowedWorkspaceIds.includes(input.targetWorkspaceId)) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "Access denied to target workspace",
          });
        }
      }
      // A home shares the row with that space's members — a write INTO that
      // space's view — so only a member who may WRITE there (editor+, the
      // `assertWorkspaceWrite` role set) may file for it. Governance then
      // runs in the home space (`permWorkspaceId` below).
      if (input.homeWorkspaceId) {
        const homeMembership = await getWorkspaceMembership(
          await getDb(),
          input.homeWorkspaceId,
          ctx.userId
        );
        if (!homeMembership || !isSpaceWriteRole(homeMembership.role)) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message:
              "Only a member who can write in a space can file an entity for it",
          });
        }
      }

      // Resolve framed-view trust SERVER-SIDE (never from the request body).
      // Absent viewContext → no issuer → legacy behavior (unchanged for all
      // existing non-view callers).
      const issuer = input.viewContext
        ? await resolveViewTrust(
            input.viewContext,
            ctx.userId,
            governanceWorkspaceId
          )
        : undefined;

      // Resolve profile — capture full profile object so defaultValues are available at step 3
      let profileSlug: string | undefined;
      let earlyResolvedProfile: any = null;
      /**
       * Set only when this create named a multi-kind role and was rewritten
       * onto one underlying kind. The weak same-name gate then runs against
       * THAT kind. An exact-title hit on a *different* applicable kind (a
       * company already named what this lead would have become a person for)
       * is the same refusal: the role can sit on that party. Unrelated kinds
       * that share a title stay advisory, as they do for every other create.
       */
      let roleApplicableKinds: string[] | null = null;
      /** Properties moved onto the role facet, still needed for identity signals. */
      let roleIdentityProperties: Record<string, unknown> | null = null;
      if (input.profileSlug) {
        profileSlug = input.profileSlug;
      } else if (input.profileId) {
        const database = await getDb();
        const resolutionService = new ProfileResolutionService(database);
        const profile = await resolutionService.resolveProfile(
          input.profileId,
          ctx.userId,
          governanceWorkspaceId
        );
        if (!profile) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: `Profile not found: ${input.profileId}`,
          });
        }
        profileSlug = profile.slug;
        earlyResolvedProfile = profile; // carry forward — avoids second DB call below
      } else {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Either profileSlug or profileId must be provided",
        });
      }

      // A role slug ("lead") is a hat. When the caller named one and no party
      // exists yet, create the underlying kind with this same title and attach
      // the role — don't send the agent back to do both writes. Single-kind
      // roles stay on the repository adapter (placement for that path is
      // unchanged). Multi-kind roles are rewritten HERE, before dedup and
      // governance, so the same-name gate and the proposal see the kind.
      if (profileSlug && !earlyResolvedProfile) {
        const database = await getDb();
        earlyResolvedProfile = await new ProfileResolutionService(
          database
        ).resolveProfile(profileSlug, ctx.userId, governanceWorkspaceId);
      }
      if (
        earlyResolvedProfile?.profileKind === "role" &&
        (earlyResolvedProfile.applicableKinds?.length ?? 0) > 1
      ) {
        const applicable = [
          ...(earlyResolvedProfile.applicableKinds as string[]),
        ];
        const kindSlug = pickUnderlyingKind(applicable, input.title);
        if (kindSlug) {
          const database = await getDb();
          const kindProfile = await new ProfileResolutionService(
            database
          ).resolveProfile(kindSlug, ctx.userId, governanceWorkspaceId);
          if (kindProfile && kindProfile.profileKind !== "role") {
            roleIdentityProperties = { ...(input.properties ?? {}) };
            promoteMultiKindRoleCreate({
              roleSlug: earlyResolvedProfile.slug,
              applicableKinds: applicable,
              title: input.title,
              draft: input,
            });
            profileSlug = kindSlug;
            earlyResolvedProfile = kindProfile;
            roleApplicableKinds = applicable;
          }
        }
      }

      // File-is-uploaded-bytes guard (API entry). The `file` kind is ONLY for
      // real uploaded bytes reached via an upload-derived `documentId`. Reject
      // BEFORE EntityBodyService.setBody below synthesizes a documentId from
      // `content` — otherwise authored text would silently mint a ghost document
      // and slip through as a "file". A genuine upload arrives with a real
      // `documentId` and NO `content`. Backstopped in EntityRepository.create.
      if (
        profileSlug === "file" &&
        (input.content != null || input.documentId == null)
      ) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "A `file` entity must be backed by an uploaded document (use the upload door — synap upload / POST /api/hub/entities/files). Authored text should be a content kind (note/article/…); its body becomes a document automatically.",
        });
      }

      // Reserved-kind guard (API entry). `project` lives in the `projects` TABLE
      // behind the project door. Refuse BEFORE identity dedup and
      // `checkPermissionOrPropose` — otherwise governance files an agent's
      // create as a proposal that `EntityRepository.create` (the floor, which
      // backstops this on the resolved kind) will refuse at approve. Same
      // wording as the floor: the reservation's own.
      const reservedKindReason = reservedEntityKindReason(profileSlug);
      if (reservedKindReason) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: reservedKindReason,
        });
      }

      // Kind + Facets: attach requested roles to a materialized entity through
      // the governed `attachFacet` door — the ONE facet write door (validation +
      // proposal gating inherited). Advisory: a single role failure is reported,
      // never rolls back the created entity.
      const attachRequestedFacets = async (
        targetEntityId: string
      ): Promise<
        Array<{
          slug: string;
          /**
           * @deprecated Carries the OPERATION OUTCOME (attached/proposed/dropped/
           * error), NOT the facet's domain status — a naming collision with the
           * REQUEST's `facets[].status` (domain). Read `outcome` instead; `status`
           * is kept only for back-compat and will be removed.
           */
          status: string;
          /** Operation outcome: attached | proposed | dropped | error. */
          outcome: string;
          facetId?: string;
          proposalId?: string;
          error?: string;
        }>
      > => {
        const out: Array<{
          slug: string;
          status: string;
          outcome: string;
          facetId?: string;
          proposalId?: string;
          error?: string;
        }> = [];
        if (!input.facets?.length) return out;
        const facetCaller = entitiesRouter.createCaller(
          ctx as unknown as Parameters<typeof entitiesRouter.createCaller>[0]
        );
        for (const f of input.facets) {
          try {
            const r = await facetCaller.attachFacet({
              entityId: targetEntityId,
              profileSlug: f.profileSlug,
              properties: f.properties,
              status: f.status,
              contextEntityId: f.contextEntityId ?? undefined,
              source: input.source,
              agentUserId: input.agentUserId,
              reasoning: input.reasoning,
            });
            out.push({
              slug: f.profileSlug,
              status: r.status,
              outcome: r.status,
              facetId: (r as { facetId?: string }).facetId,
              proposalId: (r as { proposalId?: string }).proposalId,
            });
          } catch (err) {
            out.push({
              slug: f.profileSlug,
              status: "error",
              outcome: "error",
              error: err instanceof Error ? err.message : "attachFacet failed",
            });
          }
        }
        return out;
      };

      // Junk-title gate (Phase 1) — person/company/contact never mint with a
      // placeholder name agents invent when a subject is not disclosed. Runs
      // before identity resolve so we don't waste a lookup on garbage.
      if (shouldRejectJunkTitle(profileSlug, input.title)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: buildJunkTitleMessage(profileSlug ?? "entity"),
          cause: {
            code: ENTITY_JUNK_TITLE_CODE,
            profileSlug,
            title: input.title ?? null,
          },
        });
      }

      // THE duplicate door (`findDuplicateCandidates`, founder B2). A STRONG
      // identity signal (email/phone/url/handle/external id) on a visible row
      // means this subject already exists: enrich the matched entity + attach
      // any requested roles instead of creating a duplicate, and return it
      // with `deduplicated: true` — the only automatic outcome. Every other hit
      // (a same-kind record or one of the caller's pending creates with the
      // same name or identity) is `possible`, and what happens depends on who
      // is writing, never on a caller flag:
      //  - an AGENT's filing is filed anyway, as a proposal
      //    (`POSSIBLE_DUPLICATE`), carrying `duplicateCheck` for the card;
      //  - a PERSON's (or the system's) own create lands, warned
      //    (`duplicateCheck` on the receipt) — never blocked (B2e);
      //  - an APPROVAL replay (`approvalDuplicate`) refuses a twin RECORD so
      //    the reviewer picks a verb, unless the reviewer chose `keep_both`.
      // The enrich + facet attach ride their own governed doors
      // (update/attachFacet), so agent writes stay proposal-gated. A failed
      // lookup is `unchecked` on the receipt, never `clear`.
      //
      // Runs on the `proposedEntityId` (proposal-approval replay) path TOO. It
      // used to be skipped there — "the approval must reuse its assigned id" —
      // which meant approving a proposed contact whose email already existed
      // CREATED A DUPLICATE, the one create door that silently skipped dedup.
      // The pre-minted id is a *preference*, not an invariant: it is honored
      // when nothing matches (below, `entityId`), and a strong match wins over
      // it. No consumer requires the returned id to equal the pre-minted one —
      // the composite materializer keys its `$opN` ref map on the id create
      // RETURNS (utils/materialize-composite.ts), and the single-op approve
      // executor reads `createdEntity.id` for every downstream write. Approving
      // a proposal that merges is reported with `deduplicated: true` so the
      // executor records it as LINKED, not created (see approve-executors.ts).
      const dedupSignals = [
        ...extractIdentitySignals(input.properties ?? {}, {
          kind: profileSlug,
        }),
        ...(roleIdentityProperties
          ? extractIdentitySignals(roleIdentityProperties)
          : []),
        ...externalIdSignal,
      ];
      // Resolve when we have strong signals OR a title for the weak same-name
      // gate. Title-only creates used to skip resolve entirely (zero-friction);
      // Phase 1 runs the weak path for every profile so agents stop minting
      // "Alice" person #47.
      const needsIdentityResolve =
        dedupSignals.length > 0 || (!!profileSlug && !!input.title?.trim());
      // An AI's own filing — the GATE's predicate (FB1020 review M4), so an
      // unattributed hub key / IS call (`source: "intelligence"`, no
      // `agentUserId`) is floored like an attributed agent and can never pass
      // the reviewer's `approvalDuplicate`. NOT a write inside a decided
      // proposal (`ctx.governanceProposalId`, an internal-only channel): a
      // composite approval replays each op with the proposal's OWN source —
      // often `intelligence` — and it is the reviewer's, not the agent's.
      const isAgentFiling =
        isAiWriteRequest(input) && !ctx.governanceProposalId;
      const approvalDuplicate = isAgentFiling
        ? undefined
        : input.approvalDuplicate;
      let duplicateCheck: DuplicateCheck | undefined;
      if (needsIdentityResolve) {
        const resolveDb = await getDb();
        const answer = await findDuplicateCandidates(resolveDb, {
          subject: "entity",
          userId: ctx.userId,
          profileSlug,
          title: input.title ?? null,
          signals: dedupSignals,
          // An event's start is part of its identity (title + start).
          properties: input.properties ?? null,
          // The body the near-twin leg compares (`similar_claim`, a kind's aiPosture.nearTwin).
          description: input.description ?? null,
          alsoKinds: roleApplicableKinds ?? undefined,
          recordScope: ownerPrivateVisibleWhere(
            entities.workspaceId,
            entities.userId,
            ctx.userId
          ),
          // A replay's own proposal is still pending while it runs; its
          // pending siblings are expired once it lands. Records only.
          ...(approvalDuplicate
            ? { pending: { creates: [], truncated: false } }
            : {}),
        });
        duplicateCheck = answer.check;
        // A failed record lookup reads as "nothing matched" here — it is
        // `unchecked` on `duplicateCheck`, never silently `clear`.
        const identity = answer.identity ?? {
          match: null,
          candidates: [],
          crossKindCandidates: [],
        };
        let visibleMatch:
          | Awaited<ReturnType<typeof resolveDb.query.entities.findFirst>>
          | undefined;
        try {
          // SECURITY GATE — the strong identity index is deliberately GLOBAL
          // (frozen policy: one subject per email/phone pod-wide), so the
          // matched id may belong to an entity the CALLER cannot see
          // (another user's private workspace). Never dedupe onto something
          // the caller can't see: an invisible match falls through to a
          // normal create. Without this gate the response below would leak
          // the matched row's title/properties to an unauthorized caller
          // (the enrich/attach doors deny the writes, but the read leaked).
          // Invisible strong matches also must NOT be surfaced as weak
          // candidates below — candidates come only from the scoped weak path.
          visibleMatch =
            identity.match === "strong" && identity.entity
              ? await resolveDb.query.entities.findFirst({
                  where: and(
                    eq(entities.id, identity.entity.id),
                    isNull(entities.deletedAt),
                    entityWriteVisibleWhere(ctx.userId)
                  ),
                })
              : undefined;
          if (identity.match === "strong" && identity.entity && !visibleMatch) {
            logger.info(
              {
                // Stable observability event (T3a) — the backend metrics
                // registry lives in @synap-core/core (no built dist, not a
                // tsconfig reference of @synap/api), so a new prom Counter there
                // would couple this router to a cross-package rebuild. This
                // structured log with a stable `event`+`outcome` is the honest
                // minimal surfacing of the resolve-then-merge decision.
                event: "identity_resolve_merge",
                outcome: "blocked_invisible",
                userId: ctx.userId,
                profileSlug,
              },
              "[entities.create] strong identity match not visible to caller — creating instead of merging"
            );
          }
          if (identity.match === "strong" && identity.entity && visibleMatch) {
            const matchedId = identity.entity.id;
            // A merge WRITES onto the matched row (signals, enrich, body): the
            // calling key's grant must allow updating it where it LIVES, and
            // creating its body document there, before anything lands — the
            // enrich door's own gate runs too late (signals and the body are
            // written first) and its denial is swallowed (S7).
            const mergeWorkspaceId =
              (visibleMatch as { workspaceId?: string | null }).workspaceId ??
              null;
            const mergeWrites =
              externalIdSignal.length > 0 ||
              Object.values(input.properties ?? {}).some(
                (v) => v !== undefined && v !== null && v !== ""
              ) ||
              !!input.content?.trim();
            if (mergeWrites) {
              await assertKeyMayWrite({
                subjectType: "entity",
                action: "update",
                workspaceId: mergeWorkspaceId,
                data: { id: matchedId },
              });
            }
            if (input.content?.trim()) {
              await assertKeyMayWrite({
                subjectType: "document",
                action: "create",
                workspaceId: mergeWorkspaceId,
              });
            }
            // Register the external_id anchor onto the matched subject so the
            // NEXT create with this provider id resolves here directly — not only
            // via whatever signal matched THIS time (e.g. a create that dedups on
            // email must still stamp the connector's discord id). Idempotent
            // (onConflictDoNothing); the caller-scoped visibleMatch gate above
            // ensures we only write onto an entity the caller can see.
            if (externalIdSignal.length > 0) {
              try {
                await registerIdentitySignals(
                  resolveDb,
                  matchedId,
                  externalIdSignal,
                  input.source ?? "entities.create"
                );
              } catch (sigErr) {
                logger.warn(
                  { sigErr, entityId: matchedId },
                  "[entities.create] external_id signal registration failed on dedup match (entity preserved)"
                );
              }
            }
            const enrichCaller = entitiesRouter.createCaller(
              ctx as unknown as Parameters<
                typeof entitiesRouter.createCaller
              >[0]
            );
            // update's source enum is narrower than create's — connector
            // sources (openwebui/cli/n8n/raycast) aren't in it.
            // Governance only branches on ai/intelligence anyway, so map the
            // non-AI connector sources to "user" (first-party write).
            const enrichSource =
              input.source === "ai" ||
              input.source === "intelligence" ||
              input.source === "agent" ||
              input.source === "system" ||
              input.source === "extension" ||
              input.source === "user"
                ? input.source
                : "user";
            // Only what the merge CHANGES: a value the match already holds is
            // not a write. Sending it filed a no-op update receipt
            // (`propertyDiffs: []`) and claimed the existing record as this
            // session's output (dogfood e3c39721 §2).
            const matchedProperties = ((
              visibleMatch as { properties?: Record<string, unknown> | null }
            ).properties ?? {}) as Record<string, unknown>;
            const nonEmptyProperties = Object.fromEntries(
              Object.entries(input.properties ?? {}).filter(
                ([key, v]) =>
                  v !== undefined &&
                  v !== null &&
                  v !== "" &&
                  JSON.stringify(v) !== JSON.stringify(matchedProperties[key])
              )
            );
            // What this merge actually wrote onto the matched entity — reported
            // as `propertyDiff` so a revert of the run can restore the prior
            // values without deleting an entity the run never created.
            const enrichedKeys = new Set<string>();
            let recoveredBodyDocumentId: string | undefined;
            if (Object.keys(nonEmptyProperties).length > 0) {
              try {
                const enriched = await enrichCaller.update({
                  id: matchedId,
                  properties: nonEmptyProperties,
                  source: enrichSource,
                  agentUserId: input.agentUserId,
                  reasoning: input.reasoning,
                });
                if ((enriched as { status?: string }).status === "updated") {
                  for (const key of Object.keys(nonEmptyProperties)) {
                    enrichedKeys.add(key);
                  }
                }
              } catch (enrichErr) {
                logger.warn(
                  { enrichErr, entityId: matchedId },
                  "[entities.create] dedup enrich failed — returning matched entity unenriched"
                );
              }
            }

            // B3 FIX: a dedup used to SILENTLY DROP a long-form body carried by
            // this create. Recover it — materialize the body via the canonical
            // door (EntityBodyService) and link it onto the deduped entity — but
            // ONLY when the match has no existing body (no documentId, no inline
            // content). Appending onto an entity that ALREADY has a body needs a
            // version-onto-existing primitive the body service does not expose;
            // clobbering would lose the prior body, so that case still reports
            // the body as dropped rather than overwrite it.
            let dedupContentDropped = false;
            if (input.content && input.content.trim().length > 0) {
              // `documentId` alone is NOT "has a body": `attachSourceBlob`
              // also sets it for a source blob (a PDF, a WAV) attached as
              // provenance, so an entity with a file and no body read as
              // having one — and the long-form body this create carried was
              // dropped, which is the very regression the B3 fix removed.
              // `entityBodyDocumentIdFrom` subtracts the source-blob meaning.
              const matchHasBody =
                !!entityBodyDocumentIdFrom(
                  visibleMatch as {
                    documentId?: string | null;
                    properties?: unknown;
                  }
                ) ||
                !!(
                  (visibleMatch as { properties?: Record<string, unknown> })
                    .properties as { content?: unknown } | undefined
                )?.content;
              if (matchHasBody) {
                dedupContentDropped = true;
              } else {
                try {
                  const matchWorkspaceId =
                    (visibleMatch as { workspaceId?: string | null })
                      .workspaceId ?? null;
                  const body = await new EntityBodyService(
                    resolveDb,
                    eventRepository
                  ).setBody({
                    entityId: matchedId,
                    userId: ctx.userId,
                    workspaceId: matchWorkspaceId,
                    title: input.title || undefined,
                    provenance: writeProvenance,
                    text: input.content,
                  });
                  if (body.documentId) {
                    const bodyDocId = body.documentId;
                    const linkedBody = await enrichCaller.update({
                      id: matchedId,
                      documentId: bodyDocId,
                      source: enrichSource,
                      agentUserId: input.agentUserId,
                      reasoning: input.reasoning,
                    });
                    if (
                      (linkedBody as { status?: string }).status === "updated"
                    ) {
                      recoveredBodyDocumentId = bodyDocId;
                    }
                    emitSideEffects({
                      subjectType: "document",
                      action: "create",
                      subjectId: bodyDocId,
                      userId: ctx.userId,
                      workspaceId: matchWorkspaceId ?? undefined,
                    }).catch((err) =>
                      logger.warn(
                        { err, documentId: bodyDocId },
                        "Document Typesense indexing failed (document still persisted)"
                      )
                    );
                  } else if (body.inlineContent !== undefined) {
                    const inlined = await enrichCaller.update({
                      id: matchedId,
                      properties: { content: body.inlineContent },
                      source: enrichSource,
                      agentUserId: input.agentUserId,
                      reasoning: input.reasoning,
                    });
                    if ((inlined as { status?: string }).status === "updated") {
                      enrichedKeys.add("content");
                    }
                  }
                } catch (bodyErr) {
                  dedupContentDropped = true;
                  logger.warn(
                    { bodyErr, entityId: matchedId },
                    "[entities.create] dedup body recovery failed — body not merged"
                  );
                }
              }
            }
            const dedupFacets = await attachRequestedFacets(matchedId);
            // Refetch SCOPED (same visibility gate as above) so the response
            // reflects the enrich, and an unauthorized row can never surface.
            const matched = await resolveDb.query.entities.findFirst({
              where: and(
                eq(entities.id, matchedId),
                isNull(entities.deletedAt),
                entityWriteVisibleWhere(ctx.userId)
              ),
            });
            logger.info(
              {
                // Stable observability event (T3a) — see the blocked_invisible
                // sibling above for why this is a structured log, not a counter.
                event: "identity_resolve_merge",
                outcome: "merged",
                userId: ctx.userId,
                entityId: matchedId,
                profileSlug,
              },
              "[entities.create] deduplicated onto existing entity (strong identity match)"
            );
            // Diff against the values the merge found, reading what was
            // STORED (validation may normalize), not what was sent — revert
            // restores a key only while it still holds exactly this value.
            const storedProperties = (matched?.properties ?? {}) as Record<
              string,
              unknown
            >;
            const mergeDiff = computeEntityPropertyDiff(
              matchedId,
              (visibleMatch as { properties?: Record<string, unknown> | null })
                .properties,
              Object.fromEntries(
                [...enrichedKeys]
                  .filter((key) => key in storedProperties)
                  .map((key) => [key, storedProperties[key]])
              )
            );
            const propertyDiff =
              mergeDiff || recoveredBodyDocumentId
                ? {
                    ...(mergeDiff ?? {
                      entityId: matchedId,
                      before: {},
                      after: {},
                      absentBefore: [],
                    }),
                    ...(recoveredBodyDocumentId
                      ? { bodyDocumentId: recoveredBodyDocumentId }
                      : {}),
                  }
                : undefined;
            return {
              status: "created",
              message:
                "Entity deduplicated onto existing (strong identity match)",
              id: matchedId,
              entity: matched ? toApiEntity(matched) : null,
              // Additive: signals this create merged onto an existing entity.
              deduplicated: true,
              // B3: whether a long-form body carried by this create could NOT
              // be recovered onto the deduped entity (true only when the match
              // already had a body we won't clobber). Consumed by the composite
              // materializer's `contentDropped` diagnostic.
              contentDropped: dedupContentDropped,
              facets: dedupFacets,
              ...(propertyDiff ? { propertyDiff } : {}),
            };
          }
        } catch (mergeErr) {
          // Intentional refusals (key grant, a governed enrich) surface; only an
          // unexpected failure of the merge itself falls through to a create.
          if (mergeErr instanceof TRPCError) throw mergeErr;
          logger.warn(
            { mergeErr },
            "[entities.create] strong identity merge failed — proceeding to create"
          );
          // The create below is a same-identity twin, never a `clear` one
          // (FB1020 review S2): name the record the merge was for, so an
          // agent's filing is floored and the card shows it. A failure before
          // its visibility was known names nothing and reads `unchecked`.
          duplicateCheck =
            visibleMatch && identity.entity
              ? toDuplicateCheck(
                  "entity",
                  [
                    {
                      ref: "record",
                      id: visibleMatch.id,
                      kind: identity.entity.type,
                      title: identity.entity.title ?? null,
                      why: "same_identity",
                    },
                    ...answer.check.candidates,
                  ],
                  false
                )
              : answer.check.candidates.length > 0
                ? answer.check
                : { ...answer.check, status: "unchecked" as const };
        }

        // ── A possible twin (B2): same kind, same name or identity ──────────
        // Strong visible matches returned above; what is left is `possible`.
        if (duplicateCheck.status === "possible") {
          // A `similar_claim` twin (a record saying the same thing in other
          // words) never blocks an APPROVAL: the agent's filing was already
          // floored to review on it, or the agent declared it distinct
          // (`distinctFrom`, capture graph); the person approving decides.
          const twinRecords = duplicateCheck.candidates
            .filter((c) => c.ref === "record" && c.why !== "similar_claim")
            .map((c) => ({ id: c.id, title: c.title, type: c.kind }));
          // Twins the reviewer saw on the card and approved past = keep both.
          const reviewed = new Set(
            isAgentFiling ? [] : (input.approvalReviewedTwinIds ?? [])
          );
          const unseenTwins = twinRecords.filter((t) => !reviewed.has(t.id));
          if (approvalDuplicate === "ask_reviewer" && unseenTwins.length > 0) {
            logger.info(
              {
                event: "identity_resolve_merge",
                outcome: "blocked_weak",
                userId: ctx.userId,
                profileSlug,
                candidateCount: twinRecords.length,
              },
              "[entities.create] approval of a same-name create — the reviewer picks a verb"
            );
            throw new TRPCError({
              code: "CONFLICT",
              message: buildWeakEntityDedupMessage(
                twinRecords,
                profileSlug ?? "record"
              ),
              cause: buildWeakDedupCause(twinRecords),
            });
          }
          logger.info(
            {
              event: "identity_resolve_merge",
              outcome:
                approvalDuplicate === "keep_both"
                  ? "keep_both"
                  : approvalDuplicate === "ask_reviewer"
                    ? "reviewed_keep_both"
                    : isAgentFiling
                      ? "possible_duplicate_proposed"
                      : "possible_duplicate_warned",
              userId: ctx.userId,
              profileSlug,
              candidateCount: duplicateCheck.candidates.length,
            },
            "[entities.create] possible duplicate"
          );
        }
      }

      // Resolve the profile's entityScope ONCE, up-front, so workspace placement
      // is computed identically for the proposal-gated and auto-approved paths
      // (invariant I3). Reuses earlyResolvedProfile (profileId path); resolves by
      // slug otherwise. Carried forward to the materialize path below (no second
      // lookup). Fail-fast on an invalid profile — a proposal for a non-existent
      // profile can never materialize, so surfacing it here beats deferring to
      // the worker.
      // TYPED refusal (`utils/kind-missing.ts`): NOT_FOUND, plus where the
      // kind DOES exist, so a failed graph reads `kind_missing` ("isn't
      // available in Foundation. It exists in Ecosystem.") instead of
      // `target_missing`. The filing check asks the same function
      // (`can-apply.ts`), so a record it would refuse is never filed.
      if (!earlyResolvedProfile) {
        earlyResolvedProfile = await kindForCreate({
          profileSlug,
          userId: ctx.userId,
          workspaceId: governanceWorkspaceId,
          database: await getDb(),
        });
      }

      // Resolve placement ONCE through the one door (I1/I3). Persisted as
      // `resolvedWorkspaceId` for the materializer (four-door bug fix).
      //
      // Kind + facet slugs feed rungs 2–4 (ontology / context / relational) so
      // agents can create a lead/client WITHOUT inventing a workspaceId —
      // placement is derived from installed profile metadata on this pod
      // (dynamic; never hard-coded CRM/Ops). Same abstain rules as graph
      // capture: multi-candidate or no signal falls through to rung 6 (pod
      // entityScope → null; workspace-scope → ambient only when present).
      const placementDb = await getDb();
      const facetSlugsForPlacement = (input.facets ?? [])
        .map((f) => f.profileSlug)
        .filter((s): s is string => typeof s === "string" && s.length > 0);
      /**
       * Placement for ONE candidate profile, as a closure so it can be run a
       * SECOND time after the kind is re-resolved below. Placement reads the
       * profile's `entityScope` and slug, so a different profile can imply a
       * different home — see the re-resolution block after this.
       */
      const computePlacement = async (
        profile: typeof earlyResolvedProfile
      ): Promise<EntityCreatePlacement> => {
        const entityPlacement = await resolveWorkspacePlacement(placementDb, {
          userId: ctx.userId,
          // Only an EXPLICIT target is rung-1. Omitting is undefined (not null)
          // so ontology can place; deliberate pod-wide uses global:true.
          explicitWorkspaceId: input.targetWorkspaceId
            ? input.targetWorkspaceId
            : undefined,
          globalFlag: input.global,
          workspaceScopedFlag: input.workspaceScoped === true,
          entityScope: profile.entityScope as
            "pod" | "workspace" | null | undefined,
          kindSlug: profileSlug ?? (profile as { slug?: string }).slug,
          ...(facetSlugsForPlacement.length
            ? { facetSlugs: facetSlugsForPlacement }
            : {}),
          // Ambient is advisory (MCP URL pin / session ctx) — never invent a
          // membership[0] ambient here. Ontology (rung 2) wins when definitive.
          ambientWorkspaceId: governanceWorkspaceId,
          ...(ctx.sessionId ? { context: { sessionId: ctx.sessionId } } : {}),
        });
        // Placement accept policy — THE create-door rule shared with bulk
        // create (acceptEntityCreatePlacement): explicit pin → door result;
        // pod-scope kind → pod-wide; else deterministic hit, else ambient.
        // A pod-wide answer carries the space it was filed FOR (0355).
        return acceptEntityCreatePlacement({
          entityScope: profile.entityScope,
          explicitPin: Boolean(
            input.global || input.targetWorkspaceId || input.workspaceScoped
          ),
          placement: entityPlacement,
          ambientWorkspaceId: input.homeWorkspaceId ?? governanceWorkspaceId,
          global: input.global,
        });
      };

      const initialPlacement = await computePlacement(earlyResolvedProfile);
      let resolvedEntityWorkspaceId = initialPlacement.workspaceId;
      let resolvedEntityHomeWorkspaceId = initialPlacement.homeWorkspaceId;

      /**
       * THE KIND MUST BE VALID WHERE THE ROW LANDS — re-resolution pass.
       *
       * MEASURED DEFECT (live, 2026-09-21). Kind resolution and placement read
       * DIFFERENT workspace values: the profile is resolved with
       * `governanceWorkspaceId` (`targetWorkspaceId ?? ctx.workspaceId ?? null`)
       * while the row's home comes from `resolveWorkspacePlacement` above. When
       * they disagree AND the slug has a TWIN, the entity is stored in
       * workspace W carrying a profile that is not even visible under W's lens.
       *
       * Observed: the pod has two `finding` profiles, both `scope=workspace`
       * (Research 2026-07-22, Builder 2026-09-20). At pod altitude
       * `ProfileRepository.getBySlug` ties them on priority and breaks on
       * `createdAt ASC`, handing back the Research one; the row then landed in
       * Builder. Every property the Builder profile models came back
       * `unmodeled`, and the row was written anyway — a silently wrong kind.
       *
       * WHY THIS IS A SECOND PASS AND NOT JUST A REORDER. Placement CONSUMES
       * the profile (`entityScope`, `kindSlug` above), so the dependency is
       * circular: you cannot resolve the kind in the placement workspace
       * before you know the placement workspace. So: place, then re-resolve
       * the kind THERE, and only if the corrected profile carries a different
       * `entityScope` does placement need recomputing — bounded at one extra
       * pass, and a disagreement that survives it is refused rather than
       * guessed at.
       *
       * An explicit pin is left alone: `targetWorkspaceId` already feeds BOTH
       * sides, so they cannot disagree, and `global:true` is a deliberate
       * pod-wide write.
       */
      if (
        profileSlug &&
        !input.global &&
        !input.targetWorkspaceId &&
        resolvedEntityWorkspaceId &&
        resolvedEntityWorkspaceId !== governanceWorkspaceId
      ) {
        const resolutionService = new ProfileResolutionService(placementDb);
        const profileHere = await resolutionService.resolveProfile(
          profileSlug,
          ctx.userId,
          resolvedEntityWorkspaceId
        );
        const decision = reconcileKindWithPlacement({
          initial: earlyResolvedProfile,
          inPlacement: profileHere,
        });
        if (decision.action === "adopt") {
          earlyResolvedProfile = profileHere!;
          if (decision.recomputePlacement) {
            // The corrected kind files differently — recompute ONCE.
            const replaced = await computePlacement(profileHere!);
            if (replaced.workspaceId !== resolvedEntityWorkspaceId) {
              // Two passes disagree: the slug resolves to one kind in the home
              // its own kind chose, and another kind in the home THAT one
              // chooses. Refusing beats picking a side silently — the caller
              // pins `targetWorkspaceId` and both sides then agree by
              // construction.
              throw new TRPCError({
                code: "BAD_REQUEST",
                message:
                  `The kind "${profileSlug}" resolves to a different profile ` +
                  `depending on where this entity is filed, and the two do not ` +
                  `converge. Pass targetWorkspaceId to say which workspace this ` +
                  `belongs to; that pins the kind and the placement together.`,
              });
            }
            resolvedEntityWorkspaceId = replaced.workspaceId;
            resolvedEntityHomeWorkspaceId = replaced.homeWorkspaceId;
          }
        }
      }

      // Merge profile.defaultValues into caller-supplied properties.
      const profileDefaults =
        (earlyResolvedProfile?.defaultValues as Record<string, unknown>) ?? {};
      const effectiveProperties: Record<string, unknown> = {
        ...profileDefaults,
        ...(input.properties ?? {}),
      };

      // RETRY-SAFE DEDUP (W3) — answered FIRST among the dedup rules, before
      // the duplicate floor (B2: a possible twin turns an agent's filing into
      // a proposal) and before the permission gate: an EXACT retry (same
      // caller and agent, kind, home, title, properties and short body, inside
      // the idempotency window) is the same write, and its answer is the
      // original entity (founder decision 2026-10-22). Anything less than
      // exact still meets the duplicate floor.
      //
      // (W3, direct/auto-approved writes — the "No approval
      // received" damage): the client's confirmation window can give up on a
      // write that already landed, the model retries, and — unlike an
      // agent-authored PROPOSAL (hash-deduped by `insertPendingProposal`) — a
      // granted/auto-approved create had NOTHING catching an identical retry,
      // so it duplicated. Scoped to agent-driven writes ONLY (`agentUserId`
      // set) — mirrors `insertPendingProposal`'s human-exemption: a person may
      // deliberately file the same note/task twice, so a human direct write is
      // NEVER deduped here. Runs BEFORE `entityBodyService.setBody` below
      // (which would otherwise mint a fresh document on every retry).
      // `shouldMaterializeAsDocument` predicts the SAME inline/document branch
      // `setBody` will take from `input.content` — long-form content that
      // routes to a document is OUT OF SCOPE here (its text lives in object
      // storage via `documents.storageKey`, not a column this lookup can
      // compare); this covers the common case (short/no content), which is
      // the bulk of agent-driven note/task creates.
      if (input.agentUserId) {
        const contentGoesToDocument =
          !!input.content && shouldMaterializeAsDocument(input.content);
        if (!contentGoesToDocument) {
          try {
            const candidates = await placementDb
              .select({
                id: entities.id,
                properties: entities.properties,
              })
              .from(entities)
              .where(
                and(
                  eq(entities.agentUserId, input.agentUserId),
                  // Owner floor: this answers BEFORE the permission gate, so
                  // only the caller's own row may come back (a supplied
                  // agentUserId never reaches someone else's).
                  eq(entities.userId, ctx.userId),
                  eq(entities.profileId, earlyResolvedProfile.id),
                  resolvedEntityWorkspaceId
                    ? eq(entities.workspaceId, resolvedEntityWorkspaceId)
                    : isNull(entities.workspaceId),
                  input.title
                    ? eq(entities.title, input.title)
                    : isNull(entities.title),
                  isNull(entities.deletedAt),
                  drizzleSql`${entities.createdAt} >= now() - (${idempotencyWindowSeconds()}::int * interval '1 second')`
                )
              )
              .orderBy(desc(entities.createdAt))
              .limit(5);

            const dup = candidates.find((c) => {
              const props = (c.properties ?? {}) as Record<string, unknown>;
              // The body as this write stores it: `input.content`, or one passed
              // inside `properties` (then the property comparison below checks
              // it). Requiring a null body there missed every retry whose body
              // rode in properties.
              const sameContent = input.content
                ? props.content === input.content
                : "content" in effectiveProperties || props.content == null;
              if (!sameContent) return false;
              return Object.entries(effectiveProperties).every(
                ([k, v]) => JSON.stringify(props[k]) === JSON.stringify(v)
              );
            });

            if (dup) {
              const matched = await placementDb.query.entities.findFirst({
                where: eq(entities.id, dup.id),
              });
              // Facets ride their own governed door (attachFacet). No receipt
              // to stamp: this answer comes before the permission gate, which
              // therefore minted none.
              const dedupFacets = await attachRequestedFacets(dup.id);
              logger.info(
                {
                  event: "entity_create_dedup",
                  entityId: dup.id,
                  profileSlug,
                  agentUserId: input.agentUserId,
                },
                "[entities.create] retry-safe dedup: returning previously created entity, no second row written"
              );
              return {
                status: "created",
                message:
                  "Duplicate retry ignored — returning the previously created entity",
                id: dup.id,
                entity: matched ? toApiEntity(matched) : null,
                ackState: "duplicate-ignored" as const,
                facets: dedupFacets,
              };
            }
          } catch (err) {
            logger.warn(
              { err },
              "[entities.create] retry-dedup lookup failed — creating normally"
            );
          }
        }
      }

      // Refuse domain dumps into admin/settings/agent/operational homes.
      // global:true → null (allowed). Pod-wide placement is fine; pinning or
      // ambient-resolving into a non-domain home is not — pick a domain app
      // or omit workspaceId for server placement. Hub create funnels here.
      if (resolvedEntityWorkspaceId) {
        const filingTarget = await placementDb.query.workspaces.findFirst({
          where: eq(workspaces.id, resolvedEntityWorkspaceId),
          columns: {
            workspaceType: true,
            systemSlug: true,
            settings: true,
          },
        });
        if (
          filingTarget &&
          !isDomainHomeWorkspace({
            workspaceType: filingTarget.workspaceType,
            systemSlug: filingTarget.systemSlug,
            settings: filingTarget.settings as {
              surfaceClass?: string | null;
              systemSlug?: string | null;
            } | null,
          })
        ) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: DOMAIN_INTO_NON_DOMAIN_HOME_MESSAGE,
          });
        }
      }

      // Project placement — the deterministic sibling door (explicit input.projectId
      // → producing session's project). Rung 1 (explicit) preserves the historical
      // inline behavior exactly; rung 2 (session) is the additive gain. An
      // AI-guessed project never routes through here — that stays a propose/advisory
      // chip, never an auto-link (belongs_to_project WIDENS cross-workspace access).
      //
      // Rung 3.5 (declared focus) is threaded here because this door already
      // carries the acting agent identity. Read ONLY when nothing more specific
      // could pin a project, so the extra lookup costs nothing on the common
      // path — and it is a DECLARATION the agent made via
      // `synap_set_project_focus` (verified to exist and be visible at set
      // time), never anything derived from this entity's content.
      const declaredFocusProjectId =
        !input.projectId && input.agentUserId
          ? await getAgentFocusProjectId(input.agentUserId)
          : null;
      const projectPlacement = await resolveProjectPlacement(placementDb, {
        userId: ctx.userId,
        explicitProjectId: input.projectId,
        sessionId: ctx.sessionId,
        focusProjectId: declaredFocusProjectId,
        // An import graph's records file only into the projects their ops name
        // (server-only ctx flag, set by the import doors).
        explicitOnly: ctx.projectPlacementExplicitOnly === true,
      });
      const resolvedProjectId = projectPlacement.projectId;

      // Governance home MUST follow resolved placement when ontology pins a
      // workspace (agent omit workspaceId → rung 2 place). Otherwise proposals
      // land pod-null while data materializes in CRM, and workspace AI policy
      // never runs. Ambient remains fallback when placement is pod-wide null.
      // A pod-wide row FILED FOR a space (0355) is governed there too — the
      // space whose members it is shared with — not only in the caller's lens.
      const permWorkspaceId =
        resolvedEntityWorkspaceId ??
        resolvedEntityHomeWorkspaceId ??
        governanceWorkspaceId;

      // A body named by id is validated exactly as on update, BEFORE the
      // permission check, so a proposal never carries an unchecked document.
      if (input.documentId) {
        await assertDocumentAttachable(
          ctx.userId,
          { id: entityId, workspaceId: resolvedEntityWorkspaceId ?? null },
          input.documentId,
          { aiWrite: isAiWriteRequest(input) }
        );
      }

      // 1. Emit .requested event — records intent regardless of outcome
      const requestedEvent = await auditLog({
        subjectType: "entity",
        action: "create",
        phase: "requested",
        subjectId: entityId,
        userId: ctx.userId,
        agentUserId: actingAgentUserId,
        workspaceId: permWorkspaceId,
        correlationId,
        data: {
          profileSlug,
          title: input.title,
          description: input.description,
          properties: input.properties,
          documentId: input.documentId,
          content: input.content ? "[content]" : undefined,
          global: input.global,
        },
      });

      // Lifecycle floor for an entity BORN in a closing / person-only status
      // (tighten-only — `services/lifecycle/initial-status-floor.ts`). The
      // value it is born with is the caller's, else the kind's default.
      const initialLifecycleMove =
        input.agentUserId || (input.source && input.source !== "user")
          ? await initialCreateStatusFloor({
              profile: earlyResolvedProfile,
              workspaceId: permWorkspaceId,
              properties: input.properties,
            })
          : undefined;

      // The RECORD this create proposes, named once: the gate stores it (as the
      // proposal's `data.data`) and, once it lands, the pending agent copies of
      // the same record are expired against it (below).
      const gateRecord = {
        id: entityId,
        profileSlug,
        title: input.title,
        description: input.description,
        properties: input.properties,
        documentId: input.documentId,
        content: input.content,
        global: input.global,
        // I3 (resolve-early-and-persist): the RESOLVED placement (may be an
        // explicit null for pod-scope kinds). The materializer reads this back
        // verbatim; a present key — including null — beats its legacy
        // `data.global ? null : workspaceId` derivation.
        resolvedWorkspaceId: resolvedEntityWorkspaceId,
        // …and the space a pod-wide row was filed for (0355), read back by
        // `resolveMaterializedEntityHomeWorkspaceId`.
        resolvedHomeWorkspaceId: resolvedEntityHomeWorkspaceId,
        // R2: carry facets on the proposal so approve attaches them (same
        // shape as create input / composite op.facets). No longer dropped.
        ...(input.facets?.length
          ? {
              facets: input.facets.map((f) => ({
                profileSlug: f.profileSlug,
                ...(f.status ? { status: f.status } : {}),
                ...(f.properties ? { properties: f.properties } : {}),
                ...(f.contextEntityId
                  ? { contextEntityId: f.contextEntityId }
                  : {}),
              })),
            }
          : {}),
        // A held file's asked links, made on approval (see the input).
        ...(input.heldMediaLinks
          ? { heldMediaLinks: input.heldMediaLinks }
          : {}),
      };

      // The links this kind's template marks REQUIRED (D3.2: warn, never
      // refuse). This door writes two kinds of edge itself, so they count as
      // present: the project filing (`linkEntityToProject`, below and in the
      // materializer) and each entity_id property synced to a relation
      // (`syncPropertyToRelations`, below, against the same profile). The
      // answer rides the reply and, on a proposal, the card.
      const requiredLinks = await checkRequiredLinksForCreate({
        kind: profileSlug,
        present: resolvedProjectId ? [{ type: BELONGS_TO_PROJECT }] : [],
        ...(earlyResolvedProfile
          ? {
              properties: {
                profileId: earlyResolvedProfile.id,
                values: effectiveProperties,
              },
            }
          : {}),
      });
      const requiredLinksToReport =
        requiredLinks.status !== "clear" ? { requiredLinks } : {};

      // A possible twin turns an agent's filing into a proposal (B2c). The
      // RETRY class is not a duplicate question and never reaches here: the
      // retry-safe dedup above answered an exact retry with the original write
      // (write-door idempotency stays the retry layer; a proposal would only
      // add a card). A near retry is floored like any twin.
      const proposeAsDuplicate =
        isAgentFiling && duplicateCheck?.status === "possible";

      // WRITE-TIME property validation for an AI's filing: the checks the
      // repository runs at materialization (`validateEntityCreateProperties`,
      // the one copy), run BEFORE the gate, where the row lands. Without it an
      // agent's write with a bad enum value was filed as a proposal that could
      // only fail at approval (e368ca9e). Throws the same
      // PropertyValidationError (mapped to BAD_REQUEST); nothing is filed. A
      // person's own create is validated by the repository moments later.
      if (isAgentFiling) {
        const validationDb = await getDb();
        const profileResolution = new ProfileResolutionService(validationDb);
        const validated = await validateEntityCreateProperties(
          {
            profileResolution,
            propertyValidation: new PropertyValidationService(
              profileResolution
            ),
          },
          earlyResolvedProfile,
          {
            title: input.title || undefined,
            properties: effectiveProperties,
            workspaceId: resolvedEntityWorkspaceId ?? null,
          },
          ctx.userId
        );
        // The kind's status under another key would be stored where nothing
        // reads it: the agent is told the field's name instead.
        const misnamed = misnamedLifecycleKeys(
          validated.unmodeled,
          validated.modeled
        );
        if (misnamed.length > 0) {
          throw new PropertyValidationError(
            misnamed.map((m) => ({
              field: m.key,
              message: `not a field of this kind: its status field is '${m.field}'. Send the value as '${m.field}'.`,
            })),
            validated.profile.id
          );
        }
      }

      // 2. Permission check (may create proposal with correlationId)
      const perm = await checkPermissionOrPropose({
        userId: ctx.userId,
        agentUserId: input.agentUserId,
        workspaceId: permWorkspaceId,
        // The key's grant is checked where the row LANDS — null for a
        // pod-scope kind — never the ambient lens it fell back to (S7).
        grantWorkspaceId: resolvedEntityWorkspaceId ?? null,
        subjectType: "entity",
        action: "create",
        source: input.source,
        forcePropose: input.forcePropose === true,
        lifecycleMove: initialLifecycleMove,
        issuer,
        reasoning: input.reasoning,
        correlationId,
        requestedEventId: requestedEvent?.id,
        sourceMessageId: ctx.sourceMessageId ?? undefined,
        sessionId: ctx.sessionId ?? undefined,
        projectId: resolvedProjectId ?? undefined,
        // The declared slot this entity fulfils — the claim the approval
        // stamps by, the same label the session artifact records.
        expectedLabel: input.expectedLabel,
        // The duplicate door's answer (B2): a possible twin turns an agent's
        // auto-approved filing into a proposal; the card shows the candidates.
        possibleDuplicate: proposeAsDuplicate,
        ...(duplicateCheck ? { duplicateCheck } : {}),
        ...requiredLinksToReport,
        data: gateRecord,
      });

      if ("denied" in perm && perm.denied) {
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      }
      // PHANTOM ENVELOPE ID FIX: a "proposed" response must NOT carry a
      // top-level `id` that looks like a materialized entity id — nothing was
      // created yet, and downstream callers were treating that phantom id as a
      // real entity. Carry only `proposalId` (the reviewable handle). `entity`
      // stays null to signal "no materialized row". However, we DO expose the
      // stable `proposedEntityId` (pre-generated at the top of this handler) so
      // AI agents can reference this entity in cross-write proposal graphs.
      if ("proposalId" in perm) {
        return {
          status: "proposed",
          message: proposedMessageFor(
            perm.proposalType,
            "Entity creation proposed for review"
          ),
          entity: null as Record<string, unknown> | null,
          proposalId: perm.proposalId,
          proposalType: perm.proposalType,
          reviewUrl: perm.reviewUrl,
          // KEPT on today's held-writes pack: replayed once it is approved —
          // the caller must not resend it.
          ...(perm.deferred
            ? { deferred: true as const, ref: perm.deferredRef }
            : {}),
          proposedEntityId: entityId,
          // Homed proposal: same as materialize target (may be null = pod-wide).
          workspaceId: resolvedEntityWorkspaceId,
          effectiveWorkspaceId: resolvedEntityWorkspaceId,
          // …and the space a pod-wide row will be filed FOR (0355), the
          // `resolvedHomeWorkspaceId` the gate stored above.
          effectiveHomeWorkspaceId: resolvedEntityHomeWorkspaceId,
          // Why it waits, when the duplicate door is why (B2): the reviewer
          // sees the same candidates on the card.
          ...(duplicateCheck && duplicateCheck.status !== "clear"
            ? { duplicateCheck }
            : {}),
          ...requiredLinksToReport,
          // Facets ride the proposal payload and attach on approve (R2).
          // outcome "pending" = will attach after approval (not dropped).
          facets: (input.facets ?? []).map((f) => ({
            slug: f.profileSlug,
            // `status` deprecated (operation-outcome overload) — read `outcome`.
            status: "pending",
            outcome: "pending",
            message: "Role will attach when this create proposal is approved",
          })),
        };
      }

      // 3. Materialize — inline DB write (auto-approved)
      const database = await getDb();
      // Must be the shared singleton, not `new EventRepository(sql)` — a fresh
      // instance has no registered hooks, so emitCompleted()'s append silently
      // never reaches the realtime/materialization/sync hooks.
      const eventRepo = eventRepository;

      // Profile + placement were already resolved up-front (before the perm
      // check) so the proposal-gated and auto-approved paths land identically
      // (I3). Reuse both here — `resolvedEntityWorkspaceId` is the value the
      // proposal persisted as `data.resolvedWorkspaceId`.
      const entityWorkspaceId = resolvedEntityWorkspaceId;

      let createdEntity: any;

      // Resolve where content lives ONCE (heuristic-gated, shared with the
      // capture paths) via the canonical body door (EntityBodyService): long-form
      // → a versioned document linked via documentId, short → inline
      // properties.content. The document is scoped to the SAME workspace as the
      // entity so a workspace purge reclaims both. The service owns Document +
      // Storage ONLY — documentId linking, properties.content, and the Typesense
      // side-effect stay caller concerns here.
      const entityBodyService = new EntityBodyService(database, eventRepo);
      let contentDocumentId: string | undefined;
      let inlineContent: string | undefined;
      if (input.content) {
        const body = await entityBodyService.setBody({
          entityId,
          userId: ctx.userId,
          workspaceId: entityWorkspaceId ?? null,
          title: input.title || undefined,
          // The entity's own stamp: a body is authored by whoever authored
          // the entity (an agent's body read as `human` before).
          provenance: writeProvenance,
          text: input.content,
        });
        contentDocumentId = body.documentId;
        inlineContent = body.inlineContent;
        // Typesense index the new document (caller concern — the service is
        // side-effect-free). Fire-and-forget; indexing failure never blocks.
        if (contentDocumentId) {
          const indexedDocumentId = contentDocumentId;
          emitSideEffects({
            subjectType: "document",
            action: "create",
            subjectId: indexedDocumentId,
            userId: ctx.userId,
            workspaceId: entityWorkspaceId ?? undefined,
          }).catch((err) =>
            logger.warn(
              { err, documentId: indexedDocumentId },
              "Document Typesense indexing failed (document still persisted)"
            )
          );
        }
      }
      const documentId = contentDocumentId ?? input.documentId ?? undefined;
      const propertiesWithContent: Record<string, unknown> =
        inlineContent !== undefined
          ? { ...effectiveProperties, content: inlineContent }
          : effectiveProperties;

      // THE FACT (durable events E-gamma): owed in the create's own
      // transaction, its echo the one `events` row (`entityFactReceipt`).
      // The proposal names the write as GOVERNED (0231): the auto-approve
      // receipt, or the composite caller's already-decided proposal
      // (capture auto-apply, proposal approval run this door through
      // `createCaller`; `governanceProposalId` is an INTERNAL channel, never
      // set from HTTP). Without it every entity a capture graph created
      // landed with `events.proposal_id = NULL`.
      const factProposalId =
        ("granted" in perm ? perm.autoApprovedProposalId : undefined) ??
        ctx.governanceProposalId;
      // A caller materializing a connection sync sets the origin; a write
      // that names a sync proposal takes it from there.
      const factOrigin = await resolveFanOutOrigin({
        origin: ctx.origin,
        proposalId: factProposalId,
        subjectType: "entity",
      });
      // The space the fact names: the row's, else its home, else none (THE
      // rule, `entityFactWorkspaceId`): its update, delete, restore and moves
      // name the same one. An owner-only record's trigger hop still routes
      // on the lens (`routeWorkspaceId`), never shown to that space.
      const factWorkspaceId = entityFactWorkspaceId({
        workspaceId: entityWorkspaceId,
        homeWorkspaceId: resolvedEntityHomeWorkspaceId,
      });
      const fact = entityFactReceipt({
        workspaceId: factWorkspaceId,
        sessionId: ctx.sessionId ?? null,
        agentUserId: actingAgentUserId,
        proposalId: factProposalId,
        correlationId,
        // What the audit row carried beside the record (`global` included).
        data: { profileSlug, title: input.title, global: input.global },
      });
      let owedCreate: OwedEvent | undefined;
      let createdEcho: (() => Promise<void>) | undefined;

      try {
        const committed = await commitEntityWrite(
          database,
          async (tx, events) => {
            const row = await new EntityRepository(
              tx as unknown as typeof database,
              events
            ).create(
              {
                // The minted id (above): what the proposal stored, what the body,
                // the events and the receipt already name.
                id: entityId,
                workspaceId: entityWorkspaceId ?? undefined,
                homeWorkspaceId: resolvedEntityHomeWorkspaceId,
                userId: ctx.userId,
                title: input.title || undefined,
                preview: input.description || undefined,
                documentId,
                properties: propertiesWithContent,
                profileSlug,
                // Provenance (Wave B3). `createdByUserId` = ctx.userId is the human
                // who authorized this write (the caller inline; the APPROVER on the
                // proposal-approve path); `agentUserId` is the actor.
                //
                // source_proposal_id stays null on the genuinely INLINE path per the
                // original decision, but is stamped when the write is materializing
                // an approved proposal (`ctx.governanceProposalId`) — that is the
                // same "materialized-from-proposal" case the async materializer
                // stamps (jobs/workers/materializer.ts:435, the C2 decision), and it
                // is the JOIN that recovers the APPROVER (`proposals.reviewedBy`)
                // from the applied row. Before this, an entity created by approving
                // an agent's proposal was stamped `createdByKind: 'human'` with a
                // NULL agent and a NULL proposal — the agent's work recorded under
                // the human's name.
                ...writeProvenance,
                // A ROLE profile is attached as a facet by the repository's role
                // adapter, which announces the attach (`notifyFacetAttached`) —
                // this is what that announcement cannot know on its own.
                facetEmitContext: {
                  sessionId: ctx.sessionId ?? null,
                  origin: ctx.origin,
                  proposalId:
                    ("granted" in perm
                      ? perm.autoApprovedProposalId
                      : undefined) ?? ctx.governanceProposalId,
                  entityTitle: input.title ?? null,
                  fallbackWorkspaceId: governanceWorkspaceId,
                },
              },
              ctx.userId,
              fact
            );
            const owed = await oweEvent(tx, {
              ...owedOfReceipt(fact),
              subjectType: "entity",
              action: "create",
              subjectId: row.id,
              userId: ctx.userId,
              workspaceId: factWorkspaceId,
              routeWorkspaceId: factWorkspaceId ?? governanceWorkspaceId,
              ...(factOrigin ? { origin: factOrigin } : {}),
              data: { profileSlug, title: input.title },
              delivery: "full",
            });
            return { row, owed };
          }
        );
        createdEntity = committed.result.row;
        owedCreate = committed.result.owed;
        createdEcho = committed.afterCommit;
      } catch (createErr) {
        // Compensate: if we materialized a document for this entity but the
        // entity create then failed, delete the now-orphaned document (nothing
        // points to it) so we don't leak storage + a stranded row. deleteBody is
        // the service's reverse-cascade — it also cleans the storage objects the
        // bare DocumentRepository.delete used to leave behind.
        if (contentDocumentId) {
          try {
            await entityBodyService.deleteBody({
              documentId: contentDocumentId,
            });
          } catch (cleanupErr) {
            logger.warn(
              { cleanupErr, documentId: contentDocumentId },
              "Failed to clean up orphaned document after entity create failure"
            );
          }
        }
        const msg =
          createErr instanceof Error ? createErr.message : String(createErr);
        logger.error(
          {
            err: createErr,
            profileSlug,
            title: input.title,
            workspaceId: entityWorkspaceId,
          },
          "Entity creation failed"
        );
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: `Entity creation failed: ${msg}`,
          // Preserve the original error (e.g. PropertyValidationError) so
          // callers that reuse this door (capture's retry-as-note ladder)
          // can branch on the real failure type instead of the wrapped message.
          cause: createErr,
        });
      }

      // Committed: the held echo (the fact's one `events` row, and the
      // Socket.IO / SSE / peer-sync push the open pages live on) goes out now.
      await createdEcho?.();

      // A short body inlined as `properties.content` is the entity's BODY, not
      // a key the caller invented — so on a profile that does not model
      // `content` it must not come back as `unmodeled` (here and on the
      // approve-time replay, which runs this same door). Same rule as the
      // capture preflight (`submit-capture-graph.ts`): only a body that came
      // from `input.content` is dropped; a `content` the caller put in
      // `properties` still reports. Done here, not in the repository: only
      // this door knows where the key came from.
      if (
        inlineContent !== undefined &&
        !("content" in effectiveProperties) &&
        Array.isArray(createdEntity?.unmodeled)
      ) {
        const { unmodeled: reported, ...row } = createdEntity;
        const unmodeled = (reported as Array<{ key: string }>).filter(
          (u) => u.key !== "content"
        );
        createdEntity = unmodeled.length ? { ...row, unmodeled } : row;
      }

      // Register the external_id identity anchor on the freshly created row.
      // Unlike email/phone/url (auto-extracted inside EntityRepository.create),
      // external_id is not derived from any property, so it must be registered
      // explicitly — via the SAME signal door — so a repeat create with this
      // provider id dedups onto this entity. Advisory: never fails the create.
      if (externalIdSignal.length > 0 && createdEntity?.id) {
        try {
          await registerIdentitySignals(
            database,
            createdEntity.id,
            externalIdSignal,
            input.source ?? "entities.create"
          );
        } catch (sigErr) {
          logger.warn(
            { sigErr, entityId: createdEntity.id },
            "[entities.create] external_id signal registration failed (entity created)"
          );
        }
      }

      // Provenance: when this entity is created inside a focus session, record
      // `session --produced--> entity`. This is the AUTO-APPROVED (granted) inline
      // path — the default live BYOA case (`entity.create` ∈ DEFAULT_AUTO_APPROVE),
      // which never enqueues the materializer worker nor a proposal. Without this
      // emit the session room's Deliverable surface stays empty even on success.
      // The proposal-gated paths (worker + composite + single-entity approve) emit
      // the same link; together all four paths populate by construction.
      // Idempotent via the links unique-edge index.
      if (ctx.sessionId && createdEntity?.id) {
        await database
          .insert(links)
          .values({
            workspaceId: entityWorkspaceId ?? null,
            fromType: "session" as LinkEndpointType,
            fromId: ctx.sessionId,
            toType: "entity" as LinkEndpointType,
            toId: createdEntity.id,
            linkType: "produced" as LinkType,
            metadata: {},
          })
          .onConflictDoNothing();

        // ALSO record an artifact — the produced edge alone carries no
        // `expectedLabel`, so a human-declared output slot (e.g. "the lead
        // list") could never be claimed by an entity create. `session-outputs.ts`
        // joins by `coordinate(kind, refId)` — an artifact `kind: "entity"` +
        // `refId: createdEntity.id` lands on the SAME coordinate the produced
        // edge above resolves to (`entity:<id>`), so the two ledgers merge into
        // ONE output entry (the edge only adds "produced_edge" to `source`),
        // never a duplicate row.
        await recordSessionArtifact({
          sessionId: ctx.sessionId,
          workspaceId: entityWorkspaceId ?? null,
          userId: ctx.userId,
          kind: "entity",
          refId: createdEntity.id,
          title: createdEntity.title || input.title || "",
          agentUserId: actingAgentUserId,
          expectedLabel: input.expectedLabel,
        });
      }

      // Membership: file the entity into the DETERMINISTICALLY resolved project
      // lens (the project mirror of workspaceId) on the granted inline path. The
      // proposal path is covered by checkPermissionOrPropose threading the same
      // resolvedProjectId → the materializer. Idempotent via
      // relations_belongs_to_project_unique.
      if (resolvedProjectId && createdEntity?.id) {
        await linkEntityToProject(database, {
          entityId: createdEntity.id,
          projectId: resolvedProjectId,
          userId: ctx.userId,
          workspaceId: entityWorkspaceId ?? null,
        });
      }

      // 3b. Auto-sync entity_id properties → relations (non-blocking)
      //
      // Use earlyResolvedProfile.id (the profile `effectiveProperties` were
      // actually validated/submitted against), NOT createdEntity.profileId —
      // when profileSlug resolved to a ROLE, EntityRepository.create's
      // adapter repoints the row onto the role's applicable KIND, so
      // createdEntity.profileId is the kind's id. Relation-typed property
      // defs (valueType=ENTITY_ID) that live on the ROLE profile would then
      // never be found by profileId lookup and silently stop syncing.
      // earlyResolvedProfile is identical to createdEntity.profileId in the
      // non-role case, so this is a no-op behavior change there.
      if (
        earlyResolvedProfile &&
        effectiveProperties &&
        Object.keys(effectiveProperties).length > 0
      ) {
        syncPropertyToRelations(
          createdEntity.id,
          earlyResolvedProfile.id,
          governanceWorkspaceId,
          ctx.userId,
          {}, // old properties = empty (new entity)
          effectiveProperties as Record<string, unknown>
        ).catch((err) => {
          logger.warn(
            { err },
            "[entities.create] Property→relation sync failed"
          );
        });
      }

      // 3c. Identity signals (email/phone/url/handle) are now registered inside
      // EntityRepository.create — the ONE create door — so every producer that
      // reaches it (imports, provisioning, automation/feed workers) feeds
      // resolveIdentity's strong path, not just this router. See
      // entity-repository.ts create() step 6.

      // 4. Deliver the fact owed with the create (its one `events` row is the
      // echo flushed above). Delivered HERE, after the session's `produced`
      // edge and the project filing, as the older emit was: the matcher
      // resolves the session's playbook `member_of` automations and the
      // project lens from them. A throw before this line leaves the fact
      // owed: the outbox sweeper delivers it.
      if (owedCreate) await dispatchOwed(owedCreate);

      // Dispatch entity embedding job (non-blocking — failure never blocks creation)
      try {
        await getBoss().send("entity-embedding", {
          entityId: createdEntity.id,
          title: createdEntity.title || input.title,
          preview: createdEntity.preview || input.description,
          userId: ctx.userId,
          action: "create",
        });
      } catch (err) {
        logger.warn({ err }, "[entities.create] Failed to queue embedding job");
      }

      // Dispatch AI classification for raw captures (non-blocking)
      // Upgrades profileSlug from "capture" → typed profile (note, bookmark, task…)
      if (profileSlug === "capture") {
        try {
          await getBoss().send("ai-analysis", {
            entityId: createdEntity.id,
            workspaceId: ctx.workspaceId,
            userId: ctx.userId,
          });
        } catch (err) {
          logger.warn(
            { err },
            "[entities.create] Failed to queue AI analysis job"
          );
        }
      }

      // Kind + Facets: attach any requested roles now that the entity exists,
      // through the governed door. Additive `facets` summary — always an array
      // (empty when none requested); a direct field, not a conditional spread,
      // so the union stays `.id`-narrowable for the door's many callers.
      const createdFacets = await attachRequestedFacets(createdEntity.id);

      // If profileSlug itself resolved to a ROLE, EntityRepository.create's
      // adapter silently attached it as a facet (never a second entity) — that
      // facet is invisible above (attachRequestedFacets only sees input.facets)
      // so a caller creating profileSlug:"client" would otherwise get back
      // `entity.type:"person"` + `facets:[]`, with the submitted role nowhere
      // in the response. Surface it explicitly.
      if (earlyResolvedProfile?.profileKind === "role") {
        const facetRepo = new FacetRepository(database, eventRepo);
        const liveFacets = await facetRepo.getByEntity(createdEntity.id, {
          userId: ctx.userId,
          workspaceId: governanceWorkspaceId,
        });
        const adapterFacet = liveFacets.find(
          (f) => f.profileId === earlyResolvedProfile.id
        );
        if (
          adapterFacet &&
          !createdFacets.some((f) => f.facetId === adapterFacet.id)
        ) {
          createdFacets.push({
            slug: earlyResolvedProfile.slug,
            status: "attached",
            outcome: "attached",
            facetId: adapterFacet.id,
          });
        }
      }

      // Undo record for an AUTO-APPROVED create: the receipt was minted by the
      // gate BEFORE this write (its `targetId` is the pre-minted `entityId`,
      // which the row now carries too). Stamped LAST, after every write this handler makes
      // to the new entity (facets, project filing), so none of them reads as an
      // edit made after the create. Only `entityIds`, mirroring the approval
      // executor (`executors/entity.ts`): the entity is what undo retires.
      await stampAutoApprovedCreate({
        receiptId: "granted" in perm ? perm.autoApprovedProposalId : undefined,
        record: { entityIds: [createdEntity.id] },
        door: "entities.create",
        database,
      });

      // The record LANDED, by whichever door reached here (a direct write, a
      // capture graph, an approval replay): the agent's pending copies of the
      // SAME record can only fail the same-name gate now, and each still counts
      // toward its pending cap. Expire them (never scored). The copy carrying
      // this record's minted id (the proposal being approved right now) is never
      // matched. Best-effort: the entity already landed.
      try {
        const expired = await retireProposalsSatisfiedBy(
          {
            kind: "record_landed",
            record: gateRecord,
            entityId: createdEntity.id,
            ownerUserId: ctx.userId,
            landedByProposalId:
              ("granted" in perm ? perm.autoApprovedProposalId : undefined) ??
              ctx.governanceProposalId ??
              null,
          },
          database
        );
        if (expired.length) markProposalNotificationsActioned(expired);
      } catch (err) {
        logger.warn(
          { err, entityId: createdEntity.id },
          "[entities.create] pending copies of the landed record were not expired"
        );
      }

      return {
        status: "created",
        message: "Entity created",
        id: createdEntity.id,
        entity: toApiEntity(createdEntity),
        facets: createdFacets,
        // Advisory: property keys the caller sent that no property_def models.
        // Stored verbatim (never a failure) but surfaced on the write receipt
        // with a did-you-mean, so an agent that invents a key is TOLD instead
        // of getting a silent 200. Forwarded EXPLICITLY — it also rides along
        // inside `entity` via toApiEntity's spread, but relying on that is
        // incidental and would break silently if the spread ever changed.
        ...(createdEntity.unmodeled?.length
          ? { unmodeled: createdEntity.unmodeled }
          : {}),
        // A person's create is never blocked by a possible twin (B2e): it is
        // WARNED here, with the candidates. `unchecked` says the lookup failed.
        ...(duplicateCheck && duplicateCheck.status !== "clear"
          ? { duplicateCheck }
          : {}),
        // The links this kind requires and the create left out (warned, D3.2).
        ...requiredLinksToReport,
      };
    }),
  batchCreate: podProcedure
    .input(
      z.object({
        entities: z.array(
          z.object({
            /** Stable caller-supplied reference key (e.g. "app:web", "pkg:@synap-core/client") */
            refKey: z.string().min(1),
            profileSlug: z.string().min(1),
            title: z.string().min(1).max(TITLE_HARD_MAX, titleTooLongReason()),
            description: z.string().optional(),
            properties: z.record(z.string(), z.unknown()).optional(),
            content: z.string().optional(),
            source: z
              .enum(["user", "ai", "intelligence", "system", "agent", "cli"])
              .optional(),
            /** If the profile doesn't exist, create it with these hints */
            profileHints: z
              .object({
                displayName: z.string().optional(),
                icon: z.string().optional(),
                color: z.string().optional(),
                description: z.string().optional(),
              })
              .optional(),
          })
        ),
      })
    )
    .output(
      z.object({
        created: z.number(),
        skipped: z.number(),
        profilesCreated: z.number(),
        entityIds: z.record(z.string(), z.string()), // refKey → entityId
        errors: z.array(
          z.object({
            refKey: z.string(),
            error: z.string(),
          })
        ),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const database = await getDb();
      // Must be the shared singleton, not `new EventRepository(sql)` — a fresh
      // instance has no registered hooks, so emitCompleted()'s append silently
      // never reaches the realtime/materialization/sync hooks.
      const eventRepo = eventRepository;
      const entityRepo = new EntityRepository(database, eventRepo);
      const profileRepo = new (
        await import("@synap/database")
      ).ProfileRepository(database);

      // 1. Ensure all profiles exist (auto-create missing ones)
      const profileCache = new Map<string, string>(); // slug → id
      // slug → the profile's entity-scope ("pod" | "workspace"), for placement.
      const entityScopeCache = new Map<string, string | null>();
      // slug → resolved placement (computed once per slug via the door): the
      // row's lens + the space a pod-wide row was filed for (0355).
      const placementCache = new Map<string, EntityCreatePlacement>();
      let profilesCreated = 0;

      // Gather unique profile slugs that need hints
      const profileHintsMap = new Map<
        string,
        {
          displayName?: string;
          icon?: string;
          color?: string;
          description?: string;
        }
      >();
      for (const e of input.entities) {
        if (e.profileHints && !profileHintsMap.has(e.profileSlug)) {
          profileHintsMap.set(e.profileSlug, e.profileHints);
        }
      }

      for (const entity of input.entities) {
        if (profileCache.has(entity.profileSlug)) continue;

        // Resolve the existing profile. `getBySlug` tolerates a null workspace
        // (pod-wide floor: SYSTEM/SHARED + the caller's member profiles) —
        // `getBySlugForWorkspace` demands a string, so it can't serve the relaxed
        // pod-wide path. With a workspace it delegates to the same lookup, so
        // behavior is identical when one is present.
        const existing = await profileRepo.getBySlug(
          entity.profileSlug,
          ctx.workspaceId ?? undefined,
          ctx.userId
        );
        if (existing) {
          profileCache.set(entity.profileSlug, existing.id);
          entityScopeCache.set(
            entity.profileSlug,
            existing.entityScope ?? null
          );
          continue;
        }

        // Profile doesn't exist. Auto-creating it needs a concrete workspace to
        // scope the new (workspace-scoped) profile to — the pod-wide path can't
        // invent one, so leave the slug uncached; each such row is reported as an
        // error in step 3 rather than forcing a bogus scope.
        if (!ctx.workspaceId) continue;
        const hints = profileHintsMap.get(entity.profileSlug) ?? {};
        let newProfile;
        try {
          newProfile = await profileRepo.create({
            slug: entity.profileSlug,
            displayName: hints.displayName ?? entity.profileSlug,
            // An agent is refused at the ProfileRepository floor (D6).
            origin: "authored",
            uiHints: {
              icon: hints.icon,
              color: hints.color,
              description: hints.description,
            },
            scope: "workspace" as any,
            workspaceId: ctx.workspaceId,
            userId: ctx.userId,
          });
          profilesCreated++;
        } catch (err) {
          // The kind already lives pod-wide — a SHARED row this lens was never
          // granted (a system row would have resolved above). Reuse it, exactly
          // as the template door does (`resolveProfileForApply`), never a twin.
          if (!isProfileKindTwinError(err)) throw err;
          await profileRepo.grantAccess(
            err.holder.id,
            ctx.workspaceId,
            ctx.userId
          );
          newProfile = await profileRepo.getById(err.holder.id);
          if (!newProfile) throw err;
        }
        profileCache.set(entity.profileSlug, newProfile.id);
        entityScopeCache.set(
          entity.profileSlug,
          newProfile.entityScope ?? null
        );
      }

      // 2. Resolve per-slug placement via the ONE door, UP FRONT (cached per
      // slug). An explicit ambient workspace PINS every row to it (rung 1 —
      // identical to the pre-relax behavior, no extra DB query); with no
      // ambient, a pod kind lands pod-wide and a workspace-scoped kind follows
      // its ontology (rung 2) — which can resolve to a concrete workspace even
      // on the headerless path. Resolving this BEFORE the idempotency check
      // below (rather than lazily per-row during creation) lets that check key
      // on where each slug will actually land.
      //
      // FX-B1: the header pins a WORKSPACE-scope kind (its process home, the
      // shared resolveKindWritePin rule), never a pod-scope kind — which lands
      // pod-wide exactly as single create / capture file it
      // (acceptEntityCreatePlacement).
      for (const entity of input.entities) {
        if (placementCache.has(entity.profileSlug)) continue;
        const entityScope =
          (entityScopeCache.get(entity.profileSlug) as
            "pod" | "workspace" | null) ?? null;
        const pin = resolveKindWritePin({
          entityScope,
          routedWorkspaceId: ctx.workspaceId,
        });
        const placement = await resolveWorkspacePlacement(database, {
          userId: ctx.userId,
          kindSlug: entity.profileSlug,
          entityScope,
          explicitWorkspaceId: pin.targetWorkspaceId,
          ambientWorkspaceId: ctx.workspaceId,
        });
        placementCache.set(
          entity.profileSlug,
          acceptEntityCreatePlacement({
            entityScope,
            explicitPin: Boolean(pin.targetWorkspaceId),
            placement,
            ambientWorkspaceId: ctx.workspaceId,
          })
        );
      }

      // 3. Check for existing entities (idempotency by profileSlug + title),
      // scoped to the RESOLVED placement workspace per slug — not
      // unconditionally `isNull(workspaceId)`. On the headerless path a
      // workspace-scoped kind can resolve (rung 2 ontology) into a concrete
      // workspace; keying the dedup check on `isNull` alone missed those rows
      // entirely, so a re-run created a duplicate instead of matching the one
      // already placed there. Callers that pass an explicit ctx.workspaceId are
      // unaffected — every slug still resolves to that same pinned workspace.
      const placedWorkspaceIds = new Set(
        Array.from(placementCache.values(), (p) => p.workspaceId)
      );
      const existingEntities = await database.query.entities.findMany({
        where: and(
          eq(entities.userId, ctx.userId),
          or(
            ...Array.from(placedWorkspaceIds).map((wsId) =>
              wsId
                ? eq(entities.workspaceId, wsId)
                : isNull(entities.workspaceId)
            )
          ),
          inArray(
            entities.type,
            input.entities.map((e) => e.profileSlug)
          )
        ),
      });

      const existingByKey = new Map<string, string>(); // "slug:title:workspaceId" → entityId
      for (const e of existingEntities) {
        existingByKey.set(
          `${e.type}:${e.title}:${e.workspaceId ?? "null"}`,
          e.id
        );
      }

      // 4. Create missing entities
      const entityIds: Record<string, string> = {};
      const errors: Array<{ refKey: string; error: string }> = [];
      let created = 0;
      let skipped = 0;

      for (const entity of input.entities) {
        const placed = placementCache.get(entity.profileSlug);
        const placedWorkspaceId = placed?.workspaceId ?? null;
        const cacheKey = `${entity.profileSlug}:${entity.title}:${placedWorkspaceId ?? "null"}`;

        // Already exists → skip
        if (existingByKey.has(cacheKey)) {
          entityIds[entity.refKey] = existingByKey.get(cacheKey)!;
          skipped++;
          continue;
        }

        try {
          const profileId = profileCache.get(entity.profileSlug);
          if (!profileId) {
            throw new Error(`Profile ${entity.profileSlug} not in cache`);
          }

          const result = await entityRepo.create(
            {
              profileId,
              title: entity.title,
              properties: entity.properties,
              workspaceId: placedWorkspaceId,
              homeWorkspaceId: placed?.homeWorkspaceId ?? null,
              userId: ctx.userId,
              // Batch provisioning remains permissive for legacy templates,
              // except Knowledge: its canonical one-form contract must hold
              // at every entity creation door.
              skipValidation: entity.profileSlug !== "knowledge",
            },
            ctx.userId
          );
          entityIds[entity.refKey] = result.id;
          created++;
        } catch (err) {
          errors.push({
            refKey: entity.refKey,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }

      return { created, skipped, profilesCreated, entityIds, errors };
    }),
};
