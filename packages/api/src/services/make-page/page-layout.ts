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
  blocksOf,
  cleanPicture,
  pageFromMade,
  readPage,
  renderLayout,
  updateBlocks,
  type PageLayout,
} from "@synap-core/markdown-core/page-layout";
import type { DocumentRow } from "../../utils/document-edit-access.js";
import { textsOfPage } from "./follows.js";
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
  const saved = await readStructure(page.id, "page", (raw) => {
    const read = readPage(raw);
    return read.ok ? { value: read.page } : read;
  });
  // Its own revision, not the page's as it was read a moment before.
  if (saved)
    return saved.state === "read"
      ? { state: "ready", page: saved.value, revision: saved.revision }
      : { state: "page_changed", revision: saved.revision };
  const body = await readMadeBody(page);
  const layout = body && pageFromMade(body);
  if (!layout) return { state: "page_changed", revision };
  // Read as a saved one is: what could not be saved is never opened.
  const read = readPage(layout);
  return read.ok
    ? { state: "ready", page: read.page, revision }
    : { state: "too_large", revision };
}

/** Every picture with nothing in it but the picture; one that is not what it says is refused. */
function withCleanPictures(page: PageLayout): PageLayout {
  const pictures = blocksOf(page).filter((b) => b.kind === "picture" && b.src);
  return updateBlocks(
    page,
    pictures.map((b) => b.id),
    (b) => {
      if (b.kind !== "picture") return b;
      const src = cleanPicture(b.src);
      if (src === null)
        throw new StructureRefusedError(
          "A picture on this page is not a PNG, JPEG or WebP picture. Replace it."
        );
      return src === b.src ? b : { ...b, src };
    }
  );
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
  // The page is named by the document, never by what the editor sent. Its
  // pictures are cleaned again: a caller may be no editor of ours.
  const page: PageLayout = withCleanPictures({
    ...read.page,
    title: input.page.title,
  });
  return saveStructure({
    ...rest,
    structure: page,
    texts: textsOfPage(page),
    content: renderLayout(page),
    step: "Page edited",
  });
}
