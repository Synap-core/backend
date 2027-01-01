/**
 * `readImportRun` — the import run page's ONE read, on a real Postgres
 * (PGlite): the session floor, the staged items read by manifest id and by the
 * curate scope, the proposals filed in the run, each status and count, the
 * bounds, and that a failed read THROWS (never an empty run).
 *
 * Real: every query of `readImportRun` and the model it feeds. Stubbed: the
 * connection, and the session gate's roster branch (its channel and seat
 * tables are `session-visibility`'s own suite): `roster: true` admits any
 * reader here, so a test can prove the items are read as the session's owner.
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

vi.mock("../../../access/session-visibility.js", async (importOriginal) => {
  const { sql, eq } = await import("drizzle-orm");
  const { focusSessions } = await import("@synap/database");
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    sessionReadableWhere: (r: { userId: string; roster?: boolean }) =>
      r.roster ? sql`true` : eq(focusSessions.userId, r.userId),
  };
});

import { db } from "@synap/database";
import { readImportRun } from "../import-run.js";

const USER = "user-1";
const OTHER = "user-2";

const DDL = `
  create table focus_sessions (
    id uuid primary key default gen_random_uuid(), user_id text not null,
    title varchar(200),
    goal text not null default '', status text not null default 'active',
    workspace_id text, metadata jsonb not null default '{}'::jsonb
  );
  create table documents (
    id uuid primary key default gen_random_uuid(), user_id text not null,
    title text not null, metadata jsonb,
    created_at timestamptz not null default now(), deleted_at timestamptz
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
  // The requests as the schema declares them, and what the rule on whose a
  // request is reads (people, pod admins, who left).
  {
    const { pgliteTableDdl: ddlOf } =
      await import("../../../__tests__/pglite-ddl.js");
    const tables = await import("@synap/database/schema");
    for (const t of [
      tables.proposals,
      tables.users,
      tables.workspaces,
      tables.workspaceMembers,
      tables.podMembers,
    ])
      await h.client!.exec(ddlOf(t as never));
  }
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
      degraded: "is_invalid_response",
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
      quality: {
        counts: { filesProcessed: 6, filesFailed: 1, filesNotStructured: 2 },
      },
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
      proposed: 2,
      waiting: 0,
      skipped: 0,
      created: 0,
      unchanged: null,
      needsAHome: null,
      alreadyInPod: 0,
      emptySkipped: null,
      unaccounted: 2,
      surplus: 0,
      structureFailed: 1,
      notStructured: 2,
    });
    expect(view.items.proposed.rows.map((r) => r.id)).toEqual([a, b]);
    expect(view.items.proposed.rows[0]).toMatchObject({
      proposalId: p,
      opens: "proposal",
      path: "Notes/a.md",
    });
    // A degraded source's reason is its class word, never the raw token.
    expect(
      view.items.failed.rows.map((r) => [r.id, r.reason, r.opens])
    ).toEqual([
      [c, "ai_no_answer", "source"],
      [gone, "source_gone", null],
    ]);
    expect(view.folders).toMatchObject({ folders: 1, folderNotes: 0 });
    // Lean: the graph's operations never ride the read.
    expect(JSON.stringify(view)).not.toContain("BODY");
  });

  it("source is the NEWEST analyze's figure, never a sum over its proposals", async () => {
    const run = await session({ intake: { door: "import" } });
    await proposal(
      run,
      "rejected",
      { quality: { counts: { filesProcessed: 40 } } },
      "2026-12-01T10:00:00Z"
    );
    await proposal(
      run,
      "pending",
      { quality: { counts: { filesProcessed: 3 } } },
      "2026-12-01T11:00:00Z"
    );
    const view = await read(run);
    if (!view || view.status !== "import") throw new Error("not an import");
    expect(view.counts.source).toBe(3);
    expect(view.counts.unaccounted).toBe(3);
  });

  it("records linked to ones the pod held are inside what was brought in: never 'more than the source'", async () => {
    const run = await session({ intake: { door: "import" } });
    const ids = [
      await item({ sessionId: run, path: "a" }),
      await item({ sessionId: run, path: "b" }),
    ];
    await q(
      `update focus_sessions set metadata = metadata || $2::jsonb where id = $1`,
      [run, JSON.stringify({ run: { sourceDocumentIds: ids } })]
    );
    await proposal(run, "pending", {
      sourceDocumentIds: ids,
      reimport: { files: 2, unchanged: 0, deletedInPod: 0 },
      identities: { matchedByName: 3, linkedBySignal: 1 },
    });
    const view = await read(run);
    if (!view || view.status !== "import") throw new Error("not an import");
    expect(view.counts).toMatchObject({
      source: 2,
      staged: 2,
      alreadyInPod: 4,
      unaccounted: 0,
      surplus: 0,
    });
  });

  it("an empty file reached the pod and was skipped: never 'never reached'", async () => {
    const run = await session({ intake: { door: "import" } });
    const ids = [
      await item({ sessionId: run, path: "a" }),
      await item({ sessionId: run, path: "b" }),
    ];
    await q(
      `update focus_sessions set metadata = metadata || $2::jsonb where id = $1`,
      [run, JSON.stringify({ run: { sourceDocumentIds: ids } })]
    );
    await proposal(run, "pending", {
      sourceDocumentIds: ids,
      reimport: { files: 4, unchanged: 0, deletedInPod: 0 },
      quality: { counts: { filesProcessed: 2, filesEmpty: 2 } },
    });
    const view = await read(run);
    if (!view || view.status !== "import") throw new Error("not an import");
    expect(view.counts).toMatchObject({
      source: 4,
      staged: 2,
      emptySkipped: 2,
      unaccounted: 0,
    });
  });

  it("surfaces a pod that holds more than the source recorded, never clamps it to zero", async () => {
    const run = await session({ intake: { door: "import" } });
    const ids = [
      await item({ sessionId: run, path: "a" }),
      await item({ sessionId: run, path: "b" }),
      await item({ sessionId: run, path: "c" }),
    ];
    await q(
      `update focus_sessions set metadata = metadata || $2::jsonb where id = $1`,
      [run, JSON.stringify({ run: { sourceDocumentIds: ids } })]
    );
    await proposal(run, "pending", {
      sourceDocumentIds: ids,
      quality: { counts: { filesProcessed: 1 } },
    });
    const view = await read(run);
    if (!view || view.status !== "import") throw new Error("not an import");
    expect(view.counts).toMatchObject({
      staged: 3,
      unaccounted: 0,
      surplus: 2,
    });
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
      surplus: 0,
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

  it("a teammate the session gate lets in reads the OWNER's items, never a list of gone sources", async () => {
    const run = await session({ intake: { door: "import" } });
    const a = await item({ sessionId: run, path: "a.md" });
    await q(
      `update focus_sessions set metadata = metadata || $2::jsonb where id = $1`,
      [run, JSON.stringify({ run: { sourceDocumentIds: [a] } })]
    );
    const view = await readImportRun({
      sessionId: run,
      userId: OTHER,
      roster: true,
      database: db,
    });
    if (!view || view.status !== "import") throw new Error("not an import");
    expect(view.counts).toMatchObject({ staged: 1, waiting: 1, failed: 0 });
    expect(view.items.waiting.rows[0]).toMatchObject({ id: a, path: "a.md" });
  });

  it("counts what needs a home apart from what never reached the pod (never staged, never alarmed twice)", async () => {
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
      needsAHome: 3,
      unaccounted: 0,
      surplus: 0,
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

  it("decides each item from EVERY proposal of the run, not the newest page", async () => {
    const run = await session({ intake: { door: "import" } });
    const a = await item({ sessionId: run, path: "a.md" });
    await q(
      `update focus_sessions set metadata = metadata || $2::jsonb where id = $1`,
      [run, JSON.stringify({ run: { sourceDocumentIds: [a] } })]
    );
    await proposal(
      run,
      "approved",
      { sourceDocumentIds: [a] },
      "2026-01-01T00:00:00Z"
    );
    for (let i = 0; i < 60; i++) {
      await proposal(run, "rejected", {});
    }
    const view = await read(run);
    if (!view || view.status !== "import") throw new Error("not an import");
    expect(view.items.created.rows.map((r) => r.id)).toEqual([a]);
    expect(view.truncated).toEqual({ items: false, proposals: false });
  });

  it("pages one status from a cursor", async () => {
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

    const overview = await read(run);
    if (!overview || overview.status !== "import") throw new Error("no");
    expect(overview.overviewRows).toBe(5);
    expect(overview.items.waiting.total).toBe(7);
    expect(overview.items.waiting.rows).toHaveLength(5);

    const page = await read(run, {
      page: { status: "waiting", limit: 3, cursor: 3 },
    });
    if (!page || page.status !== "import") throw new Error("no");
    expect(page.items.waiting.rows.map((r) => r.id)).toEqual(ids.slice(3, 6));
    expect(page.items.waiting.nextCursor).toBe(6);
    expect(page.items.failed.rows).toEqual([]);
  });

  it("a re-run that filed nothing shows its job's result, never an empty run", async () => {
    const run = await session({
      intake: { door: "import" },
      run: {
        result: {
          proposalId: null,
          filesProcessed: 3,
          reimport: {
            files: 3,
            unchanged: 3,
            deletedInPod: 0,
            changed: 0,
            updated: 0,
            conflicts: 0,
            moved: 0,
            missing: 0,
          },
        },
      },
    });
    const view = await read(run);
    if (!view || view.status !== "import") throw new Error("not an import");
    expect(view.reimport).toMatchObject({ unchanged: 3, changed: 0 });
    expect(view.counts).toMatchObject({ source: 3, unchanged: 3, staged: 0 });
    expect(view.counts.unaccounted).toBe(0);
  });

  it("what an approved vault import made: records by kind, its projects and views as doors", async () => {
    const run = await session({ intake: { door: "import" } });
    // Pending: nothing made yet.
    await proposal(run, "pending", {
      operations: [{ op: "create_entity", ref: "x", profileSlug: "note" }],
    });
    const before = await read(run);
    if (!before || before.status !== "import") throw new Error("not import");
    expect(before.made).toBeNull();

    await proposal(run, "approved", {
      operations: [
        { op: "create_entity", ref: "src0", profileSlug: "note" },
        { op: "create_entity", ref: "src1", profileSlug: "note" },
        { op: "create_entity", ref: "e0", profileSlug: "person" },
        // Linked to a record the pod held: not made by this run.
        { op: "create_entity", ref: "e1", profileSlug: "person" },
        // Unticked: never materialized.
        { op: "create_entity", ref: "e2", profileSlug: "task" },
        { op: "create_project", ref: "vproject0", name: "TrailMate" },
        { op: "create_view", ref: "vview0", name: "Notes", viewType: "list" },
        { op: "create_view", ref: "vview1", name: "Off", viewType: "list" },
      ],
      vaultStructure: {
        projects: [
          {
            ref: "vproject0",
            name: "TrailMate",
            folder: "P/TrailMate",
            notes: 2,
            signal: "frontmatter",
            tickedByDefault: true,
            existingProjectId: null,
            viewRef: null,
          },
        ],
        views: [
          {
            ref: "vview0",
            name: "Notes",
            viewType: "list",
            basis: "kind",
            records: 2,
            tickedByDefault: true,
          },
          {
            ref: "vview1",
            name: "Off",
            viewType: "list",
            basis: "kind",
            records: 2,
            tickedByDefault: false,
          },
        ],
      },
      materialized: {
        byOp: {
          src0: { op: "create_entity", entityId: "n0" },
          src1: { op: "create_entity", entityId: "n1" },
          e0: { op: "create_entity", entityId: "p0" },
          e1: { op: "create_entity", entityId: "p1", linked: true },
          vproject0: {
            op: "create_project",
            projectId: "proj-1",
            linked: false,
          },
          vview0: { op: "create_view", viewId: "view-1" },
        },
      },
    });
    const view = await read(run);
    if (!view || view.status !== "import") throw new Error("not import");
    expect(view.made).toEqual({
      total: 3,
      byKind: [
        { kind: "note", n: 2 },
        { kind: "person", n: 1 },
      ],
      projects: [{ id: "proj-1", name: "TrailMate", reused: false }],
      views: [{ id: "view-1", name: "Notes", viewType: "list" }],
      // No space: no home to invite an AI to draw.
      workspaceId: null,
      homeInvite: null,
    });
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

  /**
   * EACH read, broken alone, fails the door. Breaking a table breaks every
   * read of it at once, so a door that swallowed ONE of its two proposal reads
   * (`.catch(() => [])`) stayed green above. Here the database is wrapped so
   * that exactly the n-th `select` rejects; the set of reads is DERIVED from a
   * clean run of the door (every select it made), so a read added later joins
   * by existing. The failing builder is a real rejected promise, so a swallow
   * on it (`.catch`) is seen. Does NOT see: a read the fixture does not reach
   * (the fixture below reaches all of them: manifest ids, curate scope,
   * proposals, details).
   */
  it("throws when ANY one of its reads fails, each broken in turn", async () => {
    const run = await session({ intake: { door: "import" } });
    const doc = await item({ sessionId: run, path: "a/one.md" });
    await h.client!.query(
      `update focus_sessions set metadata = $2::jsonb where id = $1`,
      [
        run,
        JSON.stringify({
          intake: { door: "import" },
          run: { sourceDocumentIds: [doc] },
          importCuration: { version: 1, phase: "curating", groups: [] },
        }),
      ]
    );
    await proposal(run, "pending", { sourceDocumentIds: [doc] });

    const failing = (failAt: number | null) => {
      let n = 0;
      const database = new Proxy(db, {
        get(target, prop) {
          const value = Reflect.get(target, prop);
          if (prop !== "select" || typeof value !== "function") return value;
          return (...args: unknown[]) => {
            n += 1;
            if (n !== failAt) return value.apply(target, args);
            let rejected: Promise<never> | null = null;
            const fail = () =>
              (rejected ??= Promise.reject(new Error(`read ${n} failed`)));
            const builder: unknown = new Proxy(
              {},
              {
                get(_t, p) {
                  if (p === "then" || p === "catch" || p === "finally") {
                    const pr = fail();
                    return (
                      pr[p as "then"] as (...a: unknown[]) => unknown
                    ).bind(pr);
                  }
                  return () => builder;
                },
              }
            );
            return builder;
          };
        },
      });
      return { database: database as typeof db, count: () => n };
    };

    const clean = failing(null);
    const view = await read(run, { database: clean.database });
    if (!view || view.status !== "import") throw new Error("not an import");
    const reads = clean.count();
    // Non-vacuity: the session, both item reads, both proposal reads.
    expect(reads).toBeGreaterThanOrEqual(5);

    const swallowed: number[] = [];
    for (let at = 1; at <= reads; at++) {
      const outcome = await read(run, { database: failing(at).database }).then(
        () => "resolved",
        () => "rejected"
      );
      if (outcome !== "rejected") swallowed.push(at);
    }
    expect(swallowed, "reads whose failure the door swallowed").toEqual([]);
  });
});
