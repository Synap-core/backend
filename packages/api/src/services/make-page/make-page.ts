/**
 * MAKE A PAGE FROM A DOCUMENT (slice 1): the write.
 *
 * The page is an ordinary html document written through the ONE html page
 * door (`createHtmlPage`, via `assertHtmlPage` first), so it is checked,
 * sized and stored like every other page. What makes it "made from" a
 * document is `documents.metadata.madeFrom` (no new column, no new table):
 *
 *   madeFrom: { documentId, revision, look }
 *
 * `revision` is the source's `contentRevision` the page was drawn from. The
 * page is out of date ("source changed") exactly when the source's current
 * `contentRevision` is greater than it (`isSourceChanged`).
 *
 * Making a page again from the same document in the same look is a NEW
 * VERSION of that page, never a second page and never an overwrite: the body
 * goes through the one content-write door (`claimDocumentRevision`) with a
 * checkpoint, which cuts a row for the page as it stood (a hand edit is in
 * the history, restorable) and one for the regenerated body. Another look is
 * another page.
 */

import {
  and,
  claimDocumentRevision,
  createHtmlPage,
  db,
  desc,
  documents,
  drizzleSql,
  eq,
  isNull,
} from "@synap/database";
import { dispatchOwed, oweEvent } from "@synap/events";
import { isPageLook, type PageLook } from "@synap-core/types/documents";
import { assertHtmlPage } from "../document-patch/html-page-check.js";
import { auditLog } from "../../utils/audit-log.js";
import { createDocumentOwingFact } from "../entity-body/create-document-fact.js";
import { renderPage } from "./markdown-to-page.js";

/** What a made page remembers of its source (`documents.metadata.madeFrom`). */
export interface MadeFrom {
  documentId: string;
  /** The source's `contentRevision` the page was drawn from. */
  revision: number;
  look: PageLook;
}

/** The stored link, or null for a page that was not made from a document. */
export function readMadeFrom(metadata: unknown): MadeFrom | null {
  if (typeof metadata !== "object" || metadata === null) return null;
  const raw = (metadata as Record<string, unknown>).madeFrom;
  if (typeof raw !== "object" || raw === null) return null;
  const { documentId, revision, look } = raw as Record<string, unknown>;
  if (
    typeof documentId !== "string" ||
    typeof revision !== "number" ||
    !isPageLook(look)
  ) {
    return null;
  }
  return { documentId, revision, look };
}

/** True when the source moved past the revision the page was made from. */
export function isSourceChanged(
  madeFromRevision: number,
  sourceRevision: number
): boolean {
  return sourceRevision > madeFromRevision;
}

export interface MakePageSource {
  id: string;
  title: string;
  workspaceId: string | null;
  contentRevision: number;
}

export interface MakePageResult {
  pageId: string;
  /** "created" = a new page; "regenerated" = a new version of the page made before. */
  outcome: "created" | "regenerated";
}

export async function makePageFromDocument(input: {
  userId: string;
  sessionId?: string | null;
  source: MakePageSource;
  /** READABLE markdown of the source (embeds already replaced). */
  markdown: string;
  look: PageLook;
}): Promise<MakePageResult> {
  const { userId, source, look } = input;
  const content = renderPage({
    title: source.title,
    markdown: input.markdown,
    look,
  });
  // The size cap and the door's refusals, BEFORE anything is written.
  assertHtmlPage({ content });
  const madeFrom: MadeFrom = {
    documentId: source.id,
    revision: source.contentRevision,
    look,
  };

  const [existing] = await db
    .select({
      id: documents.id,
      title: documents.title,
      workspaceId: documents.workspaceId,
    })
    .from(documents)
    .where(
      and(
        eq(documents.userId, userId),
        eq(documents.type, "html"),
        isNull(documents.deletedAt),
        drizzleSql`${documents.metadata}->'madeFrom'->>'documentId' = ${source.id}`,
        drizzleSql`${documents.metadata}->'madeFrom'->>'look' = ${look}`
      )
    )
    .orderBy(desc(documents.createdAt))
    .limit(1);

  if (!existing) {
    const page = await createDocumentOwingFact(
      db,
      {
        userId,
        workspaceId: source.workspaceId,
        sessionId: input.sessionId ?? null,
      },
      (tx, events) =>
        createHtmlPage(tx, events, {
          ownerUserId: userId,
          workspaceId: source.workspaceId,
          title: source.title,
          content,
          metadata: { madeFrom },
          provenance: { createdByKind: "human" },
        }),
      (doc) => doc.id
    );
    return { pageId: page.id, outcome: "created" };
  }

  // A NEW VERSION of the page made before: the metadata, the owed fact and
  // the content claim (with a checkpoint) commit together, as `documents.update`.
  const { owed } = await db.transaction(async (tx) => {
    await tx
      .update(documents)
      .set({
        updatedAt: new Date(),
        metadata: drizzleSql`coalesce(${documents.metadata}, '{}'::jsonb) || ${JSON.stringify({ madeFrom })}::jsonb`,
      })
      .where(eq(documents.id, existing.id));
    const owedUpdate = await oweEvent(tx, {
      subjectType: "document",
      action: "update",
      subjectId: existing.id,
      userId,
      workspaceId: existing.workspaceId ?? null,
      sessionId: input.sessionId ?? null,
      data: { id: existing.id, title: existing.title },
      delivery: "full",
    });
    await claimDocumentRevision(
      tx,
      existing.id,
      undefined,
      { authorKind: "user", authorId: userId },
      {
        content,
        checkpoint: {
          message: `Made again from the document (revision ${source.contentRevision})`,
        },
      }
    );
    return { owed: owedUpdate };
  });
  await auditLog({
    subjectType: "document",
    action: "update",
    phase: "completed",
    subjectId: existing.id,
    userId,
    workspaceId: existing.workspaceId ?? null,
    sessionId: input.sessionId ?? null,
    data: { id: existing.id, title: existing.title },
    id: owed.id,
    timestamp: owed.at,
  });
  await dispatchOwed(owed);
  return { pageId: existing.id, outcome: "regenerated" };
}
