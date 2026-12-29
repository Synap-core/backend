/**
 * A DECK EDITED BY HAND: the read and the write behind `documents.slides` and
 * `documents.saveSlides`.
 *
 * What is saved is the deck (`documents.structure`); the page's HTML is
 * written from it by the pod, in the same claim, so a share, a download and a
 * pod without the editor show the very slides the person left. The caller
 * never sends HTML.
 *
 * A page made from a document as slides is read as a deck without writing
 * anything. One whose HTML was changed into something the template never draws
 * has no deck to build safely: it stays readable as a page, and says why.
 */

import {
  claimDocumentRevision,
  db,
  desc,
  documents,
  documentVersions,
  eq,
} from "@synap/database";
import { dispatchOwed, oweEvent } from "@synap/events";
import { renderPage } from "@synap-core/markdown-core/made-page";
import {
  deckFromMade,
  readDeck,
  renderDeck,
  type Deck,
} from "@synap-core/markdown-core/slides";
import { assertHtmlPage } from "../document-patch/html-page-check.js";
import { readCurrentDocumentBody } from "../document-patch/read-document-at.js";
import { auditLog } from "../../utils/audit-log.js";
import type { DocumentRow } from "../../utils/document-edit-access.js";
import { isPageEdited, readMadeFrom } from "./make-page.js";

/** A page's own style, which says how it looks beyond its words. */
function styleOf(html: string): string | null {
  const from = html.indexOf("<style>");
  const to = from < 0 ? -1 : html.indexOf("</style>", from);
  return to < 0 ? null : html.slice(from + "<style>".length, to);
}

/** Whether a document is slides (one made as slides), whoever may edit it. */
export function isDeckPage(
  page: Pick<DocumentRow, "type" | "metadata">
): boolean {
  return (
    page.type === "html" &&
    readMadeFrom(page.metadata)?.recipe.type === "slides"
  );
}

export type DeckRead =
  | { state: "ready"; deck: Deck; revision: number }
  /** The page was changed another way: it reads as a page, not as a deck. */
  | { state: "page_changed"; revision: number }
  /** Its slides hold more than a deck can: it reads as a page. */
  | { state: "too_large"; revision: number }
  | { state: "not_slides" };

export async function readDeckOf(page: DocumentRow): Promise<DeckRead> {
  if (!isDeckPage(page)) return { state: "not_slides" };
  const revision = page.contentRevision;
  const [row] = await db
    .select({
      structure: documents.structure,
      revision: documents.contentRevision,
    })
    .from(documents)
    .where(eq(documents.id, page.id));
  if (row?.structure) {
    const read = readDeck(row.structure);
    // Its own revision, not the page's as it was read a moment before.
    if (read.ok)
      return { state: "ready", deck: read.deck, revision: row.revision };
    throw new Error(`The deck of ${page.id} cannot be read: ${read.problem}`);
  }
  const madeFrom = readMadeFrom(page.metadata)!;
  const body = await readCurrentDocumentBody(page);
  // Written since it was made (an earlier version restored, a word replaced):
  // still a deck while its style is the template's and `deckFromMade` knows
  // every tag in it. Anything else would be lost, so it is left alone.
  const restyled =
    isPageEdited(madeFrom, revision) &&
    styleOf(body.content) !==
      styleOf(
        renderPage({
          title: page.title,
          markdown: "",
          recipe: madeFrom.recipe,
          lang: madeFrom.lang,
        })
      );
  const deck =
    body.omitted || restyled
      ? null
      : deckFromMade({
          html: body.content,
          title: page.title,
          recipe: madeFrom.recipe,
          lang: madeFrom.lang,
        });
  if (!deck) return { state: "page_changed", revision };
  // Read as a saved one is: what could not be saved is never opened.
  const read = readDeck(deck);
  return read.ok
    ? { state: "ready", deck: read.deck, revision }
    : { state: "too_large", revision };
}

/** At most one step of the history in this time, for one person's edits. */
const STEP_MS = 10 * 60_000;

/** What the person sent is not a deck this pod can store. */
export class DeckRefusedError extends Error {
  constructor(problem: string) {
    super(problem);
    this.name = "DeckRefusedError";
  }
}

export async function saveDeck(input: {
  userId: string;
  sessionId: string | null;
  page: DocumentRow;
  deck: unknown;
  /** The revision the person's editor read: a deck changed since is refused. */
  baseRevision: number;
}): Promise<{ revision: number }> {
  const { page, userId } = input;
  const read = readDeck(input.deck);
  if (!read.ok) throw new DeckRefusedError(read.problem);
  // The page is named by the document, never by what the editor sent.
  const deck: Deck = { ...read.deck, title: page.title };
  const content = renderDeck(deck);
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
    // to, never every save: the slides as they stood, once the last step is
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
        structure: deck as unknown as Record<string, unknown>,
        ...(step ? { checkpoint: { message: "Slides edited" } } : {}),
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
