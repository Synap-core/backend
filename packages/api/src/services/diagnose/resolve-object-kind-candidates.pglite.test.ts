/**
 * `candidateKinds` against real SQL (PGlite): the one statement that answers
 * which probed tables hold an id, before any floor. Each key is compared in
 * its own type (uuid keys as uuid, `users.id` as text), so the statement runs
 * on every table `PROBE_ID_COLUMNS` names and answers each kind by its key.
 *
 * Why it exists: `diagnose.resolveOpen`, the first hop of every pod admin
 * `/open` page, walked up to fifteen floored probes in a row (6.8 s cold on
 * the founder's pod, 11 Dec 2026). The probe sequence now runs only the
 * kinds this statement names (`resolve-object-kind-coverage.test.ts`).
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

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
import {
  PROBE_ID_COLUMNS,
  PROBE_ORDER,
  candidateKinds,
} from "./resolve-object-kind.js";

beforeAll(async () => {
  const tables = new Set(
    Object.values(PROBE_ID_COLUMNS).flatMap((cols) =>
      (cols ?? []).map((c) => c.table as PgTable)
    )
  );
  for (const t of tables) {
    const cfg = getTableConfig(t);
    const id = cfg.columns.find((c) => c.name === "id")!;
    const type = id.getSQLType() === "uuid" ? "uuid" : "text";
    await h.client!.exec(
      `create table "${cfg.name}" ("id" ${type} primary key);`
    );
  }
});

describe("candidateKinds: which probed tables hold an id", () => {
  it("names every kind in PROBE_ORDER", () => {
    for (const kind of PROBE_ORDER)
      expect(PROBE_ID_COLUMNS[kind], kind).toBeDefined();
  });

  it("answers a document id with the document kind alone", async () => {
    const id = randomUUID();
    await h.client!.query(`insert into documents (id) values ($1)`, [id]);
    expect([...(await candidateKinds(id))]).toEqual(["document"]);
  });

  it("answers a text key (an agent user) and a split kind (a skill)", async () => {
    const agent = randomUUID();
    const skill = randomUUID();
    await h.client!.query(`insert into users (id) values ($1)`, [agent]);
    await h.client!.query(`insert into skills (id) values ($1)`, [skill]);
    expect([...(await candidateKinds(agent))]).toEqual(["agent"]);
    expect([...(await candidateKinds(skill))]).toEqual(["capability"]);
  });

  it("answers an id no table holds with no kind", async () => {
    expect((await candidateKinds(randomUUID())).size).toBe(0);
  });

  it("answers an id two tables hold with both kinds", async () => {
    const id = randomUUID();
    await h.client!.query(`insert into projects (id) values ($1)`, [id]);
    await h.client!.query(`insert into entities (id) values ($1)`, [id]);
    expect([...(await candidateKinds(id))].sort()).toEqual([
      "entity",
      "project",
    ]);
  });
});
