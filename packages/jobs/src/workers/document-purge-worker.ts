/**
 * Document purge: the daily pass that removes documents deleted more than 30
 * days ago for good (a document with a release never goes: the rule lives in
 * api, `services/document-delete/purge-deleted-documents.ts`).
 *
 * A handler SLOT filled by the api layer at boot (the one-way `api -> jobs`
 * dependency: the pass deletes a document with its stored files through the
 * api's one door), same IoC as `library-keep-alive-worker.ts`.
 */

import { createLogger } from "@synap-core/core";

const logger = createLogger({ module: "document-purge-worker" });

export const DOCUMENT_PURGE_QUEUE = "document-purge";
/** Daily at 04:41 UTC (after the Library's own purge at 04:23). */
export const DOCUMENT_PURGE_CRON = "41 4 * * *";

export interface DocumentPurgeResult {
  purged: number;
  failed: number;
}

type DocumentPurgeHandler = () => Promise<DocumentPurgeResult>;

let purgeHandler: DocumentPurgeHandler | null = null;

export function registerDocumentPurgeHandler(fn: DocumentPurgeHandler): void {
  purgeHandler = fn;
}

export async function handleDocumentPurge(): Promise<DocumentPurgeResult> {
  if (!purgeHandler) {
    // Boot order: the cron can fire before the api filled the slot. Nothing
    // is lost: tomorrow's pass sees the same documents.
    logger.warn("document-purge handler not registered yet: skipped");
    return { purged: 0, failed: 0 };
  }
  const result = await purgeHandler();
  if (result.purged > 0 || result.failed > 0)
    logger.info(result, "Deleted documents purged");
  return result;
}
