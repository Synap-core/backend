/**
 * PROPOSE a document release — the AGENT's half of releases (versions plan
 * b24e4f1a: "an agent may PROPOSE a release for the person to approve; only a
 * person promotes"). The person's half is `promote-release.ts`; this door
 * never marks a row. It files ONE `document/release` proposal naming the
 * version, and its approval runs that same promote core as the approving
 * person (`routers/proposals/executors/document.ts`): one code path, no copy.
 *
 * WHO MAY ASK: whoever may edit the document (`loadEditableDocument`, the
 * floor a document edit proposal passes). Who may APPROVE is the promote
 * core's rule (an owner or admin of the document's space, or for a pod-wide
 * document its owner or a pod admin), checked again at approval.
 *
 * WHICH VERSION: the one named (`versionId`, a row of THIS document), else
 * the last saved one (the claim door's order: version desc, saved desc;
 * version numbers are not unique, so a version is never named by number).
 * Refused before anything is filed, with the core's own sentences: a row the
 * realtime server wrote inline (editor state, not the text), and a version
 * that is already a release (an agent proposes a NEW release; moving the
 * pointer back to an old one is the person's rollback, from the history).
 *
 * FILED through the pod's one pending door (`createPendingProposal`: the
 * insert door's dedup and supersede, the agent's receipt session, the
 * person's notifications). The payload always carries every key, so the
 * agent's newer ask for the same document (another version or label) covers
 * the older one and replaces it in the same session (`insert-pending-proposal`
 * supersede), and the same ask again is the same row (dedup).
 */

import {
  db,
  and,
  eq,
  desc,
  documents,
  documentVersions,
  isYjsStateText,
} from "@synap/database";
import { loadEditableDocument } from "../../utils/document-edit-access.js";
import { createPendingProposal } from "../../utils/permission-check.js";
import {
  DocumentReleaseError,
  normalizeReleaseLabel,
} from "./promote-release.js";

export interface ProposeDocumentReleaseInput {
  /** The person the call acts for (the key's person, for an agent). */
  userId: string;
  /** The asking agent, when a key acts for one. */
  agentUserId?: string | null;
  documentId: string;
  /** A saved version of this document; omitted: the last saved one. */
  versionId?: string | null;
  /** Suggested label, shown beside the number ("Pricing agreed"). */
  label?: string | null;
  /** Why, shown to the reviewer. */
  reasoning?: string | null;
  /** The session the ask is filed in. */
  sessionId?: string | null;
}

export interface ProposeDocumentReleaseResult {
  status: "proposed";
  proposalId: string;
  documentId: string;
  versionId: string;
  label: string | null;
}

/** The payload a `document/release` proposal stores (read by `releaseRequestView`). */
export interface DocumentReleaseProposalData {
  changeType: "release";
  release: { versionId: string; savedAt: string | null; label: string | null };
  summary: string;
  reasoning?: string;
}

/** File an agent's ask that a version become the document's next release. */
export async function proposeDocumentRelease(
  input: ProposeDocumentReleaseInput
): Promise<ProposeDocumentReleaseResult> {
  const label = normalizeReleaseLabel(input.label);
  const doc = await loadEditableDocument(input.userId, input.documentId);

  const columns = {
    id: documentVersions.id,
    content: documentVersions.content,
    storageKey: documentVersions.storageKey,
    kind: documentVersions.kind,
    releaseNumber: documentVersions.releaseNumber,
    createdAt: documentVersions.createdAt,
  };
  const [row] = input.versionId
    ? await db
        .select(columns)
        .from(documentVersions)
        .where(
          and(
            eq(documentVersions.id, input.versionId),
            eq(documentVersions.documentId, input.documentId)
          )
        )
        .limit(1)
    : await db
        .select(columns)
        .from(documentVersions)
        .where(eq(documentVersions.documentId, input.documentId))
        .orderBy(
          desc(documentVersions.version),
          desc(documentVersions.createdAt)
        )
        .limit(1);
  if (!row) {
    throw new DocumentReleaseError(
      "NOT_FOUND",
      input.versionId
        ? "This version is not a version of this document."
        : "This document has no saved version to release yet."
    );
  }
  if (row.kind === "release") {
    const [current] = await db
      .select({ releasedVersionId: documents.releasedVersionId })
      .from(documents)
      .where(eq(documents.id, input.documentId))
      .limit(1);
    throw new DocumentReleaseError(
      "CONFLICT",
      current?.releasedVersionId === row.id
        ? `This version is already the document's release (release ${row.releaseNumber}). Nothing was proposed.`
        : `This version is already release ${row.releaseNumber}: going back to it is the person's choice, from the document's history. Nothing was proposed.`
    );
  }
  if (!row.storageKey && isYjsStateText(row.content)) {
    throw new DocumentReleaseError(
      "BAD_REQUEST",
      "This version holds realtime editor state, not the document text, so it cannot be released. Pick another version."
    );
  }

  const reasoning = input.reasoning?.trim();
  const data: DocumentReleaseProposalData = {
    changeType: "release",
    // Every key, always: the supersede rule compares the fields two asks set.
    release: {
      versionId: row.id,
      savedAt: row.createdAt ? new Date(row.createdAt).toISOString() : null,
      label,
    },
    summary: `Release a version of "${doc.title || "Untitled"}"`,
    ...(reasoning ? { reasoning } : {}),
  };
  const proposal = await createPendingProposal({
    userId: input.userId,
    workspaceId: doc.workspaceId ?? null,
    // Literals, so the approval-half tripwire's pair scan sees this filing.
    targetType: "document",
    targetId: input.documentId,
    proposalType: "release",
    data: data as unknown as Record<string, unknown>,
    agentUserId: input.agentUserId ?? null,
    ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    notificationDescription: data.summary,
  });
  return {
    status: "proposed",
    proposalId: proposal.id,
    documentId: input.documentId,
    versionId: row.id,
    label,
  };
}
