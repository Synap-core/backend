/**
 * REAL-POSTGRES (PGlite) test for the ONE Home store conversion
 * (`h3.surfaces.scope-home`, `foldAnchorsIntoAttachments` source
 * `scope-home`; lane H3, design "Home: one door"), driven through the REAL
 * manifest entry and `runConversions`.
 *
 * Each fixture rules a wrong rule out:
 *   - W1 already has a Home attached in its `detail` slot, plus a home
 *     binding and a start page: the attached Home wins, nothing is written
 *     for it (rules out "the binding overwrites what pod admin showed");
 *   - W2: a workspace-scope binding to a view, a pod-scope binding to a cell
 *     and a start page: the workspace-scope binding wins (shared scope order),
 *     the view is attached as itself (rules out "newest wins" / "mirror wins");
 *   - W3: only a start page cell, plus a PERSONAL (user) binding: the start
 *     page becomes a cell instance (rules out "a personal choice becomes
 *     everyone's Home"); the user row is still revoked and logged;
 *   - W4: a website start page: not a Home pod admin draws, counted;
 *   - P1, a project in W2: its binding's cell becomes an instance in W2;
 *   - a kind-wide home row (every space's Home): not moved, not revoked,
 *     counted;
 *   - W5: its detail slot names a DELETED view, and a binding names a live
 *     cell: the dangling edge is no Home, the cell becomes the Home (rules
 *     out "any detail edge counts" — the Home would be lost);
 *   - W6: a binding to a deleted view, and a good start page view: the start
 *     page wins (rules out "a dangling binding shadows the mirror");
 *   - W7: a website binding: revoked, logged and COUNTED as not moved;
 *   - W8: the start page view is already a board pinned on W8 (an edge with
 *     no slot): that edge MOVES into the detail slot (rules out "ON CONFLICT
 *     keeps it pinned and the scope ends with no Home").
 * Then: every live per-scope binding is REVOKED (kept), each scope that had
 * one carries ONE `home.migrated` event naming what it kept and what it
 * dropped, the start page mirrors are untouched, the dry run counts equal the
 * apply's, and running the op AGAIN (ledger cleared) writes nothing more.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { LIFECYCLE_PROJECTION_TEST_SCHEMA } from "./lifecycle-projection-test-schema.js";
import { ATTACHMENT_FOLD_TEST_SCHEMA } from "./attachment-fold-test-schema.js";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "postgres";
import { runConversions } from "./engine.js";
import type { RunOptions, RunSummary } from "./engine.js";
import { CONVERSION_MANIFEST } from "./manifest.js";
import { selectManifestOps } from "./select.js";

class Frag {
  constructor(
    readonly strings: readonly string[],
    readonly values: unknown[]
  ) {}
}

function flatten(frag: Frag): { text: string; params: unknown[] } {
  let text = "";
  const params: unknown[] = [];
  const walk = (strings: readonly string[], values: unknown[]) => {
    for (let i = 0; i < strings.length; i++) {
      text += strings[i];
      if (i < values.length) {
        const v = values[i];
        if (v instanceof Frag) walk(v.strings, v.values);
        else {
          params.push(v);
          text += "$" + params.length;
        }
      }
    }
  };
  walk(frag.strings, frag.values);
  return { text, params };
}

function makePgliteSql(db: PGlite): Sql {
  const exec = async (text: string, params: unknown[]) => {
    const res = await db.query(text, params);
    const rows: any = res.rows ?? [];
    rows.count = (res as any).affectedRows ?? 0;
    return rows;
  };
  const sql: any = (strings: TemplateStringsArray, ...values: unknown[]) => {
    const frag: any = new Frag(strings as unknown as string[], values);
    frag.then = (resolve: any, reject: any) => {
      const { text, params } = flatten(frag);
      return exec(text, params).then(resolve, reject);
    };
    return frag;
  };
  sql.begin = async (fn: (tx: Sql) => Promise<unknown>) => {
    await exec("BEGIN", []);
    try {
      const r = await fn(sql);
      await exec("COMMIT", []);
      return r;
    } catch (e) {
      await exec("ROLLBACK", []);
      throw e;
    }
  };
  return sql as Sql;
}

const SCHEMA = `
CREATE TABLE profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL,
  is_active boolean DEFAULT true
);
`;

const KEYS = ["h3.surfaces.scope-home"];
const USER = "user-1";
const W1 = "10000000-0000-4000-8000-000000000001";
const W2 = "10000000-0000-4000-8000-000000000002";
const W3 = "10000000-0000-4000-8000-000000000003";
const W4 = "10000000-0000-4000-8000-000000000004";
const P1 = "20000000-0000-4000-8000-000000000001";
const W5 = "10000000-0000-4000-8000-000000000005";
const W6 = "10000000-0000-4000-8000-000000000006";
const W7 = "10000000-0000-4000-8000-000000000007";
const W8 = "10000000-0000-4000-8000-000000000008";
const V1 = "30000000-0000-4000-8000-000000000001";
const V2 = "30000000-0000-4000-8000-000000000002";
const V6 = "30000000-0000-4000-8000-000000000006";
const V8 = "30000000-0000-4000-8000-000000000008";
const V_GONE = "30000000-0000-4000-8000-0000000000ff";

let db: PGlite;
let sql: Sql;
const q = async (text: string, params: unknown[] = []) =>
  (await db.query(text, params)).rows as any[];
const startPage = (ref: object) =>
  JSON.stringify({ layout: { primarySurface: ref } });
const cellRef = (cellKey: string) => JSON.stringify({ kind: "cell", cellKey });

beforeAll(async () => {
  db = new PGlite();
  await db.exec(
    SCHEMA + LIFECYCLE_PROJECTION_TEST_SCHEMA + ATTACHMENT_FOLD_TEST_SCHEMA
  );
  sql = makePgliteSql(db);
  await q(`INSERT INTO views (id) VALUES ($1), ($2), ($3), ($4)`, [
    V1,
    V2,
    V6,
    V8,
  ]);
  for (const key of [
    "cell:any:binding",
    "cell:w1:old",
    "cell:w2:mirror",
    "cell:w2:pod",
    "cell:builder-workspace:home",
    "cell:p1:home",
    "cell:w5:live",
  ]) {
    await q(`INSERT INTO widget_definitions (type_key) VALUES ($1)`, [key]);
  }
  await q(
    `INSERT INTO workspaces (id, owner_id, settings) VALUES
      ($1::uuid, $5::text, '{}'::jsonb), ($2::uuid, $5::text, $6::jsonb), ($3::uuid, $5::text, '{}'::jsonb), ($4::uuid, $5::text, $7::jsonb)`,
    [
      W5,
      W6,
      W7,
      W8,
      USER,
      startPage({ kind: "view", viewId: V6 }),
      startPage({ kind: "view", viewId: V8 }),
    ]
  );
  // W5's detail edge names a view that was hard-deleted (its link stayed).
  // W8 carries V8 as a pinned board (no slot).
  await q(
    `INSERT INTO links (workspace_id, from_type, from_id, to_type, to_id, link_type, metadata, created_by) VALUES
      ($1::text::uuid, 'workspace', $1::text, 'view', $2::text, 'attaches', '{"position":0,"slot":"detail"}'::jsonb, $5::text),
      ($3::text::uuid, 'workspace', $3::text, 'view', $4::text, 'attaches', '{"position":0}'::jsonb, $5::text)`,
    [W5, V_GONE, W8, V8, USER]
  );
  await q(
    `INSERT INTO renderer_bindings (scope_kind, workspace_id, subject_kind, subject_id, content_kind, ref, created_by) VALUES
      ('workspace', $1::text::uuid, 'workspace', $1::text, 'entity-detail', $4::jsonb, $7::text),
      ('workspace', $2::text::uuid, 'workspace', $2::text, 'entity-detail', $5::jsonb, $7::text),
      ('workspace', $3::text::uuid, 'workspace', $3::text, 'entity-detail', $6::jsonb, $7::text)`,
    [
      W5,
      W6,
      W7,
      cellRef("cell:w5:live"),
      JSON.stringify({ kind: "view", viewId: V_GONE }),
      JSON.stringify({
        kind: "url",
        url: "https://example.com",
        external: true,
      }),
      USER,
    ]
  );
  await q(
    `INSERT INTO workspaces (id, owner_id, settings) VALUES
      ($1, $5, $6::jsonb), ($2, $5, $7::jsonb), ($3, $5, $8::jsonb), ($4, $5, $9::jsonb)`,
    [
      W1,
      W2,
      W3,
      W4,
      USER,
      startPage({ kind: "cell", cellKey: "cell:w1:old" }),
      startPage({ kind: "cell", cellKey: "cell:w2:mirror" }),
      startPage({ kind: "cell", cellKey: "cell:builder-workspace:home" }),
      startPage({ kind: "url", url: "https://crm.example.com" }),
    ]
  );
  await q(`INSERT INTO projects (id, workspace_id) VALUES ($1, $2)`, [P1, W2]);
  // W1's Home, already in its one store.
  await q(
    `INSERT INTO links (workspace_id, from_type, from_id, to_type, to_id, link_type, metadata, created_by)
     VALUES ($1::text::uuid, 'workspace', $1::text, 'view', $2::text, 'attaches', '{"position":0,"slot":"detail"}'::jsonb, $3::text)`,
    [W1, V1, USER]
  );
  await q(
    `INSERT INTO renderer_bindings (scope_kind, workspace_id, subject_kind, subject_id, content_kind, ref, created_by, created_at) VALUES
      ('workspace', $1::text::uuid, 'workspace', $1::text, 'entity-detail', $5::jsonb, $9::text, now() - interval '3 days'),
      ('workspace', $2::text::uuid, 'workspace', $2::text, 'entity-detail', $6::jsonb, $9::text, now() - interval '2 days'),
      ('pod', NULL, 'workspace', $2::text, 'entity-detail', $7::jsonb, $9::text, now()),
      ('user', NULL, 'workspace', $3::text, 'entity-detail', $5::jsonb, $9::text, now()),
      ('pod', NULL, 'project', $4::text, 'entity-detail', $8::jsonb, $9::text, now()),
      ('pod', NULL, 'workspace', NULL, 'entity-detail', $5::jsonb, $9::text, now())`,
    [
      W1,
      W2,
      W3,
      P1,
      cellRef("cell:any:binding"),
      JSON.stringify({ kind: "view", viewId: V2 }),
      cellRef("cell:w2:pod"),
      cellRef("cell:p1:home"),
      USER,
    ]
  );
}, 120_000);
afterAll(async () => {
  await db?.close();
});

const errorsOf = (s: RunSummary) =>
  s.results.filter((r) => r.error).map((r) => `${r.opKey}: ${r.error}`);
const run = (options: RunOptions) =>
  runConversions(sql, selectManifestOps(CONVERSION_MANIFEST, KEYS), options);
const countsOf = (s: RunSummary) =>
  Object.fromEntries(s.results.map((r) => [r.opKey, r.counts]));
const homes = () =>
  q(
    `SELECT from_type, from_id, to_type, to_id, metadata FROM links
     WHERE link_type = 'attaches' AND metadata->>'slot' = 'detail' ORDER BY from_id`
  );
const liveBindings = () =>
  q(
    `SELECT subject_kind, subject_id FROM renderer_bindings WHERE revoked_at IS NULL ORDER BY subject_id`
  );
const events = () =>
  q(
    `SELECT subject_type, subject_id, data FROM events WHERE type = 'home.migrated' ORDER BY subject_id`
  );

const EXPECTED = {
  "h3.surfaces.scope-home": {
    attachmentsCreated: 6,
    cellInstancesCreated: 3,
    anchorsKept: 4,
  },
};

describe("h3.surfaces.scope-home: every Home into its one store", () => {
  it("keeps an attached Home, else the shared binding, else the start page; logs and revokes the rest", async () => {
    const preview = await run({ dryRun: true, destructiveTail: false });
    expect(errorsOf(preview), errorsOf(preview).join("\n")).toEqual([]);
    expect(countsOf(preview)).toMatchObject(EXPECTED);
    expect(await homes()).toHaveLength(2); // the dry run wrote nothing

    const applied = await run({ dryRun: false, destructiveTail: false });
    expect(errorsOf(applied), errorsOf(applied).join("\n")).toEqual([]);
    expect(countsOf(applied)).toMatchObject(EXPECTED);

    const all = await homes();
    const of = (id: string) => all.filter((h) => h.from_id === id);
    // W1: its attached Home, untouched; nothing added.
    expect(of(W1)).toEqual([
      expect.objectContaining({ to_type: "view", to_id: V1 }),
    ]);
    // W2: the workspace-scope binding's view, as itself.
    expect(of(W2)).toEqual([
      expect.objectContaining({
        from_type: "workspace",
        to_type: "view",
        to_id: V2,
        metadata: expect.objectContaining({
          migratedFrom: "scope-home",
          homeFrom: "binding",
        }),
      }),
    ]);
    // W3: the start page cell, as a new instance in W3 (not the personal row).
    expect(of(W3)).toHaveLength(1);
    expect(of(W3)[0].metadata.homeFrom).toBe("start-page");
    const [w3cell] = await q(
      `SELECT workspace_id, cell_type FROM cell_instances WHERE id = $1`,
      [of(W3)[0].to_id]
    );
    expect(w3cell).toEqual({
      workspace_id: W3,
      cell_type: "cell:builder-workspace:home",
    });
    // W4: a website is no Home here.
    expect(of(W4)).toEqual([]);
    // P1: its binding's cell, in the project's space.
    expect(of(P1)).toHaveLength(1);
    expect(of(P1)[0].from_type).toBe("project");
    const [p1cell] = await q(
      `SELECT workspace_id, cell_type FROM cell_instances WHERE id = $1`,
      [of(P1)[0].to_id]
    );
    expect(p1cell).toEqual({ workspace_id: W2, cell_type: "cell:p1:home" });

    // W5: the dangling edge is no Home; the live cell became the Home.
    expect(
      of(W5)
        .map((h) => h.to_type)
        .sort()
    ).toEqual(["cell_instance", "view"]);
    // W6: the dangling binding did not shadow the start page view.
    expect(of(W6)).toEqual([
      expect.objectContaining({
        to_type: "view",
        to_id: V6,
        metadata: expect.objectContaining({ homeFrom: "start-page" }),
      }),
    ]);
    // W7: a website is no Home here.
    expect(of(W7)).toEqual([]);
    // W8: the pinned board's edge MOVED into the detail slot (one edge).
    expect(of(W8)).toEqual([
      expect.objectContaining({ to_type: "view", to_id: V8 }),
    ]);
    expect(
      (
        await q(
          `SELECT count(*)::int AS n FROM links WHERE from_id = $1 AND to_id = $2`,
          [W8, V8]
        )
      )[0].n
    ).toBe(1);

    // Every per-scope home binding is revoked (kept); the kind-wide row stays.
    expect(await liveBindings()).toEqual([
      { subject_kind: "workspace", subject_id: null },
    ]);
    expect(
      (await q(`SELECT count(*)::int AS n FROM renderer_bindings`))[0].n
    ).toBe(9);

    // ONE event per scope that had a binding, naming what it kept and dropped.
    const ev = await events();
    expect(ev.map((e) => e.subject_id)).toEqual(
      [W1, W2, W3, P1, W5, W6, W7].sort()
    );
    const w2 = ev.find((e) => e.subject_id === W2)!;
    expect(w2.data.kept).toMatchObject({
      type: "view",
      id: V2,
      from: "binding",
    });
    expect(w2.data.dropped).toHaveLength(2);
    const w1 = ev.find((e) => e.subject_id === W1)!;
    expect(w1.data.kept).toMatchObject({ id: V1, from: "attached" });
    const w3 = ev.find((e) => e.subject_id === W3)!;
    expect(w3.data.dropped).toEqual([
      expect.objectContaining({ source: "binding", scope: "user" }),
    ]);

    // The start page mirrors are untouched (the desktop app still reads them).
    const [w3row] = await q(`SELECT settings FROM workspaces WHERE id = $1`, [
      W3,
    ]);
    expect(w3row.settings.layout.primarySurface.cellKey).toBe(
      "cell:builder-workspace:home"
    );

    // Idempotent: the ledger skips a second run, and with the ledger cleared
    // the op itself finds nothing left to move, revoke or log.
    const again = await run({ dryRun: false, destructiveTail: false });
    expect(again.results.map((r) => r.status)).toEqual(["skipped"]);
    await q(`DELETE FROM _conversions WHERE op_key = $1`, [KEYS[0]]);
    const third = await run({ dryRun: false, destructiveTail: false });
    expect(errorsOf(third)).toEqual([]);
    expect(countsOf(third)).toMatchObject({
      "h3.surfaces.scope-home": { anchorsKept: 2 },
    });
    expect(await homes()).toEqual(all);
    expect(await events()).toHaveLength(7);
    expect(
      (await q(`SELECT count(*)::int AS n FROM cell_instances`))[0].n
    ).toBe(3);
  });
});

/**
 * Rows the reader never answered, each on a fresh database (the ledger and
 * the fixtures above are not shared), each revoked like every per-scope row
 * and counted as not moved:
 *   - W9 carries a workspace-scope binding written in ANOTHER space (W10): a
 *     space's Home resolved in that space, so that row never answered as
 *     W9's Home and must not become it (rules out "any per-scope row is a
 *     Home");
 *   - a workspace row whose id is no uuid: the conversion completes, nothing
 *     is attached for it (rules out "one bad id aborts the whole op").
 */
describe("h3.surfaces.scope-home: rows the reader never answered", () => {
  const W9 = "10000000-0000-4000-8000-000000000009";
  const W10 = "10000000-0000-4000-8000-000000000010";

  /** A fresh database with W9 and W10, one live cell and `bindings`. */
  async function applyOn(bindings: string, params: unknown[]) {
    const fresh = new PGlite();
    try {
      const fq = async (text: string, p: unknown[] = []) =>
        (await fresh.query(text, p)).rows as any[];
      await fresh.exec(
        SCHEMA + LIFECYCLE_PROJECTION_TEST_SCHEMA + ATTACHMENT_FOLD_TEST_SCHEMA
      );
      await fq(`INSERT INTO widget_definitions (type_key) VALUES ($1)`, [
        "cell:w9:elsewhere",
      ]);
      await fq(
        `INSERT INTO workspaces (id, owner_id, settings) VALUES ($1, $3, '{}'::jsonb), ($2, $3, '{}'::jsonb)`,
        [W9, W10, USER]
      );
      await fq(bindings, params);
      const applied = await runConversions(
        makePgliteSql(fresh),
        selectManifestOps(CONVERSION_MANIFEST, KEYS),
        { dryRun: false, destructiveTail: false }
      );
      return {
        errors: errorsOf(applied),
        counts: countsOf(applied),
        attached: (
          await fq(
            `SELECT count(*)::int AS n FROM links WHERE link_type = 'attaches'`
          )
        )[0].n,
        live: (
          await fq(
            `SELECT count(*)::int AS n FROM renderer_bindings WHERE revoked_at IS NULL`
          )
        )[0].n,
      };
    } finally {
      await fresh.close();
    }
  }
  const INSERT = `INSERT INTO renderer_bindings (scope_kind, workspace_id, subject_kind, subject_id, content_kind, ref, created_by)
    VALUES ($1, $2::text::uuid, 'workspace', $3::text, 'entity-detail', $4::jsonb, $5::text)`;
  const NOT_MOVED = {
    "h3.surfaces.scope-home": {
      attachmentsCreated: 0,
      cellInstancesCreated: 0,
      anchorsKept: 1,
    },
  };

  it("a workspace-scope row written in another space is no Home of this one", async () => {
    const out = await applyOn(INSERT, [
      "workspace",
      W10,
      W9,
      cellRef("cell:w9:elsewhere"),
      USER,
    ]);
    expect(out.errors, out.errors.join("\n")).toEqual([]);
    expect(out.counts).toMatchObject(NOT_MOVED);
    expect(out.attached).toBe(0);
    expect(out.live).toBe(0);
  }, 120_000);

  it("a workspace row whose id is no uuid: the op completes, nothing attached", async () => {
    const out = await applyOn(INSERT, [
      "pod",
      null,
      "not-a-space",
      cellRef("cell:w9:elsewhere"),
      USER,
    ]);
    expect(out.errors, out.errors.join("\n")).toEqual([]);
    expect(out.counts).toMatchObject(NOT_MOVED);
    expect(out.attached).toBe(0);
    expect(out.live).toBe(0);
  }, 120_000);
});
