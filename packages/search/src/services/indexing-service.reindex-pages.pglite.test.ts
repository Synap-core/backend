/**
 * A full reindex reads a page at a time, whatever the pod's size, and records
 * that change while it runs are neither skipped, doubled nor pruned.
 *
 * Real database (PGlite), real IndexingService; Typesense is a map.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: (sql: string, params?: unknown[]) => Promise<unknown>;
  },
  /** Every SQL the service sent, with its parameters. */
  reads: [] as Array<{ sql: string; params: unknown[] }>,
  index: new Set<string>(),
  imported: [] as string[],
  /** Runs once, after the first page is written. */
  meanwhile: null as null | (() => Promise<void>),
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, {
    schema,
    logger: {
      logQuery: (sql: string, params: unknown[]) => {
        h.reads.push({ sql, params });
      },
    },
  });
  return {
    ...actual,
    db,
    getDb: async () => db,
    loadAllFacetSlugsBatchForTrustedIndexing: async () => new Map(),
    loadDocumentBodyTexts: async () => ({
      texts: new Map(),
      failed: new Map(),
    }),
  };
});

vi.mock("../client.js", () => ({
  getTypesenseAdminClient: () => ({
    collections: () => ({
      documents: (id?: string) => ({
        import: async (docs: Array<{ id: string }>) => {
          for (const d of docs) {
            h.index.add(d.id);
            h.imported.push(d.id);
          }
          const meanwhile = h.meanwhile;
          h.meanwhile = null;
          await meanwhile?.();
          return docs.map(() => ({ success: true }));
        },
        export: async () =>
          [...h.index].map((i) => JSON.stringify({ id: i })).join("\n"),
        delete: async () => {
          h.index.delete(id!);
        },
      }),
    }),
  }),
}));

import * as schema from "@synap/database/schema";
import { pgliteTableDdl } from "@synap/database/testing/pglite-table-ddl";
import { IndexingService } from "./indexing-service.js";

const USER = "u1";
const uuid = (n: number) =>
  `${String(n).padStart(8, "0")}-0000-4000-8000-000000000000`;
const ids = (from: number, count: number) =>
  Array.from({ length: count }, (_, i) => uuid(from + i));

const addEntity = (id: string) =>
  h.client!.query(
    `insert into entities (id, user_id, type, title) values ($1, $2, 'note', 'x')`,
    [id, USER]
  );

/** The most rows any read of `table` asked for. */
function largestRead(table: string): number {
  const reads = h.reads.filter((r) => r.sql.includes(`from "${table}"`));
  expect(reads.length).toBeGreaterThan(0);
  return Math.max(
    ...reads.map((r) =>
      / limit \$\d+$/.test(r.sql)
        ? Number(r.params.at(-1))
        : // No limit: only a read of named ids is bounded.
          / in \(/.test(r.sql)
          ? r.params.length
          : Infinity
    )
  );
}

beforeAll(async () => {
  for (const table of [
    schema.entities,
    schema.entityFacets,
    schema.agents,
    schema.users,
  ]) {
    await h.client!.exec(pgliteTableDdl(table));
  }
}, 120_000);

beforeEach(async () => {
  await h.client!.exec("delete from entities; delete from agents;");
  h.reads = [];
  h.index = new Set();
  h.imported = [];
  h.meanwhile = null;
});

describe("a full reindex by pages", () => {
  it("never reads more than a page, and misses nothing", async () => {
    const all = ids(1, 450);
    for (const id of all) await addEntity(id);
    const ghost = uuid(999);
    h.index.add(ghost);

    const result = await new IndexingService().fullReindex(["entities"]);

    expect(result.entities).toEqual({ upserted: 450, deleted: 1 });
    expect(h.imported).toEqual(all);
    const held = largestRead("entities");
    process.stdout.write(
      `full reindex of ${all.length} records: at most ${held} rows held at once\n`
    );
    expect(held).toBeLessThanOrEqual(200);
  });

  it("neither doubles nor prunes what changes while it runs", async () => {
    const all = ids(1, 450);
    for (const id of all) await addEntity(id);
    // Behind the cursor once the first page is read, and already indexed by
    // its own write: the prune must not take it for a ghost.
    const born = uuid(0);
    h.meanwhile = async () => {
      await addEntity(born);
      h.index.add(born);
      await h.client!.query(
        `update entities set title = 'changed', updated_at = now() where id in ($1, $2)`,
        [uuid(1), uuid(300)]
      );
    };

    const result = await new IndexingService().fullReindex(["entities"]);

    expect(result.entities).toEqual({ upserted: 450, deleted: 0 });
    expect(h.imported).toEqual(all);
    expect(h.index.has(born)).toBe(true);
  });

  it("pages a joined collection the same way", async () => {
    const all = ids(1, 201);
    for (const id of all) {
      await h.client!.query(
        `insert into agents (id, name, agent_slug, owner_type) values ($1, 'a', $2, 'system')`,
        [id, id]
      );
    }

    const result = await new IndexingService().fullReindex(["agents"]);

    expect(result.agents).toEqual({ upserted: 201, deleted: 0 });
    expect(h.imported).toEqual(all);
    expect(largestRead("agents")).toBeLessThanOrEqual(200);
  });
});
