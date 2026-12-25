/**
 * A full reindex writes each entity as the incremental index does: its summary
 * in `description` and its linked document body in `content`. Before, it wrote
 * entities with no body at all, so the reindex that backfills a new indexer
 * (`SEARCH_INDEX_VERSIONS`, queued at boot) would have wiped every note's text.
 *
 * Real IndexingService + EntityIndexer; the database reads and Typesense are
 * stand-ins at their boundary.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  entityRows: [] as Array<Record<string, unknown>>,
  bodies: {
    texts: new Map<string, string>(),
    failed: new Map<string, string>(),
  },
  bodyCalls: [] as string[][],
  /** How many whole records each read of rows held. */
  rowReads: [] as number[],
  imported: [] as Array<Record<string, unknown>>,
  indexedIds: [] as string[],
  deleted: [] as string[],
  // What the `documents` reads were asked for (the `where` they passed).
  documentWheres: [] as unknown[],
  // Import answer per document id: a refusal message, or success.
  refuse: new Map<string, string>(),
}));

/** The values an `inArray` was given. */
function idsIn(x: unknown): unknown[] {
  if (Array.isArray(x)) return x.flatMap(idsIn);
  const o = x as { queryChunks?: unknown[]; value?: unknown } | null;
  if (o?.queryChunks) return o.queryChunks.flatMap(idsIn);
  return typeof o?.value === "string" ? [o.value] : [];
}

vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap/database")>()),
  getDb: async () => ({
    query: {
      entities: {
        // The ids of every live row, then the rows of one batch.
        findMany: async (opts: { columns?: unknown; where: unknown }) => {
          if (opts.columns) return h.entityRows.map((r) => ({ id: r.id }));
          const asked = JSON.stringify(idsIn(opts.where));
          const rows = h.entityRows.filter((r) => asked.includes(`"${r.id}"`));
          h.rowReads.push(rows.length);
          return rows;
        },
      },
      documents: {
        findMany: async (opts: { where: unknown }) => {
          h.documentWheres.push(opts.where);
          return [];
        },
      },
    },
    // loadActiveFacetWorkspaceIds: no facets.
    select: () => ({ from: () => ({ where: async () => [] }) }),
  }),
  loadAllFacetSlugsBatchForTrustedIndexing: async () => new Map(),
  loadDocumentBodyTexts: async (_db: unknown, ids: string[]) => {
    h.bodyCalls.push(ids);
    return h.bodies;
  },
}));

vi.mock("../client.js", () => ({
  getTypesenseAdminClient: () => ({
    collections: () => ({
      documents: (id?: string) => ({
        import: async (docs: Array<Record<string, unknown>>) => {
          h.imported.push(...docs);
          return docs.map((d) =>
            h.refuse.has(d.id as string)
              ? { success: false, error: h.refuse.get(d.id as string) }
              : { success: true }
          );
        },
        export: async () =>
          h.indexedIds.map((i) => JSON.stringify({ id: i })).join("\n"),
        delete: async () => {
          h.deleted.push(id as string);
        },
      }),
    }),
  }),
}));

import { IndexingService } from "./indexing-service.js";

const row = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  title: id,
  preview: null,
  documentId: null,
  userId: "u1",
  workspaceId: "ws-1",
  projectId: null,
  type: "note",
  tags: null,
  status: null,
  properties: null,
  createdAt: new Date(0),
  updatedAt: new Date(0),
  ...extra,
});

beforeEach(() => {
  h.entityRows = [];
  h.bodies = { texts: new Map(), failed: new Map() };
  h.bodyCalls = [];
  h.rowReads = [];
  h.imported = [];
  h.indexedIds = [];
  h.deleted = [];
  h.documentWheres = [];
  h.refuse = new Map();
});

/**
 * Finding 2d40acc3: Typesense refuses a document per line, without throwing.
 * The reindex says so in its result (count + Typesense's answer), which the
 * worker records (searchIndexRejected) instead of reading it as success.
 */
describe("a reindex whose documents the index refuses", () => {
  const refusal =
    "Field `title` has been declared in the schema, but is not found in the document.";

  it("returns how many were refused and why, as an error", async () => {
    h.entityRows = [row("ok"), row("untitled", { title: null })];
    h.refuse.set("untitled", refusal);
    const result = await new IndexingService().fullReindex(["entities"]);
    expect(result.entities).toMatchObject({
      upserted: 1,
      rejected: 1,
      rejection: refusal,
    });
    expect(result.entities.error).toBeDefined();
  });

  it("a clean run carries no refusal", async () => {
    h.entityRows = [row("ok")];
    const result = await new IndexingService().fullReindex(["entities"]);
    expect(result.entities.rejected).toBeUndefined();
  });
});

describe("fullReindex('entities')", () => {
  it("writes the summary and the linked document body", async () => {
    h.entityRows = [
      row("note", {
        preview: "Current pricing from the control plane",
        documentId: "doc-1",
      }),
    ];
    h.bodies.texts.set("doc-1", "Backfill of autoApproveFor at rung 2.8");

    const result = await new IndexingService().fullReindex(["entities"]);

    expect(result.entities).toEqual({ upserted: 1, deleted: 0 });
    expect(h.imported).toHaveLength(1);
    expect(h.imported[0].description).toBe(
      "Current pricing from the control plane"
    );
    expect(h.imported[0].content).toContain("autoApproveFor");
  });

  it("keeps the entry of a row whose body could not be read: not rewritten, not pruned", async () => {
    h.entityRows = [
      row("readable", { documentId: "doc-1" }),
      row("unreadable", { documentId: "doc-2" }),
    ];
    h.bodies.texts.set("doc-1", "text");
    h.bodies.failed.set("doc-2", "storage timeout");
    h.indexedIds = ["readable", "unreadable", "gone"];

    const result = await new IndexingService().fullReindex(["entities"]);

    expect(h.imported.map((d) => d.id)).toEqual(["readable"]);
    expect(h.deleted).toEqual(["gone"]);
    expect(result.entities.error).toBeUndefined();
  });

  it("reads records and bodies a batch at a time", async () => {
    h.entityRows = Array.from({ length: 450 }, (_, i) =>
      row(`e${i}`, { documentId: `d${i}` })
    );

    await new IndexingService().fullReindex(["entities"]);

    expect(h.rowReads).toEqual([200, 200, 50]);
    expect(h.bodyCalls.map((c) => c.length)).toEqual([200, 200, 50]);
    expect(h.imported).toHaveLength(450);
  });
});

describe("what the `documents` index reads", () => {
  // The rendered SQL of the `where` a documents read passed. The rule itself
  // is proven on a real Postgres (`filed-document.pglite.test.ts`); this proves
  // BOTH index paths reach it, so a body can never be indexed as a document.
  const text = (x: unknown): string => {
    if (Array.isArray(x)) return x.map(text).join("");
    const o = x as { queryChunks?: unknown; value?: unknown } | null;
    if (o?.queryChunks) return text(o.queryChunks);
    if (Array.isArray(o?.value)) return (o.value as string[]).join("");
    return "";
  };
  const render = async (where: unknown): Promise<string> => {
    const { and, isNull } = await import("@synap/database");
    const { documents } = await import("@synap/database/schema");
    return text(
      typeof where === "function"
        ? (where as (d: unknown, ops: unknown) => unknown)(documents, {
            and,
            isNull,
          })
        : where
    );
  };

  it("a full reindex leaves out another row's body (entity, view, skill)", async () => {
    await new IndexingService().fullReindex(["documents"]);
    const sql = await render(h.documentWheres[0]);
    expect(sql).toContain("entities.document_id");
    expect(sql).toContain("views.document_id");
    expect(sql).toContain("skills.body_document_id");
  });

  it("an incremental index of one document leaves them out too", async () => {
    await new IndexingService().indexNow({
      collection: "documents",
      operation: "upsert",
      documentId: "d1",
      timestamp: 0,
    });
    const sql = await render(h.documentWheres[0]);
    expect(sql).toContain("entities.document_id");
  });
});
