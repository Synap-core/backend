/**
 * Entities Router — mutations (Wave 3 router-decomposition).
 *
 * `update`, `delete`, `restore`, `moveToWorkspace`, `setEntityViewMode`,
 * `setEntityRenderer`.
 */

import { z } from "zod";
import { TITLE_HARD_MAX, titleTooLongReason } from "@synap-core/types/titles";
import { decodeHtmlEntities } from "@synap-core/types/text";
import { ENTITY_RESTORE_REASON_CODES } from "@synap-core/types/entities";
import { isSpaceWriteRole } from "@synap-core/types/workspaces";
import { todayInTimeZone } from "@synap-core/types/time";
import { workspaceProcedure, podProcedure } from "../../trpc.js";
import {
  db,
  eq,
  and,
  isNull,
  isNotNull,
  or,
  getDb,
  getWorkspaceMembership,
  getRequestGrant,
  EntityRepository,
  extractIdentitySignals,
  registerIdentitySignals,
  IDENTITY_SIGNAL_PROPERTY_KEYS,
  ProfileResolutionService,
  assertNoUnfiledAskDefinition,
  getActingAgentUserId,
  entityFactWorkspaceId,
  personTimeZone,
  retireProposalsSatisfiedBy,
  assertNoDerivedWrite,
  derivedFieldsOf,
  DerivedFieldWriteError,
} from "@synap/database";
import { markProposalNotificationsActioned } from "../../notifications/mark-proposal-notifications-actioned.js";
import { unchangedAskBlocks } from "@synap-core/markdown-core/embeds";
import {
  moveStatus,
  statusMoveActorFor,
  type MoveStatusResult,
} from "../../services/lifecycle/move-status.js";
import { entities, views, workspaces } from "@synap/database/schema";
import { TRPCError } from "@trpc/server";
import { lifecycleConflictError } from "../../services/lifecycle/conflict.js";
import {
  checkPermissionOrPropose,
  proposedMessageFor,
} from "../../utils/permission-check.js";
import { grantWriteDenial } from "../../utils/grant-write-check.js";
import { assertWorkspaceWrite } from "../../utils/workspace-write-access.js";
import { loadEditableDocument } from "../../utils/document-edit-access.js";
import { assertBodyNotReplacedSilently } from "../../services/entity-body/body-replace-guard.js";
import { documentOwnedByAnotherObject } from "../../services/entity-body/document-ownership.js";
import { isAiWriteRequest } from "../../utils/ai-write.js";
import { resolveViewTrust } from "../../services/view-trust-service.js";
import { auditLog } from "../../utils/audit-log.js";
import { unmodeledOfPatch } from "../hub-protocol/update-write-receipt.js";
import { assertKeyMayWrite } from "../../utils/assert-key-may-write.js";
import {
  isCorrection,
  isOwnRecord,
  mayDecideOnRecord,
  maySetOptOut,
  ownerDecidesError,
  ownerKeepsMessage,
  personNameOf,
  podRoleMay,
  reachedForOptOut,
  spaceToWorkFrom,
  workedOnWhere,
} from "../../utils/record-write-rule.js";
import { readOnlyRecordReason } from "../../utils/read-only-words.js";
import {
  isReachFieldPatch,
  reachFieldGrantSpace,
} from "../../utils/reach-field-grant.js";
import {
  clearsDoNotContact,
  DO_NOT_CONTACT_REASON_PROPERTY,
  DO_NOT_CONTACT_SINCE_PROPERTY,
  isDoNotContactSet,
  isDoNotContactSetWrite,
  replacesDoNotContactEvidence,
  touchesOptOut,
} from "../../services/channels/do-not-contact-fields.js";
import { resolveFanOutOrigin } from "../../utils/fan-out-origin.js";
import {
  commitEntityWrite,
  entityFactReceipt,
  owedOfReceipt,
} from "../../services/entities/entity-fact.js";
import {
  emitAiCorrection,
  emitRouteMoveFeedback,
} from "../../utils/ai-feedback-events.js";
import { AI_KIND } from "../../lib/ai-events.js";
import { dispatchOwed, getBoss, oweEvent } from "@synap/events";
import { randomUUID } from "crypto";
import { syncPropertyToRelations } from "../../utils/property-relation-sync.js";
import { dispatchWebhooksForEvent } from "../../utils/webhook-delivery.js";
import {
  readEntityUndoSnapshot,
  stampEntityUpdate,
} from "../../services/proposals/stamp-materialized.js";
import {
  moveHoldArgs,
  moveHoldInputShape,
} from "../../services/lifecycle/hold-input.js";
import {
  MOVE_FACTS_IGNORED_NOTICE,
  moveFactsWithoutMoveMessage,
} from "@synap-core/types/lifecycle";
import { createLogger } from "@synap-core/core";
import {
  UpdateEntitiesInputSchema,
  updateEntities,
} from "../../services/entities/update-entities.js";
import {
  entityWriteVisibleWhere,
  runSignalWrite,
  systemDataPatchSql,
  EntityRendererRefSchema,
  DEFAULT_ENTITY_BENTO_TEMPLATES,
} from "./helpers.js";

const logger = createLogger({ module: "entities-router" });

/**
 * May `userId` make `documentId` the body of this entity? A document follows
 * its entity on the read floors (`exposureDocumentWhere`,
 * `podSharedDocumentWhere`), so pointing an entity at a document hands that
 * document to everyone who can read the entity. Unchecked, an entity writer
 * could point a shared entity at ANY document id they learned and read it
 * through the share. So the target must be:
 *   1. a document the caller may EDIT (NOT_FOUND when they cannot even see it);
 *   2. in the entity's own scope (same workspace), or one the caller
 *      themselves authored — never merely a document some OTHER author's
 *      workspace membership lets them edit. A caller's own upload is
 *      authored in their ambient workspace even when the entity it becomes
 *      the body of is pod-wide (e.g. the `file` kind), so "authored by the
 *      caller" is the real invariant, not "workspace-less";
 *   3. unowned: not the body of another live entity, nor a view's canvas.
 *
 * AN AI WRITE (`aiWrite`, the gate's own predicate `isAiWriteRequest`) gets
 * the narrower rule (FB1020 review M2): an agent writes AS its person, so
 * "authored by the caller" admits every document the person ever wrote, in
 * any space. An agent may attach only a document of the entity's OWN space;
 * the one exception is a pod-wide (owner-private) entity, which may take the
 * person's own document — an agent's file upload stores the document in the
 * caller's space while the `file` kind is pod-wide, and that narrows the
 * audience, it never widens it. Anything else is refused: the person attaches
 * it themselves.
 */
export async function assertDocumentAttachable(
  userId: string,
  entity: { id: string; workspaceId: string | null },
  documentId: string,
  opts: { aiWrite?: boolean } = {}
): Promise<{ agentUserId: string | null }> {
  const doc = await loadEditableDocument(userId, documentId);
  const sameScope = opts.aiWrite
    ? doc.workspaceId === entity.workspaceId ||
      (entity.workspaceId === null && doc.userId === userId)
    : doc.workspaceId === entity.workspaceId || doc.userId === userId;
  if (!sameScope) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: opts.aiWrite
        ? "That document is in another space than this record, and attaching it would show it to the record's readers. An agent can only attach a document from the record's own space; ask the person to attach this one."
        : "That document belongs to another workspace; an entity's body must live in the entity's own workspace.",
    });
  }
  if (await documentOwnedByAnotherObject(db, documentId, entity.id)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "That document is already the body of another object.",
    });
  }
  // Who wrote it: an AI's attach of a document that same agent wrote is not
  // a hand-over of the person's text (see `entities.update`).
  return { agentUserId: doc.agentUserId ?? null };
}

/** It was there when the door read it: moved or deleted since. */
const changedMeanwhileError = () =>
  new TRPCError({
    code: "CONFLICT",
    message:
      "This record was moved or deleted while you were changing it. Nothing was changed.",
  });

/** The row a gate decided about: still where it was when it was read. */
const stillInSpace = (workspaceId: string | null) =>
  workspaceId
    ? eq(entities.workspaceId, workspaceId)
    : isNull(entities.workspaceId);

export const mutateProcs = {
  update: podProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        title: z.string().max(TITLE_HARD_MAX, titleTooLongReason()).optional(),
        description: z.string().optional(),
        documentId: z.string().uuid().nullable().optional(),
        /**
         * Pointing `documentId` at a new document REPLACES an existing body.
         * Refused (CONFLICT, naming the body) unless this is true — see
         * `services/entity-body/body-replace-guard.ts`.
         */
        replaceBody: z.boolean().optional(),
        properties: z.record(z.string(), z.unknown()).optional(),
        /** Keys to delete from the entity's properties object. Applied before `properties` merge. */
        deleteProperties: z.array(z.string()).optional(),
        /** Change entity's profile type by slug (e.g. 'person' → 'contact') */
        profileSlug: z.string().optional(),
        source: z
          .enum(["user", "ai", "intelligence", "system", "agent", "extension"])
          .optional(),
        reasoning: z.string().optional(),
        agentUserId: z.string().uuid().optional(),
        /**
         * Caller-requested review: force this update through the proposal path
         * even when it would otherwise auto-approve. For machine-sourced writes
         * where a human clicked the trigger but did not author the DATA — data
         * enrichment being the first case: the operator reviews the diff on the
         * entity's proposal panel before it lands. Never DOWNGRADES governance;
         * it is OR-ed with the checks that already force a proposal.
         */
        forcePropose: z.boolean().optional(),
        /**
         * The lifecycle status the caller SAW (work model L2). When
         * `properties` carries the lifecycle key, that key is moved through the
         * `moveStatus` door with this as `expectedFrom`: an agent acting on a
         * stale value gets CONFLICT and NOTHING in the call is written.
         */
        expectedStatus: z.string().nullable().optional(),
        /** With a pause: what it waits on, and when the move happened (W4). */
        ...moveHoldInputShape,
        /**
         * The `updateEntities` call this write belongs to. Stamped on the
         * gate data, so the AUTO_APPROVED receipt carries it and a feed can
         * fold one batch into one line. Never changes the verdict.
         */
        batchId: z.string().uuid().optional(),
        /** When true, removes workspace scoping — entity becomes pod-wide (visible in all workspaces). */
        global: z.boolean().optional(),
        /**
         * The space a POD-WIDE record is filed for (its home, 0355): that
         * space's members, and a key limited to it, read it. Allowed only on
         * a pod-wide row (`workspaceId` null): a row stamped in a space is
         * moved instead (`moveToWorkspace`). Setting one needs a member who
         * may WRITE in that space (the rule `create`'s `homeWorkspaceId`
         * holds) and a key whose grant writes there; `null` clears it. An
         * agent's home (a widening: the space's members start reading the
         * record) is always reviewed. Finding a70f910f.
         */
        homeWorkspaceId: z.string().uuid().nullable().optional(),
        /** Workspace used for permission, audit, overlays, and side effects. */
        targetWorkspaceId: z.string().uuid().optional(),
        /**
         * Host-stamped framed-view identity (NOT a trust assertion). Trust is
         * re-resolved server-side via `resolveViewTrust()`. See `create`'s
         * `viewContext` for the full security contract. Absent → legacy behavior.
         */
        viewContext: z
          .object({
            viewId: z.string().uuid().optional(),
            typeKey: z.string().optional(),
          })
          .optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      // Decode an agent's XML-escaped title once, before it reaches the
      // proposal's stored `data.title` or the eventual update — see
      // `entities/create.ts` for the full rationale (same seam, update side).
      if (input.title) input.title = decodeHtmlEntities(input.title);
      const correlationId = randomUUID();

      // PROPOSE-TIME VALIDATION: reject an update against a NONEXISTENT entity
      // up front. Previously a missing target sailed past the gate and only blew
      // up at approval with a raw 500 "Entity not found" — a proposal that can
      // never materialize. Check existence BEFORE checkPermissionOrPropose so the
      // caller gets an immediate NOT_FOUND instead of a doomed proposal.
      const existing = await db.query.entities.findFirst({
        where: and(
          eq(entities.id, input.id),
          isNull(entities.deletedAt),
          or(
            entityWriteVisibleWhere(ctx.userId),
            // A lead or a client, from a space that uses it.
            await workedOnWhere(ctx.userId, "record.correct"),
            // An opt-out is noted wherever they reach the person and may edit.
            isDoNotContactSetWrite(input)
              ? reachedForOptOut(ctx.userId)
              : undefined
          )
        ),
        columns: {
          id: true,
          userId: true,
          workspaceId: true,
          type: true,
          documentId: true,
          profileId: true,
          // `sourceFileDocumentId` tells a source file from a body.
          properties: true,
          homeWorkspaceId: true,
        },
      });
      if (!existing) {
        const readOnly = await readOnlyRecordReason(input.id, ctx.userId);
        if (readOnly)
          throw new TRPCError({ code: "FORBIDDEN", message: readOnly });
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Entity not found: ${input.id}`,
        });
      }
      // HOME (finding a70f910f): validated BEFORE the permission check, so a
      // proposal never carries a home the proposer could not set. Only a
      // pod-wide row has a home; one stamped in a space moves instead.
      if (input.homeWorkspaceId !== undefined) {
        if (existing.workspaceId !== null || input.global === true) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "Only a pod-wide record has a home space. This one lives in a space: move it to another space instead.",
          });
        }
        if (input.homeWorkspaceId !== null) {
          const homeMembership = await getWorkspaceMembership(
            await getDb(),
            input.homeWorkspaceId,
            ctx.userId
          );
          if (!homeMembership || !isSpaceWriteRole(homeMembership.role)) {
            throw new TRPCError({
              code: "FORBIDDEN",
              message:
                "Only a member who can write in a space can file a record for it",
            });
          }
        }
      }
      const homeChange =
        input.homeWorkspaceId !== undefined &&
        input.homeWorkspaceId !== (existing.homeWorkspaceId ?? null);
      // `properties.content` is the entity's inline body, and no update files
      // a question: an agent's new inline body holding a question DEFINITION
      // is refused here, before the gate, so no proposal carries it raw (at
      // approval, one filed before this is refused the same way). The same
      // guard as create (`ask-definition-guard.ts`); the body door's sentence
      // names the doors that file it. Only a body that CHANGES is the
      // agent's: one sent back as it already is (the whole `properties`
      // object returned to change another key) keeps what a person wrote.
      const inlineBody = (input.properties as { content?: unknown } | undefined)
        ?.content;
      const storedBody = (existing.properties as { content?: unknown } | null)
        ?.content;
      if (typeof inlineBody === "string" && inlineBody !== storedBody) {
        assertNoUnfiledAskDefinition(
          [inlineBody],
          input.agentUserId ??
            ctx.agentUserId ??
            getActingAgentUserId() ??
            null,
          ctx.governanceProposalId ? "approval" : "write",
          "body",
          // An ask block the new body carries back unchanged is left alone.
          {
            unchanged: unchangedAskBlocks(
              typeof storedBody === "string" ? storedBody : "",
              inlineBody
            ),
          }
        );
      }
      // Repointing the body is validated BEFORE the permission check, so a
      // proposal can never carry an unchecked document id either.
      let attachedDocumentAuthor: string | null = null;
      if (input.documentId && input.documentId !== existing.documentId) {
        await assertBodyNotReplacedSilently({
          entity: existing,
          replaceBody: input.replaceBody,
        });
        ({ agentUserId: attachedDocumentAuthor } =
          await assertDocumentAttachable(
            ctx.userId,
            existing,
            input.documentId,
            { aiWrite: isAiWriteRequest(input) }
          ));
      }

      // KIND CHANGE (c-kind-convert): the target kind must resolve NOW, the
      // same way the repository will resolve it at write time. Unchecked, an
      // unknown slug was filed as a proposal and, once approved, silently
      // changed nothing — the entity kept its kind under an "applied" receipt.
      if (
        input.profileSlug !== undefined &&
        input.profileSlug !== existing.type &&
        !(await new ProfileResolutionService(db).resolveProfile(
          input.profileSlug,
          ctx.userId,
          existing.workspaceId ?? ""
        ))
      ) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `No kind "${input.profileSlug}" resolves for this entity — list the kinds with synap_list_profiles.`,
        });
      }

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

      const placementWorkspaceId = input.global ? null : existing.workspaceId;
      const overlayWorkspaceId =
        input.targetWorkspaceId ??
        ctx.workspaceId ??
        existing.workspaceId ??
        null;
      const governanceWorkspaceId = existing.workspaceId ?? overlayWorkspaceId;
      // A home filed for a space is a write INTO that space's view: the gate
      // decides there (as `create`'s `homeWorkspaceId` does).
      const permWorkspaceId =
        existing.workspaceId ?? input.homeWorkspaceId ?? governanceWorkspaceId;

      // Resolve framed-view trust SERVER-SIDE (never from the request body).
      const issuer = input.viewContext
        ? await resolveViewTrust(
            input.viewContext,
            ctx.userId,
            overlayWorkspaceId
          )
        : undefined;

      // LIFECYCLE SPLIT (work model L2). The lifecycle key is the kind's
      // status: its columns are the truth and `properties[slug]` only the read
      // projection, so it is MOVED through the one door (`moveStatus`:
      // compare-and-set, the lifecycle governance floor, the transition event),
      // never patched here. It goes FIRST: a stale move (CONFLICT) rejects the
      // whole call before anything else is written. A re-typed entity
      // (`profileSlug`) re-derives its columns in the repository instead.
      let statusMove: MoveStatusResult | undefined;
      let moveFactsNotice: { notice?: string } = {};
      const lifecycleSlug =
        existing.profileId && input.profileSlug === undefined
          ? (
              await new ProfileResolutionService(db).getEffectiveLifecycle(
                existing.profileId,
                overlayWorkspaceId
              )
            )?.propertySlug
          : undefined;
      if (lifecycleSlug && input.deleteProperties?.includes(lifecycleSlug)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `"${lifecycleSlug}" is this record's status; move it to another status instead of deleting it.`,
        });
      }
      // COMPUTED FIELDS (0620): refused here, before the gate, so an agent's
      // write to one is answered at once and never filed as a proposal. The
      // repository refuses it again (the floor every writer reaches).
      if (existing.profileId && input.profileSlug === undefined) {
        try {
          assertNoDerivedWrite(
            derivedFieldsOf(
              await new ProfileResolutionService(db).getEffectiveProperties(
                existing.profileId,
                overlayWorkspaceId
              )
            ),
            input,
            (existing.properties as Record<string, unknown> | null) ?? {}
          );
        } catch (error) {
          if (error instanceof DerivedFieldWriteError)
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: error.message,
              cause: error,
            });
          throw error;
        }
      }
      // WHOSE FIELDS. A record kept in a space is its writers' to change: the
      // gate below asks the caller's role there. A pod-wide record has no space
      // to ask, and moving a record out to pod-wide takes it from the space's
      // people: both stay its owner's, said here in words, before anything is
      // written (its status has its own door). An AI is told the same: a request
      // would wait for nobody who can say yes to it.
      const own = await isOwnRecord(existing, ctx.userId);
      const ownersOnly =
        !own &&
        (existing.workspaceId === null || input.global === true) &&
        (input.title !== undefined ||
          input.description !== undefined ||
          input.documentId !== undefined ||
          input.profileSlug !== undefined ||
          input.homeWorkspaceId !== undefined ||
          input.global === true ||
          (input.deleteProperties?.length ?? 0) > 0 ||
          Object.keys(input.properties ?? {}).some((k) => k !== lifecycleSlug));
      // "Do not contact" only stops messages: it holds at once, and the record
      // says who noted it and when. What was already noted stays the owner's.
      const notesOptOut =
        ownersOnly &&
        existing.type === "person" &&
        isDoNotContactSetWrite(input) &&
        !replacesDoNotContactEvidence(existing.properties, input) &&
        (await maySetOptOut(existing, ctx.userId));
      if (notesOptOut && !isDoNotContactSet(existing.properties)) {
        const known = (existing.properties ?? {}) as Record<string, unknown>;
        const given = input.properties?.[DO_NOT_CONTACT_REASON_PROPERTY];
        const by = `noted by ${await personNameOf(ctx.userId)}`;
        input.properties = {
          ...input.properties,
          ...(known[DO_NOT_CONTACT_REASON_PROPERTY]
            ? {}
            : {
                [DO_NOT_CONTACT_REASON_PROPERTY]:
                  typeof given === "string" && given.trim()
                    ? `${given.trim()} (${by})`
                    : `${by[0]!.toUpperCase()}${by.slice(1)}`,
              }),
          ...(known[DO_NOT_CONTACT_SINCE_PROPERTY] ||
          input.properties?.[DO_NOT_CONTACT_SINCE_PROPERTY]
            ? {}
            : {
                [DO_NOT_CONTACT_SINCE_PROPERTY]: todayInTimeZone(
                  await personTimeZone(db, ctx.userId)
                ),
              }),
        };
      }
      const act = touchesOptOut(input)
        ? "record.opt_out_lift"
        : "record.change";
      const byRole =
        ownersOnly && !notesOptOut && (await podRoleMay(ctx.userId, act));
      // A lead or a client is corrected from a space that uses it, and that
      // space decides. The rest of it stays its owner's.
      const workedFrom =
        ownersOnly && !notesOptOut && !byRole
          ? await spaceToWorkFrom(
              existing.id,
              ctx.userId,
              "record.correct",
              ctx.workspaceId ?? null
            )
          : null;
      if (ownersOnly && !notesOptOut && !byRole && !workedFrom)
        throw await ownerDecidesError(existing, ctx.userId);
      if (workedFrom && !isCorrection(input))
        throw new TRPCError({
          code: "FORBIDDEN",
          message: await ownerKeepsMessage(existing, ctx.userId),
        });
      if (
        lifecycleSlug &&
        input.properties &&
        Object.prototype.hasOwnProperty.call(input.properties, lifecycleSlug)
      ) {
        const { [lifecycleSlug]: to, ...rest } = input.properties;
        input.properties = Object.keys(rest).length > 0 ? rest : undefined;
        if (typeof to !== "string" || to === "") {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `"${lifecycleSlug}" is this record's status and needs one of its status values.`,
          });
        }
        const mover = statusMoveActorFor(ctx, input);
        statusMove = await moveStatus({
          entityId: input.id,
          to,
          expectedFrom: input.expectedStatus,
          actor: mover.actor,
          approvedProposalId: mover.approvedProposalId,
          sessionId: ctx.sessionId ?? null,
          reason: input.reasoning ?? null,
          workspaceId: overlayWorkspaceId,
          forcePropose: input.forcePropose,
          ...moveHoldArgs(input),
        });
        // A move that found the thing already there records no hold or time:
        // said back, never silently dropped.
        moveFactsNotice =
          statusMove.status === "unchanged" && (input.hold || input.occurredAt)
            ? { notice: MOVE_FACTS_IGNORED_NOTICE }
            : {};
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
        const nothingElse =
          input.title === undefined &&
          input.description === undefined &&
          input.documentId === undefined &&
          input.properties === undefined &&
          !input.deleteProperties?.length &&
          input.global !== true &&
          input.homeWorkspaceId === undefined;
        if (nothingElse) {
          if (statusMove.status === "proposed") {
            return {
              status: "proposed",
              message: proposedMessageFor(
                statusMove.proposalType,
                "Status change proposed for review"
              ),
              proposalId: statusMove.proposalId,
              proposalType: statusMove.proposalType,
              reviewUrl: statusMove.reviewUrl,
              statusMove,
            };
          }
          const [after] = await db
            .select({
              title: entities.title,
              preview: entities.preview,
              properties: entities.properties,
              documentId: entities.documentId,
            })
            .from(entities)
            .where(eq(entities.id, input.id))
            .limit(1);
          return {
            status: "updated",
            message: "Entity updated",
            written: after,
            statusMove,
            ...moveFactsNotice,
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

      // 1. Emit .requested event
      const requestedEvent = await auditLog({
        subjectType: "entity",
        action: "update",
        phase: "requested",
        subjectId: input.id,
        userId: ctx.userId,
        agentUserId: input.agentUserId,
        workspaceId: governanceWorkspaceId,
        correlationId,
        data: {
          title: input.title,
          description: input.description,
          properties: input.properties,
          documentId: input.documentId,
          profileSlug: input.profileSlug,
          ...(input.homeWorkspaceId !== undefined
            ? { homeWorkspaceId: input.homeWorkspaceId }
            : {}),
        },
      });

      // Scope/identity-bearing edits are NOT field patches: promoting a
      // workspace entity to pod-wide (global) or changing its profile TYPE
      // changes the record's visibility/identity. These must ALWAYS be reviewed,
      // even when entity.update otherwise auto-approves — so force a proposal.
      const promotesToGlobal =
        input.global === true && existing.workspaceId !== null;
      const changesProfileType =
        input.profileSlug !== undefined && input.profileSlug !== existing.type;
      // An AI write that points the body at a document is reviewed (FB1020
      // review M2). A body follows its entity on the read floors, so the
      // attach hands the document to everyone who reads the entity — a scope
      // change, which an agent never auto-applies, even onto an entity with
      // no body yet and even from the entity's own space (exposure edges and
      // pod-wide shares reach further than the space). ONE exception: a
      // FIRST attach of a document this same agent wrote (`synap_create_
      // document({ entityId })`, a merge's recovered body) hands over nothing
      // of the person's — the agent could have written that text onto the
      // entity directly. A replacement also detaches the old body (B9g), so
      // it is always reviewed. Clearing the body (`documentId: null`) hands
      // nothing out and stays on the ordinary lane.
      const agentAttachesOwnDocument =
        !!input.agentUserId &&
        attachedDocumentAuthor === input.agentUserId &&
        !existing.documentId;
      const aiAttachesBody =
        isAiWriteRequest(input) &&
        !!input.documentId &&
        input.documentId !== existing.documentId &&
        !agentAttachesOwnDocument;
      // An AI write that files a pod-wide record for a space widens who
      // reads it (that space's members): a scope change, always reviewed.
      // Clearing a home narrows and stays on the ordinary lane.
      const aiHomesRecord =
        isAiWriteRequest(input) && homeChange && input.homeWorkspaceId !== null;
      // A pod app's LinkedIn profile for a pod-wide lead it reaches through a
      // role (decision 3632f045): checked in that role's space and ALWAYS
      // proposed (utils/reach-field-grant.ts). Every other own field of a
      // pod-wide record stays judged pod scope.
      const reachPatch = isReachFieldPatch(input);
      // An opt-out the app records (CNIL): a patch that only SETS the
      // person's do-not-contact flag reaches the pod-wide person through the
      // same role rule, and the gate APPLIES it (a de-escalation,
      // `isDoNotContactSetWrite`), never proposes it.
      const doNotContactSet =
        existing.type === "person" && isDoNotContactSetWrite(input);
      const reachSpace =
        reachPatch || doNotContactSet
          ? await reachFieldGrantSpace({
              entityId: input.id,
              kind: existing.type,
              storedWorkspaceId: existing.workspaceId,
            })
          : null;
      // Lifting an opt-out is the person's: an app (any key's grant, the
      // person's own token through it included) or an agent CLEARING the flag,
      // or removing its reason or date, files a proposal the person approves
      // in their pod. Signed in, or replaying their approval, they apply it.
      // Replacing the reason or date of an opt-out in force is the same: the
      // app may ask, the person approves (finding 6d7af9b9). Setting them the
      // first time stays direct.
      const appOrAgentChangesOptOut =
        (clearsDoNotContact(input) ||
          replacesDoNotContactEvidence(existing.properties, input)) &&
        (isAiWriteRequest(input) || getRequestGrant() !== undefined);
      const forcePropose =
        promotesToGlobal ||
        changesProfileType ||
        aiAttachesBody ||
        aiHomesRecord ||
        (reachPatch && reachSpace !== null) ||
        appOrAgentChangesOptOut ||
        // Allowed by a role, an AI still asks its person.
        ((byRole || workedFrom !== null) && isAiWriteRequest(input)) ||
        (input.forcePropose === true && !notesOptOut);

      // A promotion to pod-wide lands the row pod-wide: the key's grant must
      // allow writing there too, not only where the row lives today (S7).
      if (promotesToGlobal) {
        await assertKeyMayWrite({
          subjectType: "entity",
          action: "update",
          workspaceId: null,
          data: { id: input.id },
        });
      }
      // A home lands the row in that space's view: the key's grant must allow
      // writing there too (a key limited to one space homes nothing elsewhere).
      if (input.homeWorkspaceId) {
        await assertKeyMayWrite({
          subjectType: "entity",
          action: "update",
          workspaceId: input.homeWorkspaceId,
          data: { id: input.id },
        });
      }

      // 2. Permission check
      const perm = await checkPermissionOrPropose({
        userId: ctx.userId,
        agentUserId: input.agentUserId,
        workspaceId:
          reachSpace ?? workedFrom ?? (notesOptOut ? null : permWorkspaceId),
        // The key's grant is checked on the row's own workspace: a pod-wide
        // entity is pod-scope, never the caller's lens (S7); a reach-field
        // patch in the space whose role reaches it (above), a lead or client
        // corrected by somebody else in the space they work on it from.
        grantWorkspaceId: reachSpace ?? existing.workspaceId ?? workedFrom,
        subjectType: "entity",
        action: "update",
        source: input.source,
        issuer,
        forcePropose,
        // Words only: a home space filed by an AI changes where the record
        // shows, not what it is. A kind change keeps the generic reason.
        ...(aiHomesRecord && !changesProfileType && !appOrAgentChangesOptOut
          ? { forcedForMemberReason: "HOME_SPACE_CHANGE" }
          : {}),
        reasoning: input.reasoning,
        correlationId,
        requestedEventId: requestedEvent?.id,
        sessionId: ctx.sessionId ?? undefined,
        data: {
          id: input.id,
          title: input.title,
          description: input.description,
          properties: input.properties,
          deleteProperties: input.deleteProperties,
          documentId: input.documentId,
          // Approval replays the write through this procedure, and the body
          // guard refuses a replacement without it (B9g: a proposed attach
          // used to approve and change nothing).
          ...(input.replaceBody ? { replaceBody: true } : {}),
          profileSlug: input.profileSlug,
          // Approval replays the write through this procedure: the home rides
          // with it, or an approved home would change nothing.
          ...(input.homeWorkspaceId !== undefined
            ? { homeWorkspaceId: input.homeWorkspaceId }
            : {}),
          ...(input.batchId ? { batchId: input.batchId } : {}),
        },
      });

      if ("denied" in perm && perm.denied) {
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      }
      if ("proposalId" in perm) {
        return {
          status: "proposed",
          message: proposedMessageFor(
            perm.proposalType,
            "Update proposed for review"
          ),
          proposalId: perm.proposalId,
          proposalType: perm.proposalType,
          reviewUrl: perm.reviewUrl,
          // KEPT on today's held-writes pack: replayed once it is approved.
          ...(perm.deferred
            ? { deferred: true as const, ref: perm.deferredRef }
            : {}),
          ...(statusMove ? { statusMove } : {}),
          ...moveFactsNotice,
        };
      }

      // 3. Materialize — inline DB write (auto-approved)
      const database = await getDb();
      // The repository's echo goes through the shared singleton (its hooks
      // are the realtime, SSE and peer-sync push), held to the commit by
      // `commitEntityWrite` below.

      // Snapshot old properties for relation sync (before update)
      let oldEntity:
        | { profileId: string | null; properties: unknown; type: string | null }
        | undefined;
      if (input.properties || input.deleteProperties?.length) {
        oldEntity = await database.query.entities.findFirst({
          where: eq(entities.id, input.id),
          columns: { profileId: true, properties: true, type: true },
        });
      }

      // Undo record for an AUTO-APPROVED write: its receipt was minted by the
      // gate above, BEFORE this write, so the apply-time before/after is only
      // knowable here. (An approved proposal's executor stamps its own row.)
      // The snapshot carries the body link, so a `documentId` change is undone
      // too: the previous body comes back (B9g).
      const receiptId =
        "granted" in perm ? perm.autoApprovedProposalId : undefined;
      const undoBefore = receiptId
        ? await readEntityUndoSnapshot(database, input.id)
        : null;

      // Compute changed properties before emit so automation triggers can filter on them
      const changedProperties: Record<string, unknown> = {};
      // The value each changed key held BEFORE this write — `null` when the
      // key did not exist. Emitted as flat `previous.<k>` keys beside the
      // `changed.<k>` flags, so a rule can say "status became X" exactly and
      // "status left Y" at all (the matcher sees one payload, never the row).
      const previousProperties: Record<string, unknown> = {};
      if ((input.properties || input.deleteProperties?.length) && oldEntity) {
        const oldProps =
          (oldEntity.properties as Record<string, unknown>) ?? {};
        // Apply deletions then merge new values, mirroring EntityRepository.update
        const afterDeletions = { ...oldProps };
        for (const key of input.deleteProperties ?? []) {
          delete afterDeletions[key];
        }
        const mergedProps = { ...afterDeletions, ...(input.properties ?? {}) };
        for (const key of new Set([
          ...Object.keys(oldProps),
          ...Object.keys(mergedProps),
        ])) {
          if (
            JSON.stringify(oldProps[key]) !== JSON.stringify(mergedProps[key])
          ) {
            changedProperties[key] = mergedProps[key];
            previousProperties[key] = oldProps[key] ?? null;
          }
        }
      }

      // THE FACT (durable events E-gamma): owed in the update's own
      // transaction, its echo the one `events` row (`entityFactReceipt`).
      // Session-scoped (a lifecycle update inside a session fires the
      // playbook's `member_of` automations); governed by the auto-approve
      // receipt, else the composite caller's proposal, as entities.create.
      // The fan-out data is the automation-visible shape (changed keys,
      // `changed.<k>` flags, `previous.<k>` values); the row keeps the
      // record, as the audit row kept none of it.
      const factProposalId =
        ("granted" in perm ? perm.autoApprovedProposalId : undefined) ??
        ctx.governanceProposalId;
      const factOrigin = await resolveFanOutOrigin({
        origin: ctx.origin,
        proposalId: factProposalId,
        subjectType: "entity",
      });
      // The agent behind the write, resolved as entities.create does: the
      // fact and its one row name it (and flag it, `isAgent`), so an
      // agent key's update counts toward the daily write ceiling.
      const actingAgentUserId =
        input.agentUserId ?? ctx.agentUserId ?? getActingAgentUserId();
      // The space the fact names (THE rule, `entityFactWorkspaceId`, as its
      // create's), from the row as this write leaves it: a row in a space
      // keeps naming it (`global` moves it out, homed in that same space); a
      // pod-wide row names its home, the one this write sets if it sets one.
      // Never the caller's lens: a homed record updated from another lens
      // (or none) named that lens, so its space's timeline missed it, and an
      // owner-only record's facts showed to the lens's members. Its trigger
      // hop still routes on the lens (`routeWorkspaceId` below).
      const factWorkspaceId = entityFactWorkspaceId({
        workspaceId: existing.workspaceId,
        homeWorkspaceId:
          input.homeWorkspaceId !== undefined
            ? input.homeWorkspaceId
            : existing.homeWorkspaceId,
      });
      const fact = entityFactReceipt({
        workspaceId: factWorkspaceId,
        sessionId: ctx.sessionId ?? null,
        agentUserId: actingAgentUserId,
        proposalId: factProposalId,
        correlationId,
      });
      const updateFactData: Record<string, unknown> = {
        ...(homeChange
          ? {
              homeWorkspaceId: input.homeWorkspaceId,
              "previous.homeWorkspaceId": existing.homeWorkspaceId ?? null,
            }
          : {}),
        ...(Object.keys(changedProperties).length > 0
          ? {
              changedKeys: Object.keys(changedProperties),
              ...Object.fromEntries(
                Object.keys(changedProperties).map((k) => [
                  `changed.${k}`,
                  true,
                ])
              ),
              ...Object.fromEntries(
                Object.keys(changedProperties).map((k) => [
                  `previous.${k}`,
                  previousProperties[k],
                ])
              ),
              ...changedProperties,
            }
          : {}),
      };

      const {
        result: { written, writtenHome, owedUpdate },
        afterCommit: updatedEcho,
      } = await commitEntityWrite(database, async (tx, events) => {
        const row = await new EntityRepository(
          tx as unknown as typeof database,
          events
        ).update(
          input.id,
          {
            title: input.title || undefined,
            preview: input.description || undefined,
            documentId: input.documentId,
            properties: input.properties || undefined,
            deleteProperties: input.deleteProperties,
            profileSlug: input.profileSlug || undefined,
            // Thread the workspace lens so overlay props validate/index correctly
            workspaceId: overlayWorkspaceId,
          },
          ctx.userId,
          fact,
          // Granted above in the record's own space (`permWorkspaceId`).
          {
            spaceId: existing.workspaceId,
            ...(own || notesOptOut || byRole || workedFrom
              ? { ofOwner: existing.userId }
              : {}),
          }
        );

        // 3a. The home (finding a70f910f), checked above: a pod-wide row
        // only. The `workspace_id IS NULL` guard holds it if the row moved
        // meanwhile. In the write's transaction, BEFORE the owe: a CONFLICT
        // rolls the update and its fact (which names the home) back.
        let home: { homeWorkspaceId?: string | null } = {};
        if (input.homeWorkspaceId !== undefined) {
          const [homed] = await tx
            .update(entities)
            .set({ homeWorkspaceId: input.homeWorkspaceId })
            .where(and(eq(entities.id, input.id), isNull(entities.workspaceId)))
            .returning({ homeWorkspaceId: entities.homeWorkspaceId });
          if (!homed) {
            throw new TRPCError({
              code: "CONFLICT",
              message:
                "This record moved into a space while the home was being set; nothing about its home was written.",
            });
          }
          home = { homeWorkspaceId: homed.homeWorkspaceId ?? null };
        }

        // 3b. Persist explicit global placement changes after the
        // content/property update, in the same transaction. `targetWorkspaceId`
        // is a validation/overlay lens for legacy callers, not an entity move
        // operation. Moving between workspaces should stay explicit.
        if (input.global === true && existing.workspaceId !== null) {
          await tx
            .update(entities)
            .set({
              workspaceId: placementWorkspaceId,
              // Moving OUT to pod-wide: the space it leaves becomes its home
              // (0355), so that space's members keep reading it.
              homeWorkspaceId: existing.workspaceId,
            })
            .where(eq(entities.id, input.id));
        }

        const owed = await oweEvent(tx, {
          ...owedOfReceipt(fact),
          sessionId: fact.sessionId ?? ctx.sessionId ?? null,
          subjectType: "entity",
          action: "update",
          subjectId: input.id,
          userId: ctx.userId,
          workspaceId: factWorkspaceId,
          routeWorkspaceId: factWorkspaceId ?? governanceWorkspaceId,
          ...(factOrigin ? { origin: factOrigin } : {}),
          data: {
            profileSlug: input.profileSlug ?? oldEntity?.type ?? undefined,
            ...updateFactData,
          },
          delivery: "full",
        });
        return { written: row, writtenHome: home, owedUpdate: owed };
      }).catch((err: unknown) => {
        // It was there when the door read it: moved or deleted since.
        if (err instanceof Error && err.message === "Entity not found")
          throw changedMeanwhileError();
        throw err;
      });
      // Committed: the held echo (the fact's one `events` row, and the
      // Socket.IO / SSE / peer-sync push) goes out now.
      await updatedEcho();

      const unmodeled = unmodeledOfPatch(written.unmodeled, input.properties);

      if (receiptId && undoBefore) {
        // Best-effort: the write is committed; a failed stamp leaves the
        // receipt unstamped (revert then fails loud), never fails the write.
        try {
          await stampEntityUpdate({
            proposalId: receiptId,
            entityId: input.id,
            before: undoBefore,
            after: { ...written, ...writtenHome },
            database,
          });
        } catch (err) {
          logger.error(
            { err, proposalId: receiptId, entityId: input.id },
            "[entities.update] undo record NOT stamped on the auto-approve receipt — this write cannot be undone"
          );
        }
      }

      // The entity changed, by whichever writer reached this door: an agent's
      // pending update of fields it now already holds would change nothing when
      // approved. Retired by the ONE retire rule (fact `entity_updated`), never
      // the proposal whose approval made this very write. Best-effort: the
      // write is committed.
      // Only a write of title / properties / deleteProperties can satisfy one.
      try {
        const touched =
          input.title !== undefined ||
          input.properties !== undefined ||
          (input.deleteProperties?.length ?? 0) > 0;
        const expired = touched
          ? await retireProposalsSatisfiedBy(
              {
                kind: "entity_updated",
                entityId: input.id,
                landedByProposalId: factProposalId ?? null,
              },
              database
            )
          : [];
        if (expired.length) markProposalNotificationsActioned(expired);
      } catch (err) {
        logger.warn(
          { err, entityId: input.id },
          "[entities.update] pending updates the entity now satisfies were not retired"
        );
      }

      // 3c. Auto-sync entity_id properties → relations (non-blocking)
      if (input.properties && oldEntity?.profileId) {
        const oldProps =
          (oldEntity.properties as Record<string, unknown>) ?? {};
        const newProps = { ...oldProps, ...input.properties };
        syncPropertyToRelations(
          input.id,
          oldEntity.profileId,
          governanceWorkspaceId,
          ctx.userId,
          oldProps,
          newProps
        ).catch((err) => {
          logger.warn(
            { err },
            "[entities.update] Property→relation sync failed"
          );
        });

        // 3d. Auto-register identity signals (email/phone/url/handle) — non-blocking.
        // Only when a signal-relevant key actually changed, so an unrelated
        // property edit doesn't re-scan + re-write signals every time.
        const changedKeys = new Set(Object.keys(input.properties));
        const touchedIdentityKey = Object.values(
          IDENTITY_SIGNAL_PROPERTY_KEYS
        ).some((keys) => keys.some((k) => changedKeys.has(k)));
        if (touchedIdentityKey) {
          const signals = extractIdentitySignals(newProps);
          if (signals.length > 0) {
            runSignalWrite(() =>
              registerIdentitySignals(
                database,
                input.id,
                signals,
                "entities.update"
              ).catch((err) => {
                logger.warn(
                  { err },
                  "[entities.update] Identity signal registration failed"
                );
              })
            );
          }
        }
      }

      // 4. Deliver the fact owed with the update (its one `events` row is the
      // echo flushed above), where the older emit ran. A throw before this
      // line leaves it owed: the outbox sweeper delivers it.
      await dispatchOwed(owedUpdate);

      // Dispatch webhooks for entity property updates (fire-and-forget, non-blocking)
      if (input.properties && oldEntity) {
        if (Object.keys(changedProperties).length > 0) {
          dispatchWebhooksForEvent(
            "entity.update.completed",
            {
              entityId: input.id,
              entityType: oldEntity.type,
              workspaceId: governanceWorkspaceId,
              changedProperties,
            },
            { kind: "entity", entityId: input.id }
          );
        }
      }

      // Dispatch entity embedding job (non-blocking — only if searchable fields changed).
      // Debounce: rapid successive edits to the SAME entity collapse into one
      // queued embedding job via pg-boss singleton throttling (singletonKey =
      // entity id, throttled over a short window) so a burst of keystroke-level
      // updates doesn't fire one embedding LLM call each.
      if (input.title !== undefined || input.description !== undefined) {
        try {
          await getBoss().send(
            "entity-embedding",
            {
              entityId: input.id,
              title: input.title,
              preview: input.description,
              userId: ctx.userId,
              action: "update",
            },
            {
              singletonKey: `entity-embedding:${input.id}`,
              singletonSeconds: 30,
            }
          );
        } catch (err) {
          logger.warn(
            { err },
            "[entities.update] Failed to queue embedding job"
          );
        }
      }

      return {
        status: "updated",
        message: "Entity updated",
        // The lifecycle part of this call, when it carried the status key
        // (moved / unchanged / proposed — see LIFECYCLE SPLIT above).
        ...(statusMove ? { statusMove } : {}),
        ...moveFactsNotice,
        // The row as THIS write left it — what an approval's undo stamp
        // records as `after`, read from the write itself so a concurrent edit
        // landing just after it is never recorded as this write's change.
        written: {
          title: written.title,
          preview: written.preview,
          properties: written.properties,
          documentId: written.documentId ?? null,
          ...writtenHome,
        },
        // Keys of THIS patch the kind does not model (finding c161fd43):
        // stored verbatim, never reported as landed. Only when there are some.
        ...(unmodeled.length ? { unmodeled } : {}),
      };
    }),
  /**
   * Update up to 500 records in ONE governed call (R1 batch writes). Each item
   * is written through `update` above or collected into ONE review pack — see
   * `services/entities/update-entities.ts`.
   */
  updateMany: podProcedure
    .input(
      UpdateEntitiesInputSchema.extend({
        agentUserId: z.string().uuid().optional(),
        source: z
          .enum(["user", "ai", "intelligence", "system", "agent", "extension"])
          .optional(),
      })
    )
    .mutation(({ input, ctx }) =>
      updateEntities({
        ctx,
        items: input.items,
        agentUserId: input.agentUserId,
        source: input.source,
        reasoning: input.reasoning,
        idempotencyKey: input.idempotencyKey,
        validate: input.validate,
      })
    ),
  delete: podProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        source: z
          .enum(["user", "ai", "intelligence", "system", "agent"])
          .optional(),
        reasoning: z.string().optional(),
        agentUserId: z.string().uuid().optional(),
        /**
         * Host-stamped framed-view identity (NOT a trust assertion), as on
         * `create` / `update`: trust is re-resolved server-side via
         * `resolveViewTrust()`, and an untrusted view's delete proposes
         * (clients audit F2). Absent → legacy behavior.
         */
        viewContext: z
          .object({
            viewId: z.string().uuid().optional(),
            typeKey: z.string().optional(),
          })
          .optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const correlationId = randomUUID();

      // PROPOSE-TIME VALIDATION: reject a delete against a NONEXISTENT (or
      // already-deleted) entity up front, so an agent never files a proposal that
      // can only fail at approval with a raw 500.
      const existing = await db.query.entities.findFirst({
        where: and(
          eq(entities.id, input.id),
          isNull(entities.deletedAt),
          entityWriteVisibleWhere(ctx.userId)
        ),
        columns: {
          id: true,
          userId: true,
          workspaceId: true,
          homeWorkspaceId: true,
          correlationId: true,
        },
      });
      if (!existing) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Entity not found: ${input.id}`,
        });
      }
      // In no space, no role decides: its owner does, or a pod admin.
      const asksFirst = await mayDecideOnRecord(
        existing,
        ctx.userId,
        "record.delete",
        isAiWriteRequest(input)
      );
      const governanceWorkspaceId = existing.workspaceId ?? null;
      // The space the fact names: THE rule (`entityFactWorkspaceId`), as its
      // create and updates, so a homed record's delete reads in its home and
      // an owner-only record's stays its owner's.
      const factWorkspaceId = entityFactWorkspaceId(existing);

      // Resolve framed-view trust SERVER-SIDE (never from the request body).
      const issuer = input.viewContext
        ? await resolveViewTrust(
            input.viewContext,
            ctx.userId,
            ctx.workspaceId ?? governanceWorkspaceId
          )
        : undefined;

      // 1. Emit .requested event
      const requestedEvent = await auditLog({
        subjectType: "entity",
        action: "delete",
        phase: "requested",
        subjectId: input.id,
        userId: ctx.userId,
        agentUserId: input.agentUserId,
        workspaceId: governanceWorkspaceId,
        correlationId,
        data: { id: input.id },
      });

      // 2. Permission check
      const perm = await checkPermissionOrPropose({
        userId: ctx.userId,
        agentUserId: input.agentUserId,
        workspaceId: governanceWorkspaceId,
        subjectType: "entity",
        action: "delete",
        source: input.source,
        issuer,
        forcePropose: asksFirst,
        reasoning: input.reasoning,
        correlationId,
        requestedEventId: requestedEvent?.id,
        data: { id: input.id },
      });

      if ("denied" in perm && perm.denied) {
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      }
      if ("proposalId" in perm) {
        return {
          status: "proposed",
          message: proposedMessageFor(
            perm.proposalType,
            "Deletion proposed for review"
          ),
          proposalId: perm.proposalId,
          proposalType: perm.proposalType,
          reviewUrl: perm.reviewUrl,
        };
      }

      // 3. Materialize — inline DB write (auto-approved)
      const database = await getDb();

      // B1 / soft-delete reversibility: this is a SOFT delete (sets `deletedAt`
      // below, "Keeping deleted rows preserves audit/proposal reversibility").
      // We DELIBERATELY do NOT delete the entity's document/storage here — a
      // restore must be able to recover the body. The old user-pref-gated
      // `entity.deleteDocument` cascade was removed: on a soft delete it would
      // have orphaned a restore (deleting the body of a still-restorable row).
      // The unconditional document→storage reverse-cascade (EntityBodyService
      // .deleteBody) fires only on the HARD/permanent delete paths
      // (`adminDelete` / `adminBatchDelete`).

      // Snapshot profileSlug before deletion for automation trigger filtering
      const [deletedEntityRow] = await database
        .select({ type: entities.type })
        .from(entities)
        .where(eq(entities.id, input.id))
        .limit(1);

      // Permission is already verified above — soft-delete by id only, no userId
      // filter. entityRepo.delete() restricts to creator (user_id=$userId) which
      // would silently no-op for workspace admins deleting others' entities.
      // Keeping deleted rows preserves audit/proposal reversibility.
      //
      // THE FACT (durable events E-gamma) is owed in the delete's own
      // transaction: the two commit together or not at all. Session-scoped
      // so playbook automations fire; the composite caller's proposal and
      // the sync origin as entities.create. `profileSlug` is fan-out only.
      const deleteOrigin = await resolveFanOutOrigin({
        origin: ctx.origin,
        proposalId: ctx.governanceProposalId,
        subjectType: "entity",
      });
      // The agent, resolved as entities.create does (the fact and its row
      // name it; the row flags it for the daily write ceiling).
      const deleteAgentUserId =
        input.agentUserId ?? ctx.agentUserId ?? getActingAgentUserId();
      const owedDelete = await database.transaction(async (tx) => {
        const [deleted] = await tx
          .update(entities)
          .set({ deletedAt: new Date(), updatedAt: new Date() })
          .where(
            and(
              eq(entities.id, input.id),
              isNull(entities.deletedAt),
              stillInSpace(existing.workspaceId)
            )
          )
          .returning({ id: entities.id });
        if (!deleted) throw changedMeanwhileError();
        return oweEvent(tx, {
          subjectType: "entity",
          action: "delete",
          subjectId: input.id,
          userId: ctx.userId,
          workspaceId: factWorkspaceId,
          agentUserId: deleteAgentUserId ?? null,
          sessionId: ctx.sessionId ?? null,
          ...(deleteOrigin ? { origin: deleteOrigin } : {}),
          data: { profileSlug: deletedEntityRow?.type ?? undefined },
          delivery: "full",
        });
      });

      // 4. The fact's one `events` row: the audit row, under the owed id (the
      // delivery adopts it), with the governance columns only it carries.
      // Its payload is unchanged (`profileSlug` stays on the fan-out).
      await auditLog({
        subjectType: "entity",
        action: "delete",
        phase: "completed",
        subjectId: input.id,
        userId: ctx.userId,
        agentUserId: deleteAgentUserId ?? undefined,
        workspaceId: factWorkspaceId,
        correlationId,
        sessionId: ctx.sessionId ?? null,
        proposalId: ctx.governanceProposalId,
        data: {},
        id: owedDelete.id,
        timestamp: owedDelete.at,
      });
      await dispatchOwed(owedDelete);

      // Feedback signal — a human deleted an entity the AI created (carries a
      // correlationId back to the decision that produced it). Best-effort:
      // never fail the delete over an audit-log hiccup.
      if (existing.correlationId) {
        await emitAiCorrection({
          action: "delete",
          userId: ctx.userId,
          subjectId: input.id,
          agentUserId: input.agentUserId,
          workspaceId: governanceWorkspaceId,
          data: {
            kind: AI_KIND.EXTRACT,
            entityId: input.id,
            correlationId: existing.correlationId,
          },
        });
      }

      return { status: "deleted", message: "Entity deleted" };
    }),

  /**
   * Undo a delete: clear the soft delete of an entity the caller may write.
   *
   * The inverse of `delete` above, through the same doors: the row is loaded on
   * the same write floor (`entityWriteVisibleWhere`), governance runs on THAT
   * row's workspace (never a request-supplied one) through
   * `checkPermissionOrPropose`, a framed view's trust is re-resolved server-side,
   * and the result has the same `{ status, message }` / proposed shape. An agent
   * restore proposes by default, as its delete does (`entity/restore` is a
   * disruptive door: undoing it is a delete, which an agent can only propose).
   *
   * What it restores is exactly what `delete` removed: `deletedAt` and nothing
   * else. Delete leaves the body document, the relations, the facets and the
   * project filing untouched, so clearing `deletedAt` finds them as they were
   * (the proposal revert's `restore-delete` does the same). A permanent
   * delete (`adminDelete`) removes the row, and then there is nothing left to
   * restore.
   *
   * Refusals carry `data.reasonCode` (`ENTITY_RESTORE_REASON_CODES`,
   * @synap-core/types/entities): `ENTITY_GONE` (NOT_FOUND) when no row the
   * caller may write has this id, `ENTITY_NOT_DELETED` (CONFLICT) when it is
   * live.
   */
  restore: podProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        source: z
          .enum(["user", "ai", "intelligence", "system", "agent"])
          .optional(),
        reasoning: z.string().optional(),
        agentUserId: z.string().uuid().optional(),
        /** As on `delete`: host-stamped, trust re-resolved server-side. */
        viewContext: z
          .object({
            viewId: z.string().uuid().optional(),
            typeKey: z.string().optional(),
          })
          .optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const correlationId = randomUUID();

      const existing = await db.query.entities.findFirst({
        where: and(
          eq(entities.id, input.id),
          entityWriteVisibleWhere(ctx.userId)
        ),
        columns: {
          id: true,
          userId: true,
          workspaceId: true,
          homeWorkspaceId: true,
          deletedAt: true,
          type: true,
        },
      });
      if (!existing) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Entity not found: ${input.id}. It was deleted permanently, or it is not yours to restore.`,
          cause: { reasonCode: ENTITY_RESTORE_REASON_CODES.gone },
        });
      }
      if (existing.deletedAt === null) {
        throw new TRPCError({
          code: "CONFLICT",
          message: "This entity is not deleted: there is nothing to restore.",
          cause: { reasonCode: ENTITY_RESTORE_REASON_CODES.notDeleted },
        });
      }
      // In no space, no role decides: its owner does, or a pod admin.
      const asksFirst = await mayDecideOnRecord(
        existing,
        ctx.userId,
        "record.restore",
        isAiWriteRequest(input)
      );
      const governanceWorkspaceId = existing.workspaceId ?? null;
      // The space the fact names: THE rule, as `delete` (above).
      const factWorkspaceId = entityFactWorkspaceId(existing);

      const issuer = input.viewContext
        ? await resolveViewTrust(
            input.viewContext,
            ctx.userId,
            ctx.workspaceId ?? governanceWorkspaceId
          )
        : undefined;

      const requestedEvent = await auditLog({
        subjectType: "entity",
        action: "restore",
        phase: "requested",
        subjectId: input.id,
        userId: ctx.userId,
        agentUserId: input.agentUserId,
        workspaceId: governanceWorkspaceId,
        correlationId,
        data: { id: input.id },
      });

      const perm = await checkPermissionOrPropose({
        userId: ctx.userId,
        agentUserId: input.agentUserId,
        workspaceId: governanceWorkspaceId,
        subjectType: "entity",
        action: "restore",
        source: input.source,
        issuer,
        forcePropose: asksFirst,
        reasoning: input.reasoning,
        correlationId,
        requestedEventId: requestedEvent?.id,
        data: { id: input.id },
      });

      if ("denied" in perm && perm.denied) {
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      }
      if ("proposalId" in perm) {
        return {
          status: "proposed",
          message: proposedMessageFor(
            perm.proposalType,
            "Restore proposed for review"
          ),
          proposalId: perm.proposalId,
          proposalType: perm.proposalType,
          reviewUrl: perm.reviewUrl,
        };
      }

      // Compare-and-set on `deletedAt`: a concurrent restore that won leaves
      // this one with 0 rows, refused like any restore of a live row. The
      // fact (durable events E-gamma) is owed in the same transaction, only
      // when a row was restored.
      const database = await getDb();
      const restoreOrigin = await resolveFanOutOrigin({
        origin: ctx.origin,
        proposalId: ctx.governanceProposalId,
        subjectType: "entity",
      });
      // The agent, resolved as entities.create does (as delete).
      const restoreAgentUserId =
        input.agentUserId ?? ctx.agentUserId ?? getActingAgentUserId();
      const { restored, owedRestore } = await database.transaction(
        async (tx) => {
          const rows = await tx
            .update(entities)
            .set({ deletedAt: null, updatedAt: new Date() })
            .where(
              and(
                eq(entities.id, input.id),
                isNotNull(entities.deletedAt),
                stillInSpace(existing.workspaceId)
              )
            )
            .returning({ id: entities.id });
          if (rows.length === 0) return { restored: rows, owedRestore: null };
          // The search reactor reads any action other than "delete" as an
          // upsert, so the row is indexed again.
          const owed = await oweEvent(tx, {
            subjectType: "entity",
            action: "restore",
            subjectId: input.id,
            userId: ctx.userId,
            workspaceId: factWorkspaceId,
            agentUserId: restoreAgentUserId ?? null,
            sessionId: ctx.sessionId ?? null,
            ...(restoreOrigin ? { origin: restoreOrigin } : {}),
            data: { profileSlug: existing.type ?? undefined },
            delivery: "full",
          });
          return { restored: rows, owedRestore: owed };
        }
      );
      if (!owedRestore) {
        throw new TRPCError({
          code: "CONFLICT",
          message: "This entity is not deleted: there is nothing to restore.",
          cause: { reasonCode: ENTITY_RESTORE_REASON_CODES.notDeleted },
        });
      }

      // The fact's one `events` row: the audit row under the owed id, as
      // delete.
      await auditLog({
        subjectType: "entity",
        action: "restore",
        phase: "completed",
        subjectId: input.id,
        userId: ctx.userId,
        agentUserId: restoreAgentUserId ?? undefined,
        workspaceId: factWorkspaceId,
        correlationId,
        sessionId: ctx.sessionId ?? null,
        proposalId: ctx.governanceProposalId,
        data: {},
        id: owedRestore.id,
        timestamp: owedRestore.at,
      });
      await dispatchOwed(owedRestore);

      return {
        status: "restored",
        message: "Entity restored",
        effect: {
          applied: "verified" as const,
          rows: restored.length,
          ids: restored.map((r) => r.id),
          subject: "entities",
        },
      };
    }),

  /**
   * Move entities to a different workspace — a governed operation distinct
   * from `update`'s `global` flag (which only promotes to pod-wide/null).
   *
   * Two-sided access check:
   *   - SOURCE: `checkPermissionOrPropose` gated on the entity's CURRENT
   *     workspaceId (mirrors `update`'s governance so agent callers get
   *     proposal-gated instead of blocked, per CLAUDE.md).
   *   - TARGET: moving an entity there is a write to that workspace too, so
   *     the destination is checked the way the gate checks the source
   *     (triage finding TF-1): the person must be an editor+ member
   *     (`assertWorkspaceWrite`); the calling key's grant must allow the
   *     write there (`grantWriteDenial`, refused, never proposed, as at the
   *     gate's rung 0 and as `update` checks a home or a promotion); and an
   *     acting agent the gate would not admit there (no membership, or a
   *     role short of write) does not move it: the move is PROPOSED to the
   *     person, whose approval replays it (executor `entity/update` with
   *     `toWorkspaceId`). A join is not filed: its replay would rerun the
   *     write as a field update and move nothing. The destination is never
   *     null here (`update`'s `global` path moves to pod-wide, S7).
   *
   * Best-effort per entity (mirrors `batchCreate`'s partial-success shape) —
   * one entity's not-found/denied/proposed outcome never blocks the others.
   */
  moveToWorkspace: podProcedure
    .input(
      z.object({
        entityIds: z.array(z.string().uuid()).min(1),
        workspaceId: z.string().uuid(),
        reason: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const database = await getDb();

      // Target-side gate: caller must be able to write INTO the destination
      // workspace. Membership check, not row-scoped (there is no row there yet).
      await assertWorkspaceWrite(database, ctx.userId, {
        workspaceId: input.workspaceId,
      });

      const moved: string[] = [];
      const proposed: Array<{ entityId: string; proposalId: string }> = [];
      const errors: Array<{ entityId: string; error: string }> = [];

      for (const entityId of input.entityIds) {
        try {
          const existing = await db.query.entities.findFirst({
            where: and(
              eq(entities.id, entityId),
              isNull(entities.deletedAt),
              entityWriteVisibleWhere(ctx.userId)
            ),
            columns: {
              id: true,
              userId: true,
              workspaceId: true,
              homeWorkspaceId: true,
              correlationId: true,
            },
          });
          if (!existing) {
            errors.push({ entityId, error: "Entity not found" });
            continue;
          }
          const fromWorkspaceId = existing.workspaceId;
          // An AI here is the one acting; an approval replays with none.
          const asksFirst = await mayDecideOnRecord(
            existing,
            ctx.userId,
            "record.move",
            Boolean(
              getActingAgentUserId() ||
              (ctx.agentUserId && !ctx.governanceProposalId)
            )
          );

          // No-op guard: the entity is already in the destination. Skip the
          // write AND — critically — the `ai_correction` emit. Emitting a
          // `kind:"route"` correction with fromWorkspaceId === toWorkspaceId
          // would tag the entity's AI decision as "corrected", dropping
          // routingAccuracy for a decision that was actually right — the exact
          // metric this feature exists to produce. Reachable via a batch move
          // that includes an entity already in the target. Count it as moved
          // (the caller's desired end-state holds) and move on.
          if (fromWorkspaceId === input.workspaceId) {
            moved.push(entityId);
            continue;
          }

          // The key's grant must allow writing this record in the
          // destination, not only where it lives today (TF-1).
          const targetDenial = await grantWriteDenial({
            subjectType: "entity",
            action: "update",
            workspaceId: input.workspaceId,
            data: { id: entityId },
          });
          if (targetDenial) {
            errors.push({ entityId, error: targetDenial });
            continue;
          }

          const correlationId = randomUUID();

          // 1. Emit .requested event
          const requestedEvent = await auditLog({
            subjectType: "entity",
            action: "move",
            phase: "requested",
            subjectId: entityId,
            userId: ctx.userId,
            workspaceId: fromWorkspaceId,
            correlationId,
            data: {
              fromWorkspaceId,
              toWorkspaceId: input.workspaceId,
              reason: input.reason,
            },
          });

          // 2. Source-side permission check — gated on the CURRENT workspace,
          // same governance ladder `update` uses (action mapped to "write" via
          // requiredPermissionFor("update"); "move" itself isn't a registered
          // action in @synap/governance-policy).
          const perm = await checkPermissionOrPropose({
            userId: ctx.userId,
            workspaceId: fromWorkspaceId,
            subjectType: "entity",
            action: "update",
            forcePropose: asksFirst,
            reasoning: input.reason,
            correlationId,
            requestedEventId: requestedEvent?.id,
            data: { id: entityId, toWorkspaceId: input.workspaceId },
          });

          if ("denied" in perm && perm.denied) {
            errors.push({ entityId, error: perm.reason });
            continue;
          }
          if ("proposalId" in perm) {
            proposed.push({
              entityId,
              proposalId: perm.proposalId,
            });
            continue;
          }
          // 3. Materialize — inline DB write (auto-approved)
          const [landed] = await database
            .update(entities)
            // Moving INTO a space: the row is that space's now, so it has no
            // home (0355 — a workspace row never carries one; CHECK).
            .set({ workspaceId: input.workspaceId, homeWorkspaceId: null })
            .where(
              and(
                eq(entities.id, entityId),
                isNull(entities.deletedAt),
                stillInSpace(fromWorkspaceId)
              )
            )
            .returning({ id: entities.id });
          if (!landed) throw changedMeanwhileError();

          // 4. Emit .completed event
          await auditLog({
            subjectType: "entity",
            action: "move",
            phase: "completed",
            subjectId: entityId,
            userId: ctx.userId,
            workspaceId: input.workspaceId,
            correlationId,
          });

          moved.push(entityId);

          // Feedback signal (PRIMARY) — a human moved an entity the AI
          // placed via a captured decision. Into the workspace the decision
          // SUGGESTED = a confirmation; anywhere else = a route correction.
          // Best-effort: never fail the move.
          if (existing.correlationId) {
            await emitRouteMoveFeedback({
              userId: ctx.userId,
              entityId,
              fromWorkspaceId,
              toWorkspaceId: input.workspaceId,
              correlationId: existing.correlationId,
            });
          }
        } catch (err) {
          errors.push({
            entityId,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }

      return { moved, proposed, errors };
    }),
  setEntityViewMode: workspaceProcedure
    .input(
      z.object({
        entityId: z.string().uuid(),
        mode: z.enum(["document", "bento"]),
      })
    )
    .mutation(async ({ input, ctx }) => {
      // Any workspace MEMBER may set the view mode (not just the creator) —
      // that part is deliberate. What was NOT deliberate: the previous lookup
      // was `or(eq(workspaceId, ctx.workspaceId), isNull(workspaceId))`, and
      // that `isNull` branch carried NO user term. A pod-personal row
      // (`workspace_id IS NULL`) belonging to ANOTHER user matched it, so any
      // authenticated user could pass a foreign entity id and mutate its
      // `systemData` — a cross-user WRITE, not merely a read.
      // `entityWriteVisibleWhere` is the canonical floor and applies the OWNER
      // condition to NULL-workspace rows. Same fix as the door below; the two
      // must not diverge again.
      const entity = await db.query.entities.findFirst({
        where: and(
          eq(entities.id, input.entityId),
          isNull(entities.deletedAt),
          entityWriteVisibleWhere(ctx.userId)
        ),
      });

      if (!entity) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Entity not found" });
      }
      await mayDecideOnRecord(entity, ctx.userId, "record.look");

      const currentSystemData =
        (entity.systemData as Record<string, unknown>) || {};
      let bentoViewId = currentSystemData.bentoViewId as string | undefined;

      // Create bento view on first switch to bento mode
      if (input.mode === "bento" && !bentoViewId) {
        // Look up workspace settings for a profile-specific bento template
        const workspace = await db.query.workspaces.findFirst({
          where: eq(workspaces.id, ctx.workspaceId as string),
        });

        const profileSlug = entity.type; // entity.type === profile slug
        const workspaceSettings =
          (workspace?.settings as Record<string, unknown>) ?? {};
        const profileTemplates =
          workspaceSettings.profileEntityBentoTemplates as
            Record<string, { blocks: unknown[] }> | undefined;

        // Level 1: profile-specific template from workspace settings
        // Level 2: built-in profile templates for common entity types
        // Level 3: generic 3-widget fallback
        const blocks = profileTemplates?.[profileSlug]?.blocks ??
          DEFAULT_ENTITY_BENTO_TEMPLATES[profileSlug] ?? [
            {
              id: "entity-header",
              kind: "widget",
              widgetType: "entity-header",
              pos: { x: 0, y: 0, w: 12, h: 2 },
            },
            {
              id: "entity-props",
              kind: "widget",
              widgetType: "entity-properties",
              pos: { x: 0, y: 2, w: 4, h: 6 },
            },
            {
              id: "entity-content",
              kind: "widget",
              widgetType: "entity-links",
              pos: { x: 4, y: 2, w: 8, h: 6 },
            },
          ];

        const newViewId = randomUUID();
        await db.insert(views).values({
          id: newViewId,
          workspaceId: ctx.workspaceId || null,
          userId: ctx.userId,
          type: "bento",
          category: "composite",
          name: `${entity.title || "Entity"} Dashboard`,
          config: { layout: "bento", blocks },
          metadata: {
            entityId: input.entityId,
            source: "entity-bento",
            profileSlug,
          },
        });
        bentoViewId = newViewId;
        // The bento is ATTACHED to the entity (links `attaches`, the one
        // store of an object's surfaces). `system_data.bentoViewId` below is
        // only the mirror the hosts' renderer ladder still reads; the find
        // door never lists it, and detaching the bento clears it. Same gate
        // as the view above.
        const { insertAttachment } =
          await import("../../services/surfaces/attach.js");
        await insertAttachment({
          anchor: { kind: "entity", id: input.entityId },
          surface: { type: "view", id: newViewId },
          workspaceId: entity.workspaceId ?? null,
          createdBy: ctx.userId,
          meta: {},
          attribution: { agentUserId: ctx.agentUserId ?? null },
        });
      }

      // Write to systemData column (not properties) — clean separation from
      // user fields. Patched in SQL on the CURRENT row: a whole-object write of
      // the copy read above would drop keys another writer (the media copy)
      // stored since.
      await db
        .update(entities)
        .set({
          systemData: systemDataPatchSql({
            viewMode: input.mode,
            ...(bentoViewId ? { bentoViewId } : {}),
          }),
          updatedAt: new Date(),
        })
        .where(eq(entities.id, input.entityId));

      return {
        status: "ok",
        viewMode: input.mode,
        bentoViewId: bentoViewId ?? null,
      };
    }),

  /**
   * Set (or clear) the PER-ENTITY renderer override.
   *
   * This is the governed write door for `entities.system_data.renderer` — the
   * lowest, most specific layer of renderer resolution. Precedence (one
   * definition, mirrored in `@synap-core/renderer-runtime`):
   *
   *   1. entity `systemData.renderer`   ← this door
   *   2. entity `systemData.viewMode`/`bentoViewId` (legacy bento toggle)
   *   3. workspace overlay / profile default  (profiles.setProfileRendererOverride)
   *   4. hardcoded host fallback
   *
   * ALIASED onto the attach door: the look is written as the
   * entity's `detail` slot attachment (`replaceDetailCellLook`), a cell
   * instance attached to the entity; `system_data.renderer` is kept as its
   * mirror for the clients that still read it.
   *
   * GOVERNED, unlike the sibling `setEntityViewMode` (which is an ungoverned
   * `workspaceProcedure` — a known hole; do not copy it). Same three-way
   * contract as `profiles.setProfileRendererOverride`: applied / proposed /
   * FORBIDDEN.
   */
  setEntityRenderer: workspaceProcedure
    .input(
      z.object({
        entityId: z.string().uuid(),
        /** `null` clears the override. Narrowed to `cell` — see EntityRendererRefSchema. */
        ref: EntityRendererRefSchema.nullable(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      // Load first — the write is gated on the row's OWN workspace via the
      // canonical write floor, never on a request-supplied workspaceId
      // (access-layer rule). `entityWriteVisibleWhere` also applies the
      // OWNER floor to NULL-workspace (pod-personal) rows — the naive
      // `or(eq(workspaceId, ctx.workspaceId), isNull(workspaceId))` that
      // `setEntityViewMode` uses does NOT, and lets any user reach another
      // user's unfiled entities.
      const entity = await db.query.entities.findFirst({
        where: and(
          eq(entities.id, input.entityId),
          isNull(entities.deletedAt),
          entityWriteVisibleWhere(ctx.userId)
        ),
        columns: {
          id: true,
          userId: true,
          workspaceId: true,
          homeWorkspaceId: true,
          type: true,
          title: true,
          systemData: true,
        },
      });

      if (!entity) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Entity not found" });
      }
      const asksFirst = await mayDecideOnRecord(
        entity,
        ctx.userId,
        "record.look",
        isAiWriteRequest(ctx)
      );

      const perm = await checkPermissionOrPropose({
        userId: ctx.userId,
        agentUserId: ctx.agentUserId ?? undefined,
        workspaceId: entity.workspaceId ?? ctx.workspaceId,
        subjectType: "entity",
        action: "renderer.set",
        forcePropose: asksFirst,
        source: ctx.source ?? undefined,
        sourceMessageId: ctx.sourceMessageId ?? undefined,
        sessionId: ctx.sessionId ?? undefined,
        projectId: ctx.projectId ?? undefined,
        data: {
          entityId: input.entityId,
          entityTitle: entity.title,
          profileSlug: entity.type,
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
      // The look IS an attached surface: the entity's `detail` slot
      // attachment is the record. `system_data.renderer` below is its mirror
      // for the clients that still read it, written once the record is.
      const { replaceDetailCellLook } =
        await import("../../services/surfaces/attach.js");
      await replaceDetailCellLook({
        anchor: { kind: "entity", id: input.entityId },
        cellKey: input.ref?.cellKey ?? null,
        props: (input.ref as { props?: Record<string, unknown> } | null)?.props,
        workspaceId: entity.workspaceId,
        ownerUserId: ctx.userId,
        agentUserId: ctx.agentUserId ?? null,
      });
      // MERGE — `systemData` is a shared bag (viewMode, bentoViewId,
      // onboardingScaffold, mergedInto, media, …). Patched in SQL on the
      // CURRENT row, so neither a wholesale write nor a stale read can destroy
      // another key.
      await db
        .update(entities)
        .set({
          systemData: systemDataPatchSql({ renderer: input.ref }),
          updatedAt: new Date(),
        })
        .where(eq(entities.id, input.entityId));

      logger.info(
        {
          entityId: input.entityId,
          cleared: input.ref === null,
          cellKey: input.ref?.cellKey,
          workspaceId: entity.workspaceId ?? ctx.workspaceId,
        },
        "Entity renderer override updated"
      );

      return {
        success: true,
        status: "applied" as const,
        proposalId: null,
      };
    }),
};
