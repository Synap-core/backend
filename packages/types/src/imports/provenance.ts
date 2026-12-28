/**
 * What an import keeps about itself on a record it writes: its bookkeeping,
 * never the record's content. ONE list: the pod never compares these as
 * content nor fills them onto a record linked by name (`import-stable-identity.ts`
 * re-exports it), and a review never shows them to the person beside the
 * record's own fields (S3 run 6121331d, 17 Dec 2026: "Content hash 17ff4e…",
 * "Import source dir:4869…", "Import field hashes" on every new note).
 */

/** The per-run pointer to the staged source document. */
export const IMPORT_SOURCE_DOCUMENT_PROPERTY = "importSourceDocumentId";

/** The source root a vault import's records came from (its own lists filter on it). */
export const IMPORT_SOURCE_PROPERTY = "importSource";

/** The file's path in its source: the one provenance a reviewer may read. */
export const IMPORT_SOURCE_PATH_PROPERTY = "sourcePath";

/**
 * The unit of its note a record was drawn from (segment-first import, plan
 * 4ad38d8f): a hash of the note's path, the unit's headings and its text, so a
 * re-import can find the record again by key.
 */
export const IMPORT_UNIT_KEY_PROPERTY = "importUnitKey";

export const IMPORT_PROVENANCE_PROPERTIES: ReadonlySet<string> = new Set([
  IMPORT_SOURCE_PATH_PROPERTY,
  "contentHash",
  "importFieldHashes",
  IMPORT_SOURCE_DOCUMENT_PROPERTY,
  IMPORT_SOURCE_PROPERTY,
  IMPORT_UNIT_KEY_PROPERTY,
]);

/**
 * A record's field a review shows: everything but the import's bookkeeping;
 * its source path stays (where the record came from, said once).
 */
export function reviewShowsImportField(key: string): boolean {
  return (
    key === IMPORT_SOURCE_PATH_PROPERTY ||
    !IMPORT_PROVENANCE_PROPERTIES.has(key)
  );
}
