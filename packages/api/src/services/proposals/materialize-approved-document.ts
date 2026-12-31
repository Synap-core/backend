/**
 * Write an APPROVED document — the one writer behind the `document/create`
 * approval executor and a connected plan's `create_document` step.
 *
 * An html page goes through the HTML page door (`createHtmlPage`).
 *
 * Extracted verbatim from `executors/document.ts` so the plan does not grow a
 * second copy of "upload the body, then `DocumentRepository.create`". A body
 * goes through the ONE create door (`createDocumentWithContent`); an external
 * reference through `DocumentRepository.create`. Both write the row (+ the
 * immutable v1 snapshot for a body), and the document's `document.create`
 * fact is owed in the same transaction (`createDocumentOwingFact`), so the
 * automations, webhooks and search hear it. Every caller writes a document a
 * person will find (an approved page, a plan's document, a whole quote, a
 * surface's page), never a backing body.
 */

import {
  db,
  DocumentRepository,
  createDocumentWithContent,
  createHtmlPage,
  type CreateDocumentInput,
  normalizeDocumentType,
} from "@synap/database";
import type { DocumentScopeFields } from "../document-scope/document-scope.js";
import { createDocumentOwingFact } from "../entity-body/create-document-fact.js";

/**
 * The agent whose words an approved proposal holds, for
 * `draftedByAgentUserId`: its `agentUserId`, unless that is the person the
 * document is written for. A key with no agent identity is filed with the
 * person as its "agent" (the Hub door gates as `actingAgent ?? userId`):
 * those are the person's own bytes and are kept as written.
 */
export function draftingAgentOf(
  proposalAgentUserId: string | null | undefined,
  personUserId: string | null | undefined
): string | null {
  return proposalAgentUserId && proposalAgentUserId !== personUserId
    ? proposalAgentUserId
    : null;
}

export async function materializeApprovedDocument(input: {
  /** The id the row is written with (a proposal's targetId, or a fresh one). */
  documentId: string;
  title: string;
  type?: string;
  content?: string;
  /** External reference: no bytes, storageKey NULL. */
  url?: string | null;
  userId: string;
  workspaceId: string | null;
  /** The session the document is written for; null when there is none. */
  sessionId: string | null;
  /** Lineage — null when no proposal row exists to point at (FK). */
  sourceProposalId: string | null;
  /** Scope / refresher (0387), already read through the floor by the caller. */
  fields?: DocumentScopeFields;
  /** The body's metadata (an html page's declared `reads`), already checked. */
  metadata?: Record<string, unknown>;
  /**
   * The agent whose words the body is (the proposal's `agentUserId`), or
   * null for a person's words. The create door refuses an agent's markdown
   * that still holds a question definition (a proposal filed before the agent
   * doors refused it): `ask-definition-guard.ts`.
   */
  draftedByAgentUserId: string | null | undefined;
}): Promise<{ id: string }> {
  const title = input.title || "Untitled";

  // External URL reference: no bytes to store. Mirror the auto-approved
  // external branch in documents.ts (storageUrl = url, storageKey = NULL,
  // metadata.external = true) — skip the MinIO upload + version snapshot.
  const owing = {
    userId: input.userId,
    workspaceId: input.workspaceId,
    sessionId: input.sessionId,
    agentUserId: input.draftedByAgentUserId ?? null,
  };
  if (typeof input.url === "string" && input.url) {
    await createDocumentOwingFact(
      db,
      owing,
      (tx, events) =>
        new DocumentRepository(tx, events).create(
          {
            id: input.documentId,
            title,
            type: normalizeDocumentType(
              input.type || "markdown",
              "markdown"
            ) as CreateDocumentInput["type"],
            storageUrl: input.url as string,
            storageKey: null,
            size: 0,
            mimeType: null,
            metadata: { external: true },
            ...input.fields,
            userId: input.userId,
            workspaceId: input.workspaceId,
            ...(input.draftedByAgentUserId
              ? {
                  createdByKind: "ai_agent" as const,
                  createdByUserId: input.userId,
                  agentUserId: input.draftedByAgentUserId,
                }
              : {}),
            ...(input.sourceProposalId
              ? { sourceProposalId: input.sourceProposalId }
              : {}),
          },
          input.userId
        ),
      (doc) => doc.id
    );
    return { id: input.documentId };
  }

  const docType = normalizeDocumentType(input.type || "markdown", "markdown");
  // WHO wrote it: the agent whose words the proposal holds, not the person
  // who approved it. `human` here authored the v1 version and named the
  // person on the document's timeline for a page an agent wrote.
  const provenance = {
    ...(input.draftedByAgentUserId
      ? {
          createdByKind: "ai_agent" as const,
          createdByUserId: input.userId,
          agentUserId: input.draftedByAgentUserId,
        }
      : { createdByKind: "human" as const }),
    ...(input.sourceProposalId
      ? { sourceProposalId: input.sourceProposalId }
      : {}),
  };
  // An html page: the HTML page door, which checks it again (size cap,
  // declared reads) and stores its reads on `metadata.reads`.
  if (docType === "html") {
    const { reads, ...metadata } = input.metadata ?? {};
    await createDocumentOwingFact(
      db,
      owing,
      (tx, events) =>
        createHtmlPage(tx, events, {
          id: input.documentId,
          ownerUserId: input.userId,
          workspaceId: input.workspaceId,
          title,
          content: input.content || "",
          reads,
          ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
          ...input.fields,
          provenance,
        }),
      (doc) => doc.id
    );
    return { id: input.documentId };
  }
  const mimeType = docType === "code" ? "text/plain" : "text/markdown";
  // The ONE create door: fresh-key upload + row + v1 checkpoint. (The row's
  // mimeType is now the body's real type; it used to say text/markdown for an
  // html/code body, which the claim door then re-uploaded under.)
  await createDocumentOwingFact(
    db,
    owing,
    (tx, events) =>
      createDocumentWithContent(tx, events, {
        id: input.documentId,
        ownerUserId: input.userId,
        workspaceId: input.workspaceId,
        title,
        type: docType,
        content: input.content || "",
        mimeType,
        ...(input.metadata ? { metadata: input.metadata } : {}),
        ...input.fields,
        provenance,
        draftedByAgentUserId: input.draftedByAgentUserId ?? null,
      }),
    (doc) => doc.id
  );
  return { id: input.documentId };
}
