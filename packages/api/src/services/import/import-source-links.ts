/**
 * What a source root imported before — the read half of the import's stable
 * identity (`import/import-stable-identity.ts`).
 *
 * ONE read per run: every entity of this user linked under the root's
 * provider (`entity_external_links.provider`, indexed), deleted ones included
 * (a file whose entity the person deleted is reported, never re-created), with
 * the projected fields a re-run compares (`properties ->> 'contentHash'`,
 * never the whole JSONB). It answers "is this path known?", "which known paths
 * are absent now?" (`missing`) and "is this new path an old file moved?". The
 * changed entities' fields are read in a second, bounded read
 * (`readChangedEntities`), only when some file changed.
 */

import { createLogger } from "@synap-core/core";
import {
  db,
  and,
  eq,
  inArray,
  isNull,
  or,
  drizzleSql,
  liveRelationWhere,
  relations,
  entities,
  entityExternalLinks,
} from "@synap/database";
import {
  indexImportSourceLinks,
  type ImportedEntityNow,
  type KnownImportedItem,
  type MatchedRecordEdges,
} from "../../import/import-stable-identity.js";
import { DRAWN_FROM_NOTE_RELATION } from "../../import/extracted-records.js";

const logger = createLogger({ module: "import-source-links" });

/** Above this many links one root is unusually large: said in the log. */
const LARGE_ROOT_LINKS = 20_000;
/** Ids per `IN (...)` read. */
const CHANGED_READ_CHUNK = 1_000;

/** relative path → what the root's earlier runs made of it. */
export async function readImportSourceLinks(
  args: { userId: string; provider: string },
  database: typeof db = db
): Promise<Map<string, KnownImportedItem>> {
  const rows = await database
    .select({
      path: entityExternalLinks.externalId,
      entityId: entities.id,
      kind: entities.type,
      title: entities.title,
      contentHash: drizzleSql<
        string | null
      >`${entities.properties} ->> 'contentHash'`,
      sourcePath: drizzleSql<
        string | null
      >`${entities.properties} ->> 'sourcePath'`,
      documentId: entities.documentId,
      // A source FILE attached as provenance also takes `document_id`
      // (`attachSourceBlob`): that is not a body (`entityBodyDocumentIdFrom`).
      sourceFileDocumentId: drizzleSql<
        string | null
      >`${entities.properties} ->> 'sourceFileDocumentId'`,
      deletedAt: entities.deletedAt,
    })
    .from(entityExternalLinks)
    .innerJoin(entities, eq(entities.id, entityExternalLinks.entityId))
    .where(
      and(
        eq(entityExternalLinks.provider, args.provider),
        eq(entities.userId, args.userId)
      )
    )
    .orderBy(entities.createdAt);
  if (rows.length > LARGE_ROOT_LINKS) {
    logger.warn(
      { userId: args.userId, provider: args.provider, links: rows.length },
      "import source root holds an unusually large number of links"
    );
  }
  // A source FILE attached as provenance also takes `document_id`: the one
  // rule that tells a body from it (loaded only when some row has a document).
  const bodyIdOf = rows.some((r) => r.documentId)
    ? (await import("../../utils/store-entity-source-blob.js"))
        .entityBodyDocumentIdFrom
    : null;
  return indexImportSourceLinks(
    rows.map((r) => ({
      path: r.path,
      entityId: r.entityId,
      kind: r.kind,
      title: r.title,
      contentHash: r.contentHash,
      sourcePath: r.sourcePath,
      hasBodyDocument: !!bodyIdOf?.({
        documentId: r.documentId,
        properties: { sourceFileDocumentId: r.sourceFileDocumentId },
      }),
      deleted: r.deletedAt !== null,
    }))
  );
}

/** Body documents read at once. */
const BODY_READ_CONCURRENCY = 8;

/**
 * Title, properties and body (its document's text and revision, when it has
 * one) of the entities whose file changed or moved: bounded by them. A body
 * that cannot be read is left out, and the re-run says so for that file.
 */
export async function readChangedEntities(
  args: {
    userId: string;
    entityIds: string[];
    /** Entities it refuses are left out, their body unread. */
    keep?: (properties: Record<string, unknown>) => boolean;
  },
  database: typeof db = db
): Promise<Map<string, ImportedEntityNow>> {
  const out = new Map<string, ImportedEntityNow>();
  const bodies: Array<{ entityId: string; documentId: string }> = [];
  // Loaded only when some entity has a document at all.
  let bodyIdOf:
    | ((row: {
        documentId?: string | null;
        properties?: unknown;
      }) => string | undefined)
    | undefined;
  for (let i = 0; i < args.entityIds.length; i += CHANGED_READ_CHUNK) {
    const rows = await database
      .select({
        id: entities.id,
        kind: entities.type,
        title: entities.title,
        properties: entities.properties,
        documentId: entities.documentId,
      })
      .from(entities)
      .where(
        and(
          inArray(entities.id, args.entityIds.slice(i, i + CHANGED_READ_CHUNK)),
          eq(entities.userId, args.userId),
          isNull(entities.deletedAt)
        )
      );
    for (const r of rows) {
      const properties =
        r.properties && typeof r.properties === "object"
          ? (r.properties as Record<string, unknown>)
          : {};
      if (args.keep && !args.keep(properties)) continue;
      out.set(r.id, { title: r.title, properties, kind: r.kind });
      // A source FILE attached as provenance takes `document_id` too: that
      // is not a body.
      if (r.documentId && !bodyIdOf) {
        bodyIdOf = (await import("../../utils/store-entity-source-blob.js"))
          .entityBodyDocumentIdFrom;
      }
      const bodyId = bodyIdOf?.({ documentId: r.documentId, properties });
      if (bodyId) bodies.push({ entityId: r.id, documentId: bodyId });
    }
  }
  if (bodies.length > 0) {
    const { loadPatchDocument, readPatchDocumentContent } =
      await import("../document-patch/apply-document-patch.js");
    for (let i = 0; i < bodies.length; i += BODY_READ_CONCURRENCY) {
      await Promise.all(
        bodies.slice(i, i + BODY_READ_CONCURRENCY).map(async (b) => {
          try {
            const doc = await loadPatchDocument(b.documentId);
            const content = await readPatchDocumentContent(doc);
            const entity = out.get(b.entityId);
            if (entity) {
              entity.body = {
                documentId: b.documentId,
                revision: doc.contentRevision,
                content,
              };
            }
          } catch (err) {
            const entity = out.get(b.entityId);
            if (entity) entity.bodyUnread = true;
            logger.warn(
              { err, entityId: b.entityId, documentId: b.documentId },
              "import re-run: body document not read; its change is listed, not applied"
            );
          }
        })
      );
    }
  }
  return out;
}

/**
 * The pod's edges around the records a run's notes are linked to, and the
 * records earlier imports drew from each: `derived_from` record → note, or,
 * before round 17, `references` note → record. A file's own note has a
 * `sourcePath`; a drawn record has none. Two reads whatever the number of
 * notes (chunked). A failed read throws: it is the import's failure.
 */
export async function readMatchedRecordEdges(
  args: { userId: string; entityIds: string[] },
  database: typeof db = db
): Promise<MatchedRecordEdges> {
  const notes = new Set(args.entityIds);
  const edges: MatchedRecordEdges["edges"] = [];
  for (let i = 0; i < args.entityIds.length; i += CHANGED_READ_CHUNK) {
    const chunk = args.entityIds.slice(i, i + CHANGED_READ_CHUNK);
    const rows = await database
      .select({
        type: relations.type,
        sourceEntityId: relations.sourceEntityId,
        targetEntityId: relations.targetEntityId,
      })
      .from(relations)
      .where(
        and(
          eq(relations.userId, args.userId),
          liveRelationWhere(),
          or(
            inArray(relations.sourceEntityId, chunk),
            inArray(relations.targetEntityId, chunk)
          )
        )
      )
      .orderBy(relations.createdAt);
    for (const { type, sourceEntityId, targetEntityId } of rows) {
      if (sourceEntityId && targetEntityId)
        edges.push({ type, sourceEntityId, targetEntityId });
    }
  }
  const pairs: Array<[noteId: string, recordId: string]> = [];
  for (const e of edges) {
    if (e.type === DRAWN_FROM_NOTE_RELATION && notes.has(e.targetEntityId))
      pairs.push([e.targetEntityId, e.sourceEntityId]);
    if (e.type === "references" && notes.has(e.sourceEntityId))
      pairs.push([e.sourceEntityId, e.targetEntityId]);
  }
  const records = await readChangedEntities(
    {
      userId: args.userId,
      entityIds: [...new Set(pairs.map(([, id]) => id))],
      keep: (properties) => !properties.sourcePath,
    },
    database
  );
  const drawnBefore: MatchedRecordEdges["drawnBefore"] = new Map();
  for (const [noteId, id] of pairs) {
    const record = records.get(id);
    if (!record?.kind) continue;
    const list = drawnBefore.get(noteId) ?? [];
    list.push({ ...record, id, kind: record.kind });
    drawnBefore.set(noteId, list);
  }
  return { edges, drawnBefore };
}
