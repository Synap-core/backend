/**
 * A template's new body over a template document nobody changed, written the
 * way every document door writes: the fact owed in the SAME transaction as
 * the new version (`oweEvent`, `document.update.completed`, delivery "full":
 * search re-indexes, webhooks and automations hear it), the content door
 * (`claimDocumentRevision`: compare-and-set on the revision the reconcile
 * read, the former body kept as a version under its author), the page's
 * declared reads (`setHtmlPageReads`) and, after the commit, the open editors
 * told and the fact delivered.
 *
 * The reconcile lives in `@synap/database`, which cannot reach `oweEvent`; it
 * calls this through `registerTemplateBodyWriter` (registered by loading this
 * module).
 *
 * The fact is owed BEFORE the claim, whose body upload is the last step: a
 * failed owe leaves the page as it was, and a failed claim (a person's save
 * in between: `DocumentRevisionConflictError`) rolls the owe back with it.
 */
import { eq } from "drizzle-orm";
import {
  claimDocumentRevision,
  documents,
  emitDocumentContentReplaced,
  registerTemplateBodyWriter,
  setHtmlPageReads,
} from "@synap/database";
import { dispatchOwed, oweEvent } from "@synap/events";
import { createLogger } from "@synap-core/core";

const logger = createLogger({ module: "write-template-document-body" });

registerTemplateBodyWriter(async (write) => {
  const { dbConn, documentId, baseRevision, userId, body } = write;
  const { owed, claimed } = await dbConn.transaction(async (tx: any) => {
    const [doc] = await tx
      .select({
        title: documents.title,
        workspaceId: documents.workspaceId,
        userId: documents.userId,
      })
      .from(documents)
      .where(eq(documents.id, documentId))
      .limit(1);
    if (!doc) throw new Error(`template document ${documentId} not found`);
    // A page's reads are checked (and set) before anything is written.
    if (body.type === "html") {
      await setHtmlPageReads(tx, {
        documentId,
        content: body.content,
        reads: body.reads,
      });
    }
    // THE FACT: the new version and its `document.update.completed` commit
    // together. The pod writes it, so the fact names the document's owner.
    const owedUpdate = await oweEvent(tx, {
      subjectType: "document",
      action: "update",
      subjectId: documentId,
      userId: doc.userId,
      agentUserId: null,
      workspaceId: doc.workspaceId ?? null,
      sessionId: null,
      data: { id: documentId, title: doc.title },
      delivery: "full",
    });
    const revision = await claimDocumentRevision(
      tx,
      documentId,
      baseRevision,
      { authorKind: "system", authorId: userId },
      {
        content: body.content,
        structure: null,
        checkpoint: { message: "Updated by its template" },
      }
    );
    return { owed: owedUpdate, claimed: revision };
  });
  const emitted = await emitDocumentContentReplaced({
    documentId: claimed.documentId,
    revision: claimed.revision,
    workspaceId: claimed.workspaceId,
    ownerUserId: claimed.ownerUserId,
  });
  if (!emitted.ok) {
    logger.warn(
      { documentId, error: emitted.error },
      "document:content-replaced emit failed after a template body — open editors were not told"
    );
  }
  await dispatchOwed(owed);
});
