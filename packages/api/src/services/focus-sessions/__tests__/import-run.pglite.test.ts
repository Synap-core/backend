/**
 * `readImportRun` — the import run page's ONE read, on a real Postgres
 * (PGlite): the session floor, the staged items read by manifest id and by the
 * curate scope, the proposals filed in the run, each status and count, the
 * bounds, and that a failed read THROWS (never an empty run).
 *
 * Real: every query of `readImportRun` and the model it feeds. Nothing is
 * stubbed but the connection.
 */

import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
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

import { db } from "@synap/database";
import { readImportRun, IMPORT_RUN_PROPOSALS_MAX } from "../import-run.js";

const USER = "user-1";
const OTHER = "user-2";

const DDL = `
  create table focus_sessions (
    id uuid primary key default gen_random_uuid(), user_id text not null,
    goal text not null default '', status text not null default 'active',
    workspace_id text, metadata jsonb not null default '{}'::jsonb
  );
  create table documents (
    id uuid primary key default gen_random_uuid(), user_id text not null,
    title text not null, metadata jsonb,
    created_at timestamptz not null default now(), deleted_at timestamptz
  );
  create table proposals (
    id uuid primary key default gen_random_uuid(), session_id uuid,
    status text not null, data jsonb not null default '{}'::jsonb,
    created_at timestamptz not null default now()
  );
`;

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

async function session(
  metadata: Record<string, unknown>,
  userId = USER
): Promise<string> {
  const { rows } = await q<{ id: string }>(
    `insert into focus_sessions (user_id, metadata) values ($1, $2::jsonb) returning id`,
    [userId, JSON.stringify(metadata)]
  );
  return rows[0]!.id;
}

async function item(opts: {
  sessionId: string;
  path: string;
  degraded?: string;
  curation?: { decision: string; groupKeys?: string[] };
  userId?: string;
  at?: string;
}): Promise<string> {
  const meta: Record<string, unknown> = {
    intakeSource: {
      version: 1,
      kind: "import_item",
      sessionId: opts.sessionId,
      door: "import",
      path: opts.path,
      ...(opts.degraded
        ? { degraded: { reason: opts.degraded, at: "t" } }
        : {}),
    },
  };
  if (opts.curation) {
    meta.importItem = { version: 1, title: `Item ${opts.path}`, source: {} };
    meta.importCuration = {
      decision: opts.curation.decision,
      groupKeys: opts.curation.groupKeys ?? [],
    };
  }
  const { rows } = await q<{ id: string }>(
    `insert into documents (user_id, title, metadata, created_at)
     values ($1, $2, $3::jsonb, coalesce($4::timestamptz, now())) returning id`,
    [
      opts.userId ?? USER,
      opts.path.split("/").pop(),
      JSON.stringify(meta),
      opts.at ?? null,
    ]
  );
  return rows[0]!.id;
}

async function proposal(
  sessionId: string,
  status: string,
  data: Record<string, unknown>,
  at?: string
): Promise<string> {
  const { rows } = await q<{ id: string }>(
    `insert into proposals (session_id, status, data, created_at)
     values ($1, $2, $3::jsonb, coalesce($4::timestamptz, now())) returning id`,
    [sessionId, status, JSON.stringify(data), at ?? null]
  );
  return rows[0]!.id;
}

const read = (sessionId: string, extra: Record<string, unknown> = {}) =>
  readImportRun({ sessionId, userId: USER, database: db, ...extra });

beforeAll(async () => {
  await h.client!.exec(DDL);
});

beforeEach(async () => {
  await h.client!.exec(
    "delete from proposals; delete from documents; delete from focus_sessions;"
  );
});

describe("readImportRun", () => {
  it("assembles an analyze run: manifest items by status, counts that reconcile", async () => {
    const run = await session({ intake: { door: "import" } });
    const a = await item({
      sessionId: run,
      path: "Notes/a.md",
      at: "2026-12-01T10:00:00Z",
    });
    const b = await item({
      sessionId: run,
      path: "Notes/b.md",
      at: "2026-12-01T10:00:01Z",
    });
    const c = await item({
      sessionId: run,
      path: "Notes/c.md",
      degraded: "is_unavailable",
      at: "2026-12-01T10:00:02Z",
    });
    const gone = await item({ sessionId: run, path: "Notes/gone.md" });
    await q(`update documents set deleted_at = now() where id = $1`, [gone]);
    await q(
      `update focus_sessions set metadata = metadata || $2::jsonb where id = $1`,
      [run, JSON.stringify({ run: { sourceDocumentIds: [a, b, c, gone] } })]
    );
    const p = await proposal(run, "pending", {
      sourceDocumentIds: [a, b, c],
      quality: { counts: { filesProcessed: 6, filesFailed: 1 } },
      corpusMap: {
        folders: 1,
        folderNotes: 0,
        folderHandling: [{ path: "Notes", items: 3, handling: "tag" }],
      },
      operations: [{ op: "create_entity", ref: "x", content: "BODY" }],
    });

    const view = await read(run);
    if (!view || view.status !== "import") throw new Error("not an import");
    expect(view.counts).toEqual({
      source: 6,
      staged: 4,
      failed: 2,
      skipped: 0,
      proposed: 2,
      waiting: 0,
      created: 0,
      unchanged: null,
      unaccounted: 2,
      structureFailed: 1,
    });
    expect(view.items.proposed.rows.map((r) => r.id)).toEqual([a, b]);
    expect(view.items.proposed.rows[0]).toMatchObject({
      proposalId: p,
      opens: "proposal",
      path: "Notes/a.md",
    });
    expect(
      view.items.failed.rows.map((r) => [r.id, r.reason, r.opens])
    ).toEqual([
      [c, "is_unavailable", "source"],
      [gone, "source_unreadable", null],
    ]);
    expect(view.folders).toMatchObject({ folders: 1, folderNotes: 0 });
    expect(view.proposals).toEqual([{ id: p, status: "pending", items: 3 }]);
    // Lean: the graph's operations never ride the read.
    expect(JSON.stringify(view)).not.toContain("BODY");
  });

  it("reads a curate import's items by its scope, decisions and group builds", async () => {
    const run = await session({
      importCuration: {
        version: 1,
        phase: "building",
        groups: [{ key: "g1", name: "G", buildProposalId: null }],
      },
    });
    const kept = await item({
      sessionId: run,
      path: "k",
      curation: { decision: "keep", groupKeys: ["g1"] },
    });
    const excluded = await item({
      sessionId: run,
      path: "e",
      curation: { decision: "exclude" },
    });
    const waiting = await item({
      sessionId: run,
      path: "w",
      curation: { decision: "keep", groupKeys: ["g2"] },
    });
    const built = await proposal(run, "approved", {
      importBuild: { version: 1, groupKey: "g1", groupName: "G", byRef: {} },
    });
    // Another user's item tagged with this run is never read.
    await item({
      sessionId: run,
      path: "x",
      curation: { decision: "keep" },
      userId: OTHER,
    });

    const view = await read(run);
    if (!view || view.status !== "import") throw new Error("not an import");
    expect(view.phase).toBe("building");
    expect(view.counts).toMatchObject({
      source: 3,
      staged: 3,
      created: 1,
      skipped: 1,
      waiting: 1,
      unaccounted: 0,
    });
    expect(view.items.created.rows[0]).toMatchObject({
      id: kept,
      proposalId: built,
      title: "Item k",
    });
    expect(view.items.skipped.rows[0]).toMatchObject({
      id: excluded,
      reason: "excluded",
      opens: "source",
    });
    expect(view.items.waiting.rows[0]!.id).toBe(waiting);
  });

  it("carries a re-import and what needs a home when the proposals do", async () => {
    const run = await session({ intake: { door: "import" } });
    const ent = randomUUID();
    await proposal(run, "pending", {
      reimport: {
        files: 10,
        new: 1,
        unchanged: 7,
        changed: 2,
        updated: 1,
        conflicts: 1,
        moved: 0,
        deletedInPod: 0,
        missing: 1,
        rows: {
          changed: [
            {
              path: "a.md",
              entityId: ent,
              title: "A",
              applied: false,
              fields: [{ field: "x", status: "conflict" }],
            },
          ],
          moved: [],
          deletedInPod: [],
          missing: [{ path: "old.md", entityId: ent, title: "Old" }],
        },
      },
      needsAHome: ["Inbox/x.md"],
      needsAHomeCount: 3,
    });

    const view = await read(run);
    if (!view || view.status !== "import") throw new Error("not an import");
    expect(view.counts).toMatchObject({
      source: 10,
      unchanged: 7,
      staged: 0,
      unaccounted: 3,
    });
    expect(view.reimport).toMatchObject({
      changed: 2,
      conflicts: 1,
      missing: 1,
      rows: {
        changed: [{ path: "a.md", conflicts: 1, applied: false }],
        missing: [{ path: "old.md" }],
      },
    });
    expect(view.needsAHome).toEqual({ count: 3, paths: ["Inbox/x.md"] });
  });

  it("pages one status from a cursor, and bounds the proposals it reads", async () => {
    const run = await session({ intake: { door: "import" } });
    const ids: string[] = [];
    for (let i = 0; i < 7; i++) {
      ids.push(
        await item({
          sessionId: run,
          path: `n${i}`,
          at: `2026-12-01T10:00:0${i}Z`,
        })
      );
    }
    await q(
      `update focus_sessions set metadata = metadata || $2::jsonb where id = $1`,
      [run, JSON.stringify({ run: { sourceDocumentIds: ids } })]
    );
    for (let i = 0; i < IMPORT_RUN_PROPOSALS_MAX + 2; i++) {
      await proposal(run, "rejected", {});
    }

    const overview = await read(run);
    if (!overview || overview.status !== "import") throw new Error("no");
    expect(overview.items.waiting.total).toBe(7);
    expect(overview.items.waiting.rows).toHaveLength(5);
    expect(overview.proposals).toHaveLength(IMPORT_RUN_PROPOSALS_MAX);
    expect(overview.truncated.proposals).toBe(true);

    const page = await read(run, {
      page: { status: "waiting", limit: 3, cursor: 3 },
    });
    if (!page || page.status !== "import") throw new Error("no");
    expect(page.items.waiting.rows.map((r) => r.id)).toEqual(ids.slice(3, 6));
    expect(page.items.waiting.nextCursor).toBe(6);
    expect(page.items.failed.rows).toEqual([]);
  });

  it("answers not_import for another session, null for a session the caller cannot read", async () => {
    const plain = await session({ intake: { door: "capture" } });
    expect(await read(plain)).toEqual({
      status: "not_import",
      sessionId: plain,
    });
    const theirs = await session({ intake: { door: "import" } }, OTHER);
    expect(await read(theirs)).toBeNull();
  });

  it("throws when a read fails, never an empty run", async () => {
    const run = await session({ intake: { door: "import" } });
    await h.client!.exec("alter table proposals rename to proposals_gone");
    try {
      await expect(read(run)).rejects.toThrow();
    } finally {
      await h.client!.exec("alter table proposals_gone rename to proposals");
    }
  });
});
