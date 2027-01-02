/**
 * The `at` READ (versions plan b24e4f1a, Track 2 slice 2): one resolver for
 * every read door: tRPC `documents.getAt`, hub `documents.getDocument` (MCP
 * `synap_get_document`, Hub REST `GET /documents/{id}?at=`). The grammar and
 * the revision guard are `document-at.ts`.
 *
 * The release pointer carries no foreign key (a peer receives a document
 * before its version rows), so it is resolved by joining on (id, document_id,
 * kind = 'release'): a dangling pointer, or one naming another document's
 * row, reads as "no release yet", never as another document's text.
 */

import { TRPCError } from "@trpc/server";
import {
  db,
  and,
  desc,
  eq,
  documentVersions,
  EntityBodyService,
  eventRepository,
  readDocumentVersionBuffer,
  readDocumentVersionContent,
} from "@synap/database";
import {
  isReleasedOnlyReader,
  loadReadableDocument,
  type DocumentRow,
} from "../../utils/document-edit-access.js";
import { readOmitsStoredBody } from "./read-document.js";
import {
  DOCUMENT_AT_CONTRACT,
  DOCUMENT_AT_LATEST,
  DOCUMENT_AT_MISS,
  DOCUMENT_AT_RELEASED,
  parseDocumentAt,
  type DocumentAtRef,
  type DocumentAtResolution,
} from "./document-at.js";

/** The version-row columns an `at` read needs (never the whole row). */
const versionAtColumns = {
  id: documentVersions.id,
  version: documentVersions.version,
  content: documentVersions.content,
  storageKey: documentVersions.storageKey,
  mimeType: documentVersions.mimeType,
  createdAt: documentVersions.createdAt,
  kind: documentVersions.kind,
  releaseNumber: documentVersions.releaseNumber,
  label: documentVersions.label,
  releasedBy: documentVersions.releasedBy,
  releasedAt: documentVersions.releasedAt,
  checksum: documentVersions.checksum,
};

type VersionAtRow = {
  id: string;
  version: number;
  content: string;
  storageKey: string | null;
  mimeType: string | null;
  createdAt: Date;
  kind: string | null;
  releaseNumber: number | null;
  label: string | null;
  releasedBy: string | null;
  releasedAt: Date | null;
  checksum: string | null;
};

const INT4_MAX = 2_147_483_647;

function miss(reasonCode: string, message: string): TRPCError {
  return new TRPCError({ code: "NOT_FOUND", message, cause: { reasonCode } });
}

/**
 * The version row `ref` names on `document`, or a typed NOT_FOUND. Every
 * query is bound to the document's own id, so no ref reaches another
 * document's row.
 */
async function resolveVersionRow(
  document: Pick<DocumentRow, "id" | "releasedVersionId">,
  ref: Exclude<DocumentAtRef, { kind: "latest" }>
): Promise<VersionAtRow> {
  const ofThisDocument = eq(documentVersions.documentId, document.id);
  const isRelease = eq(documentVersions.kind, "release");
  let rows: VersionAtRow[] = [];
  switch (ref.kind) {
    case "released":
      if (document.releasedVersionId) {
        rows = await db
          .select(versionAtColumns)
          .from(documentVersions)
          .where(
            and(
              eq(documentVersions.id, document.releasedVersionId),
              ofThisDocument,
              isRelease
            )
          )
          .limit(1);
      }
      if (!rows[0]) {
        throw miss(
          DOCUMENT_AT_MISS.noRelease,
          "This document has no release yet. Read it at `latest`, or at a version id."
        );
      }
      return rows[0];
    case "release":
    case "label":
      // A release number is a positive int4: anything else is no release
      // (and never reaches Postgres as an out-of-range integer).
      if (
        ref.kind === "release" &&
        !(ref.releaseNumber >= 1 && ref.releaseNumber <= INT4_MAX)
      ) {
        throw miss(
          DOCUMENT_AT_MISS.releaseNotFound,
          `This document has no release ${ref.releaseNumber}.`
        );
      }
      rows = await db
        .select(versionAtColumns)
        .from(documentVersions)
        .where(
          and(
            ofThisDocument,
            isRelease,
            ref.kind === "release"
              ? eq(documentVersions.releaseNumber, ref.releaseNumber)
              : eq(documentVersions.label, ref.label)
          )
        )
        // Labels are not unique: the newest release carrying one is read.
        .orderBy(desc(documentVersions.releaseNumber))
        .limit(1);
      if (!rows[0]) {
        throw miss(
          DOCUMENT_AT_MISS.releaseNotFound,
          ref.kind === "release"
            ? `This document has no release ${ref.releaseNumber}.`
            : `This document has no release labelled "${ref.label}".`
        );
      }
      return rows[0];
    case "version":
      rows = await db
        .select(versionAtColumns)
        .from(documentVersions)
        .where(and(eq(documentVersions.id, ref.versionId), ofThisDocument))
        .limit(1);
      if (!rows[0]) {
        throw miss(
          DOCUMENT_AT_MISS.versionNotFound,
          "This document has no version with that id."
        );
      }
      return rows[0];
  }
}

/**
 * The document's current release: its row id, its content's checksum and where
 * its bytes are stored (null: kept inline). NO_RELEASE when it has none.
 */
export async function currentReleaseOf(
  document: Pick<DocumentRow, "id" | "releasedVersionId">
): Promise<Pick<VersionAtRow, "id" | "checksum" | "storageKey" | "mimeType">> {
  const { id, checksum, storageKey, mimeType } = await resolveVersionRow(
    document,
    { kind: "released" }
  );
  return { id, checksum, storageKey, mimeType };
}

/**
 * A guest may read a version only when it is a release at or before the
 * current one. Anything else answers as a missing version (never "draft"), so
 * a guest cannot probe for ids.
 */
async function assertReleasedForGuest(
  document: Pick<DocumentRow, "id" | "releasedVersionId">,
  row: Pick<VersionAtRow, "kind" | "releaseNumber">
): Promise<void> {
  const current = document.releasedVersionId
    ? await db
        .select({ releaseNumber: documentVersions.releaseNumber })
        .from(documentVersions)
        .where(
          and(
            eq(documentVersions.id, document.releasedVersionId),
            eq(documentVersions.documentId, document.id),
            eq(documentVersions.kind, "release")
          )
        )
        .limit(1)
    : [];
  const currentNumber = current[0]?.releaseNumber ?? null;
  if (
    row.kind !== "release" ||
    row.releaseNumber === null ||
    currentNumber === null ||
    row.releaseNumber > currentNumber
  ) {
    throw miss(
      DOCUMENT_AT_MISS.versionNotFound,
      "This document has no version with that id."
    );
  }
}

/**
 * The same rule for a read by version id alone (`documents.getVersionPreview`):
 * a missing row and a draft answer alike.
 */
export async function assertGuestMayReadVersion(
  document: Pick<DocumentRow, "id" | "releasedVersionId">,
  versionId: string
): Promise<void> {
  const [row] = await db
    .select({
      kind: documentVersions.kind,
      releaseNumber: documentVersions.releaseNumber,
    })
    .from(documentVersions)
    .where(
      and(
        eq(documentVersions.id, versionId),
        eq(documentVersions.documentId, document.id)
      )
    )
    .limit(1);
  if (!row) {
    throw miss(
      DOCUMENT_AT_MISS.versionNotFound,
      "This document has no version with that id."
    );
  }
  await assertReleasedForGuest(document, row);
}

/**
 * The document's CURRENT body, as `documents.get` reads it (the 3-state
 * resolver): stored bytes (base64 for pdf/docx, else utf-8), an external
 * reference's URL, or the inline body. Stored bytes that are not text are
 * never downloaded (`readOmitsStoredBody`): `omitted` says so.
 */
export async function readCurrentDocumentBody(
  document: Pick<DocumentRow, "id" | "type" | "mimeType" | "storageKey">
): Promise<{ content: string; omitted: boolean }> {
  if (readOmitsStoredBody(document)) return { content: "", omitted: true };
  const body = await new EntityBodyService(db, eventRepository).getBytes(
    document.id
  );
  let content = "";
  if (body?.kind === "bytes") {
    content =
      document.type === "pdf" || document.type === "docx"
        ? body.buffer.toString("base64")
        : body.buffer.toString("utf-8");
  } else if (body?.kind === "external") {
    content = body.url;
  } else if (body?.kind === "inline") {
    content = body.content;
  }
  return { content, omitted: false };
}

/**
 * A version row's body, from that version's own storage (the reader
 * `getVersionPreview` uses): its stored snapshot, else its inline content.
 * The payload is what the row holds for the document's type: markdown text,
 * an HTML page, a whiteboard's stored snapshot (JSON), base64 for pdf/docx.
 */
async function readVersionBody(
  document: Pick<DocumentRow, "type" | "mimeType">,
  row: VersionAtRow
): Promise<{ content: string; omitted: boolean }> {
  const stored = {
    type: document.type,
    mimeType: row.mimeType ?? document.mimeType,
    storageKey: row.storageKey,
  };
  if (readOmitsStoredBody(stored)) return { content: "", omitted: true };
  // A row the realtime server once wrote inline holds Yjs state, not the
  // document (the same refusal as `documents.restoreVersion`).
  if (!row.storageKey && row.content.startsWith("yjs:")) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "This version holds realtime editor state, not the document text, so it cannot be read. Pick another version.",
      cause: { reasonCode: DOCUMENT_AT_MISS.versionNotReadable },
    });
  }
  if (row.storageKey && (document.type === "pdf" || document.type === "docx")) {
    return {
      content: (await readDocumentVersionBuffer(row)).toString("base64"),
      omitted: false,
    };
  }
  return { content: await readDocumentVersionContent(row), omitted: false };
}

/**
 * What a reader of released versions only gets in place of the stored body:
 * the current release (NO_RELEASE when there is none). `null` for everyone
 * else: they read the document as it is now.
 */
export async function releasedBodyFor(
  userId: string,
  document: Pick<DocumentRow, "id" | "userId" | "workspaceId">
): Promise<{ content: string; omitted: boolean } | null> {
  if (!(await isReleasedOnlyReader(userId, document))) return null;
  return readDocumentAt(userId, document.id, DOCUMENT_AT_RELEASED);
}

export interface DocumentAtRead {
  /** The row the read floor admitted (server-side: carries `contentRevision`). */
  document: DocumentRow;
  content: string;
  /** The body is stored bytes that are not text: left in storage. */
  omitted: boolean;
  at: DocumentAtResolution;
}

/**
 * Which version a caller reads when they ask for `at`: a project guest reads
 * RELEASED versions only, so `latest` (the working draft) reads as the current
 * release, and a version ref must be a release at or before it. With no
 * release there is nothing to read (NO_RELEASE). The one place that says it.
 */
async function refOf(
  userId: string,
  document: DocumentRow,
  at: string | undefined
): Promise<{ guest: boolean; ref: DocumentAtRef }> {
  const parsed = parseDocumentAt(at);
  const guest = await isReleasedOnlyReader(userId, document);
  return {
    guest,
    ref: guest && parsed.kind === "latest" ? { kind: "released" } : parsed,
  };
}

/**
 * The newest version of a document the caller may open, without reading its
 * body: a release's version number for who reads releases only (a miss is the
 * typed NOT_FOUND of `readDocumentAt`), else the working text, `release: null`.
 */
export async function newestOpenable(
  userId: string,
  documentId: string
): Promise<{
  document: DocumentRow;
  release: { id: string; version: number } | null;
}> {
  const document = await loadReadableDocument(userId, documentId);
  const { ref } = await refOf(userId, document, undefined);
  if (ref.kind === "latest") return { document, release: null };
  const row = await resolveVersionRow(document, ref);
  return { document, release: { id: row.id, version: row.version } };
}

/**
 * Read `documentId` at `at`, on the caller's read floor (the floor
 * `documents.get` uses). A miss is a typed NOT_FOUND (`cause.reasonCode`, one
 * of {@link DOCUMENT_AT_MISS}), never a 500 and never another row.
 */
export async function readDocumentAt(
  userId: string,
  documentId: string,
  at: string | undefined
): Promise<DocumentAtRead> {
  const document = await loadReadableDocument(userId, documentId);
  const asked = (at ?? "").trim() || DOCUMENT_AT_LATEST;
  const { guest, ref } = await refOf(userId, document, at);
  if (ref.kind === "latest") {
    const body = await readCurrentDocumentBody(document);
    return {
      document,
      ...body,
      at: {
        contract: DOCUMENT_AT_CONTRACT,
        asked,
        ref: "latest",
        isLatest: true,
        versionId: null,
        version: null,
        createdAt: null,
        release: null,
      },
    };
  }
  const row = await resolveVersionRow(document, ref);
  if (guest && ref.kind !== "released")
    await assertReleasedForGuest(document, row);
  const body = await readVersionBody(document, row);
  return {
    document,
    ...body,
    at: {
      contract: DOCUMENT_AT_CONTRACT,
      asked,
      ref: ref.kind,
      isLatest: false,
      versionId: row.id,
      version: row.version,
      createdAt: row.createdAt,
      release:
        row.kind === "release" &&
        row.releaseNumber !== null &&
        row.releasedAt !== null &&
        row.releasedBy !== null
          ? {
              number: row.releaseNumber,
              label: row.label,
              releasedAt: row.releasedAt,
              releasedBy: row.releasedBy,
            }
          : null,
    },
  };
}
