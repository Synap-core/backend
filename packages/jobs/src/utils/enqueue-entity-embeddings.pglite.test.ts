/**
 * `enqueueEntityEmbeddings` on real SQL (PGlite): which entities get an
 * `entity-embedding` job, and the per-entity debounce each job carries.
 *
 * Rows rule out:
 *  - a selection that drops the vector-less filter (the entity WITH a vector
 *    would be enqueued by a default run);
 *  - a selection that drops the live filter (the deleted entity);
 *  - `all` still filtering on vectors (the entity with a vector missing);
 *  - a job without its `singletonKey` / `singletonSeconds` (a run overlapping
 *    live traffic would double-enqueue a row).
 *
 * WHAT IT CANNOT SEE: the real pg-boss send (the send is injected; the
 * default send is `getBoss().send`, which needs a started queue).
 */
import { describe, it, expect, vi, beforeAll } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 120_000 });

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return { ...actual, db: drizzle(client) };
});

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { entities, entityVectors } from "@synap/database/schema";
import { enqueueEntityEmbeddings } from "./enqueue-entity-embeddings.js";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}
const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

const live = randomUUID();
const withVector = randomUUID();
const deleted = randomUUID();

beforeAll(async () => {
  await import("@synap/database");
  await h.client!.exec(ddlFor(entities as unknown as PgTable));
  await h.client!.exec(ddlFor(entityVectors as unknown as PgTable));
  for (const [id, deletedAt] of [
    [live, null],
    [withVector, null],
    [deleted, new Date().toISOString()],
  ] as const) {
    await q(
      `insert into entities (id, user_id, deleted_at) values ($1,$2,$3)`,
      [id, `user-${id}`, deletedAt]
    );
  }
  await q(`insert into entity_vectors (entity_id, user_id) values ($1,$2)`, [
    withVector,
    `user-${withVector}`,
  ]);
});

function recorder() {
  const sent: Array<{ name: string; data: unknown; options: unknown }> = [];
  return {
    sent,
    send: async (name: string, data: unknown, options: unknown) => {
      sent.push({ name, data, options });
      return "job-id";
    },
  };
}

describe("enqueueEntityEmbeddings", () => {
  it("default: one job per LIVE entity with NO vector, with the per-entity debounce", async () => {
    const r = recorder();
    const result = await enqueueEntityEmbeddings({ send: r.send });
    expect(result).toEqual({ found: 1, enqueued: 1 });
    expect(r.sent).toEqual([
      {
        name: "entity-embedding",
        data: { entityId: live, userId: `user-${live}` },
        options: {
          singletonKey: `entity-embedding:${live}`,
          singletonSeconds: 30,
        },
      },
    ]);
  });

  it("all: every live entity, vector or not, never a deleted one", async () => {
    const r = recorder();
    const result = await enqueueEntityEmbeddings({ all: true, send: r.send });
    expect(result).toEqual({ found: 2, enqueued: 2 });
    expect(
      r.sent.map((s) => (s.data as { entityId: string }).entityId).sort()
    ).toEqual([live, withVector].sort());
  });
});
