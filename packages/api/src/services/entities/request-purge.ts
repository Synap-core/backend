/**
 * ASK to delete an entity for good (founder decision 3, 19 Dec 2026: "an AI
 * may request a permanent delete; it runs only after the person approves").
 *
 * The AI's door, never a person's: reached only through the delete door with
 * `permanent` (hub `entities.deleteEntity`, which the REST
 * `POST /entities/:id/purge-request` and MCP `synap_delete_entity
 * {permanent: true}` call). A person deletes for good from the admin page
 * (`entities.adminDelete`) and approves an AI's request in the review queue;
 * there is no person's tRPC mutation for asking.
 *
 * Never deletes anything itself: it files ONE pending `entity/purge`
 * proposal, whoever calls it and whatever the pod's mode or rules say.
 * Three options make every path of the gate propose:
 *  - `forcePropose`: an agent's request proposes at rung 2.1, above every
 *    rule and auto path (and rung 2.5 floors `purge` anyway; the door is
 *    `destroy-hard`, so the optimistic pod's `@internal` row never yields);
 *  - `proposeBeyondGrant`: an agent key whose grant does not hold
 *    `entity.<kind>.purge` (no preset does) still files its request: the
 *    key is never widened (no access request is filed either), the person's
 *    approval is the only way it lands;
 *  - `personRequestsReview`: a call with no agent is filed for review too.
 * RBAC still runs first (a caller who may not delete in the space is
 * refused). Approving it runs `purgeEntityForGood` as the approver, a pod
 * admin (`entity/purge` executor), the same authority as `adminDelete`.
 */
import { randomUUID } from "crypto";
import { TRPCError } from "@trpc/server";
import { createLogger } from "@synap-core/core";
import { and, db, eq, getActingAgentUserId } from "@synap/database";
import { entities } from "@synap/database/schema";
import {
  checkPermissionOrPropose,
  proposedMessageFor,
} from "../../utils/permission-check.js";
import { auditLog } from "../../utils/audit-log.js";
import { entityWriteVisibleWhere } from "../../routers/entities/helpers.js";

const logger = createLogger({ module: "entity-request-purge" });

export interface EntityPurgeRequest {
  status: "proposed";
  message: string;
  proposalId: string;
  /**
   * The stored proposal type (`proposals.proposal_type`), the word the hub
   * contract answers with, never the gate's `entity.purge` event key.
   */
  proposalType: "purge";
  /** The record's name, for the reviewer-facing summary the doors echo. */
  title: string | null;
  reviewUrl: string | undefined;
}

export async function requestEntityPurge(input: {
  /** The person the request is made for (whose floor finds the record). */
  userId: string;
  entityId: string;
  reasoning?: string;
  /** The acting agent, when the door resolved one. */
  agentUserId?: string;
}): Promise<EntityPurgeRequest> {
  const correlationId = randomUUID();
  // As `delete`: refuse a request against a missing entity up front. A
  // soft-deleted row may be purged: the trash is where "delete for good"
  // usually starts.
  const existing = await db.query.entities.findFirst({
    where: and(
      eq(entities.id, input.entityId),
      entityWriteVisibleWhere(input.userId)
    ),
    columns: { id: true, workspaceId: true, title: true, type: true },
  });
  if (!existing) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: `Entity not found: ${input.entityId}`,
    });
  }
  const governanceWorkspaceId = existing.workspaceId ?? null;
  const agentUserId = input.agentUserId ?? getActingAgentUserId();

  const requestedEvent = await auditLog({
    subjectType: "entity",
    action: "purge",
    phase: "requested",
    subjectId: input.entityId,
    userId: input.userId,
    agentUserId: agentUserId ?? undefined,
    workspaceId: governanceWorkspaceId,
    correlationId,
    data: { id: input.entityId },
  });

  const perm = await checkPermissionOrPropose({
    userId: input.userId,
    ...(agentUserId ? { agentUserId } : {}),
    workspaceId: governanceWorkspaceId,
    subjectType: "entity",
    action: "purge",
    forcePropose: true,
    proposeBeyondGrant: true,
    personRequestsReview: true,
    reasoning: input.reasoning,
    correlationId,
    requestedEventId: requestedEvent?.id,
    data: {
      id: input.entityId,
      // What the reviewer reads: the record by name, and that it is final.
      title: existing.title ?? undefined,
      profileSlug: existing.type,
      permanent: true,
    },
  });

  if ("denied" in perm && perm.denied) {
    throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
  }
  if (!("proposalId" in perm)) {
    // Unreachable by the options above. Fail closed: a permanent delete
    // never applies from this door, so nothing is deleted.
    logger.error(
      { entityId: input.entityId, userId: input.userId, agentUserId },
      "requestEntityPurge: the gate granted a purge request instead of filing it — nothing deleted"
    );
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message:
        "A delete for good is only applied by a person's approval; it could not be filed. Nothing was deleted.",
    });
  }
  return {
    status: "proposed",
    message: proposedMessageFor(
      perm.proposalType,
      "Delete for good requested: nothing is deleted until the person approves it, and it cannot be undone once approved."
    ),
    proposalId: perm.proposalId,
    proposalType: "purge",
    title: existing.title ?? null,
    reviewUrl: perm.reviewUrl,
  };
}
