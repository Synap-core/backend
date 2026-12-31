/**
 * `at`: WHICH state of a document a read serves (versions plan b24e4f1a,
 * Track 2 slice 2): the grammar, the answer's shape and the revision guard.
 * Pure (no database): the reads live in `read-document-at.ts`.
 *
 * Grammar, in this order:
 *   - `latest` (or absent)  the document as it is now: the one editable state;
 *   - `released`            the document's current release (`documents.
 *                           released_version_id`);
 *   - a bare integer        a RELEASE number (1, 2, 3), never a version row's
 *                           `version`: version numbers repeat (the claim door
 *                           fills holes, whiteboard snapshots, sync);
 *   - a uuid                a version ROW id of THIS document, draft or release;
 *   - anything else         a release label (the newest release carrying it).
 * A label spelled like one of the forms above cannot be read by label.
 *
 * THE RULE this module holds: a read of anything but `latest` hands out no
 * edit `revision` ({@link servedRevision}). An agent that read release 2 and
 * passed its revision back as `baseRevision` would write release 2's text over
 * newer work; with no revision, `replace_all` is refused and every other op
 * applies to the latest text it re-reads.
 */

import { isUuid } from "@synap-core/types/property-render";

/** The read contract's version: bumped when the `at` answer changes shape. */
export const DOCUMENT_AT_CONTRACT = 1 as const;

/** The longest `at` a door accepts (a label is short prose, never a body). */
export const DOCUMENT_AT_MAX_LENGTH = 200;

export const DOCUMENT_AT_LATEST = "latest";
export const DOCUMENT_AT_RELEASED = "released";

/** What an `at` asks for, parsed. */
export type DocumentAtRef =
  | { kind: "latest" }
  | { kind: "released" }
  | { kind: "release"; releaseNumber: number }
  | { kind: "version"; versionId: string }
  | { kind: "label"; label: string };

const INTEGER_RE = /^\d+$/;

/** Parse an `at` by the grammar above. Absent or blank reads as `latest`. */
export function parseDocumentAt(at: string | undefined): DocumentAtRef {
  const raw = (at ?? "").trim();
  if (raw === "" || raw === DOCUMENT_AT_LATEST) return { kind: "latest" };
  if (raw === DOCUMENT_AT_RELEASED) return { kind: "released" };
  if (INTEGER_RE.test(raw)) {
    return { kind: "release", releaseNumber: Number(raw) };
  }
  if (isUuid(raw)) return { kind: "version", versionId: raw };
  return { kind: "label", label: raw };
}

/** The release a version row is, when it is one. */
export interface DocumentAtRelease {
  number: number;
  label: string | null;
  releasedAt: Date;
  releasedBy: string;
}

/**
 * Which ref resolved, carried by every `at` answer (the versioned read
 * contract): what was asked, how it was read, and the version row served.
 */
export interface DocumentAtResolution {
  contract: typeof DOCUMENT_AT_CONTRACT;
  /** The `at` the caller sent, trimmed (`latest` when absent). */
  asked: string;
  /** How it was read: the grammar's form. */
  ref: DocumentAtRef["kind"];
  /** True only for `latest`: the one state an edit may start from. */
  isLatest: boolean;
  /** The version row served; null for `latest` (the live body is no row). */
  versionId: string | null;
  /** That row's `version` (informational: version numbers repeat). */
  version: number | null;
  /** When that row was written. */
  createdAt: Date | null;
  /** The release that row is, or null for a draft and for `latest`. */
  release: DocumentAtRelease | null;
}

/** Why an `at` read found nothing (`cause.reasonCode` on the refusal). */
export const DOCUMENT_AT_MISS = {
  /** `released` on a document never released (or a pointer that resolves to no release of it). */
  noRelease: "NO_RELEASE",
  /** A release number or label this document has no release under. */
  releaseNotFound: "RELEASE_NOT_FOUND",
  /** A version id that is no version of this document. */
  versionNotFound: "VERSION_NOT_FOUND",
  /** The version row holds realtime editor state, not the document. */
  versionNotReadable: "VERSION_NOT_READABLE",
} as const;

/** Is this error the typed miss "this document has no release"? */
export function isNoReleaseMiss(err: unknown): boolean {
  const cause = (err as { cause?: { reasonCode?: unknown } } | null)?.cause;
  return cause?.reasonCode === DOCUMENT_AT_MISS.noRelease;
}

/**
 * THE guard: the edit revision a read may hand out. Only a `latest` read
 * carries one; any other read omits the key entirely, so a caller cannot pass
 * a past state's revision back as `baseRevision`.
 */
export function servedRevision(
  at: Pick<DocumentAtResolution, "isLatest">,
  contentRevision: number
): { revision: number } | Record<never, never> {
  return at.isLatest ? { revision: contentRevision } : {};
}
