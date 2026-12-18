/**
 * `proposals.list` is LEAN by default (rules/read-performance): a proposal
 * past the list bound leaves out its stored operations and its review
 * graph's links, marked; its review reads it whole through `get`. Driven
 * through the REAL `list` procedure on PGlite.
 *
 * Why: one vault import (proposal f656542e, 2,471 operations) made every
 * `proposals.list` that held it 7,280 KB, 3.9-6.2 s per call.
 */

import { describe, it, expect, vi, beforeAll } from "vitest";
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
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return { ...actual, db: drizzle(client, { schema }) };
});
vi.mock("@synap/storage", () => ({ storage: {} }));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { db } from "@synap/database";
import { proposalsRouter } from "../proposals.js";

const VIEWER = "viewer-lean";
const AGENT = "agent-lean";
const WS = randomUUID();
const BIG = randomUUID();
const SMALL = randomUUID();

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

/** A vault import's graph: N notes, each linked to the next. */
function importGraph(notes: number) {
  const operations: unknown[] = [];
  for (let i = 0; i < notes; i++) {
    operations.push({
      op: "create_entity",
      ref: `n${i}`,
      profileSlug: "note",
      title: `Note ${i}`,
      properties: { body: "x".repeat(200) },
    });
  }
  for (let i = 1; i < notes; i++) {
    operations.push({
      op: "create_relation",
      sourceRef: `n${i - 1}`,
      targetRef: `n${i}`,
      type: "relates_to",
    });
  }
  return {
    source: "markdown",
    sourceDocumentIds: [randomUUID()],
    reimport: { files: notes, unchanged: 0 },
    operations,
  };
}

type Row = {
  id: string;
  data: { operations?: unknown[] } & Record<string, unknown>;
  request: { data?: { operations?: unknown[] } };
  review: {
    graph?: {
      entities: unknown[];
      relations: unknown[];
      relationCount: number;
    };
  };
  listDetail?: string;
  listOmitted?: { operations?: number; relations?: number };
};

const list = (input: Record<string, unknown>) =>
  proposalsRouter
    .createCaller({ db, authenticated: true, userId: VIEWER } as never)
    .list({
      workspaceId: WS,
      status: "pending",
      limit: 50,
      ...input,
    } as never) as Promise<{ items: Row[] }>;

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(ddlFor(t));

  await q(
    `insert into users (id, email, user_type) values ($1, 'v@test', 'human'), ($2, 'a@test', 'agent')`,
    [VIEWER, AGENT]
  );
  await q(`insert into workspaces (id, name, owner_id) values ($1, 'WS', $2)`, [
    WS,
    VIEWER,
  ]);
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')`,
    [randomUUID(), WS, VIEWER]
  );
  for (const [id, notes] of [
    [BIG, 300],
    [SMALL, 3],
  ] as const) {
    await q(
      `insert into proposals (id, workspace_id, target_type, target_id, proposal_type, status, data, agent_user_id, created_by, created_at, updated_at)
       values ($1, $2, 'entity', $3, 'capture.graph', 'pending', $4::jsonb, $5, $5, now(), now())`,
      [id, WS, randomUUID(), JSON.stringify(importGraph(notes)), AGENT]
    );
  }
}, 120_000);

const byId = (items: Row[], id: string) => items.find((r) => r.id === id)!;

describe("proposals.list — lean by default (S3 run 6121331d, finding d92c7570)", () => {
  it("a proposal past the bound comes without its operations and links, marked; its records and counts stay", async () => {
    const { items } = await list({});
    const big = byId(items, BIG);
    expect(big.listDetail).toBe("lean");
    expect(big.listOmitted).toEqual({ operations: 599, relations: 299 });
    expect(big.data.operations).toBeUndefined();
    expect(big.request.data?.operations).toBeUndefined();
    expect(big.data.reimport).toEqual({ files: 300, unchanged: 0 });
    expect(big.review.graph?.relations).toEqual([]);
    expect(big.review.graph?.relationCount).toBe(299);
    expect(big.review.graph?.entities).toHaveLength(300);
    // The list row is a small fraction of the whole proposal.
    const whole = (await list({ detail: "full" })).items;
    expect(JSON.stringify(big).length).toBeLessThan(
      JSON.stringify(byId(whole, BIG)).length / 3
    );
  });

  it("a proposal of an ordinary size reads exactly as before", async () => {
    const lean = byId((await list({})).items, SMALL);
    const full = byId((await list({ detail: "full" })).items, SMALL);
    expect(lean.listDetail).toBeUndefined();
    expect(lean.data.operations).toHaveLength(5);
    expect(lean).toEqual(full);
  });

  it("detail full returns every row whole", async () => {
    const big = byId((await list({ detail: "full" })).items, BIG);
    expect(big.listDetail).toBeUndefined();
    expect(big.data.operations).toHaveLength(599);
    expect(big.review.graph?.relations).toHaveLength(299);
  });
});
