/**
 * REAL-POSTGRES (PGlite) test: the clean-up that re-nulls a space stamp on a
 * pod-wide kind (`w2b.reconcile.question`) leaves a template's OWN seed records
 * alone, edited or not, and counts only records people made. Driven through the
 * REAL `CONVERSION_MANIFEST` entry, `runConversions` and
 * `pendingTemplateDataChanges` (what a new install and the update page read).
 *
 * Why: a template's seeds sit in their space on purpose, where the team answers
 * them. Moving them narrows who can edit them; counting them made a new pod ask
 * for a yes about records its install had just written.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import { LIFECYCLE_PROJECTION_TEST_SCHEMA } from "./lifecycle-projection-test-schema.js";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "postgres";
import { runConversions } from "./engine.js";
import type { RunOptions } from "./engine.js";
import { CONVERSION_MANIFEST } from "./manifest.js";
import { selectManifestOps } from "./select.js";
import { pendingTemplateDataChanges } from "./data-changes.js";

// ─── postgres.js-shaped `Sql` shim over PGlite ───────────────────────────────
// Same contract as engine.integration.test.ts / dedupe-field-plan.pglite.test.ts.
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
  entity_scope text DEFAULT 'pod'
);
CREATE TABLE events (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), subject_id text, type text);
`;

const OP_KEY = "w2b.reconcile.question";
const SPACE = "00000000-0000-4000-8000-0000000000a1";
const BOOT: RunOptions = {
  dryRun: false,
  destructiveTail: false,
  deferDestructive: true,
  skipDeferred: true,
};
const OPERATOR: RunOptions = { dryRun: false, destructiveTail: false };
const DRY: RunOptions = { dryRun: true, destructiveTail: false };
const ops = () => selectManifestOps(CONVERSION_MANIFEST, [OP_KEY]);

let db: PGlite;
let sql: Sql;
let QUESTION: string;
const q = async (text: string, params: unknown[] = []) =>
  (await db.query(text, params)).rows as any[];

beforeAll(async () => {
  db = new PGlite();
  await db.exec(SCHEMA + LIFECYCLE_PROJECTION_TEST_SCHEMA);
  await db.exec(`
    ALTER TABLE entities ADD COLUMN IF NOT EXISTS workspace_id uuid;
    ALTER TABLE entities ADD COLUMN IF NOT EXISTS system_data jsonb DEFAULT '{}';
    ALTER TABLE entities ADD COLUMN IF NOT EXISTS created_by_kind text;
    ALTER TABLE entities ADD COLUMN IF NOT EXISTS updated_at timestamptz DEFAULT now();
  `);
  sql = makePgliteSql(db);
  const [p] = await q(
    `INSERT INTO profiles (slug, entity_scope) VALUES ('question','pod') RETURNING id`
  );
  QUESTION = p.id;
}, 120_000);
beforeEach(async () => {
  await db.exec(
    `DROP TABLE IF EXISTS "_conversions"; TRUNCATE entities, events;`
  );
});
afterAll(async () => {
  await db?.close();
});

async function question(
  over: { marker?: boolean; by?: string } = {}
): Promise<string> {
  const [r] = await q(
    `INSERT INTO entities (profile_id, workspace_id, system_data, created_by_kind, properties)
     VALUES ($1, $2, $3::jsonb, $4, '{}'::jsonb) RETURNING id`,
    [
      QUESTION,
      SPACE,
      JSON.stringify(over.marker === false ? {} : { onboardingScaffold: true }),
      over.by ?? "system",
    ]
  );
  return r.id;
}
const wsOf = async (id: string) =>
  (await q(`SELECT workspace_id FROM entities WHERE id = $1`, [id]))[0]
    .workspace_id;
const ask = async () =>
  (await pendingTemplateDataChanges(sql, ["question"])).find(
    (c) => c.opKey === OP_KEY
  );

describe("w2b.reconcile.question leaves a template's own seeds alone", () => {
  it("a new install (seeds only): nothing counted, nothing asked", async () => {
    for (let i = 0; i < 9; i++) await question();
    const dry = await runConversions(sql, ops(), DRY);
    expect(dry.results[0].counts).toEqual({});
    expect(await ask()).toBeUndefined();
  });

  it("an edited seed (a team answered it) is still not counted or moved", async () => {
    const id = await question();
    await q(
      `INSERT INTO events (subject_id, type) VALUES ($1, 'entities.update.completed')`,
      [id]
    );
    await q(`UPDATE entities SET updated_at = now() + interval '1 day'`);
    expect(await ask()).toBeUndefined();
    await runConversions(sql, ops(), OPERATOR);
    expect(await wsOf(id)).toBe(SPACE);
  });

  it("records people made are still counted and re-nulled, beside the seeds", async () => {
    const seed = await question();
    const mine = await question({ marker: false, by: "human" });
    const markerOnly = await question({ by: "human" });
    expect((await ask())?.affected).toBe(2);
    const run = await runConversions(sql, ops(), OPERATOR);
    expect(run.results[0].counts).toMatchObject({ entitiesRescoped: 2 });
    expect(await wsOf(seed)).toBe(SPACE);
    expect(await wsOf(mine)).toBeNull();
    expect(await wsOf(markerOnly)).toBeNull();
  });

  it("the unscoped op (no slug) leaves the seeds too", async () => {
    const seed = await question();
    const op = {
      op: "reconcileEntityScope",
      opKey: "t.unscoped",
    } as never;
    const m = { version: 1, ops: [op] } as never;
    const r = await runConversions(sql, m, OPERATOR);
    expect(r.results[0].counts).toEqual({});
    expect(await wsOf(seed)).toBe(SPACE);
  });

  it("boot still does not run it (deferred)", async () => {
    await question({ marker: false, by: "human" });
    const boot = await runConversions(sql, ops(), BOOT);
    expect(boot.results[0].status).toBe("deferred");
  });
});
