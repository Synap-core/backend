/**
 * The small pictures of an html page, on `documents.metadata.pagePreviews`,
 * keyed by the CHECKSUM of the content each one draws. A version row "has" a
 * picture when its own `checksum` names one, so a checkpoint, a restore or a
 * release needs no write on `document_versions` (a released row is frozen).
 *
 * A page that draws with the console's tokens looks different in light and in
 * dark, so it keeps one picture per mode (`key` is dark, the console's default
 * mode; `lightKey` is light). Each entry names the LOOK it was drawn in
 * (`pagePreviewLook`): one drawn in another look is not the page as it looks
 * now, and is drawn again.
 */

import { db as defaultDb } from "../client-pg.js";
import { podSettings } from "../schema/index.js";

/** The picture's pixels, and the most bytes one may weigh (base64: 267 k characters). */
export const PAGE_PREVIEW_WIDTH = 640;
export const PAGE_PREVIEW_HEIGHT = 400;
export const PAGE_PREVIEW_MAX_BYTES = 200_000;

/**
 * How pictures are drawn. Bump it when that changes for every page (the
 * renderer's wrapping, the token file, the fonts): each kept picture is then
 * drawn again the next time it is read or its page is saved.
 * 2: in the console's tokens and fonts (1, unstamped: a browser's defaults).
 */
const PAGE_PREVIEW_LOOK_VERSION = 2;

/** The look pictures are drawn in now: the version above, and the console theme an admin saved last. */
export async function pagePreviewLook(
  database: Pick<typeof defaultDb, "select"> = defaultDb
): Promise<string> {
  const [row] = await database
    .select({ settings: podSettings.settings })
    .from(podSettings)
    .orderBy(podSettings.createdAt)
    .limit(1);
  return `${PAGE_PREVIEW_LOOK_VERSION}:${row?.settings?.consoleTheme?.updatedAt ?? ""}`;
}

export interface PagePreviewEntry {
  /** Storage object key of the JPEG (dark, for a page drawn in both modes). */
  key: string;
  /** The same page in light, when it draws with the console's tokens. */
  lightKey?: string;
  /** The look it was drawn in (`pagePreviewLook`); absent = before looks were kept. */
  look?: string;
  renderedAt: string;
  /** `documents.content_revision` last seen holding this content. */
  contentRevision: number;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function readPagePreviews(
  metadata: unknown
): Record<string, PagePreviewEntry> {
  const out: Record<string, PagePreviewEntry> = {};
  for (const [checksum, value] of Object.entries(
    record(record(metadata).pagePreviews)
  )) {
    const entry = record(value);
    if (typeof entry.key !== "string") continue;
    out[checksum] = {
      key: entry.key,
      ...(typeof entry.lightKey === "string"
        ? { lightKey: entry.lightKey }
        : {}),
      ...(typeof entry.look === "string" ? { look: entry.look } : {}),
      renderedAt: String(entry.renderedAt ?? ""),
      contentRevision: Number(entry.contentRevision ?? 0),
    };
  }
  return out;
}

export function pagePreviewKeys(metadata: unknown): string[] {
  return Object.values(readPagePreviews(metadata)).flatMap(pagePreviewFiles);
}

/** One entry's stored files. */
export function pagePreviewFiles(entry: PagePreviewEntry): string[] {
  return entry.lightKey ? [entry.key, entry.lightKey] : [entry.key];
}

/** Why the last render of a page kept no picture. */
export interface PagePreviewError {
  reason: string;
  at: string;
  look?: string;
  contentRevision?: number;
}

export function readPagePreviewError(
  metadata: unknown
): PagePreviewError | null {
  const error = record(record(metadata).pagePreviewError);
  if (typeof error.at !== "string") return null;
  return {
    reason: String(error.reason ?? ""),
    at: error.at,
    ...(typeof error.look === "string" ? { look: error.look } : {}),
    ...(typeof error.contentRevision === "number"
      ? { contentRevision: error.contentRevision }
      : {}),
  };
}

/**
 * The picture of the content at `contentRevision` (`current: true`), else the
 * newest one there is; null = the page has none.
 */
export function latestPagePreview(
  metadata: unknown,
  contentRevision: number
): { previewId: string; key: string; current: boolean } | null {
  const entries = Object.entries(readPagePreviews(metadata));
  const exact = entries.find(([, e]) => e.contentRevision === contentRevision);
  const found =
    exact ??
    entries.sort(([, a], [, b]) => b.renderedAt.localeCompare(a.renderedAt))[0];
  return found
    ? { previewId: found[0], key: found[1].key, current: !!exact }
    : null;
}
