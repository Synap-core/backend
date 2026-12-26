/**
 * Read an html page's small picture, under the document's read floor. The
 * bytes come back as a `data:` URL: a sandboxed frame loads only data: and
 * blob: images. A storage failure throws; "no picture" is `previewId: null`.
 */

import { TRPCError } from "@trpc/server";
import {
  db,
  and,
  eq,
  documentVersions,
  latestPagePreview,
  readPagePreviews,
} from "@synap/database";
import { storage } from "@synap/storage";
import { loadReadableDocument } from "../../utils/document-edit-access.js";

export async function readPagePreview(input: {
  documentId: string;
  userId: string;
  versionId?: string;
}) {
  const document = await loadReadableDocument(input.userId, input.documentId);
  let found: { previewId: string; key: string; current: boolean } | null;
  if (input.versionId) {
    const [version] = await db
      .select({ checksum: documentVersions.checksum })
      .from(documentVersions)
      .where(
        and(
          eq(documentVersions.id, input.versionId),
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
    dataUrl: `data:image/jpeg;base64,${image.toString("base64")}`,
    current: found.current,
  };
}
