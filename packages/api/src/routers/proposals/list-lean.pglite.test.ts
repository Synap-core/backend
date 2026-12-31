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
import { LIST_SUMMARY_TEXT_MAX } from "../../services/proposals/list-lean.js";

const VIEWER = "viewer-lean";
const AGENT = "agent-lean";
const WS = randomUUID();
const BIG = randomUUID();
const SMALL = randomUUID();
const DOC = randomUUID();
/**
 * The document the edit targets, in the viewer's space: a request shows a
 * document's text only to a reader who may read it, so the body rows need one.
 */
const DOC_ID = randomUUID();
/** The same edit aimed at a document that does not exist. */
const GONE = randomUUID();

/**
 * A pending document edit as an agent files it (the shape of 23c77e7e, 19 Dec
 * 2026): the new body, and the preview of the one section it rewrites.
 */
const BODY = "# Engine map\n" + "A line of the engine map.\n".repeat(4_000);
const BEFORE = "## Round 2\n" + "What round two said.\n".repeat(3_000);
const AFTER = "## Round 3\n" + "What round three says.\n".repeat(3_000);
const documentEdit = {
  data: {
    ops: [{ op: "replace_all", content: BODY }],
    preview: [{ heading: "Round 3", before: BEFORE, after: AFTER }],
    baseRevision: 7,
  },
  reasoning: "Round three of the engine map.",
};

/** Every text inside `value` longer than `max`, by path. */
function longTexts(value: unknown, max: number, path = ""): string[] {
  if (typeof value === "string") return value.length > max ? [path] : [];
  if (Array.isArray(value))
    return value.flatMap((v, i) => longTexts(v, max, `${path}[${i}]`));
  if (value && typeof value === "object")
    return Object.entries(value).flatMap(([k, v]) =>
      longTexts(v, max, `${path}.${k}`)
    );
  return [];
}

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
  listOmitted?: { operations?: number; relations?: number; texts?: string[] };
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
  await q(
    `insert into documents (id, user_id, workspace_id, title, type, storage_key, size, mime_type, current_version, last_saved_version, content_revision)
     values ($1, $2, $3, 'Engine map', 'markdown', 'k', 1, 'text/markdown', 1, 0, 7)`,
    [DOC_ID, VIEWER, WS]
  );
  for (const [id, target] of [
    [DOC, DOC_ID],
    [GONE, randomUUID()],
  ] as const) {
    await q(
      `insert into proposals (id, workspace_id, target_type, target_id, proposal_type, status, data, agent_user_id, created_by, created_at, updated_at)
       values ($1, $2, 'document', $3, 'update', 'pending', $4::jsonb, $5, $5, now(), now())`,
      [id, WS, target, JSON.stringify(documentEdit), AGENT]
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

describe("proposals.list — summary leaves out long texts (finding 9b2f9d5f)", () => {
  it("a document edit comes without its body, each text left out named; its short fields stay", async () => {
    const { items } = await list({ detail: "summary" });
    const doc = byId(items, DOC);
    expect(doc.listDetail).toBe("lean");
    const texts = doc.listOmitted?.texts ?? [];
    expect(texts).toEqual(
      expect.arrayContaining([
        "data.data.ops[0].content",
        "data.data.preview[0].before",
        "data.data.preview[0].after",
      ])
    );
    // The copies on the request and in the review are left out too.
    expect(texts.some((t) => t.startsWith("request."))).toBe(true);
    expect(texts.some((t) => t.startsWith("review."))).toBe(true);
    expect(texts.every((t) => /^(data|request|review)[.[]/.test(t))).toBe(true);
    // No long text is left anywhere a list row reads.
    expect(
      longTexts(
        { data: doc.data, request: doc.request, review: doc.review },
        LIST_SUMMARY_TEXT_MAX
      )
    ).toEqual([]);
    const inner = doc.data.data as {
      ops: Array<Record<string, unknown>>;
      preview: Array<Record<string, unknown>>;
      baseRevision: number;
    };
    expect(inner.ops[0]).toEqual({ op: "replace_all" });
    expect(inner.preview[0]).toEqual({ heading: "Round 3" });
    expect(inner.baseRevision).toBe(7);
    // The summary row is a small fraction of the whole one.
    const whole = byId((await list({ detail: "full" })).items, DOC);
    expect(JSON.stringify(doc).length).toBeLessThan(
      JSON.stringify(whole).length / 10
    );
  });

  it("an edit of a document that does not exist shows no text", async () => {
    for (const detail of ["summary", "full"] as const) {
      const gone = byId((await list({ detail })).items, GONE);
      expect(gone, "the row stays listed").toBeDefined();
      expect(JSON.stringify(gone)).not.toContain("A line of the engine map.");
      expect(JSON.stringify(gone)).not.toContain("What round three says.");
    }
  });

  it("the default list and detail full still carry the body whole", async () => {
    for (const detail of [undefined, "full"] as const) {
      const doc = byId((await list(detail ? { detail } : {})).items, DOC);
      expect(doc.listDetail).toBeUndefined();
      const inner = doc.data.data as {
        ops: Array<{ content: string }>;
        preview: Array<{ before: string; after: string }>;
      };
      expect(inner.ops[0]!.content).toBe(BODY);
      expect(inner.preview[0]!.after).toBe(AFTER);
    }
  });

  it("a row with no long text reads in a summary exactly as in full; the import keeps its lean marks", async () => {
    const summary = (await list({ detail: "summary" })).items;
    const full = (await list({ detail: "full" })).items;
    expect(byId(summary, SMALL)).toEqual(byId(full, SMALL));
    const big = byId(summary, BIG);
    expect(big.listOmitted).toEqual({ operations: 599, relations: 299 });
  });
});
