/**
 * THE HTML PAGE DOOR: every
 * HTML page Synap stores is written here, whoever asks for it — a document
 * (`synap_create_document {type: "html"}`, Hub `POST /documents`, the app's
 * `documents.create` / `upload`), an HTML surface (`synap_create_surface`
 * body html), the approval of any of those, or an html-embed cell (Hub
 * `POST /cell-instances/html`, tRPC `cellInstances.createHtmlCell`, the
 * whiteboard place door). The html-embed cell is only a PLACEMENT that points
 * at the page this door wrote; it holds no copy of the content.
 *
 * What a page gets here, and nowhere else:
 *   - the checks (`checkHtmlPage`): at most `HTML_PAGE_MAX_BYTES` (a larger
 *     page never runs in a host's frame), and its declared `reads` inside the
 *     frame-read ceiling (`parseDeclaredReads`);
 *   - the stored shape: `documents.type = "html"`, mime `text/html`, the
 *     checked reads on `metadata.reads` (what the frame read door enforces),
 *     ALWAYS explicit: a page that declares none is stored `reads: []`, so
 *     the frame read door refuses every read it makes (finding 24f75df1,
 *     founder, 8 Dec 2026). Only pages written before that carry no `reads`
 *     (null), and the read door still answers those as before; nothing here
 *     migrates them. The reads are set here only: at create, and by
 *     `updateHtmlPage`, which only a template's own page takes (the update
 *     brings the reads the template declares now, checked the same way). No
 *     edit door writes `metadata.reads` (a content edit keeps them, the
 *     diagnostics and block stamps merge other keys), so an edit cannot
 *     widen or drop them;
 *     through the ONE create door (`createDocumentWithContent`: fresh key, row,
 *     v1 checkpoint, `document.create.completed`, which the after-save reactor
 *     hears to stamp the page's diagnostics and block manifest).
 *
 * Callers check BEFORE governance (so a refused page is never filed as a
 * proposal) and the write checks again (an approval writes only what the door
 * accepts today). The advisory warnings (network loads) are the API layer's
 * (`diagnoseHtmlPage`); they never refuse.
 *
 * `createDocumentWithContent` refuses an html body that did not come through
 * here (the door's mark, `html-page-door-token.ts`).
 */

import {
  CELL_FRAME_MAX_BYTES,
  parseDeclaredReads,
  type CellBridgeDeclaredReads,
} from "@synap-core/types/cell-bridge";
import { eq, sql as drizzleSql } from "drizzle-orm";
import type { EventRepository } from "../repositories/event-repository.js";
import { documents } from "../schema/documents.js";
import {
  claimDocumentRevision,
  createDocumentWithContent,
  type ClaimedDocumentRevision,
  type CreateDocumentWithContentInput,
  type CreatedDocument,
  type DocumentWriteAuthor,
} from "./claim-document-revision.js";
import {
  HTML_PAGE_DOOR_MARK,
  htmlPageSizeRefusal,
  isHtmlPageBody,
} from "./html-page-door-token.js";

export { htmlPageSizeRefusal, isHtmlPageBody };

/** The largest page the door stores: the size a host's frame runs (2 MB). */
export const HTML_PAGE_MAX_BYTES = CELL_FRAME_MAX_BYTES;

export type HtmlPageCheck =
  | {
      ok: true;
      /** The declared reads, checked; null = the page declares none. */
      reads: CellBridgeDeclaredReads | null;
    }
  | {
      ok: false;
      /** What was refused: the page itself, or its declared reads. */
      field: "content" | "reads";
      error: string;
    };

/**
 * The door's checks, pure: the size cap, then the declared reads. `reads`
 * absent or null = the page declares none (`reads: null` here; the write
 * stores it as `[]`, so it reads nothing).
 */
export function checkHtmlPage(input: {
  content: string;
  reads?: unknown;
}): HtmlPageCheck {
  const tooLarge = htmlPageSizeRefusal(input.content ?? "");
  if (tooLarge) return { ok: false, field: "content", error: tooLarge };
  if (input.reads === undefined || input.reads === null) {
    return { ok: true, reads: null };
  }
  const parsed = parseDeclaredReads(input.reads);
  return parsed.ok
    ? { ok: true, reads: parsed.value }
    : { ok: false, field: "reads", error: parsed.error };
}

/** A page the door refused; `message` says why and what to do. */
export class HtmlPageRefusal extends Error {
  readonly code = "BAD_REQUEST" as const;
  constructor(message: string) {
    super(message);
    this.name = "HtmlPageRefusal";
  }
}

export type CreateHtmlPageInput = Omit<
  CreateDocumentWithContentInput,
  "type" | "mimeType" | "extension" | "language" | "verbatim"
> & {
  /**
   * The page's declared reads (checked here); absent/null = it declares none,
   * stored as `[]` (it reads nothing).
   */
  reads?: unknown;
};

/**
 * Write an HTML page: check it, then create it through the ONE create door as
 * `type: "html"`, `text/html`, its checked reads on `metadata.reads` (`[]`
 * when it declares none: it reads nothing). Throws
 * `HtmlPageRefusal` (nothing written) when the page fails a check.
 */
export async function createHtmlPage(
  dbOrTx: any,
  eventRepo: EventRepository,
  input: CreateHtmlPageInput
): Promise<CreatedDocument> {
  const { reads: rawReads, ...rest } = input;
  const checked = checkHtmlPage({ content: rest.content, reads: rawReads });
  if (!checked.ok) throw new HtmlPageRefusal(checked.error);
  // A `reads` key a caller left in `metadata` is never trusted: only the
  // checked declaration is stored.
  const { reads: _ignored, ...metadata } = (rest.metadata ?? {}) as Record<
    string,
    unknown
  >;
  void _ignored;
  return createDocumentWithContent(dbOrTx, eventRepo, {
    ...rest,
    type: "html",
    mimeType: "text/html",
    extension: "html",
    metadata: {
      ...metadata,
      // Explicit, always: a page that declares none reads nothing (`[]`),
      // never the undeclared default (null) older pages keep.
      reads: checked.reads ?? [],
    },
    [HTML_PAGE_DOOR_MARK]: true,
  } as CreateDocumentWithContentInput);
}

/**
 * Replace a page's body AND its declared reads, in the caller's transaction:
 * the same checks as a create, then the content door (`claimDocumentRevision`,
 * compare-and-set on `baseRevision`, a checkpoint that keeps the page as it
 * was under its former author), then the checked reads on `metadata.reads`.
 *
 * Only a template's page takes it (`template-documents.ts`): the template
 * declares the reads its new page needs. Throws `HtmlPageRefusal` (nothing
 * written) when the page fails a check.
 */
export async function updateHtmlPage(
  tx: Parameters<typeof claimDocumentRevision>[0],
  input: {
    documentId: string;
    baseRevision: number;
    writer: DocumentWriteAuthor;
    content: string;
    reads?: unknown;
    checkpoint: { message: string };
  }
): Promise<ClaimedDocumentRevision> {
  const checked = checkHtmlPage({ content: input.content, reads: input.reads });
  if (!checked.ok) throw new HtmlPageRefusal(checked.error);
  const claimed = await claimDocumentRevision(
    tx,
    input.documentId,
    input.baseRevision,
    input.writer,
    {
      content: input.content,
      // The page stands on its own: a structure made from the old one no
      // longer draws it.
      structure: null,
      checkpoint: input.checkpoint,
    }
  );
  await tx
    .update(documents)
    .set({
      metadata: drizzleSql`coalesce(${documents.metadata}, '{}'::jsonb) || ${JSON.stringify({ reads: checked.reads ?? [] })}::jsonb`,
    })
    .where(eq(documents.id, input.documentId));
  return claimed;
}
