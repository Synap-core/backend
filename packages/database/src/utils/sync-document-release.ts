/**
 * Document releases over the file sync (versions plan b24e4f1a, Track 2
 * slice 3). A release MARKS an existing `document_versions` row (0533), so
 * the row it marks may have reached a peer long before it was released. The
 * file push (`jobs` `sync-push-files.ts`) therefore carries a release three
 * ways, and the receiver (`/api/sync/receive-file*`) takes it through here:
 *
 *   - phase A, `/receive-file`: the document row with its
 *     `released_version_id` pointer (promote bumps `updated_at`, the cursor);
 *   - phase B, `/receive-file-version`: a row sent for the first time carries
 *     its release fields, inserted with it;
 *   - phase C, `/receive-file-release`: a row released AFTER it was sent (its
 *     `released_at` past the `releases` cursor) is marked here.
 *
 * ORDER IS SAFE EITHER WAY. The pointer has no FK: it may arrive before the
 * row, or before the row is marked; a read resolves it by joining on
 * (id, document_id, kind = 'release') and answers "no release yet" until both
 * are here. A release a peer sends is never applied half: every field or none
 * (the 0533 shape CHECK would refuse a half anyway).
 *
 * A NUMBER ALREADY TAKEN here by another row (both pods released the same
 * document while apart) is NOT applied: the row stays a draft on this pod and
 * the conflict is reported to the caller, which logs it. The sync never
 * renumbers a release.
 */

import { and, eq, ne } from "drizzle-orm";
import { db } from "../client-pg.js";
import {
  documentVersionIsDraft,
  documentVersions,
} from "../schema/documents.js";

/** The release fields of a version as the file push sends them. */
export interface SyncReleaseFields {
  kind?: string | null;
  releaseNumber?: number | null;
  label?: string | null;
  releasedBy?: string | null;
  releasedAt?: string | null;
}

/** The release columns a received version carries, or null for a draft. */
export interface ReceivedReleaseColumns {
  kind: "release";
  releaseNumber: number;
  label: string | null;
  releasedBy: string;
  releasedAt: Date;
}

/**
 * The columns a release sent by a peer writes, or null when the payload is a
 * draft or an incomplete release (applied as a draft, never half).
 */
export function receivedReleaseColumns(
  fields: SyncReleaseFields
): ReceivedReleaseColumns | null {
  if (fields.kind !== "release") return null;
  const n = fields.releaseNumber;
  if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > 2_147_483_647)
    return null;
  if (!fields.releasedBy) return null;
  const at = fields.releasedAt ? new Date(fields.releasedAt) : null;
  if (!at || Number.isNaN(at.getTime())) return null;
  return {
    kind: "release",
    releaseNumber: n,
    label: fields.label ? fields.label : null,
    releasedBy: fields.releasedBy,
    releasedAt: at,
  };
}

/** The release fields the file push sends for a version row. */
export function releaseFieldsForSync(row: {
  kind: string | null;
  releaseNumber: number | null;
  label: string | null;
  releasedBy: string | null;
  releasedAt: Date | null;
}): SyncReleaseFields {
  if (row.kind !== "release") return { kind: "draft" };
  return {
    kind: "release",
    releaseNumber: row.releaseNumber,
    label: row.label,
    releasedBy: row.releasedBy,
    releasedAt: row.releasedAt ? row.releasedAt.toISOString() : null,
  };
}

/** Is `releaseNumber` already another row's release on this document here? */
export async function releaseNumberTakenHere(
  documentId: string,
  releaseNumber: number,
  exceptVersionId: string
): Promise<boolean> {
  const rows = await db
    .select({ id: documentVersions.id })
    .from(documentVersions)
    .where(
      and(
        eq(documentVersions.documentId, documentId),
        eq(documentVersions.releaseNumber, releaseNumber),
        ne(documentVersions.id, exceptVersionId)
      )
    )
    .limit(1);
  return rows.length > 0;
}

export type MarkReceivedReleaseOutcome =
  | "marked"
  | "already_release"
  | "version_not_here"
  | "other_document"
  | "number_taken";

/**
 * Mark a version row this pod already holds as the release a peer sent.
 * Writes only the release fields of a DRAFT row (the 0533 trigger allows
 * exactly that change); a release here is frozen and left as it is.
 */
export async function markReceivedRelease(input: {
  documentId: string;
  versionId: string;
  release: ReceivedReleaseColumns;
}): Promise<MarkReceivedReleaseOutcome> {
  const [row] = await db
    .select({
      documentId: documentVersions.documentId,
      kind: documentVersions.kind,
    })
    .from(documentVersions)
    .where(eq(documentVersions.id, input.versionId))
    .limit(1);
  if (!row) return "version_not_here";
  if (row.documentId !== input.documentId) return "other_document";
  if (row.kind === "release") return "already_release";
  if (
    await releaseNumberTakenHere(
      input.documentId,
      input.release.releaseNumber,
      input.versionId
    )
  ) {
    return "number_taken";
  }
  const marked = await db
    .update(documentVersions)
    .set(input.release)
    .where(
      and(
        eq(documentVersions.id, input.versionId),
        documentVersionIsDraft()
      )
    )
    .returning({ id: documentVersions.id });
  return marked.length > 0 ? "marked" : "already_release";
}
