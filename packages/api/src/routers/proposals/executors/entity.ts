import { TRPCError } from "@trpc/server";
import { assertEntityTargetLive } from "../../../services/proposals/entity-target.js";
import { twinsShownOnCard } from "../../../services/duplicates/find-duplicate-candidates.js";
import {
  db,
  proposals,
  eq,
  and,
  isNull,
  entities,
  entityFacets,
  links,
  workspaces,
  getWorkspaceMembership,
  liveRelationWhere,
  relations,
  ProfileResolutionService,
  type PropertyDecisionMap,
  type LinkEndpointType,
  type LinkType,
  resolveMaterializedEntityWorkspaceId,
  resolveMaterializedEntityHomeWorkspaceId,
  isDomainHomeWorkspace,
  DOMAIN_INTO_NON_DOMAIN_HOME_MESSAGE,
  retireProposalsSatisfiedBy,
  transitionProposal,
} from "@synap/database";
import { isSpaceWriteRole } from "@synap-core/types/workspaces";
import { ProposalStatus } from "@synap/database/schema";
import {
  isEntityMergeProposalData,
  type ProposalMaterializedRecord,
} from "@synap-core/types";
import { readUpdatePackItems } from "@synap-core/types/proposals/item-pack";
import { createLogger } from "@synap-core/core";
import {
  entitiesRouter as regularEntitiesRouter,
  mergeSystemData,
} from "../../entities.js";
import { approverSeat } from "../../../services/proposals/record-gate.js";
import { reconcileApprovedProperties } from "../../../services/proposals/reconcile-proposal-properties.js";
import { completeKnowledgeProposalProperties } from "../../../services/proposals/complete-knowledge-proposal.js";
import {
  readEntityUndoSnapshot,
  stampEntityUpdate,
  stampFacetUpdate,
} from "../../../services/proposals/stamp-materialized.js";
import {
  applyEntityMerge,
  type AppliedEntityMerge,
  type EntityMergeStamp,
} from "../../../services/entities/entity-merge.js";
import type { Context } from "../../../context.js";
import {
  registerProposalExecutor,
  type StoredProposalData,
} from "../execution-registry.js";
import { assertApplied, reportApproved } from "./shared.js";
import { assertMayWriteInSpace } from "../written-space.js";
import { runDeletionOf } from "../../../services/proposals/approved-act.js";
import {
  applyItemPack,
  itemPackAlreadyApproved,
  markItemPackApproved,
} from "../../../services/proposals/item-pack.js";
import {
  assertUpdatePackItemCurrent,
  entityFieldsChangedSinceFiled,
} from "../../../services/entities/update-entities.js";
import {
  applyIdentityResolution,
  entityIdentityPorts,
  type IdentityReceipt,
} from "./identity-resolution.js";
import { assertWorkspaceWrite } from "../../../utils/workspace-write-access.js";
import { isPodAdmin } from "../../../utils/workspace-role.js";
import { mayDecideOnRecord } from "../../../utils/record-write-rule.js";
import { applyDeletePack } from "../../../services/entities/delete-pack.js";
import { purgeEntityForGood } from "../../../services/entities/purge-entity.js";
import { markProposalNotificationsActioned } from "../../../notifications/mark-proposal-notifications-actioned.js";
import {
  attachSourceBlob,
  mayAttachSourceBlob,
  stagedSourceBlobFrom,
} from "../../../utils/store-entity-source-blob.js";
import {
  applyHeldMediaLinksOnApproval,
  readHeldMediaLinks,
} from "../../../services/media-copy/held-media-links.js";

const logger = createLogger({ module: "proposal-approve-executors-entity" });

type EntityApproverCaller = ReturnType<
  typeof regularEntitiesRouter.createCaller
>;

/**
 * The APPROVER's `entities` caller for an entity write approval
 * (`entity/update`, `entity/update_pack`).
 *
 * Workspace-scoped: verify the approver's membership + role. Pod-wide
 * (`workspaceId === null`) runs at pod scope — the SAME branch `entity/create`'s
 * pod-wide home and `entity/delete` already take.
 *
 * The `proposal.workspaceId!` this replaced was not a type nicety: for a
 * pod-wide entity (`entities.workspaceId` NULL = global, the documented
 * doctrine) it made `eq(workspace_members.workspace_id, NULL)` — a predicate
 * that can never match — so EVERY pod-wide entity/update approval threw
 * FORBIDDEN "No workspace access" and the proposal was stuck pending forever.
 * Approve-authority is NOT weakened by dropping it: `computeCanReviewApproval`
 * has already gated this call upstream (pod-wide ⇒ proposal owner /
 * agent-owner / pod-admin ONLY), and the `entities.update` podProcedure
 * re-applies its own floor (`entityWriteVisibleWhere(userId)`), which is what
 * actually authorizes the write. The membership row was a THIRD, redundant
 * gate that only ever spoke workspace.
 */
async function entityApproverCaller(
  userId: string,
  workspaceId: string | null,
  /**
   * The proposal this approval replays: the internal channel
   * (`governanceProposalId`) `entities.update` reads, so its write-time retire
   * never ends the very proposal being approved.
   */
  governanceProposalId?: string,
  /** Their role there, when the caller has just read it (`approverSeat`). */
  knownRole?: string
): Promise<EntityApproverCaller> {
  let workspaceRole = knownRole ?? "owner";
  if (workspaceId && !knownRole) {
    const membership = await getWorkspaceMembership(db, workspaceId, userId);
    if (!membership) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "No workspace access",
      });
    }
    workspaceRole = membership.role;
  }
  return regularEntitiesRouter.createCaller({
    db,
    authenticated: true as const,
    userId,
    workspaceId,
    workspaceRole,
    ...(governanceProposalId ? { governanceProposalId } : {}),
  } as unknown as Context);
}

/**
 * THE approval body of an entity field patch — one approved update replayed
 * through `entities.update` as the approver. Shared by `entity/update` (one
 * record) and `entity/update_pack` (each item the reviewer kept), so the two
 * can never apply a patch differently. Returns the undo snapshot pair; the
 * caller decides how the proposal row is stamped.
 */
export async function applyApprovedEntityPatch(args: {
  caller: EntityApproverCaller;
  userId: string;
  proposalId: string;
  proposalWorkspaceId: string | null;
  entityId: string;
  /** The stored patch: title / description / properties / deleteProperties / profileSlug / expectedStatus / documentId / replaceBody / homeWorkspaceId / sourceFile. */
  patch: Record<string, unknown>;
  propertyDecisions?: PropertyDecisionMap;
}) {
  const { caller: entityCaller, userId, entityId, patch: innerData } = args;

  // The file is attached after the patch and only for its own person: asked
  // first, so an approval never writes the fields and drops the file.
  const stagedFile = stagedSourceBlobFrom(innerData);
  if (
    stagedFile &&
    !(await mayAttachSourceBlob({
      database: db,
      userId,
      entityId,
      staged: stagedFile,
    }))
  ) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        "This request attaches a file: only the person the file and the record belong to can approve it. Nothing was changed.",
    });
  }

  // Property reconciliation (approve-side) — same contract as entity/create:
  // resolve the entity's kind, then match/remap/promote each proposed property
  // key against that kind's def slugs (honoring `propertyDecisions`). Best-effort;
  // verbatim fallback on def-create failure. See entity/create for the rationale.
  let reconciledUpdateProps = innerData.properties as
    Record<string, unknown> | undefined;
  if (reconciledUpdateProps && Object.keys(reconciledUpdateProps).length > 0) {
    const targetEntity = await db.query.entities.findFirst({
      where: eq(entities.id, entityId),
      columns: { profileId: true, workspaceId: true },
    });
    if (targetEntity?.profileId) {
      const reconciled = await reconcileApprovedProperties({
        properties: reconciledUpdateProps,
        profileId: targetEntity.profileId,
        workspaceId:
          args.proposalWorkspaceId ?? targetEntity.workspaceId ?? null,
        userId,
        decisions: args.propertyDecisions,
      });
      reconciledUpdateProps = reconciled.properties;
    }
  }

  // APPLY-time before-state for undo: read right before the write, with
  // the after-state taken from the write's own result (below), so the
  // stamp records what this approval actually changed — not the
  // propose-time `previousData`, which can be stale, and not a peer's edit
  // landing between the write and a second read.
  const undoBefore = await readEntityUndoSnapshot(db, entityId);

  const updateResult = await entityCaller.update({
    id: entityId,
    title: innerData.title as string | undefined,
    description: innerData.description as string | undefined,
    properties: reconciledUpdateProps,
    deleteProperties: innerData.deleteProperties as string[] | undefined,
    // A kind change rides the same proposal (c-kind-convert). Dropping it
    // here approved the proposal and changed nothing.
    ...(typeof innerData.profileSlug === "string"
      ? { profileSlug: innerData.profileSlug }
      : {}),
    // The status the proposer saw (an update pack item). A single
    // `entity/update` proposal never stores one, so its replay is unchanged.
    ...(innerData.expectedStatus !== undefined
      ? { expectedStatus: innerData.expectedStatus as string | null }
      : {}),
    // The body attach the proposal carried (decision B9g). Dropping it here
    // approved the proposal and attached nothing. `replaceBody` rides with it:
    // the body guard in `entities.update` refuses a replacement without it.
    // The undo stamp below reads the link before and after, so the previous
    // body is put back on Undo.
    ...(typeof innerData.documentId === "string" ||
    innerData.documentId === null
      ? { documentId: innerData.documentId as string | null }
      : {}),
    ...(innerData.replaceBody === true ? { replaceBody: true } : {}),
    // The home a pod-wide record is filed for (finding a70f910f). Dropping
    // it here approved the proposal and homed nothing.
    ...(typeof innerData.homeWorkspaceId === "string" ||
    innerData.homeWorkspaceId === null
      ? { homeWorkspaceId: innerData.homeWorkspaceId as string | null }
      : {}),
    source: "system",
  });

  const undoAfter = "written" in updateResult ? updateResult.written : null;

  // A governed source-file attach: the bytes were STAGED before this
  // proposal was filed (`stageSourceBlob`) and only the small reference
  // rides in `data.sourceFile`. The property patch above already replayed
  // the `sourceFile*` provenance keys; `attachSourceBlob` is still required
  // because it ALSO takes the `entities.document_id` link (under its
  // `IS NULL` no-clobber guard) — the column the embedding worker, the
  // retrieval join and Typesense enrichment all key off. Without this the
  // approval wrote five properties and the file stayed invisible.
  // Best-effort: the entity update is already committed.
  if (stagedFile) {
    try {
      await attachSourceBlob({
        database: db,
        userId,
        entityId,
        staged: stagedFile,
      });
    } catch (err) {
      logger.warn(
        { err, proposalId: args.proposalId, entityId },
        "entity/update: source blob attach failed (update kept)"
      );
    }
  }

  return { undoBefore, undoAfter, status: updateResult.status };
}

/** Register the entity/* + facet/* approve executors. */
export function registerEntityExecutors(): void {
  // ── entity / create ────────────────────────────────────────────────────────
  registerProposalExecutor({
    key: "entity/create",
    async execute({ proposal, payload, userId, input, deps }) {
      // NESTED-FIRST with a FLAT fallback (same posture as `channel/bind`).
      // The canonical envelope is request-shaped (`proposal.data.data`), which
      // the automation door now also emits (jobs/src/utils/automation-governance.ts).
      // Proposals that were already PENDING when that fix landed carry the old
      // FLAT payload — without this fallback they would stay permanently
      // un-approvable ("missing profileSlug").
      const outerData = (proposal.data ?? {}) as Record<string, unknown>;
      const innerData = (outerData.data ?? outerData) as Record<
        string,
        unknown
      >;
      const profileSlug = innerData.profileSlug as string | undefined;
      if (!profileSlug) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Entity proposal is missing profileSlug",
        });
      }

      const proposalWorkspaceId = proposal.workspaceId || null;

      // I3 (resolve-early-and-persist): land where the create door already
      // resolved (`data.resolvedWorkspaceId`), never re-derived from ambient /
      // getEntityScope alone. Same helper as jobs materializer.
      const entityHome = resolveMaterializedEntityWorkspaceId(
        innerData,
        proposalWorkspaceId
      );
      // The space a pod-wide row was filed for (0355). Replayed through
      // create's `homeWorkspaceId` — which only a member who may WRITE in that
      // space may name, the approver included: any other approver lands the
      // row un-homed (owner-only, exactly as before 0355) and we say so.
      const persistedHome = resolveMaterializedEntityHomeWorkspaceId(
        innerData,
        entityHome
      );
      const approverHomeMembership = persistedHome
        ? await getWorkspaceMembership(db, persistedHome, userId)
        : null;
      const replayHome =
        approverHomeMembership && isSpaceWriteRole(approverHomeMembership.role)
          ? persistedHome
          : null;
      if (persistedHome && !replayHome) {
        logger.warn(
          { proposalId: input.proposalId, homeWorkspaceId: persistedHome },
          "entity/create approve: approver cannot write in the space this entity was filed for — landing it without a home space (owner-only)"
        );
      }

      if (entityHome) {
        const filingTarget = await db.query.workspaces.findFirst({
          where: eq(workspaces.id, entityHome),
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

      let entityCallerCtx: {
        db: typeof db;
        authenticated: true;
        userId: string;
        workspaceId: string | null;
        workspaceRole: string;
      };

      if (entityHome === null) {
        // Pod-wide home (persisted null, or legacy global): null ctx is OK.
        entityCallerCtx = {
          db,
          authenticated: true as const,
          userId,
          workspaceId: null,
          workspaceRole: "owner",
        };
      } else {
        const membership = await getWorkspaceMembership(db, entityHome, userId);
        if (!membership) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "No workspace access",
          });
        }
        entityCallerCtx = {
          db,
          authenticated: true as const,
          userId,
          workspaceId: entityHome,
          workspaceRole: membership.role,
        };
      }

      const entityCaller = regularEntitiesRouter.createCaller(
        entityCallerCtx as unknown as Context
      );
      const storedEntityId = innerData.id as string | undefined;

      // Property reconciliation (approve-side): match each proposed property key
      // against the target kind's def slugs. Un-modeled free-form keys the AI
      // invented (e.g. `Geo`, `Funding`) are remapped onto a close def slug,
      // or promoted to a first-class def so they become queryable/rendered —
      // instead of being stored verbatim and invisible. Honors the reviewer's
      // per-field `propertyDecisions`. Best-effort: on def-create failure the
      // value is still stored verbatim (no data loss). See
      // services/proposals/reconcile-proposal-properties.ts.
      const profileService = new ProfileResolutionService(db);
      const reconciledProfile = await profileService.resolveProfile(
        profileSlug,
        userId,
        entityCallerCtx.workspaceId
      );
      // A kind that did not resolve has no id. Passing the SLUG in its place
      // (the old `?? profileSlug`) handed a non-uuid to a uuid column; pass
      // null and let reconciliation store the bag verbatim, and say why.
      if (!reconciledProfile) {
        logger.warn(
          { profileSlug, workspaceId: entityCallerCtx.workspaceId },
          "entity/create approve: profile did not resolve — property reconciliation skipped, properties stored verbatim"
        );
      }
      const reconciledCreate = await reconcileApprovedProperties({
        properties: innerData.properties as Record<string, unknown> | undefined,
        profileId: reconciledProfile?.id ?? null,
        workspaceId: entityCallerCtx.workspaceId,
        userId,
        decisions: input.propertyDecisions,
      });
      const properties = completeKnowledgeProposalProperties({
        profileSlug: reconciledProfile?.slug ?? profileSlug,
        properties: reconciledCreate.properties,
        title: innerData.title,
        description: innerData.description,
        content: innerData.content,
      });

      // `proposedEntityId` is the id minted at PROPOSE time. `entities.create`
      // honors it when nothing matches, but its identity-first dedup may return
      // a DIFFERENT, pre-existing entity (strong email/phone/url match) with
      // `deduplicated: true` — the whole point of routing approval through the
      // one create door. Read the RETURNED id below for every downstream write.
      //
      // I3 pin: when entityHome is set, pass it as rung-1 `targetWorkspaceId`
      // so create does not re-derive from ambient. Null home → no pin (pod).
      //
      // Weak same-name matches are NOT an auto-merge. The REVIEWER owns the
      // twin (B2b): no verb ⇒ `ask_reviewer` (a twin record refuses with its
      // candidates, so the card asks); `separate` ⇒ `keep_both`; the other
      // verbs update or link `existingEntityId` and must not create a row.
      const resolution = input.identityResolution;
      const ports = entityIdentityPorts(entityCaller);
      const decision = resolution
        ? await applyIdentityResolution({
            resolution,
            proposed: {
              title:
                typeof innerData.title === "string" ? innerData.title : null,
              description:
                typeof innerData.description === "string"
                  ? innerData.description
                  : null,
              content:
                typeof innerData.content === "string"
                  ? innerData.content
                  : null,
              properties,
            },
            load: ports.load,
            update: ports.update,
          })
        : null;
      let identity: IdentityReceipt | undefined;
      let createdEntity: { id?: string; deduplicated?: boolean };
      if (!decision || decision.keepBoth) {
        createdEntity = (await entityCaller.create({
          proposedEntityId: storedEntityId,
          profileSlug,
          title: (innerData.title as string) || "Untitled",
          description: innerData.description as string | undefined,
          properties,
          content: innerData.content as string | undefined,
          // `entities.create` persists `documentId` into the proposal data
          // (entities.ts) but this replay historically dropped it — so an approved
          // entity-with-document proposal (a proposed file upload, or any
          // long-content entity that proposed) lost its document link. Forward it.
          documentId: innerData.documentId as string | undefined,
          ...(entityHome ? { targetWorkspaceId: entityHome } : {}),
          ...(replayHome ? { homeWorkspaceId: replayHome } : {}),
          source: "system",
          approvalDuplicate: decision?.keepBoth ? "keep_both" : "ask_reviewer",
          // No verb: keep both for the twins the card showed; an unseen twin
          // still refuses so the card asks (the composite's rule, BLOCKER-2).
          ...(!decision
            ? {
                approvalReviewedTwinIds: twinsShownOnCard(proposal.data).single,
              }
            : {}),
        })) as { id?: string; deduplicated?: boolean };
        if (decision?.keepBoth && createdEntity.id) {
          identity = { verb: "separate", entityId: createdEntity.id };
        }
      } else {
        identity = decision.receipt;
        createdEntity = { id: decision.receipt.entityId, deduplicated: true };
      }

      // Approve-time FACET channel (single-entity twin of the composite path):
      // Prefer facets stored on the proposal at propose time (R2 — entities.create
      // persists data.facets). Approver can still pass/override via input.facets.
      // Domain-agnostic; duplicate slugs collapsed. Best-effort — never aborts.
      // `entityCaller` is human-approved ctx → attachFacet lands directly.
      type FacetSpec = {
        profileSlug: string;
        status?: string;
        properties?: Record<string, unknown>;
        contextEntityId?: string | null;
      };
      const proposedFacets = Array.isArray(innerData.facets)
        ? (innerData.facets as FacetSpec[])
        : [];
      const approveFacets = input.facets ?? [];
      // Merge: proposal facets first, then approve-time facets (later wins slug).
      const facetBySlug = new Map<string, FacetSpec>();
      for (const f of [...proposedFacets, ...approveFacets]) {
        if (!f?.profileSlug) continue;
        facetBySlug.set(f.profileSlug, f);
      }
      if (createdEntity?.id && facetBySlug.size > 0) {
        for (const facet of facetBySlug.values()) {
          try {
            await entityCaller.attachFacet({
              entityId: createdEntity.id,
              profileSlug: facet.profileSlug,
              ...(facet.status ? { status: facet.status } : {}),
              ...(facet.properties ? { properties: facet.properties } : {}),
              ...(facet.contextEntityId
                ? { contextEntityId: facet.contextEntityId }
                : {}),
              // Do NOT force proposal.workspaceId as the facet lens — for
              // pod-wide parents that may be ambient Admin / non-domain.
              // attachFacet derives role home from ontology (rung 2) or parent.
              source: "system",
            });
          } catch (err) {
            logger.warn(
              {
                err,
                entityId: createdEntity.id,
                profileSlug: facet.profileSlug,
              },
              "Skipping single-entity approve facet (entity kept)"
            );
          }
        }
      }

      // A held FILE's links (the one media door, `hold-external-media`): the
      // door could not link a file that did not exist yet, so the proposal
      // carries the asked links and they are made now, as the approver,
      // through the governed relations door. A link not made is logged and
      // never fails the approval of the file itself.
      const heldMediaLinks = readHeldMediaLinks(
        innerData.heldMediaLinks,
        input.proposalId
      );
      if (createdEntity?.id && heldMediaLinks) {
        await applyHeldMediaLinksOnApproval({
          proposalId: input.proposalId,
          fileEntityId: createdEntity.id,
          approverUserId: userId,
          ownerUserId: proposal.subjectUserId ?? userId,
          record: heldMediaLinks,
        });
      }

      // Did this approval MERGE onto an entity that already existed independently
      // of this proposal? `deduplicated` alone isn't enough: a retry (re-approve,
      // or an approve after APPROVAL_FAILED) re-runs this executor and dedups onto
      // the row the FIRST attempt created — same id as the pre-minted one, and
      // ours to own. A merge onto a DIFFERENT id is a pre-existing entity.
      // keep/fill/use linked a row this proposal did not create — even when the
      // pre-minted id happens to equal that row, revert must not delete it.
      const linkedByResolution = !!decision && !decision.keepBoth;
      const mergedOntoExisting =
        linkedByResolution ||
        (createdEntity?.deduplicated === true &&
          !!createdEntity.id &&
          createdEntity.id !== storedEntityId);

      // Mirror the composite path (proposals.ts): only entities this proposal
      // actually CREATED are ours to undo / to claim as session output / to file
      // into the proposal's project. A merged-onto entity is recorded nowhere, so
      // `revert` can never delete (nor `belongs_to_project`-widen) a row this
      // proposal did not create. Revert of a merged approval consequently fails
      // loud ("could not undo") rather than destroying the pre-existing subject —
      // the same stance planProposalRevert takes for update proposals.
      const createMaterialized: ProposalMaterializedRecord =
        createdEntity?.id && !mergedOntoExisting
          ? { entityIds: [createdEntity.id] }
          : {};
      const createPayload: StoredProposalData = {
        ...(payload as StoredProposalData),
        materialized: createMaterialized,
      };

      if (proposal.sessionId && createdEntity?.id && !mergedOntoExisting) {
        await db
          .insert(links)
          .values({
            workspaceId: proposal.workspaceId ?? null,
            fromType: "session" as LinkEndpointType,
            fromId: proposal.sessionId,
            toType: "entity" as LinkEndpointType,
            toId: createdEntity.id,
            linkType: "produced" as LinkType,
            metadata: {},
          })
          .onConflictDoNothing();
      }
      if (createdEntity?.id && !mergedOntoExisting) {
        await deps.stampProjectMembership(proposal, [createdEntity.id], userId);
      }

      await transitionProposal(db, {
        to: ProposalStatus.APPROVED,
        set: {
          data: createPayload,
          reviewedBy: userId,
          reviewedAt: new Date(),
          updatedAt: new Date(),
        },
        where: eq(proposals.id, input.proposalId),
      });

      // The record landed: the agent's other pending copies of the SAME record
      // can only fail the same-name gate now, and each still counts toward its
      // pending cap. Expire them (never scored). Read from the STORED record —
      // the one the copies carry — not the reconciled replay input. After the
      // approval write, so this proposal is no longer pending. Best-effort: the
      // approval already landed.
      if (createdEntity?.id) {
        try {
          const expired = await retireProposalsSatisfiedBy(
            {
              kind: "record_landed",
              record: innerData,
              entityId: createdEntity.id,
              ownerUserId: proposal.subjectUserId ?? userId,
              landedByProposalId: input.proposalId,
            },
            db
          );
          if (expired.length) markProposalNotificationsActioned(expired);
        } catch (err) {
          logger.warn(
            { err, proposalId: input.proposalId },
            "pending copies of an approved create were not expired"
          );
        }
      }

      // Report to IS telemetry (fire-and-forget — never blocks)
      reportApproved(deps, proposal, input.proposalId);

      deps.emitProposalReviewed(
        input.proposalId,
        proposal.workspaceId,
        "approved",
        userId
      );
      return { success: true, ...(identity ? { identity } : {}) };
    },
  });

  // ── entity / renderer.set ───────────────────────────────────────────────────
  registerProposalExecutor({
    /**
     * Apply a per-ENTITY renderer override that was routed through review.
     *
     * WHY THIS MUST EXIST. Executors resolve on the composite key
     * `${targetType}/${proposalType}`. `entities.setEntityRenderer` proposes
     * with `subjectType: "entity"` + `action: "renderer.set"`, and there was no
     * `entity/renderer.set` entry and no entity-wide wildcard — so the proposal
     * fell through to the catch-all executor, which emits a `.validated` audit
     * event and flips the row to APPROVED **without writing anything**.
     *
     * `entity.renderer.set` is NOT in DEFAULT_AUTO_APPROVE, so that is the
     * ordinary path for an AI/MCP caller and for any workspace with
     * `forcePropose`: the reviewer approves, sees success, and the renderer
     * never changes. The door's docstring claimed parity with the profile door;
     * this is what makes that claim true.
     */
    key: "entity/renderer.set",
    async execute({ proposal, userId, input, deps }) {
      const innerData = ((proposal.data as Record<string, unknown>)?.data ??
        {}) as Record<string, unknown>;
      const entityId = innerData.entityId as string | undefined;
      const ref = innerData.ref as
        { kind: "cell"; cellKey: string } | null | undefined;
      if (!entityId || ref === undefined) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Entity renderer proposal is missing entityId/ref",
        });
      }

      // Idempotency, mirroring the profile executor: an already-APPROVED
      // proposal must not be applied twice.
      const [alreadyDone] = await db
        .select({ status: proposals.status })
        .from(proposals)
        .where(eq(proposals.id, input.proposalId));
      if (alreadyDone?.status === ProposalStatus.APPROVED) {
        return { success: true, alreadyApproved: true };
      }

      const [row] = await db
        .select({
          systemData: entities.systemData,
          workspaceId: entities.workspaceId,
          userId: entities.userId,
        })
        .from(entities)
        .where(and(eq(entities.id, entityId), isNull(entities.deletedAt)))
        .limit(1);
      if (!row) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Entity no longer exists",
        });
      }
      // As the direct door: in no space, its owner's or a pod admin's.
      await mayDecideOnRecord(row, userId, "record.look");
      await assertMayWriteInSpace(proposal, userId, row.workspaceId);

      // The SAME merge the direct door uses — siblings (`viewMode`,
      // `bentoViewId`, `onboardingScaffold`, `mergedInto`) must survive, and a
      // null ref deletes the key rather than leaving a tombstone.
      await db
        .update(entities)
        .set({
          systemData: mergeSystemData(row.systemData, { renderer: ref }),
          updatedAt: new Date(),
        })
        .where(eq(entities.id, entityId));
      // The look is the entity's `detail` attachment, written
      // as the proposal's owner; the field above is its mirror.
      const { replaceDetailCellLook } =
        await import("../../../services/surfaces/attach.js");
      await replaceDetailCellLook({
        anchor: { kind: "entity", id: entityId },
        cellKey: ref?.cellKey ?? null,
        props: (ref as { props?: Record<string, unknown> } | null)?.props,
        workspaceId: row.workspaceId,
        ownerUserId: proposal.subjectUserId ?? userId,
        agentUserId: proposal.agentUserId ?? null,
        proposalId: input.proposalId,
      });

      // The registry does not flip the row: without this an applied renderer
      // change stayed `pending` forever.
      await transitionProposal(db, {
        to: ProposalStatus.APPROVED,
        set: {
          reviewedBy: userId,
          reviewedAt: new Date(),
          updatedAt: new Date(),
        },
        where: eq(proposals.id, input.proposalId),
      });

      reportApproved(deps, proposal, input.proposalId);
      deps.emitProposalReviewed(
        input.proposalId,
        proposal.workspaceId,
        "approved",
        userId
      );
      return { success: true, primaryId: entityId };
    },
  });

  // ── entity / update ────────────────────────────────────────────────────────
  registerProposalExecutor({
    key: "entity/update",
    async execute({ proposal, payload, userId, input, deps }) {
      void payload;
      // Nested-first with a flat fallback — see `entity/create` for why.
      const outerUpdateData = (proposal.data ?? {}) as Record<string, unknown>;
      const innerData = (outerUpdateData.data ?? outerUpdateData) as Record<
        string,
        unknown
      >;
      const entityId = (innerData.id as string) || proposal.targetId;
      // The record must still be there: the same check the filing ran
      // (`can-apply.ts`), so a change to a deleted record fails the same way.
      await assertEntityTargetLive({ entityId });
      // Membership + pod-wide rules: see `entityApproverCaller`.
      const seat = await approverSeat(proposal, userId);
      const entityCaller = await entityApproverCaller(
        userId,
        seat.workspaceId,
        input.proposalId,
        seat.workspaceRole
      );

      // A governed MOVE (`entities.moveToWorkspace`) files under this same
      // `entity/update` key with `{ id, toWorkspaceId }` and no field patch.
      // Replaying it through `update` changed nothing and flipped APPROVED — an
      // approved move moved nothing. REPLAY the move door itself as the
      // APPROVER: its target-side `assertWorkspaceWrite`, the source-side gate
      // (re-entrant, grants the human), the audit pair and the routing
      // feedback all run exactly as on the direct path.
      if (typeof innerData.toWorkspaceId === "string") {
        const moveResult = await entityCaller.moveToWorkspace({
          entityIds: [entityId],
          workspaceId: innerData.toWorkspaceId,
        });
        if (moveResult.proposed.length > 0) {
          assertApplied({ status: "proposed" });
        }
        const failure = moveResult.errors.find((e) => e.entityId === entityId);
        if (failure || !moveResult.moved.includes(entityId)) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: `Approval could not move the entity: ${failure?.error ?? "nothing was moved"}.`,
          });
        }
        await transitionProposal(db, {
          to: ProposalStatus.APPROVED,
          set: {
            reviewedBy: userId,
            reviewedAt: new Date(),
            updatedAt: new Date(),
          },
          where: eq(proposals.id, input.proposalId),
        });
        reportApproved(deps, proposal, input.proposalId);
        deps.emitProposalReviewed(
          input.proposalId,
          proposal.workspaceId,
          "approved",
          userId
        );
        return { success: true, primaryId: entityId };
      }

      // BASE (audit F7, 2026-10-28): the touched fields as they stood when
      // this was proposed (`previousData`, also the review card's "before").
      // A person's edit made since is not overwritten: the approval is
      // refused, as an update pack refuses a stale item, and nothing is
      // written. A proposal filed with no snapshot applies as before.
      const filedBase = outerUpdateData.previousData;
      if (filedBase && typeof filedBase === "object") {
        const changed = await entityFieldsChangedSinceFiled(
          entityId,
          filedBase as Parameters<typeof entityFieldsChangedSinceFiled>[1]
        );
        if (changed) {
          throw new TRPCError({
            code: "CONFLICT",
            message: `Changed since this was proposed (${changed.join(", ")}) — not overwritten. Ask for the change again against the current values.`,
          });
        }
      }

      const { undoBefore, undoAfter, status } = await applyApprovedEntityPatch({
        caller: entityCaller,
        userId,
        proposalId: input.proposalId,
        proposalWorkspaceId: proposal.workspaceId ?? null,
        entityId,
        patch: innerData,
        propertyDecisions: input.propertyDecisions,
      });
      assertApplied({ status });

      const approved = {
        to: ProposalStatus.APPROVED,
        set: {
          reviewedBy: userId,
          reviewedAt: new Date(),
          updatedAt: new Date(),
        },
      };
      if (undoBefore && undoAfter) {
        // One statement: the status flip and the undo record land together.
        await stampEntityUpdate({
          proposalId: input.proposalId,
          entityId,
          before: undoBefore,
          after: undoAfter,
          baseData: (proposal.data ?? null) as Record<string, unknown> | null,
          transition: approved,
        });
      } else {
        // No before read, or the door did not report a write. Approve anyway,
        // unstamped — revert then says so.
        await transitionProposal(db, {
          ...approved,
          where: eq(proposals.id, input.proposalId),
        });
      }

      // Report to IS telemetry (fire-and-forget — never blocks)
      reportApproved(deps, proposal, input.proposalId);

      deps.emitProposalReviewed(
        input.proposalId,
        proposal.workspaceId,
        "approved",
        userId
      );
      return { success: true };
    },
  });

  // ── entity / update_pack ─────────────────────────────────────────────────
  // R1 batch writes: the items of ONE `updateEntities` call that needed review.
  // Each item the reviewer kept (`proposals.rejectItem` drops one) is applied
  // through the SAME body as `entity/update`, independently — never
  // all-or-none. An item whose touched fields changed since filing (a stale
  // `before`) is refused, not overwritten. `data.outcomes[ref]` records each.
  registerProposalExecutor({
    key: "entity/update_pack",
    holdsItemDecisions: true,
    async execute({ proposal, userId, input, deps }) {
      if (await itemPackAlreadyApproved(input.proposalId)) {
        return { success: true, alreadyApproved: true };
      }
      const pack = readUpdatePackItems(proposal.data);
      if (!pack.batchId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Update pack proposal has no items",
        });
      }
      const proposalWorkspaceId = proposal.workspaceId ?? null;
      const caller = await entityApproverCaller(userId, proposalWorkspaceId);
      const results = await applyItemPack({
        packId: input.proposalId,
        data: proposal.data,
        items: pack.items,
        apply: async (item) => {
          await assertUpdatePackItemCurrent(item);
          const applied = await applyApprovedEntityPatch({
            caller,
            userId,
            proposalId: input.proposalId,
            proposalWorkspaceId,
            entityId: item.id,
            patch: { ...item.patch },
          });
          // A replay that re-proposed applied nothing: refuse THIS item.
          assertApplied(applied);
        },
      });

      await markItemPackApproved(input.proposalId, userId);
      reportApproved(deps, proposal, input.proposalId);
      deps.emitProposalReviewed(
        input.proposalId,
        proposal.workspaceId,
        "approved",
        userId
      );

      const appliedIds = results
        .filter((r) => r.outcome.outcome === "applied")
        .map((r) => r.item.id);
      const refusals = results
        .filter((r) => r.outcome.outcome === "refused")
        .map((r) => `${r.item.subject.name ?? r.item.id}: ${r.outcome.reason}`);
      if (pack.unreadable > 0) {
        refusals.push(
          `${pack.unreadable} item(s) in this pack could not be read and were not applied.`
        );
      }
      return {
        success: true,
        created: 0,
        effect:
          appliedIds.length > 0
            ? {
                applied: "verified" as const,
                rows: appliedIds.length,
                ids: appliedIds,
                subject: "entities",
              }
            : {
                applied: "none" as const,
                reason:
                  refusals.length > 0
                    ? "No item could be applied — see refusals."
                    : "Every item was rejected by the reviewer.",
              },
        ...(refusals.length > 0 ? { refusals } : {}),
      };
    },
  });

  // ── entity / delete ──────────────────────────────────────────────────────
  // Materialize an approved delete proposal (agents can't delete directly —
  // their role gates auto-execution, so a delete is proposed; this executor is
  // what makes approval actually delete). The APPROVER (userId) authorizes it
  // by their yes (`runApprovedAct`); the delete procedure re-checks and
  // soft-deletes inline. Without this, an approved delete proposal was a
  // silent no-op.
  registerProposalExecutor({
    key: "entity/delete",
    async execute({ proposal, payload, userId, input, deps }) {
      void payload;
      const innerData = ((proposal.data as Record<string, unknown>)?.data ??
        {}) as Record<string, unknown>;
      const entityId = (innerData.id as string) || proposal.targetId;
      // The record must still be there (the filing ran the same check).
      await assertEntityTargetLive({ entityId });
      // Workspace-scoped: verify the approver's membership + role. Pod-wide
      // (null workspace): the approver owns the pod, run at pod scope.
      const seat = await approverSeat(proposal, userId);
      const wsId = seat.workspaceId ?? undefined;
      const workspaceRole = seat.workspaceRole;
      const entityCaller = regularEntitiesRouter.createCaller({
        db,
        authenticated: true as const,
        userId,
        ...(wsId ? { workspaceId: wsId } : {}),
        workspaceRole,
      } as unknown as Context);
      assertApplied(
        await entityCaller.delete({ id: entityId, source: "system" })
      );

      await transitionProposal(db, {
        to: ProposalStatus.APPROVED,
        set: {
          reviewedBy: userId,
          reviewedAt: new Date(),
          updatedAt: new Date(),
        },
        where: eq(proposals.id, input.proposalId),
      });

      // Report to IS telemetry (fire-and-forget — never blocks)
      reportApproved(deps, proposal, input.proposalId);

      deps.emitProposalReviewed(
        input.proposalId,
        proposal.workspaceId,
        "approved",
        userId
      );
      return { success: true };
    },
  });

  // ── entity / delete_pack ─────────────────────────────────────────────────
  // Many records removed with ONE approval. Each record the reviewer kept in
  // is checked again and soft-deleted by `applyDeletePack` (its rules, its
  // transactions, its undo: `services/entities/delete-pack.ts`); approving
  // twice removes nothing twice.
  registerProposalExecutor({
    key: "entity/delete_pack",
    holdsItemDecisions: true,
    async execute({ proposal, userId, input, deps, onProgress }) {
      if (await itemPackAlreadyApproved(input.proposalId)) {
        return { success: true, alreadyApproved: true };
      }
      const { removed, kept } = await applyDeletePack({
        proposalId: input.proposalId,
        data: proposal.data,
        workspaceId: proposal.workspaceId ?? null,
        userId,
        ...(onProgress ? { onProgress } : {}),
      });
      await markItemPackApproved(input.proposalId, userId);
      reportApproved(deps, proposal, input.proposalId);
      deps.emitProposalReviewed(
        input.proposalId,
        proposal.workspaceId,
        "approved",
        userId
      );
      const refusals = [
        kept.changed > 0
          ? `Kept, changed by a person after this was asked: ${kept.changed}.`
          : null,
        kept.gone > 0 ? `Already gone: ${kept.gone}.` : null,
        kept.not_allowed > 0
          ? `Kept, not yours to remove: ${kept.not_allowed}.`
          : null,
      ].filter((line): line is string => line !== null);
      return {
        success: true,
        created: 0,
        effect:
          removed > 0
            ? { applied: "verified", rows: removed, subject: "entities" }
            : { applied: "none", reason: "Every record was kept." },
        ...(refusals.length > 0 ? { refusals } : {}),
      };
    },
  });

  // ── entity / purge ───────────────────────────────────────────────────────
  // Delete for good, approved (founder decision 3, 19 Dec 2026). An AI asked
  // (`requestEntityPurge`); this is the only way its request applies. It
  // runs the pod admin's permanent delete (`purgeEntityForGood`, the body of
  // `entities.adminDelete`) AS THE APPROVER, with the same authority that door
  // requires: a pod admin. An agent credential never reaches here
  // (`refuseAgentProposalApprover`). No undo: the row and its documents go.
  registerProposalExecutor({
    key: "entity/purge",
    async execute({ proposal, payload, userId, input, deps }) {
      void payload;
      const innerData = ((proposal.data as Record<string, unknown>)?.data ??
        {}) as Record<string, unknown>;
      const entityId = (innerData.id as string) || proposal.targetId;
      if (!entityId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "This delete-for-good request names no record.",
        });
      }
      if (!(await isPodAdmin(userId))) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "Only a pod admin can approve deleting a record for good. Nothing was deleted.",
        });
      }
      const purged = await purgeEntityForGood(entityId);
      if (!purged) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message:
            "This record no longer exists (it was already deleted for good).",
        });
      }
      logger.info(
        { entityId, type: purged.type, approvedBy: userId },
        "entity/purge approved: entity permanently deleted"
      );

      await transitionProposal(db, {
        to: ProposalStatus.APPROVED,
        set: {
          reviewedBy: userId,
          reviewedAt: new Date(),
          updatedAt: new Date(),
        },
        where: eq(proposals.id, input.proposalId),
      });

      reportApproved(deps, proposal, input.proposalId);

      deps.emitProposalReviewed(
        input.proposalId,
        proposal.workspaceId,
        "approved",
        userId
      );
      return { success: true };
    },
  });

  // ── entity / restore ─────────────────────────────────────────────────────
  // The undo of entity/delete (`entities.restore`), materialized the same way:
  // the APPROVER re-runs the restore door with their own role. `assertApplied`
  // refuses a replay that only re-proposed, before the status flips.
  registerProposalExecutor({
    key: "entity/restore",
    async execute({ proposal, payload, userId, input, deps }) {
      void payload;
      const innerData = ((proposal.data as Record<string, unknown>)?.data ??
        {}) as Record<string, unknown>;
      const entityId = (innerData.id as string) || proposal.targetId;
      const wsId = proposal.workspaceId ?? undefined;
      let workspaceRole = "owner";
      if (wsId) {
        const membership = await getWorkspaceMembership(db, wsId, userId);
        if (!membership) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "No workspace access",
          });
        }
        workspaceRole = membership.role;
      }
      const entityCaller = regularEntitiesRouter.createCaller({
        db,
        authenticated: true as const,
        userId,
        ...(wsId ? { workspaceId: wsId } : {}),
        workspaceRole,
      } as unknown as Context);
      const restored = await entityCaller.restore({
        id: entityId,
        source: "system",
      });
      assertApplied(restored);

      await transitionProposal(db, {
        to: ProposalStatus.APPROVED,
        set: {
          reviewedBy: userId,
          reviewedAt: new Date(),
          updatedAt: new Date(),
        },
        where: eq(proposals.id, input.proposalId),
      });

      reportApproved(deps, proposal, input.proposalId);

      deps.emitProposalReviewed(
        input.proposalId,
        proposal.workspaceId,
        "approved",
        userId
      );
      return {
        success: true,
        ...("effect" in restored ? { effect: restored.effect } : {}),
      };
    },
  });

  // ── entity / merge ───────────────────────────────────────────────────────
  // Pod Hygiene W0: near-duplicate → glass-box merge. ALWAYS proposal-gated
  // (`merge` ∈ DESTRUCTIVE_ACTIONS). Materializes via EntityMergeService only
  // (one door). Stamps data.materialized.merge + full snapshots for unmerge.
  registerProposalExecutor({
    key: "entity/merge",
    async execute({ proposal, payload, userId, input, deps }) {
      void payload;
      const raw = proposal.data;
      if (!isEntityMergeProposalData(raw)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "entity/merge proposal data is missing winnerId/loserId/confidence/method",
        });
      }

      // Membership: workspace-scoped proposals require access; pod-wide (null)
      // runs as the approver who owns the entities (mergeEntities checks userId).
      const wsId = proposal.workspaceId ?? undefined;
      if (wsId) {
        const membership = await getWorkspaceMembership(db, wsId, userId);
        if (!membership) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "No workspace access",
          });
        }
      }

      // The merge runs as the records' owner: the person this request was
      // filed for, on its ROW. Never a person its payload names, and a row that
      // names nobody is not guessed at.
      const ownerUserId = proposal.subjectUserId;
      if (!ownerUserId) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message:
            "This request does not say whose records these are, so nothing was merged. Refuse it and ask again.",
        });
      }

      let applied: AppliedEntityMerge;
      try {
        applied = await applyEntityMerge({
          winnerId: raw.winnerId,
          loserId: raw.loserId,
          ownerUserId,
          decidedBy: userId,
          factWorkspaceId: proposal.workspaceId ?? null,
        });
      } catch (err) {
        // Who may decide it, or a record gone since: said as it is.
        if (err instanceof TRPCError) throw err;
        logger.warn(
          {
            proposalId: input.proposalId,
            err: err instanceof Error ? err.message : String(err),
          },
          "entity/merge executor failed"
        );
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Couldn't apply — the merge could not be completed.",
        });
      }

      // The winner's grown properties reach the property index by
      // themselves: the database keeps it on every entity write (0479).

      // Invertibility stamp for full unmerge (mirrors MergeMaterializedStamp),
      // built by the shared path (`services/entities/entity-merge.ts`).
      const mergeStamp: NonNullable<ProposalMaterializedRecord["merge"]> &
        EntityMergeStamp = applied.stamp;

      // Full pre-merge snapshots from mergeEntities (title/preview/properties/
      // documentId/systemData). Overlay detector snapshots so review UI fields
      // (profileSlug etc.) are preserved while unmerge always has enough.
      const nextData = {
        ...raw,
        sourceId: ownerUserId,
        // Detector fields (profileSlug etc.) first; merge-time projection
        // overwrites title/preview/properties/documentId/systemData so unmerge
        // restores the exact pre-merge entity state.
        previousWinnerSnapshot: {
          ...(raw.previousWinnerSnapshot ?? {}),
          ...applied.previousWinnerSnapshot,
        },
        previousLoserSnapshot: {
          ...(raw.previousLoserSnapshot ?? {}),
          ...applied.previousLoserSnapshot,
        },
        materialized: {
          ...(typeof raw.materialized === "object" && raw.materialized
            ? raw.materialized
            : {}),
          merge: mergeStamp,
        },
      };

      await transitionProposal(db, {
        to: ProposalStatus.APPROVED,
        set: {
          reviewedBy: userId,
          reviewedAt: new Date(),
          updatedAt: new Date(),
          data: nextData as unknown as Record<string, unknown>,
        },
        where: eq(proposals.id, input.proposalId),
      });

      // Report to IS telemetry (fire-and-forget — never blocks)
      reportApproved(deps, proposal, input.proposalId);

      deps.emitProposalReviewed(
        input.proposalId,
        proposal.workspaceId,
        "approved",
        userId
      );
      return { success: true };
    },
  });

  // ── facet / attach ───────────────────────────────────────────────────────
  // Kind + Facets (Wave 1C). Approval re-runs the FULL attachFacet door (incl.
  // the facet emit chain) as the approver, mirroring entity/update. Pod-wide
  // facets (null workspace) run at pod scope like entity/delete.
  registerProposalExecutor({
    key: "facet/attach",
    async execute({ proposal, payload, userId, input, deps }) {
      void payload;
      const innerData = ((proposal.data as Record<string, unknown>)?.data ??
        {}) as Record<string, unknown>;
      const entityId = innerData.entityId as string | undefined;
      if (!entityId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Facet attach proposal is missing entityId",
        });
      }
      const seat = await approverSeat(proposal, userId);
      const wsId = seat.workspaceId ?? undefined;
      const workspaceRole = seat.workspaceRole;
      const entityCaller = regularEntitiesRouter.createCaller({
        db,
        authenticated: true as const,
        userId,
        ...(wsId ? { workspaceId: wsId } : {}),
        workspaceRole,
      } as unknown as Context);
      const applied = await entityCaller.attachFacet({
        entityId,
        profileSlug: innerData.profileSlug as string | undefined,
        profileId: innerData.profileId as string | undefined,
        workspaceId:
          (innerData.workspaceId as string | null | undefined) ?? undefined,
        contextEntityId:
          (innerData.contextEntityId as string | null | undefined) ?? undefined,
        status: innerData.status as string | undefined,
        properties: innerData.properties as Record<string, unknown> | undefined,
        source: "system",
      });
      assertApplied(applied);

      await transitionProposal(db, {
        to: ProposalStatus.APPROVED,
        set: {
          reviewedBy: userId,
          reviewedAt: new Date(),
          updatedAt: new Date(),
        },
        where: eq(proposals.id, input.proposalId),
      });

      // Report to IS telemetry (fire-and-forget — never blocks)
      reportApproved(deps, proposal, input.proposalId);

      deps.emitProposalReviewed(
        input.proposalId,
        proposal.workspaceId,
        "approved",
        userId
      );
      return { success: true };
    },
  });

  // ── facet / update ─────────────────────────────────────────────────────────
  registerProposalExecutor({
    key: "facet/update",
    async execute({ proposal, payload, userId, input, deps }) {
      void payload;
      const innerData = ((proposal.data as Record<string, unknown>)?.data ??
        {}) as Record<string, unknown>;
      const facetId = innerData.facetId as string | undefined;
      if (!facetId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Facet update proposal is missing facetId",
        });
      }
      const seat = await approverSeat(proposal, userId);
      const wsId = seat.workspaceId ?? undefined;
      const workspaceRole = seat.workspaceRole;
      const entityCaller = regularEntitiesRouter.createCaller({
        db,
        authenticated: true as const,
        userId,
        ...(wsId ? { workspaceId: wsId } : {}),
        workspaceRole,
      } as unknown as Context);
      const readRole = () =>
        db.query.entityFacets.findFirst({
          where: eq(entityFacets.id, facetId),
          columns: { entityId: true, properties: true },
        });
      const undoBefore = await readRole();
      const done = await entityCaller.updateFacet({
        facetId,
        status: innerData.status as string | undefined,
        properties: innerData.properties as Record<string, unknown> | undefined,
        workspaceId:
          (innerData.workspaceId as string | null | undefined) ?? undefined,
        source: "system",
      });
      assertApplied(done);

      const approved = {
        to: ProposalStatus.APPROVED,
        set: {
          reviewedBy: userId,
          reviewedAt: new Date(),
          updatedAt: new Date(),
        },
      };
      const undoAfter =
        done.status === "updated" && innerData.status == null
          ? await readRole()
          : undefined;
      if (undoBefore && undoAfter) {
        // One statement: the status flip and the undo record land together.
        await stampFacetUpdate({
          proposalId: input.proposalId,
          entityId: undoAfter.entityId,
          facetId,
          before: undoBefore.properties,
          after: undoAfter.properties,
          baseData: (proposal.data ?? null) as Record<string, unknown> | null,
          transition: approved,
        });
      } else {
        await transitionProposal(db, {
          ...approved,
          where: eq(proposals.id, input.proposalId),
        });
      }

      // Report to IS telemetry (fire-and-forget — never blocks)
      reportApproved(deps, proposal, input.proposalId);

      deps.emitProposalReviewed(
        input.proposalId,
        proposal.workspaceId,
        "approved",
        userId
      );
      return { success: true };
    },
  });

  // ── facet / detach ─────────────────────────────────────────────────────────
  registerProposalExecutor({
    key: "facet/detach",
    async execute({ proposal, payload, userId, input, deps }) {
      void payload;
      const innerData = ((proposal.data as Record<string, unknown>)?.data ??
        {}) as Record<string, unknown>;
      const facetId = innerData.facetId as string | undefined;
      if (!facetId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Facet detach proposal is missing facetId",
        });
      }
      const seat = await approverSeat(proposal, userId);
      const wsId = seat.workspaceId ?? undefined;
      const workspaceRole = seat.workspaceRole;
      const entityCaller = regularEntitiesRouter.createCaller({
        db,
        authenticated: true as const,
        userId,
        ...(wsId ? { workspaceId: wsId } : {}),
        workspaceRole,
      } as unknown as Context);
      assertApplied(
        await entityCaller.detachFacet({ facetId, source: "system" })
      );

      await transitionProposal(db, {
        to: ProposalStatus.APPROVED,
        set: {
          reviewedBy: userId,
          reviewedAt: new Date(),
          updatedAt: new Date(),
        },
        where: eq(proposals.id, input.proposalId),
      });

      // Report to IS telemetry (fire-and-forget — never blocks)
      reportApproved(deps, proposal, input.proposalId);

      deps.emitProposalReviewed(
        input.proposalId,
        proposal.workspaceId,
        "approved",
        userId
      );
      return { success: true };
    },
  });
  // ── relation / delete ────────────────────────────────────────────────────
  // Lives in this file because a relation is an entity-graph edge — there is no
  // `executors/relation.ts`, and adding one would mean editing the aggregator.
  //
  // `relations.delete` (routers/relations.ts:1437) sits on the rung-2.5
  // DESTRUCTIVE floor, which no rung can widen, so an agent unlinking two
  // entities ALWAYS proposes. With no executor, approval fell to the `*/*`
  // catch-all and the edge survived while the reviewer was told "approved".
  // The materializer is not a backstop here: `materializeRelation` handles only
  // `"create"`, so a `relation.delete.validated` event dies at its INNER guard.
  //
  // PAYLOAD: the gate stores FLAT `data: { id }` (nested as `data.data.id`);
  // `proposal.targetId` holds the same id. All three shapes are read.
  //
  // SECOND EFFECT: the direct path is FOUR effects, not one —
  // `RelationRepository.delete` (row + `relation.delete.completed`, which must
  // carry the workspaceId or the realtime bridge drops it), the
  // `belongs_to_project` AI-CORRECTION feedback signal (`emitAiCorrection` —
  // how the project-placement recommender learns it was wrong), the
  // relation→property REVERSE SYNC (`syncRelationToPropertyOnDelete`, which
  // clears the mirrored entity_id property), and the owed
  // `relation.delete` fact (audit row + reactors). Writing the row delete here would have silently
  // dropped three of them. So this replays through `relationsRouter.delete`.
  //
  // IDENTITY: acts as the relation's OWNER. `RelationRepository.delete` gates
  // `.where(and(eq(relations.id, …), eq(relations.userId, userId)))` — an
  // OWNERSHIP predicate that throws a RAW `Error("Relation not found")` (a 500)
  // for any other caller, before the status update, stranding the proposal
  // PENDING forever. The APPROVER's own floor is asserted first against the
  // LOADED row and is same-or-stricter than the router's own
  // `assertWorkspaceWrite` (it additionally pins the pod-wide case to the
  // owner), so no authority is widened.
  registerProposalExecutor({
    key: "relation/delete",
    async execute({ proposal, userId, input, deps }) {
      const raw = (proposal.data ?? {}) as Record<string, unknown>;
      const inner = (raw.data ?? {}) as Record<string, unknown>;
      const relationId =
        (inner.id as string | undefined) ??
        (raw.id as string | undefined) ??
        proposal.targetId;
      if (!relationId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Relation delete proposal is missing the relation id",
        });
      }

      // Idempotency: approve is not status-guarded before dispatch.
      const [alreadyDone] = await db
        .select({ status: proposals.status })
        .from(proposals)
        .where(eq(proposals.id, input.proposalId));
      if (alreadyDone?.status === ProposalStatus.APPROVED) {
        return { success: true, alreadyApproved: true };
      }

      const relation = await db.query.relations.findFirst({
        where: and(eq(relations.id, relationId), liveRelationWhere()),
        columns: { id: true, userId: true, workspaceId: true },
      });
      if (!relation) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Relation to delete no longer exists",
        });
      }

      await assertWorkspaceWrite(db, userId, {
        workspaceId: relation.workspaceId,
        ownerId: relation.userId,
      });

      const { relationsRouter } = await import("../../relations.js");
      const relationCaller = relationsRouter.createCaller({
        db,
        authenticated: true as const,
        userId: relation.userId,
        workspaceId: relation.workspaceId ?? undefined,
      } as unknown as Context);

      // Pass the ROW's workspace explicitly: `delete` derives
      // `effectiveWorkspaceId` from input/ctx, and that value is what the
      // reverse-sync and the audit/reactor emit key off.
      assertApplied(
        await runDeletionOf(
          {
            subjectType: "relation",
            id: relationId,
            workspaceId: relation.workspaceId,
          },
          userId,
          () =>
            relationCaller.delete({
              id: relationId,
              ...(relation.workspaceId
                ? { workspaceId: relation.workspaceId }
                : {}),
            })
        )
      );

      await transitionProposal(db, {
        to: ProposalStatus.APPROVED,
        set: {
          reviewedBy: userId,
          reviewedAt: new Date(),
          updatedAt: new Date(),
        },
        where: eq(proposals.id, input.proposalId),
      });

      reportApproved(deps, proposal, input.proposalId);

      deps.emitProposalReviewed(
        input.proposalId,
        proposal.workspaceId,
        "approved",
        userId
      );
      return { success: true };
    },
  });

  // ── relation / update ─────────────────────────────────────────────────────
  // Before the payload widening this gate stored `{ id }` alone — it described
  // NO CHANGE, so an approved relation-update proposal had nothing to apply.
  // It now carries the two fields `relationRepo.update` actually reads.
  //
  // SECOND EFFECT: the direct path is `assertWorkspaceWrite` →
  // `relationRepo.update` (row + the `relation.update` event through the SHARED
  // `eventRepository` singleton, whose hooks drive realtime/materialization) →
  // the owed `relation.update` fact (audit row + reactors). A direct `db.update(relations)`
  // here would drop the event hooks and the reactor — the same trap
  // `relation/delete` above documents.
  //
  // IDENTITY: acts as the relation's OWNER, for the SAME reason as
  // `relation/delete` — `RelationRepository.update` gates on
  // `and(eq(relations.id, …), eq(relations.userId, userId))`, an OWNERSHIP
  // predicate, so an approver who is not the owner would silently match zero
  // rows. The APPROVER's own floor is asserted first against the LOADED row
  // (workspace + ownerId), which is same-or-stricter than the router's
  // `assertWorkspaceWrite`, so no authority is widened.
  registerProposalExecutor({
    key: "relation/update",
    async execute({ proposal, userId, input, deps }) {
      const raw = (proposal.data ?? {}) as Record<string, unknown>;
      const inner = (raw.data ?? {}) as Record<string, unknown>;
      const relationId =
        (inner.id as string | undefined) ??
        (raw.id as string | undefined) ??
        proposal.targetId;
      if (!relationId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Relation update proposal is missing the relation id",
        });
      }

      // Idempotency: approve is not status-guarded before dispatch.
      const [alreadyDone] = await db
        .select({ status: proposals.status })
        .from(proposals)
        .where(eq(proposals.id, input.proposalId));
      if (alreadyDone?.status === ProposalStatus.APPROVED) {
        return { success: true, alreadyApproved: true };
      }

      const relation = await db.query.relations.findFirst({
        where: and(eq(relations.id, relationId), liveRelationWhere()),
        columns: { id: true, userId: true, workspaceId: true },
      });
      if (!relation) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Relation to update no longer exists",
        });
      }

      await assertWorkspaceWrite(db, userId, {
        workspaceId: relation.workspaceId,
        ownerId: relation.userId,
      });

      // The patch must carry ONLY what was proposed: the procedure copies a
      // field into `updateData` solely when it is `!== undefined`, so an
      // omitted key stays omitted and the column is untouched. Spreading
      // conditionally reproduces that; passing `type: undefined` explicitly
      // would be equivalent here, but building the object this way keeps the
      // "only patch what was sent" contract visible at the call site.
      const type = inner.type as string | undefined;
      const metadata = inner.metadata as Record<string, unknown> | undefined;
      if (type === undefined && metadata === undefined) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "Relation update proposal describes no change (no `type`, no `metadata`).",
        });
      }

      const { relationsRouter } = await import("../../relations.js");
      const relationCaller = relationsRouter.createCaller({
        db,
        authenticated: true as const,
        userId: relation.userId,
        workspaceId: relation.workspaceId ?? undefined,
      } as unknown as Context);

      // Pass the ROW's workspace explicitly — `update` derives
      // `effectiveWorkspaceId` from input/ctx, and that value is what the
      // audit/reactor emit keys off (same reason as `relation/delete`).
      assertApplied(
        await relationCaller.update({
          id: relationId,
          ...(type !== undefined ? { type } : {}),
          ...(metadata !== undefined ? { metadata } : {}),
          ...(relation.workspaceId
            ? { workspaceId: relation.workspaceId }
            : {}),
        })
      );

      await transitionProposal(db, {
        to: ProposalStatus.APPROVED,
        set: {
          reviewedBy: userId,
          reviewedAt: new Date(),
          updatedAt: new Date(),
        },
        where: eq(proposals.id, input.proposalId),
      });

      reportApproved(deps, proposal, input.proposalId);

      deps.emitProposalReviewed(
        input.proposalId,
        proposal.workspaceId,
        "approved",
        userId
      );
      return { success: true };
    },
  });
}
