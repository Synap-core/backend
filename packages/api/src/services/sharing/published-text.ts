/**
 * THE TEXT A PUBLIC LINK SHOWS: which version of a document a publish pins, the
 * version a person's own publish saves first, and how the text behind a live
 * link stands against what publishing again would show.
 *
 * An editor writes a document's text without cutting a version, so the newest
 * version can be older than what its author sees. A person who publishes means
 * the text on their screen: it is made a version first, by the save "Make a
 * page" uses ({@link checkpointDraftBase}: none is added when nothing moved).
 *
 * Only a stored TEXT, with no release, that this person may edit. Everything
 * else is published as it always was: a released document publishes its
 * release, a web page saves before it is sent (`page-sending.ts`), a file or an
 * inline body has no text written apart from its versions.
 */

import { TRPCError } from "@trpc/server";
import {
  and,
  desc,
  eq,
  type getDb,
  readDocumentVersionContent,
} from "@synap/database";
import { documents, documentVersions } from "@synap/database/schema";
import { createLogger } from "@synap-core/core";
import { isPublicCopyText } from "@synap-core/types/documents";
import {
  canEditDocument,
  loadReadableDocument,
} from "../../utils/document-edit-access.js";
import { viewerLocale } from "../access-reading.js";
import { checkpointDraftBase } from "../document-patch/draft-merge.js";
import { readCurrentDocumentBody } from "../document-patch/read-document-at.js";
import { readOmitsStoredBody } from "../document-patch/read-document.js";

type Db = Awaited<ReturnType<typeof getDb>>;

const logger = createLogger({ module: "published-text" });

/**
 * What a publish pins: the document's RELEASE when it has one, else its latest
 * checkpoint. The release pointer has no foreign key (0533 §2), so it is
 * resolved by joining on (id, document_id, kind = 'release'): a dangling
 * pointer, or one naming another document's row, falls back to the latest
 * checkpoint, never to another document's text. ONE pin column
 * (`published_document_version_id`) holds either; a pin to a superseded
 * release stays until the next publish.
 */
export async function publishPinId(
  database: Db,
  documentId: string | null
): Promise<string | null> {
  if (!documentId) return null;
  const [released] = await database
    .select({ id: documentVersions.id })
    .from(documents)
    .innerJoin(
      documentVersions,
      and(
        eq(documentVersions.id, documents.releasedVersionId),
        eq(documentVersions.documentId, documents.id),
        eq(documentVersions.kind, "release")
      )
    )
    .where(eq(documents.id, documentId))
    .limit(1);
  return released?.id ?? (await latestCheckpointId(database, documentId));
}

/** The latest checkpoint of a record's document (a publish's fallback pin). */
async function latestCheckpointId(
  database: Db,
  documentId: string
): Promise<string | null> {
  const [v] = await database
    .select({ id: documentVersions.id })
    .from(documentVersions)
    .where(eq(documentVersions.documentId, documentId))
    .orderBy(desc(documentVersions.version), desc(documentVersions.createdAt))
    .limit(1);
  return v?.id ?? null;
}

/** The document's row as it is now, and whether its release is what goes out. */
async function textRow(database: Db, documentId: string) {
  const [row] = await database
    .select({
      type: documents.type,
      mimeType: documents.mimeType,
      storageKey: documents.storageKey,
      releasedVersionId: documents.releasedVersionId,
    })
    .from(documents)
    .where(eq(documents.id, documentId))
    .limit(1);
  // Read from the row, before anything else is asked of the pod.
  if (!row || !isPublicCopyText(row.type) || readOmitsStoredBody(row))
    return null;
  const pin = await publishPinId(database, documentId);
  return {
    stored: row.storageKey !== null,
    pin,
    released: pin !== null && pin === row.releasedVersionId,
  };
}

/** The document, when this person may change its text; else null. */
async function editable(userId: string, documentId: string) {
  try {
    const document = await loadReadableDocument(userId, documentId);
    return (await canEditDocument(userId, document)).allowed ? document : null;
  } catch (err) {
    // Whoever may publish a record may still not read its document.
    if (err instanceof TRPCError && err.code === "NOT_FOUND") return null;
    throw err;
  }
}

/** What the document's history says of a version saved here. */
export const PUBLISHED_TEXT_MESSAGE = {
  en: "Saved for its public link",
  fr: "Enregistré pour son lien public",
} as const;

/** The console tells this refusal apart by it (`error.data.reasonCode`). */
export const TEXT_STILL_CHANGING = "TEXT_STILL_CHANGING" as const;

/** The document is read again, and saved again, this many times. */
const SAVE_TRIES = 3;

/**
 * Make the text as it is now a version, for the publish that follows, and say
 * which: that very version is what goes out. `null`: nothing to save here, the
 * publish pins what it always did. It throws when the text could not be saved,
 * so nothing is published.
 */
export async function saveTextToPublish(
  database: Db,
  userId: string,
  documentId: string | null
): Promise<string | null> {
  if (!documentId) return null;
  try {
    for (let i = 0; i < SAVE_TRIES; i += 1) {
      // All of it again each time: a release may have been made meanwhile.
      const text = await textRow(database, documentId);
      if (!text?.stored || text.released) return null;
      const document = await editable(userId, documentId);
      if (!document) return null;
      const versionId = await checkpointDraftBase(
        document,
        document.contentRevision,
        PUBLISHED_TEXT_MESSAGE[
          (await viewerLocale(userId)) === "fr" ? "fr" : "en"
        ]
      );
      // Undefined: a text (never a page here) that moved since it was read.
      if (versionId) return versionId;
    }
  } catch (err) {
    logger.error(
      { err, documentId },
      "The text could not be saved for its public link"
    );
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message:
        "The text could not be saved as a version, so nothing was published. Try again.",
      cause: err,
    });
  }
  throw new TRPCError({
    code: "CONFLICT",
    message:
      "The text is still being changed, so nothing was published. Try again in a moment.",
    cause: { reasonCode: TEXT_STILL_CHANGING },
  });
}

/**
 * The text a live link shows, against what publishing again would show:
 *   same     the same text;
 *   changed  another one;
 *   release  the document's current release, which is what goes out whatever was
 *            written since;
 *   held     the text moved on, but this person may not change it, so their
 *            publish would show the same version again;
 *   unread   one of the two could not be read. Never "same".
 * `null`: not a text (a web page, a file), which says it elsewhere or not at all.
 */
export type PublishedTextState =
  "same" | "changed" | "release" | "held" | "unread";

export async function publishedTextState(
  database: Db,
  userId: string,
  documentId: string | null,
  shownVersionId: string | null
): Promise<PublishedTextState | null> {
  if (!documentId) return null;
  const text = await textRow(database, documentId);
  if (!text) return null;
  if (text.released) return shownVersionId === text.pin ? "release" : "changed";
  // An inline body IS its newest version.
  if (!text.stored) return shownVersionId === text.pin ? "same" : "changed";
  const mayEdit = (await editable(userId, documentId)) !== null;
  // Their publish shows the newest version, whatever was written since.
  if (!mayEdit && shownVersionId !== text.pin) return "changed";
  try {
    if (!shownVersionId) return "changed";
    const [[shown], [document]] = await Promise.all([
      database
        .select()
        .from(documentVersions)
        .where(
          and(
            eq(documentVersions.id, shownVersionId),
            eq(documentVersions.documentId, documentId)
          )
        )
        .limit(1),
      // Only what reading its body needs: the row also holds the live room.
      database
        .select({
          id: documents.id,
          type: documents.type,
          mimeType: documents.mimeType,
          storageKey: documents.storageKey,
        })
        .from(documents)
        .where(eq(documents.id, documentId))
        .limit(1),
    ]);
    if (!shown || !document) return "unread";
    const [then, now] = await Promise.all([
      readDocumentVersionContent(shown),
      readCurrentDocumentBody(document),
    ]);
    if (now.omitted) return "unread";
    if (then === now.content) return "same";
    return mayEdit ? "changed" : "held";
  } catch (err) {
    // The rest of the answer stands: a link is seen and stopped all the same.
    logger.warn(
      { err, documentId },
      "The text behind a public link could not be compared"
    );
    return "unread";
  }
}
