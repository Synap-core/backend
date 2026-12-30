/**
 * THE GOVERNED DOCUMENT DELETE (plan 76ca8582, founder decisions D1-D9,
 * 20 Dec 2026): a SOFT delete. It sets `documents.deleted_at`; the row, its
 * versions and its blobs stay, so the delete can be undone for
 * `LIBRARY_LIMITS.deleteUndoDays` (30 days) and a later purge job can remove
 * the rest. Nothing here deletes a byte.
 *
 * Two halves, ONE core, as `document/release` does:
 *   - {@link requestDocumentDelete}, the ASKING half (MCP
 *     `synap_delete_document`): the edit floor, the refusals, then the pod's
 *     gate (`document/delete`). An agent's ask is ALWAYS a proposal
 *     (`forcePropose`; rung 2.5 floors `delete` besides). A person's call
 *     with no agent, when the gate grants it, applies at once.
 *   - {@link applyDocumentDelete}, the APPLYING half: the soft delete, the
 *     fact owed in the same transaction, its audit row, the delivery, and the
 *     archived conversation. The `document/delete` executor runs it as the
 *     approver, after {@link documentDeleteApprovalRefusal}.
 *
 * REFUSED, in plain sentences, before anything is filed AND again at approval
 * ({@link documentDeleteRefusal}, one function for both, so the two cannot
 * drift):
 *   - the BODY of a live entity, a whiteboard / view or a skill: deleting it
 *     would leave that object without its body (name it, and say to delete
 *     the object instead);
 *   - a document with a LIVE PUBLICATION (a share, not revoked, of it or of
 *     one of its versions): a publication is permanent while live, so unpublish
 *     it first;
 *   - a Library item: the Library has its own door (`library.curate`).
 *   - one already deleted (not found, as every read says).
 *
 * WHO APPROVES: the document's owner, an owner or admin of its space, or (a
 * pod-wide document) a pod admin: {@link documentDeleteApprovalRefusal}. Anyone
 * else who may edit it ASKS (`requestDocumentDelete` files a proposal).
 *
 * THE WAY BACK is `restore-document.ts` (the same people), and the end of the
 * 30 days is `purge-deleted-documents.ts`.
 */

import { randomUUID } from "node:crypto";
import { TRPCError } from "@trpc/server";
import {
  db,
  and,
  eq,
  inArray,
  isNull,
  or,
  documents,
  documentVersions,
  getActingAgentUserId,
  getWorkspaceMembership,
} from "@synap/database";
import {
  entities,
  resourceShares,
  skills,
  views,
} from "@synap/database/schema";
import { dispatchOwed, oweEvent } from "@synap/events";
import { isSpaceManageRole } from "@synap-core/types/workspaces";
import { auditLog } from "../../utils/audit-log.js";
import { loadEditableDocument } from "../../utils/document-edit-access.js";
import {
  checkPermissionOrPropose,
  proposedMessageFor,
} from "../../utils/permission-check.js";
import { isPodAdmin } from "../../utils/workspace-role.js";
import { archiveObjectChannels } from "../comments/object-channel.js";

/** Why a document may not be deleted, as a machine code. */
export type DocumentDeleteRefusalCode =
  | "gone"
  | "body_of_entity"
  | "body_of_view"
  | "body_of_skill"
  | "published"
  | "library_item";

export interface DocumentDeleteRefusal {
  code: DocumentDeleteRefusalCode;
  /** The plain sentence, naming the cause and the next step. */
  message: string;
}

/** The row the refusals and the apply read. */
interface DeletableDocument {
  id: string;
  title: string | null;
  workspaceId: string | null;
  userId: string;
  metadata: unknown;
  deletedAt: Date | null;
}

function nameOf(title: string | null | undefined): string {
  const t = title?.trim();
  return t ? `«${t}»` : "(untitled)";
}

export function isLibraryItem(metadata: unknown): boolean {
  return (
    !!metadata &&
    typeof metadata === "object" &&
    "importItem" in (metadata as Record<string, unknown>)
  );
}

/**
 * Why this document may not be deleted, or null when it may. One function for
 * the ask and the approval. Reads the pod's own database only.
 */
export async function documentDeleteRefusal(
  doc: DeletableDocument
): Promise<DocumentDeleteRefusal | null> {
  if (doc.deletedAt) {
    return {
      code: "gone",
      message: `Document not found: ${doc.id}. It is already deleted.`,
    };
  }
  if (isLibraryItem(doc.metadata)) {
    return {
      code: "library_item",
      message: `${nameOf(doc.title)} is an item of the Library, which has its own door for removing it. Nothing was deleted.`,
    };
  }

  const [ownerEntity] = await db
    .select({ id: entities.id, title: entities.title })
    .from(entities)
    .where(and(eq(entities.documentId, doc.id), isNull(entities.deletedAt)))
    .limit(1);
  if (ownerEntity) {
    return {
      code: "body_of_entity",
      message: `This is the body of the record ${nameOf(ownerEntity.title)}: delete that record instead (synap_delete_entity). Nothing was deleted.`,
    };
  }
  const [ownerView] = await db
    .select({ id: views.id, name: views.name })
    .from(views)
    .where(eq(views.documentId, doc.id))
    .limit(1);
  if (ownerView) {
    return {
      code: "body_of_view",
      message: `This is the canvas of the view ${nameOf(ownerView.name)}: removing that view is what removes it. Nothing was deleted.`,
    };
  }
  const [ownerSkill] = await db
    .select({ id: skills.id, name: skills.name })
    .from(skills)
    .where(eq(skills.bodyDocumentId, doc.id))
    .limit(1);
  if (ownerSkill) {
    return {
      code: "body_of_skill",
      message: `This is the body of the skill ${nameOf(ownerSkill.name)}: change or remove that skill instead. Nothing was deleted.`,
    };
  }

  // A publication of the document, or pinned to one of its versions, that is
  // not revoked: the pod refuses to unpin a live one (0276), so the delete
  // is refused here with the way out.
  const [share] = await db
    .select({ id: resourceShares.id, audience: resourceShares.audience })
    .from(resourceShares)
    .where(
      and(
        isNull(resourceShares.revokedAt),
        or(
          and(
            eq(resourceShares.resourceType, "document"),
            eq(resourceShares.resourceId, doc.id)
          ),
          inArray(
            resourceShares.publishedDocumentVersionId,
            db
              .select({ id: documentVersions.id })
              .from(documentVersions)
              .where(eq(documentVersions.documentId, doc.id))
          )
        )
      )
    )
    .limit(1);
  if (share) {
    if (share.audience === "person") {
      return {
        code: "published",
        message: `${nameOf(doc.title)} is shared with a person by name: stop sharing it first, then delete it. Nothing was deleted.`,
      };
    }
    return {
      code: "published",
      message: `${nameOf(doc.title)} is published: unpublish it first, then delete it. Nothing was deleted.`,
    };
  }
  return null;
}

/** The document, read as the delete reads it (a deleted one included, to name it). */
export async function loadDeletableDocument(
  documentId: string
): Promise<DeletableDocument | null> {
  const [row] = await db
    .select({
      id: documents.id,
      title: documents.title,
      workspaceId: documents.workspaceId,
      userId: documents.userId,
      metadata: documents.metadata,
      deletedAt: documents.deletedAt,
    })
    .from(documents)
    .where(eq(documents.id, documentId))
    .limit(1);
  return row ?? null;
}

/**
 * May this person APPROVE deleting this document? Null = yes. The document's
 * owner, an owner or admin of its space; a pod-wide document: its owner or a
 * pod admin. (The agent approver is refused upstream, for every executor.)
 */
export async function documentDeleteApprovalRefusal(
  userId: string,
  doc: Pick<DeletableDocument, "workspaceId" | "userId">
): Promise<string | null> {
  if (await mayDecideOnDocument(userId, doc)) return null;
  return doc.workspaceId
    ? "Only the owner of this document or an owner or admin of its space can approve deleting it. Nothing was deleted."
    : "Only the owner of this document (or a pod admin) can approve deleting it. Nothing was deleted.";
}

/**
 * May this person decide that a document goes, or comes back? The one rule of
 * the delete's approval and of the restore.
 */
export async function mayDecideOnDocument(
  userId: string,
  doc: Pick<DeletableDocument, "workspaceId" | "userId">
): Promise<boolean> {
  if (doc.userId === userId) return true;
  if (!doc.workspaceId) return isPodAdmin(userId);
  const membership = await getWorkspaceMembership(db, doc.workspaceId, userId);
  return isSpaceManageRole(membership?.role);
}

export interface ApplyDocumentDeleteInput {
  documentId: string;
  /** The person the delete is made for (the approver, for an approval). */
  userId: string;
  agentUserId?: string | null;
  sessionId?: string | null;
  /** The approved proposal, when an approval applies it. */
  proposalId?: string | null;
}

export interface ApplyDocumentDeleteResult {
  documentId: string;
  title: string | null;
}

/**
 * Apply the soft delete. Re-reads the refusals (the world may have moved since
 * the ask) and throws a TRPCError naming the cause; no gate here: the caller
 * is the gate's grant or an approver.
 */
export async function applyDocumentDelete(
  input: ApplyDocumentDeleteInput
): Promise<ApplyDocumentDeleteResult> {
  const doc = await loadDeletableDocument(input.documentId);
  if (!doc) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: `Document not found: ${input.documentId}.`,
    });
  }
  const refusal = await documentDeleteRefusal(doc);
  if (refusal) {
    throw new TRPCError({
      code: refusal.code === "gone" ? "NOT_FOUND" : "CONFLICT",
      message: refusal.message,
    });
  }
  const agentUserId = input.agentUserId ?? getActingAgentUserId() ?? null;

  // The row and the fact commit together or not at all (durable events). The
  // fact names the DOCUMENT'S space, so a collaborator with it open hears it.
  const owed = await db.transaction(async (tx) => {
    await tx
      .update(documents)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(documents.id, doc.id), isNull(documents.deletedAt)));
    return oweEvent(tx, {
      subjectType: "document",
      action: "delete",
      subjectId: doc.id,
      userId: input.userId,
      workspaceId: doc.workspaceId,
      agentUserId,
      sessionId: input.sessionId ?? null,
      data: { id: doc.id },
      delivery: "full",
    });
  });
  await auditLog({
    subjectType: "document",
    action: "delete",
    phase: "completed",
    subjectId: doc.id,
    userId: input.userId,
    agentUserId: agentUserId ?? undefined,
    workspaceId: doc.workspaceId,
    sessionId: input.sessionId ?? null,
    data: { id: doc.id },
    id: owed.id,
    timestamp: owed.at,
  });
  await dispatchOwed(owed);
  // Its conversation outlives it, archived (Documents v2).
  await archiveObjectChannels("document", [doc.id]);
  return { documentId: doc.id, title: doc.title };
}

/**
 * The undo of an approved document CREATE: the same soft delete, as the person
 * undoing. False when the document was already gone (nothing left to undo).
 */
export async function deleteCreatedDocument(input: {
  documentId: string;
  userId: string;
}): Promise<boolean> {
  const doc = await loadDeletableDocument(input.documentId);
  if (!doc || doc.deletedAt) return false;
  const refusal = await documentDeleteApprovalRefusal(input.userId, doc);
  if (refusal) throw new TRPCError({ code: "FORBIDDEN", message: refusal });
  await applyDocumentDelete(input);
  return true;
}

export interface RequestDocumentDeleteInput {
  /** The person the call acts for (the key's person, for an agent). */
  userId: string;
  /** The asking agent, when a key acts for one. */
  agentUserId?: string | null;
  documentId: string;
  reasoning?: string | null;
  sessionId?: string | null;
}

export type RequestDocumentDeleteResult =
  | {
      status: "proposed";
      message: string;
      proposalId: string;
      proposalType: string;
      documentId: string;
      title: string | null;
      reviewUrl: string | undefined;
    }
  | {
      status: "deleted";
      message: string;
      documentId: string;
      title: string | null;
    };

/** A refusal the caller answers with its sentence (`status: "refused"`). */
export class DocumentDeleteRefusedError extends Error {
  constructor(
    readonly code: DocumentDeleteRefusalCode,
    message: string
  ) {
    super(message);
    this.name = "DocumentDeleteRefusedError";
  }
}

/**
 * ASK to delete a document. Throws the edit floor's TRPCError (NOT_FOUND for a
 * document the person cannot see, FORBIDDEN for one they cannot edit) and
 * {@link DocumentDeleteRefusedError} for a refused kind of document.
 */
export async function requestDocumentDelete(
  input: RequestDocumentDeleteInput
): Promise<RequestDocumentDeleteResult> {
  const correlationId = randomUUID();
  // The edit floor first: a deleted or invisible document is NOT_FOUND here.
  const editable = await loadEditableDocument(input.userId, input.documentId);
  const doc = await loadDeletableDocument(editable.id);
  if (!doc) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Document not found" });
  }
  const refusal = await documentDeleteRefusal(doc);
  if (refusal)
    throw new DocumentDeleteRefusedError(refusal.code, refusal.message);

  const agentUserId = input.agentUserId ?? getActingAgentUserId() ?? null;
  const reasoning = input.reasoning?.trim() || undefined;
  // A person who may edit it but not decide on it asks whoever may.
  const asksFirst =
    Boolean(agentUserId) || !(await mayDecideOnDocument(input.userId, doc));
  const requestedEvent = await auditLog({
    subjectType: "document",
    action: "delete",
    phase: "requested",
    subjectId: doc.id,
    userId: input.userId,
    agentUserId: agentUserId ?? undefined,
    workspaceId: doc.workspaceId,
    correlationId,
    data: { id: doc.id },
  });
  const perm = await checkPermissionOrPropose({
    userId: input.userId,
    ...(agentUserId ? { agentUserId } : {}),
    workspaceId: doc.workspaceId,
    subjectType: "document",
    action: "delete",
    // An agent's delete is always a proposal, whatever a rule or the pod's
    // mode says (rung 2.5 floors `delete` already; this holds it for the
    // optimistic pod's soft-delete yield too).
    ...(asksFirst ? { forcePropose: true } : {}),
    reasoning,
    correlationId,
    requestedEventId: requestedEvent?.id,
    ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    // What the reviewer reads: the document by name.
    data: { id: doc.id, title: doc.title ?? undefined },
  });
  if ("denied" in perm && perm.denied) {
    throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
  }
  if ("proposalId" in perm) {
    return {
      status: "proposed",
      message: proposedMessageFor(
        perm.proposalType,
        "Document delete requested: nothing is deleted until the person approves it. An approved delete hides the document for 30 days, and they can undo it."
      ),
      proposalId: perm.proposalId,
      proposalType: perm.proposalType,
      documentId: doc.id,
      title: doc.title ?? null,
      reviewUrl: perm.reviewUrl,
    };
  }
  const applied = await applyDocumentDelete({
    documentId: doc.id,
    userId: input.userId,
    agentUserId,
    sessionId: input.sessionId ?? null,
  });
  return {
    status: "deleted",
    message:
      "The document is hidden (soft delete); it can be restored for 30 days.",
    documentId: applied.documentId,
    title: applied.title,
  };
}
