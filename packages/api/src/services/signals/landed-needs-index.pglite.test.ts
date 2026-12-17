/**
 * The needs-you landed read is served by its partial index
 * (`idx_proposals_landable_applied`, migration 0519, finding d6a044f9).
 *
 * Driven through the REAL statement: `listLandedNeedsPerson` runs on PGlite
 * (every table, the real visibility floor), its SQL is captured as drizzle
 * sends it, the REAL migration file creates the index, and the statement's
 * GENERIC plan (`EXPLAIN (GENERIC_PLAN)`, what a prepared statement may fall
 * back to: postgres.js prepares) must use the index.
 *
 * Rows, each ruling out a wrong outcome:
 *  - the generic plan uses the index (rules out "the predicate is a bound
 *    parameter": Postgres proves a partial index predicate only from the
 *    query's own constants, so a parameterised status or target list never
 *    uses it; that is the negative control);
 *  - the migration, the baseline and the drizzle schema carry the very
 *    predicate the read uses (rules out an index that drifts from its read);
 *  - the literal statuses are the applied ones (rules out a renamed status
 *    leaving the read and the index on a word no row has).
 */
import { describe, it, expect, vi, beforeAll } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  sent: [] as string[],
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  // Every statement drizzle sends, as sent (the seam this test reads).
  const query = client.query.bind(client);
  (client as unknown as { query: typeof query }).query = ((
    sql: string,
    ...rest: unknown[]
  ) => {
    h.sent.push(sql);
    return (query as (...a: unknown[]) => unknown)(sql, ...rest);
  }) as typeof query;
  h.client = client as unknown as typeof h.client;
  return { ...actual, db: drizzle(client, { schema }) };
});

import {
  LANDABLE_APPLIED_PREDICATE,
  ProposalStatus,
  proposals,
} from "@synap/database/schema";
import { getTableConfig } from "drizzle-orm/pg-core";
import { PgDialect } from "drizzle-orm/pg-core";
import {
  allSchemaTables,
  pgliteSchemaDdl,
} from "../../__tests__/pglite-ddl.js";
import { listLandedNeedsPerson } from "./landed-needs.js";

const MIGRATIONS = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../database/migrations"
);
const MIGRATION = readFileSync(
  join(MIGRATIONS, "0519_proposals_landable_applied_idx.sql"),
  "utf8"
);
const BASELINE = readFileSync(
  join(MIGRATIONS, "0000_baseline_schema.sql"),
  "utf8"
);
const flat = (s: string) => s.replace(/\s+/g, " ").trim();

/** The WHERE of the index's CREATE statement in a migration file. */
function indexPredicate(file: string): string {
  const m = file.match(
    /CREATE INDEX IF NOT EXISTS "idx_proposals_landable_applied"[\s\S]*?WHERE ([\s\S]*?);/
  );
  expect(m, "the CREATE INDEX of idx_proposals_landable_applied").toBeTruthy();
  return flat(m![1]!);
}

let statement = "";

beforeAll(async () => {
  await h.client!.exec(pgliteSchemaDdl(allSchemaTables()));
  await h.client!.exec(MIGRATION);
  h.sent = [];
  await listLandedNeedsPerson({ userId: "viewer-1", roster: false });
  statement =
    h.sent.find((s) => s.includes('from "proposals"') && s.includes("?|")) ??
    "";
});

describe("the landed read's index", () => {
  it("captured the real statement (non-vacuity)", () => {
    expect(statement).toContain(flat(LANDABLE_APPLIED_PREDICATE));
    expect(statement).toContain('"updated_at" >=');
  });

  it("the statement's generic plan uses idx_proposals_landable_applied", async () => {
    // An empty table: make a scan unattractive so the plan shows whether the
    // index is USABLE at all (a predicate it cannot prove leaves it out).
    await h.client!.exec("SET enable_seqscan = off");
    // The simple protocol: the statement keeps its $n placeholders unbound,
    // which is what GENERIC_PLAN plans (the extended protocol would bind).
    const [plan] = (await h.client!.exec(
      `EXPLAIN (GENERIC_PLAN) ${statement}`
    )) as Array<{ rows: Array<{ "QUERY PLAN": string }> }>;
    const text = plan!.rows.map((r) => r["QUERY PLAN"]).join("\n");
    await h.client!.exec("RESET enable_seqscan");
    expect(text, text).toContain("idx_proposals_landable_applied");
  });

  it("the migration, the baseline and the schema carry the read's predicate", () => {
    expect(indexPredicate(MIGRATION)).toBe(flat(LANDABLE_APPLIED_PREDICATE));
    expect(indexPredicate(BASELINE)).toBe(flat(LANDABLE_APPLIED_PREDICATE));
    const declared = getTableConfig(proposals).indexes.find(
      (i) => i.config.name === "idx_proposals_landable_applied"
    );
    expect(declared, "declared on the drizzle table").toBeTruthy();
    const where = new PgDialect().sqlToQuery(declared!.config.where!).sql;
    expect(flat(where)).toBe(flat(LANDABLE_APPLIED_PREDICATE));
  });

  it("names the applied statuses", () => {
    expect(LANDABLE_APPLIED_PREDICATE).toContain(
      `"status" IN ('${ProposalStatus.APPROVED}', '${ProposalStatus.AUTO_APPROVED}')`
    );
  });
});
