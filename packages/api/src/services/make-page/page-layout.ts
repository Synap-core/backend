/**
 * A PAGE EDITED BY HAND: the read and the write behind `documents.pageLayout`
 * and `documents.savePageLayout`, as `./deck.ts` is for slides.
 *
 * What is saved is the layout (`documents.structure`): sections, columns,
 * blocks. A page made from a document reads as one without writing anything;
 * one whose HTML was changed into something the template never draws stays
 * readable as a page, and says why.
 */

import {
  pageFromMade,
  readPage,
  renderLayout,
  type PageLayout,
} from "@synap-core/markdown-core/page-layout";
import type { DocumentRow } from "../../utils/document-edit-access.js";
import { readMadeFrom } from "./make-page.js";
import {
  StructureRefusedError,
  readMadeBody,
  readStructure,
  saveStructure,
} from "./structure.js";

export type PageLayoutRead =
  | { state: "ready"; page: PageLayout; revision: number }
  /** The page was changed another way: it reads, and is not edited here. */
  | { state: "page_changed"; revision: number }
  /** It holds more than can be edited here: it reads. */
  | { state: "too_large"; revision: number }
  | { state: "not_a_page" };

/** Whether a document is a page made from another one, whoever may edit it. */
export const isLayoutPage = (
  page: Pick<DocumentRow, "type" | "metadata">
): boolean =>
  page.type === "html" && readMadeFrom(page.metadata)?.recipe.type === "page";

export async function readPageLayoutOf(
  page: DocumentRow
): Promise<PageLayoutRead> {
  if (!isLayoutPage(page)) return { state: "not_a_page" };
  const revision = page.contentRevision;
  const saved = await readStructure(page.id);
  if (saved) {
    const read = readPage(saved.structure);
    // Its own revision, not the page's as it was read a moment before.
    if (read.ok)
      return { state: "ready", page: read.page, revision: saved.revision };
    throw new Error(`The layout of ${page.id} cannot be read: ${read.problem}`);
  }
  const body = await readMadeBody(page);
  const layout = body && pageFromMade(body);
  if (!layout) return { state: "page_changed", revision };
  // Read as a saved one is: what could not be saved is never opened.
  const read = readPage(layout);
  return read.ok
    ? { state: "ready", page: read.page, revision }
    : { state: "too_large", revision };
}

export async function savePageLayout(input: {
  userId: string;
  sessionId: string | null;
  page: DocumentRow;
  layout: unknown;
  baseRevision: number;
}): Promise<{ revision: number }> {
  const { layout, ...rest } = input;
  const read = readPage(layout);
  if (!read.ok) throw new StructureRefusedError(read.problem);
  // The page is named by the document, never by what the editor sent.
  const page: PageLayout = { ...read.page, title: input.page.title };
  return saveStructure({
    ...rest,
    structure: page,
    content: renderLayout(page),
    step: "Page edited",
  });
}
