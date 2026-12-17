/**
 * `declareCellReads` (`d1.surfaces.cell-reads`, finding e8258461) through the
 * REAL engine on PGlite. The frame read door refuses every read of a cell
 * that declares nothing, so each framed cell stored before every write
 * declared gets a declaration that keeps what it reads today:
 *  - the read ops its source names UNION the ops its frame was answered
 *    while undeclared (rules out "a live cell loses a read it makes");
 *  - a space's row counts only what was read in its space; a pod-wide row,
 *    every lens (rules out "another space's reads widen it");
 *  - a refused read, or one answered under a declaration, is not counted
 *    (rules out "a refusal becomes a grant");
 *  - a row that declares (even `[]`) and a builtin row are left alone.
 * Dry run writes nothing; a second run changes nothing.
 * Negative control: `applyDeclareCellReads` returning `{}` leaves the rows
 * NULL: the first row goes red.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "postgres";
import { runConversions, cellReadsDeclaration } from "./engine.js";
import type { RunOptions } from "./engine.js";
import { CONVERSION_MANIFEST } from "./manifest.js";
import { selectManifestOps } from "./select.js";
import { ATTACHMENT_FOLD_TEST_SCHEMA } from "./attachment-fold-test-schema.js";
import { LIFECYCLE_PROJECTION_TEST_SCHEMA } from "./lifecycle-projection-test-schema.js";
import {
  CELL_BRIDGE_DECLARED_MAX,
  CELL_BRIDGE_READ_OPS,
} from "@synap-core/types/cell-bridge";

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
  sql.unsafe = (text: string, params: unknown[] = []) => exec(text, params);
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

const OP_KEY = "d1.surfaces.cell-reads";
const ops = selectManifestOps(CONVERSION_MANIFEST, [OP_KEY]);
const OPERATOR: RunOptions = { dryRun: false, destructiveTail: false };
const DRY: RunOptions = { dryRun: true, destructiveTail: false };

const WS1 = "11111111-1111-4111-8111-111111111111";
const WS2 = "22222222-2222-4222-8222-222222222222";

let pg: PGlite;
let sql: Sql;

const readsOf = async (typeKey: string) => {
  const r = await pg.query<{ reads: unknown }>(
    `select reads from widget_definitions where type_key = $1`,
    [typeKey]
  );
  return r.rows[0]!.reads;
};

beforeAll(async () => {
  pg = new PGlite();
  // The engine re-projects lifecycle columns after an op that changed rows
  // (`reprojectAfterOp`): the tables it reads, then the ones this op reads.
  await pg.exec(
    `CREATE TABLE IF NOT EXISTS profiles (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), slug text);` +
      LIFECYCLE_PROJECTION_TEST_SCHEMA +
      ATTACHMENT_FOLD_TEST_SCHEMA
  );
  sql = makePgliteSql(pg);
  const cell = async (
    typeKey: string,
    workspaceId: string | null,
    rendererType: string,
    source: string | null,
    reads: unknown
  ) =>
    pg.query(
      `insert into widget_definitions (type_key, workspace_id, renderer_type, renderer_source, reads)
       values ($1, $2, $3, $4, $5::jsonb)`,
      [
        typeKey,
        workspaceId,
        rendererType,
        source,
        reads === null ? null : JSON.stringify(reads),
      ]
    );
  // Pod-wide: its source names entities.get; it was read with graph.skeleton
  // in two lenses (a dynamic op the source does not name).
  await cell(
    "generated:person-card",
    null,
    "frame",
    `export default () => { synap.query("entities.get", { id }); synap.query(op); return null; }`,
    null
  );
  // A space's row (an html page cell): names nothing; read in its own space
  // and, under the same key, in another space.
  await cell(
    "generated:board",
    WS1,
    "iframe",
    `<script>window.synap.query(kind, {})</script>`,
    null
  );
  // Declares `[]` already: left alone, whatever its log says.
  await cell(
    "generated:quiet",
    null,
    "frame",
    `synap.query("entities.list")`,
    []
  );
  // A builtin row: not framed by its own code, left alone.
  await cell("stat-card", null, "builtin", null, null);
  // Names nothing and only ever refused or read under a declaration.
  await cell("generated:refused", null, "frame", "export default 1", null);

  const log = async (
    key: string,
    ws: string | null,
    op: string,
    allowed: boolean,
    declared: boolean
  ) =>
    pg.query(
      `insert into frame_read_log (surface_kind, surface_key, workspace_id, op, allowed, declared)
       values ('cell', $1, $2, $3, $4, $5)`,
      [key, ws, op, allowed, declared]
    );
  await log("generated:person-card", WS1, "graph.skeleton", true, false);
  await log("generated:person-card", WS2, "graph.skeleton", true, false);
  await log("generated:person-card", WS2, "not.an-op", true, false);
  await log("generated:board", WS1, "entities.list", true, false);
  await log("generated:board", WS2, "documents.get", true, false);
  await log("generated:quiet", null, "documents.get", true, false);
  await log("generated:refused", WS1, "entities.count", false, false);
  await log("generated:refused", WS1, "lens.page", true, true);
}, 120_000);

afterAll(async () => {
  await pg.close();
});

describe("declareCellReads", () => {
  it("a dry run writes nothing", async () => {
    await runConversions(sql, ops, DRY);
    expect(await readsOf("generated:person-card")).toBeNull();
    expect(await readsOf("generated:board")).toBeNull();
  });

  it("a cell that declared nothing reads what its source names and what it was answered, and nothing else", async () => {
    const summary = await runConversions(sql, ops, OPERATOR);
    const result = summary.results.find((r) => r.opKey === OP_KEY);
    expect(result, JSON.stringify(result)).toMatchObject({
      status: "applied",
      counts: { cellReadsDeclared: 3 },
    });
    expect(await readsOf("generated:person-card")).toEqual([
      { op: "entities.get" },
      { op: "graph.skeleton" },
    ]);
    // Its own space only: documents.get was read under the key in WS2.
    expect(await readsOf("generated:board")).toEqual([{ op: "entities.list" }]);
    // A refusal, or a read under a declaration, grants nothing.
    expect(await readsOf("generated:refused")).toEqual([]);
  });

  it("a row that declares, and a builtin row, are left alone", async () => {
    expect(await readsOf("generated:quiet")).toEqual([]);
    expect(await readsOf("stat-card")).toBeNull();
  });

  it("a second run changes nothing", async () => {
    const before = await pg.query(
      `select type_key, reads from widget_definitions order by type_key`
    );
    await runConversions(sql, ops, OPERATOR);
    const after = await pg.query(
      `select type_key, reads from widget_definitions order by type_key`
    );
    expect(after.rows).toEqual(before.rows);
  });
});

describe("cellReadsDeclaration", () => {
  it("at most CELL_BRIDGE_DECLARED_MAX entries, and a read the cell was answered is never the one cut", () => {
    const every = Object.keys(CELL_BRIDGE_READ_OPS).sort();
    expect(every.length).toBeGreaterThan(CELL_BRIDGE_DECLARED_MAX);
    const source = every.map((op) => `synap.query("${op}")`).join(";");
    const last = every[every.length - 1]!;
    const reads = cellReadsDeclaration([last], source);
    expect(reads).toHaveLength(CELL_BRIDGE_DECLARED_MAX);
    expect(reads.map((r) => r.op)).toContain(last);
  });
});
