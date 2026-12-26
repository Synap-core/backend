/**
 * The small pictures of an html page, on `documents.metadata.pagePreviews`,
 * keyed by the CHECKSUM of the content each one draws. A version row "has" a
 * picture when its own `checksum` names one, so a checkpoint, a restore or a
 * release needs no write on `document_versions` (a released row is frozen).
 */

export interface PagePreviewEntry {
  /** Storage object key of the JPEG. */
  key: string;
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
      renderedAt: String(entry.renderedAt ?? ""),
      contentRevision: Number(entry.contentRevision ?? 0),
    };
  }
  return out;
}

export function pagePreviewKeys(metadata: unknown): string[] {
  return Object.values(readPagePreviews(metadata)).map((e) => e.key);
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
