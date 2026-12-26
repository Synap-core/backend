/**
 * Page preview — the pod keeps a small picture of each html page version
 * (founder, 26 Dec 2026: "the pod renders it on save").
 *
 * The job renders the STORED body in the `page-render` headless browser and
 * keeps a JPEG keyed by the content's checksum (`utils/page-preview.ts` in
 * @synap/database). Scripts run; the network does not: the page is drawn inside
 * an `allow-scripts` sandboxed frame (no popups, so no `window.open` request),
 * the frame's own CSP is put in the page, every request but data:/blob:/about:
 * is refused in the render request, and the service sits on a network with no
 * egress.
 *
 * A render that fails is recorded on `metadata.pagePreviewError` and the job
 * ends: the save already happened and nothing retries in a loop. A storage or
 * database error throws (one retry).
 */

import type PgBoss from "pg-boss";
import {
  db,
  eq,
  drizzleSql,
  documents,
  documentVersions,
  documentContentChecksum,
  isHtmlPageBody,
  readPagePreviews,
  HTML_PAGE_MAX_BYTES,
} from "@synap/database";
import { storage } from "@synap/storage";
import { buildCellFrameCsp } from "@synap-core/types/cell-bridge";
import { createLogger } from "@synap-core/core";

const logger = createLogger({ module: "page-preview-worker" });

export const PAGE_PREVIEW_QUEUE = "page-preview";

export const PAGE_PREVIEW_TIMEOUT_MS = 15_000;
export const PAGE_PREVIEW_MAX_BYTES = 200_000;

export type PagePreviewResult =
  | {
      status: "skipped";
      reason: "disabled" | "missing" | "not-a-page";
    }
  | { status: "current" | "rendered" }
  | { status: "failed"; reason: string };

/** The page with the frame's CSP, placed where the parser reads it first. */
export function withFrameCsp(html: string): string {
  const meta = `<meta http-equiv="Content-Security-Policy" content="${buildCellFrameCsp()}">`;
  // After the doctype (before it would switch to quirks mode).
  const doctype = /^\uFEFF?\s*<!doctype[^>]*>/i.exec(html)?.[0] ?? "";
  return doctype + meta + html.slice(doctype.length);
}

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * The page inside the sandboxed frame pod admin draws it in. The wrapper has
 * NO CSP of its own: a srcdoc frame inherits its parent's, which would block
 * the page's scripts. `sandbox` stays exactly `allow-scripts`: a popup escapes
 * the render request's network block.
 */
function sandboxedPage(html: string): string {
  return (
    "<!doctype html><style>html,body{margin:0;height:100%;overflow:hidden}iframe{border:0;width:100%;height:100%;display:block}</style>" +
    `<iframe sandbox="allow-scripts" srcdoc="${escapeAttr(withFrameCsp(html))}"></iframe>`
  );
}

/** The `POST /screenshot` body (browserless v1): 1280x800 drawn at 640x400. */
export function screenshotRequest(html: string) {
  return {
    html: sandboxedPage(html),
    viewport: { width: 1280, height: 800, deviceScaleFactor: 0.5 },
    options: { type: "jpeg", quality: 60, fullPage: false },
    // Network OFF: a request that is not data:, blob: or about: is aborted.
    rejectRequestPattern: ["^(?!(data|blob|about):)"],
    gotoOptions: { waitUntil: "load", timeout: 10_000 },
    waitFor: 500,
  };
}

async function renderScreenshot(
  renderUrl: string,
  html: string
): Promise<Buffer> {
  const response = await fetch(`${renderUrl.replace(/\/$/, "")}/screenshot`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(screenshotRequest(html)),
    signal: AbortSignal.timeout(PAGE_PREVIEW_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`the render service answered ${response.status}`);
  }
  const image = Buffer.from(await response.arrayBuffer());
  if (image.length === 0 || image.length > PAGE_PREVIEW_MAX_BYTES) {
    throw new Error(`the picture is ${image.length} bytes`);
  }
  return image;
}

async function recordFailure(
  documentId: string,
  checksum: string,
  reason: string
): Promise<PagePreviewResult> {
  const patch = {
    pagePreviewError: { checksum, reason, at: new Date().toISOString() },
  };
  await db
    .update(documents)
    .set({
      metadata: drizzleSql`coalesce(${documents.metadata}, '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb`,
    })
    .where(eq(documents.id, documentId));
  logger.warn({ documentId, reason }, "page-preview: no picture");
  return { status: "failed", reason };
}

/**
 * Store the entry, and keep only the pictures that a version row's checksum or
 * the current content still names. Returns the dropped object keys, or null
 * when the document is gone.
 */
async function saveEntry(
  documentId: string,
  checksum: string,
  key: string,
  contentRevision: number
): Promise<string[] | null> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ metadata: documents.metadata })
      .from(documents)
      .where(eq(documents.id, documentId))
      .for("update");
    if (!row) return null;
    const versions = await tx
      .select({ checksum: documentVersions.checksum })
      .from(documentVersions)
      .where(eq(documentVersions.documentId, documentId));
    const versioned = new Set(versions.map((v) => v.checksum));
    const previews = readPagePreviews(row.metadata);
    const dropped: string[] = [];
    for (const [id, entry] of Object.entries(previews)) {
      if (id === checksum || versioned.has(id)) continue;
      dropped.push(entry.key);
      delete previews[id];
    }
    previews[checksum] = {
      key,
      renderedAt: previews[checksum]?.renderedAt ?? new Date().toISOString(),
      contentRevision,
    };
    await tx
      .update(documents)
      .set({
        metadata: drizzleSql`(coalesce(${documents.metadata}, '{}'::jsonb) - 'pagePreviewError') || ${JSON.stringify({ pagePreviews: previews })}::jsonb`,
      })
      .where(eq(documents.id, documentId));
    return dropped;
  });
}

export async function handlePagePreview(
  job: Pick<PgBoss.Job<{ documentId: string }>, "data">
): Promise<PagePreviewResult> {
  const renderUrl = process.env.PAGE_RENDER_URL?.trim();
  if (!renderUrl) return { status: "skipped", reason: "disabled" };
  const { documentId } = job.data;

  const [doc] = await db
    .select({
      userId: documents.userId,
      type: documents.type,
      mimeType: documents.mimeType,
      storageKey: documents.storageKey,
      metadata: documents.metadata,
      contentRevision: documents.contentRevision,
      deletedAt: documents.deletedAt,
    })
    .from(documents)
    .where(eq(documents.id, documentId))
    .limit(1);
  if (!doc || doc.deletedAt) return { status: "skipped", reason: "missing" };
  // A stored FILE (an uploaded .html) is bytes, not a page.
  if (!doc.storageKey || doc.type === "file" || !isHtmlPageBody(doc)) {
    return { status: "skipped", reason: "not-a-page" };
  }

  const content = await storage.downloadBuffer(doc.storageKey);
  const checksum = documentContentChecksum(content);
  const known = readPagePreviews(doc.metadata)[checksum];
  if (known) {
    await saveEntry(documentId, checksum, known.key, doc.contentRevision);
    return { status: "current" };
  }
  if (content.length > HTML_PAGE_MAX_BYTES) {
    return recordFailure(documentId, checksum, "the page is too large");
  }

  let image: Buffer;
  try {
    image = await renderScreenshot(renderUrl, content.toString("utf-8"));
  } catch (error) {
    return recordFailure(
      documentId,
      checksum,
      error instanceof Error ? error.message : String(error)
    );
  }

  const key = storage.buildPath(
    doc.userId,
    "document",
    documentId,
    `preview-${checksum.replace(/^sha256:/, "").slice(0, 16)}.jpg`
  );
  await storage.upload(key, image, { contentType: "image/jpeg" });
  const dropped = await saveEntry(
    documentId,
    checksum,
    key,
    doc.contentRevision
  );
  await Promise.allSettled(
    (dropped ?? [key]).map((old) => storage.delete(old))
  );
  return { status: "rendered" };
}
