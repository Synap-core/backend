/**
 * The version LIST the history panel reads (versions plan b24e4f1a, Track 2
 * slice 3): every row of one document, newest first, paged by a keyset cursor
 * so no release is ever dropped by a row cap (`documents.listVersions` keeps
 * its newest-20 answer, unchanged: synap-app compiles against it).
 *
 * Each row says what it is (`kind`, and for a release its number, label, who
 * released it and when) and who wrote it (`authorKind` user | ai | system,
 * `authorId`, `authorName`), so the panel can collapse an agent's run of
 * drafts itself. `kind: "release"` lists releases only.
 *
 * `canRelease` says whether THIS reader may make a release (the promote door's
 * own rule, `releaseRefusal`), so the panel offers the act only to who can
 * finish it. New field on this door only: `documents.listVersions` is unchanged.
 *
 * Read floor only (`loadReadableDocument`): history is a read. No content and
 * no edit `revision` in the answer.
 */

import {
  db,
  and,
  desc,
  eq,
  documentVersions,
  drizzleSql,
} from "@synap/database";
import {
  isReleasedOnlyReader,
  loadReadableDocument,
} from "../../utils/document-edit-access.js";
import { resolveActorNames } from "../../utils/resolve-actor-names.js";
import { releaseRefusal } from "./promote-release.js";

export const DOCUMENT_VERSION_LIST_KINDS = ["all", "release"] as const;
export type DocumentVersionListKind =
  (typeof DOCUMENT_VERSION_LIST_KINDS)[number];

export const DOCUMENT_VERSION_LIST_DEFAULT_LIMIT = 50;
export const DOCUMENT_VERSION_LIST_MAX_LIMIT = 100;

export interface ListDocumentVersionsInput {
  documentId: string;
  userId: string;
  kind?: DocumentVersionListKind;
  /** The last row id of the previous page (`nextCursor`). */
  cursor?: string | null;
  limit?: number;
}

/** A row's columns, never its content. */
const listColumns = {
  id: documentVersions.id,
  version: documentVersions.version,
  message: documentVersions.message,
  author: documentVersions.author,
  authorId: documentVersions.authorId,
  createdAt: documentVersions.createdAt,
  size: documentVersions.size,
  mimeType: documentVersions.mimeType,
  storageKey: documentVersions.storageKey,
  kind: documentVersions.kind,
  releaseNumber: documentVersions.releaseNumber,
  label: documentVersions.label,
  releasedBy: documentVersions.releasedBy,
  releasedAt: documentVersions.releasedAt,
};

export async function listDocumentVersions(input: ListDocumentVersionsInput) {
  const document = await loadReadableDocument(input.userId, input.documentId);
  const limit = Math.min(
    Math.max(input.limit ?? DOCUMENT_VERSION_LIST_DEFAULT_LIMIT, 1),
    DOCUMENT_VERSION_LIST_MAX_LIMIT
  );
  const ofThisDocument = eq(documentVersions.documentId, document.id);
  // A project guest lists RELEASES only, at or before the current one (no
  // current release, no list): never a draft or an unreleased version.
  const guest = await isReleasedOnlyReader(input.userId, document);
  const kind = guest ? "release" : input.kind;
  const guestCeiling = guest
    ? document.releasedVersionId
      ? drizzleSql`${documentVersions.releaseNumber} <= (
          select r.release_number from document_versions r
           where r.id = ${document.releasedVersionId}
             and r.document_id = ${document.id} and r.kind = 'release')`
      : drizzleSql`false`
    : undefined;

  const [rows, pointed] = await Promise.all([
    db
      .select(listColumns)
      .from(documentVersions)
      .where(
        and(
          ofThisDocument,
          kind === "release" ? eq(documentVersions.kind, "release") : undefined,
          guestCeiling,
          // Keyset on (created_at, id), read from the cursor row itself so no
          // timestamp precision is lost through JS. A cursor that is not a row
          // of this document matches nothing.
          input.cursor
            ? drizzleSql`(${documentVersions.createdAt}, ${documentVersions.id}) < (
                select c.created_at, c.id from document_versions c
                 where c.id = ${input.cursor} and c.document_id = ${document.id})`
            : undefined
        )
      )
      .orderBy(desc(documentVersions.createdAt), desc(documentVersions.id))
      .limit(limit + 1),
    // The pointer as a read resolves it (no FK: a dangling or foreign pointer
    // is "no release yet").
    document.releasedVersionId
      ? db
          .select({ id: documentVersions.id })
          .from(documentVersions)
          .where(
            and(
              eq(documentVersions.id, document.releasedVersionId),
              ofThisDocument,
              eq(documentVersions.kind, "release")
            )
          )
          .limit(1)
      : Promise.resolve([] as Array<{ id: string }>),
  ]);

  const page = rows.slice(0, limit);
  // A ternary, not `?.id ?? null`: indexing drops `undefined`, so that form
  // types as `string` and the generated API type loses the null.
  const currentReleaseId = pointed.length > 0 ? pointed[0]!.id : null;
  const canRelease = (await releaseRefusal(input.userId, document)) === null;
  const names = await resolveActorNames([
    ...page.map((v) => v.authorId),
    ...page.flatMap((v) => (v.releasedBy ? [v.releasedBy] : [])),
  ]);

  return {
    versions: page.map((v) => {
      const isRelease = v.kind === "release";
      return {
        id: v.id,
        version: v.version,
        message: v.message,
        kind: isRelease ? ("release" as const) : ("draft" as const),
        releaseNumber: isRelease ? v.releaseNumber : null,
        label: isRelease ? v.label : null,
        releasedBy: isRelease ? v.releasedBy : null,
        releasedByName:
          isRelease && v.releasedBy ? (names.get(v.releasedBy) ?? null) : null,
        releasedAt: isRelease ? v.releasedAt : null,
        isCurrentRelease: v.id === currentReleaseId,
        authorKind: v.author,
        authorId: v.authorId,
        authorName: names.get(v.authorId) ?? null,
        createdAt: v.createdAt,
        size: v.size,
        mimeType: v.mimeType,
        hasStoredSnapshot: !!v.storageKey,
      };
    }),
    nextCursor:
      rows.length > limit ? (page[page.length - 1]?.id ?? null) : null,
    currentReleaseId,
    canRelease,
    currentVersion: document.currentVersion,
  };
}
