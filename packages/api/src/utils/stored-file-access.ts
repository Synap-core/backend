/**
 * Who may SIGN a stored blob — the read floor of the file door
 * (`GET /api/files/documents/:id/url`, `GET /api/files/:entityId/url`).
 *
 * A blob is readable when:
 *   1. its `documents` row is readable (`loadReadableDocument` — the registered
 *      `documents` VisibilityRule: owner, workspace member, exposure, a
 *      pod-shared entity's body, a readable view's canvas); or
 *   2. an entity the caller can READ (the registered `entities` rule) points at
 *      it — as its own file (`entities.document_id`) or as a pod-held media
 *      copy (`systemData.media[].documentId`). Without this leg a pod-wide
 *      entity's cover/avatar 403s for every member but its author, although
 *      the entity itself is readable to them.
 *
 * The OWNER LOCK on leg 2: the referencing entity's owner must own the
 * document. `entities.document_id`, `systemData.media` and a declared media
 * property are all reachable from writers, so without it anyone could point an
 * entity they own at another user's document and have this door sign it.
 * Every legitimate writer (the upload door, the media copy) stores the
 * document under the entity's owner.
 *
 * The ENTITY HINT on leg 2: a caller that knows which entity it is drawing
 * passes its id (`?entityId=`), and the door checks that ONE row — including
 * the media property its kind DECLARES (`uiHints.presentation.media`, e.g. a
 * brand asset's `asset-document-id`), which no reverse lookup can find. Without
 * a hint the door falls back to a reverse lookup over `entities.document_id`
 * (indexed) and `systemData.media` (not indexed — a scan; callers should pass
 * the hint).
 *
 * A BOARD is no file: its stored body may hold copies of records its reader
 * cannot open, so neither leg hands out its key (`board: true` says why). Its
 * content is read through the board and document reads, which take them out.
 *
 * WHICH version (one rule with `documents.get`): both legs sign the version
 * this reader gets (`readerVersionOf`), never the stored body by default.
 */
import { TRPCError } from "@trpc/server";
import {
  and,
  asc,
  eq,
  inArray,
  isNull,
  isTextMediaType,
  or,
  drizzleSql,
  db,
  documents,
  entities,
  profiles,
  profileSlugScopeCondition,
  liveRelationWhere,
  relations,
} from "@synap/database";
import {
  declaredMediaSources,
  presentationFromUiHints,
  readEntityMediaCopies,
} from "@synap-core/types/presentation";
import { AccessContext, scopedDb } from "../access/index.js";
import {
  isReleasedOnlyReader,
  loadReadableDocument,
  type DocumentRow,
} from "./document-edit-access.js";
import { sourceFileDocumentIdFrom } from "./store-entity-source-blob.js";
import { resolveFacetVisibilityScope } from "./workspace-membership.js";
import { isBoardDocument } from "../services/whiteboards/served-board-body.js";
import { isNoReleaseMiss } from "../services/document-patch/document-at.js";

export interface SignableDocument {
  id: string;
  storageKey: string | null;
  /** The type the blob was stored (and is served) with; null when unknown. */
  mimeType: string | null;
  /** It is a board: never signed, so `storageKey` is null. */
  board?: true;
}

type StoredVersion = Pick<DocumentRow, "storageKey" | "mimeType">;

/**
 * The stored bytes of the version `userId` reads: the document's own, or, for
 * a reader of released versions only, its current release (`NO_RELEASE` when
 * it has none, exactly as `documents.get` answers). An uploaded file follows
 * it too: its bytes are its body, and it can be released like any other.
 */
async function readerVersionOf(
  userId: string,
  doc: DocumentRow
): Promise<StoredVersion> {
  if (!(await isReleasedOnlyReader(userId, doc))) return doc;
  // Loaded on use: the version reader pulls in the document write layer.
  const { currentReleaseOf } =
    await import("../services/document-patch/read-document-at.js");
  const release = await currentReleaseOf(doc);
  return {
    storageKey: release.storageKey,
    mimeType: release.mimeType ?? doc.mimeType,
  };
}

/**
 * The document when `userId` may read its blob, else `undefined` (the route
 * tells unknown from forbidden). Never swallows a failed read: only the read
 * floor's NOT_FOUND means "not readable". A document this reader gets only as
 * released, and that has no release, throws the version read's own typed miss
 * (`cause.reasonCode: "NO_RELEASE"`).
 */
export async function loadSignableDocument(
  userId: string,
  documentId: string,
  opts: { viaEntityId?: string } = {}
): Promise<SignableDocument | undefined> {
  const signableOf = async (doc: DocumentRow): Promise<SignableDocument> => {
    if (isBoardDocument(doc.type))
      return {
        id: doc.id,
        storageKey: null,
        mimeType: doc.mimeType ?? null,
        board: true,
      };
    const { storageKey, mimeType } = await readerVersionOf(userId, doc);
    return {
      id: doc.id,
      storageKey: storageKey ?? null,
      mimeType: mimeType ?? null,
    };
  };

  let readable: DocumentRow | undefined;
  try {
    readable = await loadReadableDocument(userId, documentId);
  } catch (err) {
    if (!(err instanceof TRPCError && err.code === "NOT_FOUND")) throw err;
  }
  // Outside the `try`: a missing release is a NOT_FOUND too, and must not read
  // as "not on the floor" and fall to the entity leg below.
  if (readable) return signableOf(readable);

  const doc = await db.query.documents.findFirst({
    // A deleted document serves no bytes (its blobs stay for the undo window).
    where: and(eq(documents.id, documentId), isNull(documents.deletedAt)),
    columns: { workingState: false, structure: false, follows: false },
  });
  if (!doc) return undefined;

  if (opts.viaEntityId) {
    return (await hintedEntityHoldsDocument(userId, opts.viaEntityId, doc))
      ? signableOf(doc)
      : undefined;
  }

  const referencing = await scopedDb(
    AccessContext.operator({ userId })
  ).findFirst<{ id: string }>(entities, {
    columns: { id: true },
    where: and(
      isNull(entities.deletedAt),
      eq(entities.userId, doc.userId),
      or(
        eq(entities.documentId, documentId),
        drizzleSql`${entities.systemData} -> 'media' @> ${JSON.stringify([
          { documentId },
        ])}::jsonb`
      )
    ),
  });
  return referencing ? signableOf(doc) : undefined;
}

/**
 * The document stored under `storageKey` when `userId` may read its blob, else
 * `undefined`. A key proves nothing: each row that holds it is judged by
 * {@link loadSignableDocument} (an uploaded file's key is held by one row).
 */
export async function loadSignableDocumentByKey(
  userId: string,
  storageKey: string
): Promise<SignableDocument | undefined> {
  const rows = await db.query.documents.findMany({
    where: and(
      eq(documents.storageKey, storageKey),
      isNull(documents.deletedAt)
    ),
    columns: { id: true },
    orderBy: asc(documents.id),
    limit: 10,
  });
  for (const { id } of rows) {
    const readable = await loadSignableDocument(userId, id);
    if (readable) return readable;
  }
  return undefined;
}

/**
 * The file entity `userId` may read that holds this document as its own file
 * (`entities.document_id`, owned by the document's owner) — the id the Hub
 * file door `GET /api/hub/files/:entityId/url` signs (`signFileEntityUrl`
 * applies this same owner rule). `null` when the caller can read none. A
 * document read hands it out when it leaves a binary body in storage.
 */
export async function readableFileEntityIdForDocument(
  userId: string,
  doc: { id: string; userId: string }
): Promise<string | null> {
  const holder = await scopedDb(AccessContext.operator({ userId })).findFirst<{
    id: string;
  }>(entities, {
    columns: { id: true },
    where: and(
      isNull(entities.deletedAt),
      eq(entities.userId, doc.userId),
      eq(entities.documentId, doc.id)
    ),
  });
  return holder?.id ?? null;
}

/**
 * The hinted entity is readable to `userId`, owned by the document's owner,
 * and holds the document: as its own file, as a pod-held media copy, or in a
 * media property its kind declares.
 */
async function hintedEntityHoldsDocument(
  userId: string,
  entityId: string,
  doc: { id: string; userId: string }
): Promise<boolean> {
  const entity = await scopedDb(AccessContext.operator({ userId })).findFirst<{
    id: string;
    userId: string;
    profileId: string | null;
    documentId: string | null;
    properties: unknown;
    systemData: unknown;
  }>(entities, {
    columns: {
      id: true,
      userId: true,
      profileId: true,
      documentId: true,
      properties: true,
      systemData: true,
    },
    where: and(eq(entities.id, entityId), isNull(entities.deletedAt)),
  });
  if (!entity || entity.userId !== doc.userId) return false;
  if (entity.documentId === doc.id) return true;
  if (
    readEntityMediaCopies(entity.systemData).some(
      (m) => m.documentId === doc.id
    )
  )
    return true;
  if (!entity.profileId) return false;
  const profile = await db.query.profiles.findFirst({
    where: eq(profiles.id, entity.profileId),
    columns: { uiHints: true },
  });
  const props = (entity.properties ?? {}) as Record<string, unknown>;
  return declaredMediaSources(presentationFromUiHints(profile?.uiHints)).some(
    (src) => "property" in src && props[src.property] === doc.id
  );
}

export interface SignableFileEntity {
  id: string;
  /**
   * The linked document — only when it belongs to the ENTITY's owner (the
   * owner lock below); undefined otherwise.
   */
  documentId: string | undefined;
  /** The blob key of the linked document; undefined when there is none. */
  storageKey: string | undefined;
  /** The linked document is a board: never signed, so no `storageKey`. */
  board?: true;
  /** The served type — only ever the `documents` row's, never a property's claim. */
  mimeType: string | null;
  /** The entity's display name (a file's name), as stored. */
  title: string | null;
  /** The blob's size in bytes, from the same `documents` row; null without one. */
  size: number | null;
  /**
   * Set when the entity is in the trash. The URL doors still sign it (a trash
   * view draws it); a door that SENDS the file out (`file-parameters.ts`)
   * refuses it.
   */
  deletedAt: Date | null;
}

/**
 * A file entity the caller can READ (the registered `entities` rule), with the
 * storage key of the document it links — under the same owner lock: the
 * document must belong to the ENTITY's owner (not merely be linked).
 *
 * Only a `documents` row names a signable key. A key written into the entity's
 * own properties (`properties.storageKey`, the shape of the earliest `file`
 * entities) is never signed: properties are writable by anyone who may edit
 * the entity, so a co-editor could aim it at any key — even under the owner's
 * own storage namespace, where the owner's private document snapshots live.
 *
 * A record whose body is a written document (`isUploadedFile`: no) carries the
 * version this reader gets (`readerVersionOf`); with none to give them, it has
 * no key to sign. An uploaded file is the record itself: whoever reads the
 * record reads its file.
 */
export async function loadSignableFileEntity(
  userId: string,
  entityId: string
): Promise<SignableFileEntity | undefined> {
  const entity = await scopedDb(AccessContext.operator({ userId })).findFirst<{
    id: string;
    userId: string;
    documentId: string | null;
    title: string | null;
    properties: Record<string, unknown> | null;
    deletedAt: Date | null;
  }>(entities, {
    columns: {
      id: true,
      userId: true,
      documentId: true,
      title: true,
      properties: true,
      deletedAt: true,
    },
    where: eq(entities.id, entityId),
  });
  if (!entity) return undefined;

  const doc = entity.documentId
    ? await db.query.documents.findFirst({
        where: and(
          eq(documents.id, entity.documentId),
          eq(documents.userId, entity.userId)
        ),
        columns: { workingState: false, structure: false, follows: false },
      })
    : undefined;
  const board = doc !== undefined && isBoardDocument(doc.type);
  const version =
    doc && !board
      ? await recordFileOf(userId, doc, entity.properties)
      : undefined;
  return {
    id: entity.id,
    documentId: doc?.id ?? undefined,
    storageKey: version?.storageKey ?? undefined,
    mimeType: version?.mimeType ?? null,
    title: entity.title ?? null,
    size: version?.size ?? null,
    deletedAt: entity.deletedAt ?? null,
    ...(board ? { board } : {}),
  };
}

/** Types that are always stored bytes, whatever media type the row names. */
const FILE_DOCUMENT_TYPES: ReadonlySet<string> = new Set([
  "file",
  "pdf",
  "docx",
]);

/**
 * Is the record's document a FILE somebody uploaded, rather than a body
 * somebody writes in Synap? The file is what was shared, so it stays open to
 * whoever reads the record, released or not; a written body follows its
 * release.
 *
 * `documents.type` alone cannot say it: a captured image is stored as `text`
 * with its real media type, and an uploaded .md or .csv gets a text type. So:
 *  - bytes that are not text are a file;
 *  - text is a file when an upload door made the row (`metadata.uploadKind`,
 *    or the record's own `sourceFileDocumentId`) and nobody has edited it here
 *    since (`contentRevision` moves on every content write);
 *  - any other text is a written body. That includes text sent through
 *    `documents.upload`, whose row carries no mark: when it cannot be told, the
 *    answer is the release.
 */
function isUploadedFile(
  doc: DocumentRow,
  recordProperties: Record<string, unknown> | null
): boolean {
  const mime = doc.mimeType?.trim().toLowerCase() ?? "";
  if (FILE_DOCUMENT_TYPES.has(doc.type)) return true;
  if (mime !== "" && !isTextMediaType(mime)) return true;
  const metadata = doc.metadata as Record<string, unknown> | null;
  const uploaded =
    typeof metadata?.uploadKind === "string" ||
    sourceFileDocumentIdFrom(recordProperties) === doc.id;
  return uploaded && doc.contentRevision <= 1;
}

/** A record's own file, at the version `userId` reads. */
async function recordFileOf(
  userId: string,
  doc: DocumentRow,
  recordProperties: Record<string, unknown> | null
): Promise<StoredVersion & { size: number | null }> {
  if (isUploadedFile(doc, recordProperties)) return doc;
  try {
    const version = await readerVersionOf(userId, doc);
    // A release's row keeps no size of its own here: unknown, never the draft's.
    return version === doc ? doc : { ...version, size: null };
  } catch (err) {
    if (!isNoReleaseMiss(err)) throw err;
    return { storageKey: null, mimeType: doc.mimeType, size: null };
  }
}

/** Most linked files one listed row carries (`GET /entities?includeMedia=true`). */
export const MAX_LINKED_FILES_PER_ROW = 12;

/** A `file` an entity links, as a list row carries it: enough to draw it. */
export interface LinkedFileRef {
  id: string;
  title: string | null;
  /** The served type — the `documents` row's under the owner lock, as the URL door reports it. */
  mimeType: string | null;
}

/**
 * The `file` entities each of `entityIds` links (`entity --references--> file`,
 * the attachments door's edge), for a list page in ONE batch: up to
 * {@link MAX_LINKED_FILES_PER_ROW} per entity, oldest edge first (edge id breaks
 * ties). Entities with none are absent from the map.
 *
 * Never more than the caller could read on its own: the edge through the
 * `relations` rule and the file through the `entities` rule — the read
 * `loadSignableFileEntity` does for `GET /files/:id/url` — both via `scopedDb`,
 * so a key's grant narrows them. A file the caller cannot read is dropped
 * before the cap, so it never takes a slot; `mimeType` follows the same owner
 * lock as the signer.
 */
export async function loadLinkedFileRefs(
  userId: string,
  entityIds: readonly string[]
): Promise<Map<string, LinkedFileRef[]>> {
  const byEntity = new Map<string, LinkedFileRef[]>();
  if (entityIds.length === 0) return byEntity;
  const scoped = scopedDb(AccessContext.operator({ userId }));

  const edges = await scoped.findMany<{
    sourceEntityId: string;
    targetEntityId: string;
  }>(relations, {
    columns: { sourceEntityId: true, targetEntityId: true },
    where: and(
      inArray(relations.sourceEntityId, [...entityIds]),
      eq(relations.type, "references"),
      liveRelationWhere()
    ),
    orderBy: [asc(relations.createdAt), asc(relations.id)],
  });
  const targetIds = [
    ...new Set(edges.map((e) => e.targetEntityId).filter(Boolean)),
  ];
  if (targetIds.length === 0) return byEntity;

  // The kind-aware scope door (no-kind-blind-reads tripwire), identity-wide:
  // the edge already named the rows, the `entities` rule below narrows them.
  const isFile = await profileSlugScopeCondition(
    db,
    "file",
    await resolveFacetVisibilityScope(userId, undefined)
  );
  const files = await scoped.findMany<{
    id: string;
    userId: string;
    title: string | null;
    documentId: string | null;
  }>(entities, {
    columns: { id: true, userId: true, title: true, documentId: true },
    where: and(
      inArray(entities.id, targetIds),
      isFile,
      isNull(entities.deletedAt)
    ),
  });
  const docIds = files.flatMap((f) => (f.documentId ? [f.documentId] : []));
  const docs = docIds.length
    ? await db.query.documents.findMany({
        where: inArray(documents.id, docIds),
        columns: { id: true, userId: true, mimeType: true },
      })
    : [];
  const docById = new Map(docs.map((d) => [d.id, d]));
  const fileById = new Map<string, LinkedFileRef>();
  for (const f of files) {
    const doc = f.documentId ? docById.get(f.documentId) : undefined;
    fileById.set(f.id, {
      id: f.id,
      title: f.title,
      mimeType: doc && doc.userId === f.userId ? (doc.mimeType ?? null) : null,
    });
  }

  for (const edge of edges) {
    const file = fileById.get(edge.targetEntityId);
    if (!file) continue;
    const list = byEntity.get(edge.sourceEntityId) ?? [];
    if (
      list.length < MAX_LINKED_FILES_PER_ROW &&
      !list.some((f) => f.id === file.id)
    ) {
      list.push(file);
      byEntity.set(edge.sourceEntityId, list);
    }
  }
  return byEntity;
}
