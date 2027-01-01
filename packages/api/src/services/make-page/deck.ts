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
  deckFromMade,
  readDeck,
  renderDeck,
  type Deck,
} from "@synap-core/markdown-core/slides";
import type { DocumentRow } from "../../utils/document-edit-access.js";
import { textsOfDeck } from "./follows.js";
import { readMadeFrom } from "./make-page.js";
import {
  StructureRefusedError,
  readMadeBody,
  readStructure,
  saveStructure,
} from "./structure.js";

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
  const saved = await readStructure(page.id, "slides", (raw) => {
    const read = readDeck(raw);
    return read.ok ? { value: read.deck } : read;
  });
  // Its own revision, not the page's as it was read a moment before.
  if (saved)
    return saved.state === "read"
      ? { state: "ready", deck: saved.value, revision: saved.revision }
      : { state: "page_changed", revision: saved.revision };
  const body = await readMadeBody(page);
  const deck = body && deckFromMade(body);
  if (!deck) return { state: "page_changed", revision };
  // Read as a saved one is: what could not be saved is never opened.
  const read = readDeck(deck);
  return read.ok
    ? { state: "ready", deck: read.deck, revision }
    : { state: "too_large", revision };
}

export async function saveDeck(input: {
  userId: string;
  sessionId: string | null;
  page: DocumentRow;
  deck: unknown;
  baseRevision: number;
}): Promise<{ revision: number }> {
  const { deck: sent, ...rest } = input;
  const read = readDeck(sent);
  if (!read.ok) throw new StructureRefusedError(read.problem);
  // The page is named by the document, never by what the editor sent.
  const deck: Deck = { ...read.deck, title: input.page.title };
  return saveStructure({
    ...rest,
    structure: deck,
    texts: textsOfDeck(deck),
    content: renderDeck(deck),
    step: "Slides edited",
  });
}
