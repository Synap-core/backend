/**
 * A page edited by hand as a structure, whatever kind it is (slides:
 * `./deck.ts`; a page: `./page-layout.ts`): how it is found, and the one way
 * it is saved. The body is always the structure's printed result, written by
 * the pod in the same claim: a caller never sends HTML.
 */

import {
  claimDocumentRevision,
  db,
  desc,
  documents,
  documentVersions,
  eq,
} from "@synap/database";
import { createLogger } from "@synap-core/core";
import { dispatchOwed, oweEvent } from "@synap/events";
import {
  renderPage,
  type PageLanguage,
  type PageRecipe,
} from "@synap-core/markdown-core/made-page";
import { assertHtmlPage } from "../document-patch/html-page-check.js";
import { readCurrentDocumentBody } from "../document-patch/read-document-at.js";
import { auditLog } from "../../utils/audit-log.js";
import type { DocumentRow } from "../../utils/document-edit-access.js";
import { isPageEdited, readMadeFrom } from "./make-page.js";

const logger = createLogger({ module: "page-structure" });

/** What tells one structure from another: a deck says "slides", a page "page". */
export type StructureKind = "slides" | "page";

/**
 * What a document's structure is, as the reader of its kind gives it back,
 * with the revision it stands at; null when it has none. `unreadable`: it is
 * another kind's, or no reader of this pod knows it. The document still reads
 * as a page, and nothing is written over it.
 */
export async function readStructure<T>(
  documentId: string,
  kind: StructureKind,
  reader: (raw: unknown) => { value: T } | { problem: string }
): Promise<
  | { state: "read"; value: T; revision: number }
  | { state: "unreadable"; revision: number }
  | null
> {
  const [row] = await db
    .select({
      structure: documents.structure,
      revision: documents.contentRevision,
    })
    .from(documents)
    .where(eq(documents.id, documentId));
  if (!row?.structure) return null;
  const { structure, revision } = row;
  const read =
    structure.kind === kind
      ? reader(structure)
      : { problem: `It is a ${String(structure.kind)}, not a ${kind}.` };
  if ("value" in read) return { state: "read", value: read.value, revision };
  logger.error(
    { documentId, kind, problem: read.problem },
    "A document's structure cannot be read; it opens as a page"
  );
  return { state: "unreadable", revision };
}

/** A page's own style, which says how it looks beyond its words. */
function styleOf(html: string): string | null {
  const from = html.indexOf("<style>");
  const to = from < 0 ? -1 : html.indexOf("</style>", from);
  return to < 0 ? null : html.slice(from + "<style>".length, to);
}

export interface MadeBody {
  html: string;
  title: string;
  recipe: PageRecipe;
  lang: PageLanguage;
}

/**
 * The body of a page made from a document, to be read as a structure; null
 * when it cannot be. Written since it was made (an earlier version restored, a
 * word replaced), it still can while its style is the template's, and the
 * reader knows every tag in it. Anything else would be lost, so it is left
 * alone.
 */
export async function readMadeBody(
  page: DocumentRow
): Promise<MadeBody | null> {
  const madeFrom = readMadeFrom(page.metadata);
  if (!madeFrom) return null;
  const { recipe, lang } = madeFrom;
  const body = await readCurrentDocumentBody(page);
  if (body.omitted) return null;
  if (
    isPageEdited(madeFrom, page.contentRevision) &&
    styleOf(body.content) !==
      styleOf(renderPage({ title: page.title, markdown: "", recipe, lang }))
  )
    return null;
  return { html: body.content, title: page.title, recipe, lang };
}

/** At most one step of the history in this time, for one person's edits. */
const STEP_MS = 10 * 60_000;

/** What the person sent is not something this pod can store. */
export class StructureRefusedError extends Error {
  constructor(problem: string) {
    super(problem);
    this.name = "StructureRefusedError";
  }
}

export async function saveStructure(input: {
  userId: string;
  sessionId: string | null;
  page: DocumentRow;
  /** As its own strict reader gave it back, never as it was sent. */
  structure: object;
  /** Its printed result. */
  content: string;
  /** The revision the person's editor read: a page changed since is refused. */
  baseRevision: number;
  /** What the history calls a step of it. */
  step: string;
}): Promise<{ revision: number }> {
  const { page, userId, content } = input;
  assertHtmlPage({ content });
  const event = {
    subjectType: "document",
    action: "update",
    subjectId: page.id,
    userId,
    workspaceId: page.workspaceId ?? null,
    sessionId: input.sessionId,
    data: { id: page.id, title: page.title },
  } as const;
  const { revision, owed } = await db.transaction(async (tx) => {
    // The editor saves every few seconds. The history keeps a step to go back
    // to, never every save: the page as it stood, once the last step is
    // old enough.
    const [last] = await tx
      .select({ at: documentVersions.createdAt })
      .from(documentVersions)
      .where(eq(documentVersions.documentId, page.id))
      .orderBy(desc(documentVersions.version))
      .limit(1);
    const step = !last || Date.now() - last.at.getTime() > STEP_MS;
    // Owed before the claim, whose upload is the last step.
    const owedUpdate = await oweEvent(tx, { ...event, delivery: "full" });
    const claimed = await claimDocumentRevision(
      tx,
      page.id,
      input.baseRevision,
      { authorKind: "user", authorId: userId },
      {
        content,
        structure: input.structure as Record<string, unknown>,
        ...(step ? { checkpoint: { message: input.step } } : {}),
      }
    );
    return { revision: claimed.revision, owed: owedUpdate };
  });
  await auditLog({
    ...event,
    phase: "completed",
    id: owed.id,
    timestamp: owed.at,
  });
  await dispatchOwed(owed);
  return { revision };
}
