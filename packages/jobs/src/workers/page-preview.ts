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
 * It is drawn as pod admin draws it: through the ONE wrapper of a page's frame
 * (`wrapHtmlForFrame`), with the console's own tokens, theme and fonts, read
 * from the console itself (`GET /api/frame-look`), so nothing here keeps a copy
 * of them. A page that uses those tokens is drawn in dark and in light; any
 * other page looks the same in both and is drawn once. Not here: a project's
 * brand (it depends on the reader's projects, a picture does not).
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
  pagePreviewFiles,
  pagePreviewLook,
  readPagePreviews,
  HTML_PAGE_MAX_BYTES,
  PAGE_PREVIEW_HEIGHT,
  PAGE_PREVIEW_MAX_BYTES,
  PAGE_PREVIEW_WIDTH,
  type PagePreviewEntry,
} from "@synap/database";
import { storage } from "@synap/storage";
import {
  frameNetworkCodeRefusal,
  frameUsesTokens,
  wrapHtmlForFrame,
} from "@synap-core/types/cell-bridge";
import { createLogger } from "@synap-core/core";

const logger = createLogger({ module: "page-preview-worker" });

export const PAGE_PREVIEW_QUEUE = "page-preview";

export const PAGE_PREVIEW_TIMEOUT_MS = 15_000;
const FRAME_LOOK_TIMEOUT_MS = 5_000;

export type PagePreviewResult =
  | {
      status: "skipped";
      reason: "disabled" | "missing" | "not-a-page";
    }
  | { status: "current" | "rendered" }
  | { status: "failed"; reason: string };

/** The CSS the console hands a frame, per mode (`GET /api/frame-look`). */
export interface FrameLook {
  dark: string;
  light: string;
  /** The console's own faces, as `data:` `@font-face` rules (a comment when it ships none). */
  fonts: string;
}

/** The console's look. Throws when the console does not give it: a page is never drawn in another one. */
async function readFrameLook(): Promise<FrameLook> {
  const base =
    process.env.POD_ADMIN_INTERNAL_URL?.trim() || "http://pod-admin:3000";
  let look: Partial<FrameLook>;
  try {
    const response = await fetch(`${base.replace(/\/$/, "")}/api/frame-look`, {
      signal: AbortSignal.timeout(FRAME_LOOK_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`answered ${response.status}`);
    look = (await response.json()) as Partial<FrameLook>;
  } catch (error) {
    throw new Error(
      `the console's look could not be read: ${error instanceof Error ? error.message : String(error)}`
    );
  }
  const { dark, light, fonts } = look;
  if (!dark || !light || !fonts) {
    throw new Error("the console's look could not be read: it is incomplete");
  }
  return { dark, light, fonts };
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
function sandboxedPage(html: string, tokens?: string): string {
  return (
    "<!doctype html><style>html,body{margin:0;height:100%;overflow:hidden}iframe{border:0;width:100%;height:100%;display:block}</style>" +
    `<iframe sandbox="allow-scripts" srcdoc="${escapeAttr(wrapHtmlForFrame(html, { tokens }))}"></iframe>`
  );
}

/**
 * The `POST /screenshot` body (browserless v1): 1280x800 drawn at 640x400.
 * `tokens`: the CSS of the console's look, for a page that draws with it.
 */
export function screenshotRequest(html: string, tokens?: string) {
  return {
    html: sandboxedPage(html, tokens),
    viewport: {
      width: PAGE_PREVIEW_WIDTH * 2,
      height: PAGE_PREVIEW_HEIGHT * 2,
      deviceScaleFactor: 0.5,
    },
    options: { type: "jpeg", quality: 60, fullPage: false },
    // Network OFF: a request that is not data:, blob: or about: is aborted.
    rejectRequestPattern: ["^(?!(data|blob|about):)"],
    gotoOptions: { waitUntil: "load", timeout: 10_000 },
    waitFor: 500,
  };
}

async function renderScreenshot(
  renderUrl: string,
  html: string,
  tokens?: string
): Promise<Buffer> {
  const response = await fetch(`${renderUrl.replace(/\/$/, "")}/screenshot`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(screenshotRequest(html, tokens)),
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

/** The page's picture, and its light one when it draws with the console's tokens. */
async function renderPage(
  renderUrl: string,
  html: string
): Promise<{ image: Buffer; light?: Buffer }> {
  if (!frameUsesTokens(html)) {
    return { image: await renderScreenshot(renderUrl, html) };
  }
  const { dark, light, fonts } = await readFrameLook();
  // One after the other: the service holds one session at a time.
  const image = await renderScreenshot(renderUrl, html, `${fonts}\n${dark}`);
  return {
    image,
    light: await renderScreenshot(renderUrl, html, `${fonts}\n${light}`),
  };
}

async function recordFailure(
  documentId: string,
  drawn: { checksum: string; look: string; contentRevision: number },
  reason: string
): Promise<PagePreviewResult> {
  const patch = {
    pagePreviewError: { ...drawn, reason, at: new Date().toISOString() },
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
  entry: PagePreviewEntry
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
    const kept = new Set(pagePreviewFiles(entry));
    for (const [id, old] of Object.entries(previews)) {
      if (id !== checksum && versioned.has(id)) continue;
      // The same content drawn again: only the files it no longer names.
      dropped.push(...pagePreviewFiles(old).filter((file) => !kept.has(file)));
      delete previews[id];
    }
    previews[checksum] = entry;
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
  const { contentRevision } = doc;
  // Read before the page is drawn: a theme saved meanwhile draws it again.
  const look = await pagePreviewLook(db);
  const known = readPagePreviews(doc.metadata)[checksum];
  if (known?.look === look) {
    const dropped = await saveEntry(documentId, checksum, {
      ...known,
      contentRevision,
    });
    await deleteFiles(dropped ?? []);
    return { status: "current" };
  }
  const drawn = { checksum, look, contentRevision };
  if (content.length > HTML_PAGE_MAX_BYTES) {
    return recordFailure(documentId, drawn, "the page is too large");
  }
  const page = content.toString("utf-8");
  // Such a page does not run for a reader either: its picture would be a blank.
  const refusal = frameNetworkCodeRefusal(page);
  if (refusal) return recordFailure(documentId, drawn, refusal);

  let pictures: Awaited<ReturnType<typeof renderPage>>;
  try {
    pictures = await renderPage(renderUrl, page);
  } catch (error) {
    return recordFailure(
      documentId,
      drawn,
      error instanceof Error ? error.message : String(error)
    );
  }

  const store = async (image: Buffer, mode: "" | "-light") => {
    const key = storage.buildPath(
      doc.userId,
      "document",
      documentId,
      `preview-${checksum.replace(/^sha256:/, "").slice(0, 16)}${mode}.jpg`
    );
    await storage.upload(key, image, { contentType: "image/jpeg" });
    return key;
  };
  const entry: PagePreviewEntry = {
    key: await store(pictures.image, ""),
    ...(pictures.light
      ? { lightKey: await store(pictures.light, "-light") }
      : {}),
    look,
    renderedAt: new Date().toISOString(),
    contentRevision,
  };
  const dropped = await saveEntry(documentId, checksum, entry);
  await deleteFiles(dropped ?? pagePreviewFiles(entry));
  return { status: "rendered" };
}

/** Best effort: a file left behind costs space, never a wrong picture. */
async function deleteFiles(keys: string[]): Promise<void> {
  await Promise.allSettled(keys.map((key) => storage.delete(key)));
}
