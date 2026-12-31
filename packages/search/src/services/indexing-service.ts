/**
 * Indexing Service
 * Handles queue management and bulk imports to Typesense
 */

import { getTypesenseAdminClient } from "../client.js";
import {
  getDb,
  inArray,
  asc,
  gt,
  loadAllFacetSlugsBatchForTrustedIndexing,
  and,
  eq,
  isNull,
  loadDocumentBodyTexts,
  indexableDocumentWhere,
  fieldsHiddenByAnyRole,
  maskFields,
} from "@synap/database";
import * as schema from "@synap/database/schema";
import { markdownToPlainText } from "@synap-core/markdown-core/plain-text";
import type { IndexingQueueItem } from "../types/index.js";
import {
  EntityIndexer,
  DocumentIndexer,
  ViewIndexer,
  ChannelIndexer,
  AgentIndexer,
  MessageIndexer,
} from "../indexers/index.js";
import type { AgentIndexRow } from "../indexers/agent-indexer.js";

/**
 * Rows per read and per Typesense import in a full reindex: a page is read by
 * id, written, then let go, so memory does not grow with the pod (each
 * entity/document row carries its body, up to 64k).
 */
const REINDEX_BATCH_SIZE = 200;

/** Some ids, or the `limit` rows after `after`. */
interface Page {
  ids?: string[];
  after?: string;
  limit?: number;
}
type PageColumn = Parameters<typeof asc>[0];

function inPage(column: PageColumn, page: Page) {
  return and(
    page.after ? gt(column, page.after) : undefined,
    page.ids
      ? inArray(column as typeof schema.entities.id, page.ids)
      : undefined
  );
}

/**
 * A Typesense 404 (`ObjectNotFound`): the document is not in the index. Any
 * other failure of a delete is a real miss (finding 31554d20: deletes during
 * the 1-3 Dec 2026 outage were swallowed as "not found" and left ghosts).
 */
export function isTypesenseNotFound(err: unknown): boolean {
  const e = err as { httpStatus?: unknown; name?: unknown } | null;
  return e?.httpStatus === 404 || e?.name === "ObjectNotFound";
}

/**
 * One collection's full reindex. `error` set = not a clean run (its miss mark
 * and version stamp stay). `rejected` set = the index REFUSED that many
 * documents (`rejection`: Typesense's answer for the first): a schema or
 * document mismatch, permanent until a deploy (index-rejected.ts). `error`
 * without `rejected` = the run itself failed (engine down): transient.
 */
export interface FullReindexResult {
  upserted: number;
  deleted: number;
  error?: string;
  rejected?: number;
  rejection?: string;
}

/** Typesense's answer for one refused import line, or undefined. */
function rejectionMessage(line: unknown): string | undefined {
  if (!line || typeof line !== "object") return undefined;
  const e = (line as { error?: unknown }).error;
  return typeof e === "string" && e ? e : undefined;
}

export class IndexingService {
  private queue: Map<string, IndexingQueueItem[]> = new Map();

  private indexers = {
    entities: new EntityIndexer(),
    documents: new DocumentIndexer(),
    views: new ViewIndexer(),
    channels: new ChannelIndexer(),
    agents: new AgentIndexer(),
    messages: new MessageIndexer(),
  };

  /** The collections this service can index (and so fully reindex). */
  indexedCollections(): string[] {
    return Object.keys(this.indexers);
  }

  /**
   * Add item to indexing queue
   */
  async queueIndexing(item: IndexingQueueItem): Promise<void> {
    const key = item.collection;
    if (!this.queue.has(key)) {
      this.queue.set(key, []);
    }
    this.queue.get(key)!.push(item);

    // Auto-flush if queue gets too large
    const totalSize = Array.from(this.queue.values()).reduce(
      (sum, items) => sum + items.length,
      0
    );
    if (totalSize > 1000) {
      console.warn("Queue size exceeded 1000, auto-flushing...");
      await this.flushQueue();
    }
  }

  /**
   * Flush queue and perform bulk import
   * Called by scheduled Inngest function every 10 seconds
   */
  async flushQueue(): Promise<Record<string, any>> {
    const client = getTypesenseAdminClient();
    const results: Record<string, any> = {};

    for (const [collection, items] of this.queue.entries()) {
      if (items.length === 0) continue;

      try {
        // Separate upserts and deletes
        const upserts = items.filter((i) => i.operation === "upsert");
        const deletes = items.filter((i) => i.operation === "delete");

        // Perform bulk upsert
        if (upserts.length > 0) {
          const indexer =
            this.indexers[collection as keyof typeof this.indexers];
          if (!indexer) {
            console.error(`No indexer found for collection: ${collection}`);
            continue;
          }

          const documents = await this.fetchDocuments(
            collection,
            upserts.map((i) => i.documentId)
          );
          const searchDocs = await indexer.toSearchDocuments(documents);

          const importResult = await client
            .collections(collection)
            .documents()
            .import(searchDocs, { action: "upsert" });

          const successCount = importResult.filter(
            (r: any) => r.success
          ).length;
          const failedCount = importResult.filter(
            (r: any) => !r.success
          ).length;

          results[collection] = {
            upserted: successCount,
            failed: failedCount,
          };

          if (failedCount > 0) {
            console.error(
              `Failed to index ${failedCount} documents in ${collection}`
            );
          }
        }

        // Perform bulk delete
        if (deletes.length > 0) {
          const deleteIds = deletes.map((d) => d.documentId);

          // Delete one by one (Typesense doesn't have bulk delete by ID)
          let deletedCount = 0;
          for (const id of deleteIds) {
            try {
              await client.collections(collection).documents(id).delete();
              deletedCount++;
            } catch (error) {
              // Document might not exist, ignore
              console.warn(
                `Failed to delete document ${id} from ${collection}:`,
                error
              );
            }
          }

          results[collection] = {
            ...results[collection],
            deleted: deletedCount,
          };
        }

        // Clear queue for this collection
        this.queue.set(collection, []);
      } catch (error) {
        console.error(`Error flushing queue for ${collection}:`, error);
        results[collection] = {
          error: error instanceof Error ? error.message : "Unknown error",
        };
      }
    }

    return results;
  }

  /**
   * Fetch documents from database
   */
  private async fetchDocuments(
    collection: string,
    ids: string[]
  ): Promise<any[]> {
    const db = await getDb();

    switch (collection) {
      case "entities": {
        const entityRows = await db.query.entities.findMany({
          where: inArray(schema.entities.id, ids),
        });
        return this.withStoredBodies(
          "entities",
          db,
          await this.attachFacetSlugs(
            db,
            await this.withoutHiddenFields(db, entityRows)
          )
        );
      }

      case "documents": {
        const docRows = await db.query.documents.findMany({
          columns: { workingState: false },
          // A staged import item is not indexed — except a Library item, which
          // is (title-only until its light read; see fullReindex below). An
          // entity's, view's or skill's body is not indexed as a document: its
          // owner is (`indexableDocumentWhere`).
          // A deleted document never comes back in through a late upsert: its
          // delete took it out, and a restore puts it back.
          where: and(
            inArray(schema.documents.id, ids),
            isNull(schema.documents.deletedAt),
            indexableDocumentWhere(schema.documents)
          ),
        });
        return this.withStoredBodies("documents", db, docRows);
      }

      case "views":
        return db.query.views.findMany({
          where: inArray(schema.views.id, ids),
        });

      case "channels":
        return db.query.channels.findMany({
          where: inArray(schema.channels.id, ids),
        });

      case "agents":
        return this.fetchAgentRows(db, { ids });

      case "messages":
        return this.fetchMessageRows(db, { ids });

      default:
        throw new Error(`Unknown collection: ${collection}`);
    }
  }

  /**
   * Fetch message rows joined with their channel's workspaceId for indexing.
   *
   * Two hard exclusions are applied at the source so they never reach Typesense:
   *   - soft-deleted messages (`deletedAt IS NOT NULL`)
   *   - ephemeral recap messages (`ephemeral = true`) — live-only, must NEVER be
   *     indexed or searchable.
   *
   * `page` narrows to some ids, or to the next page after one. The `channels` INNER JOIN supplies `workspaceId` (absent from the
   * `messages` table).
   */
  private async fetchMessageRows(
    db: Awaited<ReturnType<typeof getDb>>,
    page: Page
  ): Promise<any[]> {
    const query = db
      .select({
        id: schema.messages.id,
        channelId: schema.messages.channelId,
        userId: schema.messages.userId,
        content: schema.messages.content,
        role: schema.messages.role,
        timestamp: schema.messages.timestamp,
        editedAt: schema.messages.editedAt,
        workspaceId: schema.channels.workspaceId,
      })
      .from(schema.messages)
      .innerJoin(
        schema.channels,
        eq(schema.channels.id, schema.messages.channelId)
      )
      .where(
        and(
          isNull(schema.messages.deletedAt),
          eq(schema.messages.ephemeral, false),
          inPage(schema.messages.id, page)
        )
      )
      .orderBy(asc(schema.messages.id));
    return page.limit ? query.limit(page.limit) : query;
  }

  /**
   * Fetch agent rows for indexing, with their actor user's `userType` and
   * `createdByUserId` (the owner of a person's adjunct, see AgentIndexer).
   * Agents are pod-wide: no workspace column, and a built-in may have no
   * user at all (LEFT JOIN). `page` as in `fetchMessageRows`.
   */
  private async fetchAgentRows(
    db: Awaited<ReturnType<typeof getDb>>,
    page: Page
  ): Promise<AgentIndexRow[]> {
    const query = db
      .select({
        id: schema.agents.id,
        name: schema.agents.name,
        slug: schema.agents.slug,
        description: schema.agents.description,
        ownerType: schema.agents.ownerType,
        userId: schema.agents.userId,
        active: schema.agents.active,
        createdAt: schema.agents.createdAt,
        updatedAt: schema.agents.updatedAt,
        actorUserType: schema.users.userType,
        actorCreatedByUserId: schema.users.createdByUserId,
      })
      .from(schema.agents)
      .leftJoin(schema.users, eq(schema.users.id, schema.agents.userId))
      .where(inPage(schema.agents.id, page))
      .orderBy(asc(schema.agents.id));
    return page.limit ? query.limit(page.limit) : query;
  }

  /**
   * Immediately index a single item without queuing.
   *
   * Used by the per-item search-index job handler so newly created/updated
   * entities, documents, and views appear in Typesense within seconds rather
   * than waiting for the 30-minute bulk flush cron.
   */
  async indexNow(item: IndexingQueueItem): Promise<void> {
    const client = getTypesenseAdminClient();

    if (item.operation === "delete") {
      try {
        await client
          .collections(item.collection)
          .documents(item.documentId)
          .delete();
      } catch (err) {
        // Not in Typesense: nothing to delete. Anything else (a wedged or
        // down engine) throws, so the caller records the miss.
        if (!isTypesenseNotFound(err)) throw err;
      }
      return;
    }

    const indexer =
      this.indexers[item.collection as keyof typeof this.indexers];
    if (!indexer) {
      console.error(`[indexNow] No indexer for collection: ${item.collection}`);
      return;
    }

    const records = await this.fetchDocuments(item.collection, [
      item.documentId,
    ]);
    if (records.length === 0) {
      // Record was deleted before indexing — remove from Typesense if present
      try {
        await client
          .collections(item.collection)
          .documents(item.documentId)
          .delete();
      } catch (err) {
        if (!isTypesenseNotFound(err)) throw err;
      }
      return;
    }

    const searchDocs = await indexer.toSearchDocuments(records);
    if (searchDocs.length === 0) return;

    const importResult = await client
      .collections(item.collection)
      .documents()
      .import(searchDocs, { action: "upsert" });
    // A refused document does not throw: say so, it was silent before.
    const refused = (importResult as unknown[]).find(
      (r) => !(r as { success?: unknown })?.success
    );
    if (refused) {
      console.error(
        `[indexNow] ${item.collection} ${item.documentId} rejected by the index: ${rejectionMessage(refused) ?? "no reason given"}`
      );
    }
  }

  /**
   * The live rows of one collection, ordered by id: one page of them, or those
   * of `page.ids` that are still live.
   */
  private async liveRows(
    db: Awaited<ReturnType<typeof getDb>>,
    collection: string,
    page: Page
  ): Promise<any[]> {
    const paged = (column: PageColumn) => ({
      orderBy: asc(column),
      ...(page.limit ? { limit: page.limit } : {}),
    });
    switch (collection) {
      case "entities":
        return db.query.entities.findMany({
          where: and(
            isNull(schema.entities.deletedAt),
            inPage(schema.entities.id, page)
          ),
          ...paged(schema.entities.id),
        });
      case "documents":
        return db.query.documents.findMany({
          columns: { workingState: false },
          // A STAGED import item is not indexed until its group is built —
          // except a Library item (`importItem`): kept means findable, by
          // its title before the light read and its read text after.
          where: and(
            isNull(schema.documents.deletedAt),
            indexableDocumentWhere(schema.documents),
            inPage(schema.documents.id, page)
          ),
          ...paged(schema.documents.id),
        });
      case "views":
        return db.query.views.findMany({
          where: inPage(schema.views.id, page),
          ...paged(schema.views.id),
        });
      case "channels":
        return db.query.channels.findMany({
          where: inPage(schema.channels.id, page),
          ...paged(schema.channels.id),
        });
      case "agents":
        return this.fetchAgentRows(db, page);
      case "messages":
        return this.fetchMessageRows(db, page);
      default:
        throw new Error(`Unknown collection: ${collection}`);
    }
  }

  /**
   * Full reindex: fetch all live records from DB, upsert into Typesense,
   * then delete Typesense docs that no longer exist in DB.
   *
   * Called by the `search-reindex` pg-boss job (admin-triggered or startup).
   * Safe to run at any time — uses upsert so no data is lost on partial runs.
   */
  async fullReindex(
    collections?: string[]
  ): Promise<Record<string, FullReindexResult>> {
    const client = getTypesenseAdminClient();
    const db = await getDb();
    const targetCollections = collections ?? Object.keys(this.indexers);
    const results: Record<string, FullReindexResult> = {};

    for (const collection of targetCollections) {
      const indexer = this.indexers[collection as keyof typeof this.indexers];
      if (!indexer) continue;

      try {
        // 1. Read the live records a page at a time, by id (stable while rows
        // change), and upsert each page. Entities and documents carry their
        // stored body, read here as `fetchDocuments` reads it, so a full
        // reindex never writes a row WITHOUT the text an incremental index
        // gave it.
        let upserted = 0;
        let failed = 0;
        let firstRejection: string | undefined;
        const liveIds = new Set<string>();
        let after: string | undefined;
        for (;;) {
          const rows = await this.liveRows(db, collection, {
            after,
            limit: REINDEX_BATCH_SIZE,
          });
          for (const r of rows) liveIds.add(r.id);
          const batch = await this.withStoredBodies(
            collection,
            db,
            collection === "entities"
              ? await this.attachFacetSlugs(
                  db,
                  await this.withoutHiddenFields(db, rows)
                )
              : rows
          );
          const searchDocs = await indexer.toSearchDocuments(batch);
          if (searchDocs.length > 0) {
            const importResult = await client
              .collections(collection)
              .documents()
              .import(searchDocs, { action: "upsert" });
            upserted += importResult.filter((r: any) => r.success).length;
            const rejectedHere = importResult.filter((r: any) => !r.success);
            failed += rejectedHere.length;
            firstRejection ??= rejectionMessage(rejectedHere[0]);
          }
          if (rows.length < REINDEX_BATCH_SIZE) break;
          after = rows[rows.length - 1].id;
        }
        if (failed > 0) {
          console.error(
            `[fullReindex] ${failed} docs rejected in ${collection}: ${firstRejection ?? "no reason given"}`
          );
        }

        // 2. Delete Typesense docs that no longer exist in DB
        // Use the export endpoint to stream all document IDs from Typesense.
        // A row whose body could not be read is still LIVE (its previous
        // entry is kept), so liveIds counts every DB row, not the batches.
        const unseen: string[] = [];
        try {
          const exported = await client
            .collections(collection)
            .documents()
            .export({ include_fields: "id" } as any);
          const lines = (exported as string).split("\n").filter(Boolean);
          for (const line of lines) {
            try {
              const doc = JSON.parse(line);
              if (doc.id && !liveIds.has(doc.id)) unseen.push(doc.id);
            } catch {
              // malformed line — skip
            }
          }
        } catch {
          // export may fail for empty collections — fine
        }

        // A record created while the pages were read can sit behind the
        // cursor, already indexed by its own write: ask again before deleting.
        // Outside the catch above, so a failed read deletes nothing and says so.
        let deleted = 0;
        for (let i = 0; i < unseen.length; i += REINDEX_BATCH_SIZE) {
          const ids = unseen.slice(i, i + REINDEX_BATCH_SIZE);
          const alive = new Set(
            (await this.liveRows(db, collection, { ids })).map((r) => r.id)
          );
          for (const id of ids) {
            if (alive.has(id)) continue;
            try {
              await client.collections(collection).documents(id).delete();
              deleted++;
            } catch {
              // already gone
            }
          }
        }

        results[collection] = {
          upserted,
          deleted,
          ...(failed > 0
            ? {
                error: `${failed} docs failed to import`,
                rejected: failed,
                rejection: firstRejection ?? "no reason given",
              }
            : {}),
        };
        console.log(
          `[fullReindex] ${collection}: upserted=${upserted}, deleted=${deleted}`
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`[fullReindex] Error in collection ${collection}:`, err);
        results[collection] = { upserted: 0, deleted: 0, error: msg };
      }
    }

    return results;
  }

  /**
   * Batch-attach live facet (role-profile) slugs AND active-facet workspace ids
   * to entity rows for indexing. Uses the explicitly trusted unfiltered wrapper
   * for slugs. Search documents are per-entity; user visibility is enforced by
   * the query path (owner + `visibleInWorkspaces` membership/role-lens floor).
   */
  /**
   * Hidden fields (team roles, step 5): the search body is read by every
   * person, so a field ANY role of the pod hides is left out of what is
   * indexed (`fieldsHiddenByAnyRole`, through the one door `maskFields`).
   */
  private async withoutHiddenFields<
    T extends { type: string; properties: unknown },
  >(db: Awaited<ReturnType<typeof getDb>>, rows: T[]): Promise<T[]> {
    const hidden = await fieldsHiddenByAnyRole(db);
    if (hidden.size === 0) return rows;
    return rows.map((row) => {
      const properties = maskFields(row.type, row.properties, hidden);
      return properties === row.properties ? row : { ...row, properties };
    });
  }

  private async attachFacetSlugs(
    db: Awaited<ReturnType<typeof getDb>>,
    entityRows: any[]
  ): Promise<any[]> {
    if (entityRows.length === 0) return entityRows;

    const ids = entityRows.map((e) => e.id);
    const slugsByEntity = await loadAllFacetSlugsBatchForTrustedIndexing(
      db,
      ids
    );
    const facetWsByEntity = await this.loadActiveFacetWorkspaceIds(db, ids);

    return entityRows.map((e) => ({
      ...e,
      facetSlugs: slugsByEntity.get(e.id) ?? [],
      facetWorkspaceIds: facetWsByEntity.get(e.id) ?? [],
    }));
  }

  /**
   * Batch-load the workspace ids of each entity's ACTIVE (non-deleted) facets →
   * Map<entityId, workspaceId[]>. The role-as-lens half of the visibility floor:
   * a facet in workspace W grants W's members a read of the entity, which the
   * search doc denormalizes into `visibleInWorkspaces`.
   *
   * `deletedAt IS NULL` is the ACCESS-REVOCATION GATE — detach soft-deletes the
   * facet (never hard-deletes), so without this filter a revoked role would keep
   * granting the lens forever. Facet attach/detach both re-index the parent entity
   * (the `entity.update` refresh sent with it, api `entities/helpers.ts`), so a
   * detach re-runs this pass and the field drops the workspace. Pod-wide (NULL-workspace) facets grant NO workspace lens
   * — they are skipped — matching `facetLensedEntityIdsSubquery` (a NULL facet
   * workspace never joins `workspace_members`).
   */
  private async loadActiveFacetWorkspaceIds(
    db: Awaited<ReturnType<typeof getDb>>,
    entityIds: string[]
  ): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>();
    if (entityIds.length === 0) return out;

    const rows = await db
      .select({
        entityId: schema.entityFacets.entityId,
        workspaceId: schema.entityFacets.workspaceId,
      })
      .from(schema.entityFacets)
      .where(
        and(
          inArray(schema.entityFacets.entityId, entityIds),
          isNull(schema.entityFacets.deletedAt)
        )
      );

    for (const r of rows) {
      // Skip pod-wide facets (NULL workspace) — they grant no workspace lens.
      if (!r.workspaceId) continue;
      const list = out.get(r.entityId);
      if (list) {
        if (!list.includes(r.workspaceId)) list.push(r.workspaceId);
      } else {
        out.set(r.entityId, [r.workspaceId]);
      }
    }
    return out;
  }

  /**
   * Fold each row's stored body into `content` — the tables have NO `content`
   * column. An entity's body is its linked document's (`documentId`), so it is
   * keyword-searchable by that text; a document's is its own. The body is the
   * markdown as it is now (a person's saves cut no version row, so the latest
   * row is stale), never legacy `yjs:` editor state.
   *
   * A body we could not read is NOT an empty body: that row is left out, so
   * its previous index entry is kept rather than overwritten with no text.
   * Other collections pass through.
   */
  private async withStoredBodies(
    collection: string,
    db: Awaited<ReturnType<typeof getDb>>,
    rows: any[]
  ): Promise<any[]> {
    const bodyIdOf =
      collection === "entities"
        ? (r: any) => (r.documentId as string | null) ?? null
        : collection === "documents"
          ? (r: any) => r.id as string
          : null;
    if (!bodyIdOf || rows.length === 0) return rows;

    const bodies = await this.loadDocumentBodies(
      db,
      rows.map(bodyIdOf).filter((d): d is string => !!d)
    );
    const out = [];
    for (const r of rows) {
      const bodyId = bodyIdOf(r);
      if (bodyId && bodies.failed.has(bodyId)) continue;
      out.push(
        collection === "documents"
          ? { ...r, content: bodies.texts.get(r.id) ?? null }
          : bodyId && bodies.texts.has(bodyId)
            ? { ...r, content: bodies.texts.get(bodyId) }
            : r
      );
    }
    return out;
  }

  /**
   * Batch-load each document's stored body text (`loadDocumentBodyTexts`).
   * Unreadable bodies are logged and returned in `failed`, never as empty text.
   */
  private async loadDocumentBodies(
    db: Awaited<ReturnType<typeof getDb>>,
    documentIds: string[]
  ) {
    const bodies = await loadDocumentBodyTexts(db, documentIds, {
      // Index what the document READS as, never its directive syntax or the
      // JSON props of its embeds (markdown-core, the one plain-text rule).
      markdownText: (markdown) => markdownToPlainText(markdown),
    });
    for (const [documentId, error] of bodies.failed) {
      console.error(
        `[search] could not read the body of document ${documentId}; its index entry is left as it was:`,
        error
      );
    }
    return bodies;
  }

  /**
   * Get queue status
   */
  getQueueStatus(): Record<string, number> {
    const status: Record<string, number> = {};
    for (const [collection, items] of this.queue.entries()) {
      status[collection] = items.length;
    }
    return status;
  }
}

export const indexingService = new IndexingService();
