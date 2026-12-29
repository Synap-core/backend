/**
 * Read an html page's small picture, under the document's read floor. The
 * bytes come back as a `data:` URL: a sandboxed frame loads only data: and
 * blob: images. A storage failure throws; "no picture" is `previewId: null`.
 *
 * A project guest reads RELEASED versions only, so sees a released version's
 * picture only, as `documents.get` answers it the released text.
 */

import { TRPCError } from "@trpc/server";
import {
  db,
  and,
  eq,
  documentVersions,
  isHtmlPageBody,
  latestPagePreview,
  pagePreviewLook,
  readPagePreviewError,
  readPagePreviews,
  PAGE_PREVIEW_HEIGHT,
  PAGE_PREVIEW_MAX_BYTES,
  PAGE_PREVIEW_WIDTH,
  type PagePreviewEntry,
} from "@synap/database";
import { enqueuePagePreview } from "@synap/events";
import { storage } from "@synap/storage";
import type { PagePictureAnswer } from "@synap-core/types/cell-bridge";
import {
  isReleasedOnlyReader,
  loadReadableDocument,
} from "../../utils/document-edit-access.js";
import {
  assertGuestMayReadVersion,
  currentReleaseOf,
} from "../document-patch/read-document-at.js";

/** How long a failed render stands before a reader asks for the page to be drawn again. */
const RETRY_FAILED_AFTER_MS = 10 * 60_000;

const jpegDataUrl = (image: Buffer) =>
  `data:image/jpeg;base64,${image.toString("base64")}`;

export async function readPagePreview(input: {
  documentId: string;
  userId: string;
  versionId?: string;
}) {
  const document = await loadReadableDocument(input.userId, input.documentId);
  let { versionId } = input;
  if (await isReleasedOnlyReader(input.userId, document)) {
    if (versionId) await assertGuestMayReadVersion(document, versionId);
    else versionId = (await currentReleaseOf(document)).id;
  }
  let found: { previewId: string; key: string; current: boolean } | null;
  if (versionId) {
    const [version] = await db
      .select({ checksum: documentVersions.checksum })
      .from(documentVersions)
      .where(
        and(
          eq(documentVersions.id, versionId),
          eq(documentVersions.documentId, document.id)
        )
      )
      .limit(1);
    if (!version) {
      throw new TRPCError({ code: "NOT_FOUND", message: "Version not found" });
    }
    const checksum = version.checksum ?? "";
    const entry = readPagePreviews(document.metadata)[checksum];
    found = entry
      ? {
          previewId: checksum,
          key: entry.key,
          current: entry.contentRevision === document.contentRevision,
        }
      : null;
  } else {
    found = latestPagePreview(document.metadata, document.contentRevision);
  }
  if (!found) return { previewId: null, dataUrl: null, current: false };
  const image = await storage.downloadBuffer(found.key);
  return {
    previewId: found.previewId,
    dataUrl: jpegDataUrl(image),
    current: found.current,
  };
}

/**
 * The picture of the version this viewer reads NOW (`documents.picture`, and
 * the frame read of the same name). A document they may not read is refused
 * by the same floor as `documents.get`.
 *
 * `pending` asks for the picture: the content moved on, the page was made
 * before pictures were kept, or its picture is in an older look. The job is
 * debounced per document, so many readers cost one render. An older picture is
 * never answered as the current one.
 *
 * The size: a picture over `PAGE_PREVIEW_MAX_BYTES` is not kept by the job
 * (`failed`) nor handed out here (`too-large`), so an answer is at most 267 k
 * characters, under the bridge's 1 M cap (`CELL_BRIDGE_MAX_ANSWER_CHARS`).
 */
export async function readPagePicture(input: {
  documentId: string;
  userId: string;
  theme: "light" | "dark";
}): Promise<PagePictureAnswer> {
  const document = await loadReadableDocument(input.userId, input.documentId);
  // The job's own test: what it skips is never "being drawn".
  if (
    !document.storageKey ||
    document.type === "file" ||
    !isHtmlPageBody(document)
  ) {
    return { status: "none", reason: "not-a-page" };
  }
  const previews = readPagePreviews(document.metadata);

  if (await isReleasedOnlyReader(input.userId, document)) {
    const { checksum } = await currentReleaseOf(document);
    const entry = checksum ? previews[checksum] : undefined;
    return checksum && entry
      ? pictureOf(checksum, entry, input.theme)
      : { status: "none", reason: "not-drawn" };
  }

  const { contentRevision } = document;
  const look = await pagePreviewLook(db);
  const current = Object.entries(previews).find(
    ([, e]) => e.contentRevision === contentRevision && e.look === look
  );
  if (current) return pictureOf(current[0], current[1], input.theme);

  if (!process.env.PAGE_RENDER_URL?.trim()) {
    return { status: "none", reason: "off" };
  }
  const error = readPagePreviewError(document.metadata);
  if (
    error?.contentRevision === contentRevision &&
    error.look === look &&
    Date.now() - Date.parse(error.at) < RETRY_FAILED_AFTER_MS
  ) {
    return { status: "none", reason: "failed" };
  }
  await enqueuePagePreview({ documentId: document.id });
  return { status: "pending" };
}

async function pictureOf(
  versionId: string,
  entry: PagePreviewEntry,
  theme: "light" | "dark"
): Promise<PagePictureAnswer> {
  const key = theme === "light" ? (entry.lightKey ?? entry.key) : entry.key;
  const image = await storage.downloadBuffer(key);
  if (image.length > PAGE_PREVIEW_MAX_BYTES) {
    return { status: "none", reason: "too-large" };
  }
  return {
    status: "ready",
    versionId,
    width: PAGE_PREVIEW_WIDTH,
    height: PAGE_PREVIEW_HEIGHT,
    dataUrl: jpegDataUrl(image),
  };
}
