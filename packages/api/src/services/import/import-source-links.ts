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
  drizzleSql,
  entities,
  entityExternalLinks,
} from "@synap/database";
import {
  indexImportSourceLinks,
  type KnownImportedItem,
} from "../../import/import-stable-identity.js";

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
  return indexImportSourceLinks(
    rows.map((r) => ({
      path: r.path,
      entityId: r.entityId,
      kind: r.kind,
      title: r.title,
      contentHash: r.contentHash,
      sourcePath: r.sourcePath,
      hasBodyDocument:
        !!r.documentId && r.documentId !== r.sourceFileDocumentId,
      deleted: r.deletedAt !== null,
    }))
  );
}

/** Title and properties of the entities whose file changed (bounded by them). */
export async function readChangedEntities(
  args: { userId: string; entityIds: string[] },
  database: typeof db = db
): Promise<
  Map<string, { title: string | null; properties: Record<string, unknown> }>
> {
  const out = new Map<
    string,
    { title: string | null; properties: Record<string, unknown> }
  >();
  for (let i = 0; i < args.entityIds.length; i += CHANGED_READ_CHUNK) {
    const rows = await database
      .select({
        id: entities.id,
        title: entities.title,
        properties: entities.properties,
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
      out.set(r.id, {
        title: r.title,
        properties:
          r.properties && typeof r.properties === "object"
            ? (r.properties as Record<string, unknown>)
            : {},
      });
    }
  }
  return out;
}
