/**
 * When an html page is saved, ask for its picture (`page-preview` job,
 * `jobs/workers/page-preview.ts`). Two ears, one debounced job per document:
 *
 *   - the AFTER-SAVE reactor (`document-patch/diagnostics-reactor.ts`) on
 *     every document create/update side effect: `queuePagePreview`;
 *   - an EVENT HOOK on `document.create.completed`: the create door appends it
 *     for every creator, including those that emit no side effect.
 *
 * Neither renders on the save's path, and neither can fail a save.
 */

import { createLogger } from "@synap-core/core";
import {
  db,
  eq,
  documents,
  eventRepository,
  isHtmlPageBody,
  type EventHook,
} from "@synap/database";
import { enqueuePagePreview } from "@synap/events";

const logger = createLogger({ module: "page-preview-trigger" });

/** A stored FILE (an uploaded .html) is bytes, not a page. */
const isPage = (doc: { type?: unknown; mimeType?: unknown }) =>
  doc.type !== "file" &&
  isHtmlPageBody({
    type: doc.type as string | null | undefined,
    mimeType: doc.mimeType as string | null | undefined,
  });

/** Queue the picture of `documentId`, when it is an html page. */
export async function queuePagePreview(
  documentId: string,
  boss?: Parameters<typeof enqueuePagePreview>[1]
): Promise<void> {
  const [doc] = await db
    .select({ type: documents.type, mimeType: documents.mimeType })
    .from(documents)
    .where(eq(documents.id, documentId))
    .limit(1);
  if (doc && isPage(doc)) await enqueuePagePreview({ documentId }, boss);
}

export const pagePreviewCreateHook: EventHook = async (event) => {
  if (event.eventType !== "document.create.completed") return;
  if (!isPage((event.data ?? {}) as Record<string, unknown>)) return;
  try {
    await enqueuePagePreview({ documentId: event.subjectId });
  } catch (error) {
    logger.warn(
      { error, documentId: event.subjectId },
      "page preview could not be queued — the page keeps no picture until it changes"
    );
  }
};

let registered = false;

/** Called once at boot, in every process role (`background-starters.ts`). */
export function registerPagePreviewHook(): void {
  if (registered) return;
  registered = true;
  eventRepository.addEventHook(pagePreviewCreateHook);
}
