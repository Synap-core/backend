/**
 * `recordItemOutcomes`' SQL on a real Postgres (PGlite, tables from the
 * Drizzle schema): the executor tests stub it, so the jsonb merge is proven
 * only here.
 *
 * Rows, each ruling out a wrong write:
 *  - outcomes are MERGED into the row's keyed `data.outcomes` (an earlier
 *    item's outcome is kept, a re-recorded one replaced), and the rest of
 *    `data` (dispositions, the request) is left as it was;
 *  - a legacy array (cleanup pack v1) is replaced by the keyed object;
 *  - a row with no outcomes yet gets them;
 *  - nothing to record writes nothing;
 *  - written through a transaction, it is that transaction's write.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  h.db = drizzle(client, { schema });
  return { ...actual, db: h.db, getDb: async () => h.db };
});

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { recordItemOutcomes } from "./item-pack.js";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);
const AT = "2026-12-17T10:00:00.000Z";

async function insertProposal(data: unknown): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into proposals (id, workspace_id, target_type, target_id, proposal_type, status, created_by, subject_user_id, data)
     values ($1, $2, 'whiteboard', $3, 'update_shapes', 'pending', 'person-1', 'person-1', $4::jsonb)`,
    [id, randomUUID(), randomUUID(), JSON.stringify(data)]
  );
  return id;
}

async function dataOf(id: string): Promise<Record<string, unknown> | null> {
  const { rows } = await q<{ data: Record<string, unknown> | null }>(
    `select data from proposals where id = $1`,
    [id]
  );
  return rows[0]!.data;
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
}, 120_000);

beforeEach(async () => {
  await h.client!.exec("delete from proposals;");
});

describe("recordItemOutcomes: several outcomes in one write", () => {
  it("merges into the keyed outcomes; the rest of data is untouched", async () => {
    const id = await insertProposal({
      data: { viewId: "v" },
      dispositions: { "shape:b": { status: "reject" } },
      outcomes: {
        "shape:a": { outcome: "refused", reason: "stale", at: AT },
        "shape:z": { outcome: "applied", at: AT },
      },
    });
    await recordItemOutcomes(id, {
      "shape:a": { outcome: "applied", at: AT },
      "shape:b": { outcome: "skipped_by_reviewer", at: AT },
    });
    expect(await dataOf(id)).toEqual({
      data: { viewId: "v" },
      dispositions: { "shape:b": { status: "reject" } },
      outcomes: {
        "shape:a": { outcome: "applied", at: AT },
        "shape:b": { outcome: "skipped_by_reviewer", at: AT },
        "shape:z": { outcome: "applied", at: AT },
      },
    });
  });

  it("replaces a legacy outcomes array with the keyed object", async () => {
    const id = await insertProposal({
      outcomes: [{ ref: "old", outcome: "applied" }],
    });
    await recordItemOutcomes(id, {
      "shape:a": { outcome: "applied", at: AT },
    });
    expect(await dataOf(id)).toEqual({
      outcomes: { "shape:a": { outcome: "applied", at: AT } },
    });
  });

  it("a row with no outcomes yet gets them", async () => {
    const id = await insertProposal({});
    await recordItemOutcomes(id, {
      "shape:a": { outcome: "skipped_by_reviewer", at: AT },
    });
    expect(await dataOf(id)).toEqual({
      outcomes: { "shape:a": { outcome: "skipped_by_reviewer", at: AT } },
    });
  });

  it("nothing to record writes nothing", async () => {
    const id = await insertProposal({ outcomes: [{ legacy: true }] });
    await recordItemOutcomes(id, {});
    expect(await dataOf(id)).toEqual({ outcomes: [{ legacy: true }] });
  });

  it("through a transaction, it is that transaction's write (rolled back with it)", async () => {
    const id = await insertProposal({});
    const db = h.db as typeof import("@synap/database").db;
    await expect(
      db.transaction(async (tx) => {
        await recordItemOutcomes(
          id,
          { "shape:a": { outcome: "applied", at: AT } },
          tx as unknown as typeof db
        );
        throw new Error("roll back");
      })
    ).rejects.toThrow("roll back");
    expect(await dataOf(id)).toEqual({});
  });
});
