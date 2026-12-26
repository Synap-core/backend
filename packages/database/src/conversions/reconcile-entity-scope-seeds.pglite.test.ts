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
import { entities } from "../schema/entities.js";
import { events } from "../schema/events.js";
import { profiles } from "../schema/profiles.js";
import { workspaces } from "../schema/workspaces.js";
import { pgliteTableDdl } from "../testing/pglite-table-ddl.js";
import { CONVERSION_MANIFEST } from "./manifest.js";
import { selectManifestOps } from "./select.js";
import {
  dataChangeConsent,
  holdsTemplateStamp,
  pendingTemplateDataChanges,
} from "./data-changes.js";
import { entityFacets } from "../schema/entity-facets.js";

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
${pgliteTableDdl(profiles)}
${pgliteTableDdl(events)}
${pgliteTableDdl(entities)}
${pgliteTableDdl(entityFacets)}
${pgliteTableDdl(workspaces)}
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

  sql = makePgliteSql(db);
  const [p] = await q(
    `INSERT INTO profiles (slug, entity_scope) VALUES ('question','pod') RETURNING id`
  );
  QUESTION = p.id;
  await q(
    `INSERT INTO workspaces (id, name, owner_id) VALUES ($1, 'Space', 'owner')`,
    [SPACE]
  );
  // The key of migration 0355, which the table builder leaves out. The record's
  // own `workspace_id` has none: a space can be gone while records name it.
  await db.exec(
    `ALTER TABLE entities ADD FOREIGN KEY (home_workspace_id) REFERENCES workspaces (id) ON DELETE SET NULL`
  );
}, 120_000);
beforeEach(async () => {
  await db.exec(
    `DROP TABLE IF EXISTS "_conversions"; TRUNCATE entities, events, entity_facets;`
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
    // An update does not ask for it; the operator's run still counts it.
    expect(await ask()).toBeUndefined();
    const run = await runConversions(sql, ops(), OPERATOR);
    expect(run.results[0].counts).toMatchObject({ entitiesRescoped: 2 });
    expect(await wsOf(seed)).toBe(SPACE);
    expect(await wsOf(mine)).toBeNull();
    expect(await wsOf(markerOnly)).toBeNull();
  });

  it("a record the operator's run makes pod-wide keeps its space as its home", async () => {
    const GONE = "00000000-0000-4000-8000-0000000000ff";
    const mine = await question({ marker: false, by: "human" });
    const orphan = await question({ marker: false, by: "human" });
    await q(`UPDATE entities SET workspace_id = $1 WHERE id = $2`, [
      GONE,
      orphan,
    ]);
    for (const m of [
      ops(),
      { version: 1, ops: [{ op: "reconcileEntityScope", opKey: "t.all" }] },
    ]) {
      await q(
        `UPDATE entities SET workspace_id = $1, home_workspace_id = NULL WHERE id = $2`,
        [SPACE, mine]
      );
      const run = await runConversions(sql, m as never, OPERATOR);
      expect(run.hadError).toBe(false);
      const [row] = await q(
        `SELECT workspace_id, home_workspace_id FROM entities WHERE id = $1`,
        [mine]
      );
      expect(row).toEqual({ workspace_id: null, home_workspace_id: SPACE });
    }
    const [left] = await q(
      `SELECT workspace_id, home_workspace_id FROM entities WHERE id = $1`,
      [orphan]
    );
    // Its space no longer exists: pod-wide, with no home.
    expect(left).toEqual({ workspace_id: null, home_workspace_id: null });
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

/** The types that take a record, or a role it wears, out of its space. */
const TAKES_OUT = ["reconcileEntityScope", "reconcileFacetScope"];

describe("an update and a start leave existing records where they are", () => {
  const profile = async (slug: string, role = false) =>
    (
      await q(
        `INSERT INTO profiles (slug, entity_scope, scope, profile_kind)
         VALUES ($1, 'pod', 'system', $2) RETURNING id`,
        [slug, role ? "role" : "kind"]
      )
    )[0].id as string;
  /** A person or a company somebody made in SPACE, wearing a role there. */
  const inSpace = async (profileId: string, roleId: string) => {
    const [e] = await q(
      `INSERT INTO entities (profile_id, workspace_id, created_by_kind, properties)
       VALUES ($1, $2, 'human', '{}'::jsonb) RETURNING id`,
      [profileId, SPACE]
    );
    await q(
      `INSERT INTO entity_facets (entity_id, profile_id, workspace_id) VALUES ($1, $2, $3)`,
      [e.id, roleId, SPACE]
    );
    return e.id as string;
  };
  const places = async () => [
    ...(await q(`SELECT workspace_id FROM entities`)),
    ...(await q(`SELECT workspace_id FROM entity_facets`)),
  ];
  const ledger = () => q(`SELECT op_key FROM "_conversions"`);

  let KINDS: string[];
  let ROLE: string;
  beforeAll(async () => {
    KINDS = [
      await profile("person"),
      await profile("company"),
      await profile("campaign"),
    ];
    ROLE = await profile("client", true);
  });
  beforeEach(async () => {
    for (const kind of KINDS) await inSpace(kind, ROLE);
  });

  const SLUGS = ["person", "company", "campaign", "client"];

  it("the operator's run would move them: the records are really of that sort", async () => {
    const run = await runConversions(
      sql,
      selectManifestOps(CONVERSION_MANIFEST, [
        "w4.reconcile-entity-scope",
        "w2b.reconcile-facet-scope.shared-roles",
      ]),
      DRY
    );
    expect(run.results.map((r) => r.counts)).toMatchObject([
      { entitiesRescoped: 3 },
      { facetsRescoped: 3 },
    ]);
  });

  it("an update asks for none of it, needs no yes, and its version is not held", async () => {
    const takesOut = {
      ...CONVERSION_MANIFEST,
      ops: CONVERSION_MANIFEST.ops.filter((o) => TAKES_OUT.includes(o.op)),
    };
    const pending = await pendingTemplateDataChanges(sql, SLUGS, takesOut);
    expect(pending).toEqual([]);
    // A client that still agrees to an old key runs nothing.
    expect(dataChangeConsent(pending, ["w2b.reconcile.person"])).toMatchObject({
      ok: true,
      toRun: [],
    });
    expect(holdsTemplateStamp(pending)).toBe(false);
    expect(await ledger()).toEqual([]);
    for (const p of await places()) expect(p.workspace_id).toBe(SPACE);
  });

  it("another kind of change is still asked for", async () => {
    await q(
      `UPDATE entities SET properties = '{"old":"a"}'::jsonb WHERE profile_id = $1`,
      [KINDS[0]]
    );
    const rename = {
      op: "renamePropertyKey",
      opKey: "t.rename",
      slug: "person",
      sourceKey: "old",
      targetKey: "new",
    };
    const pending = await pendingTemplateDataChanges(sql, SLUGS, {
      ...CONVERSION_MANIFEST,
      ops: [
        ...CONVERSION_MANIFEST.ops.filter((o) => TAKES_OUT.includes(o.op)),
        rename,
      ],
    } as never);
    expect(pending.map((c) => c.opKey)).toEqual(["t.rename"]);
    expect(dataChangeConsent(pending, undefined).ok).toBe(false);
  });

  it("a start on a pod that recorded none of them leaves them too", async () => {
    const ops = CONVERSION_MANIFEST.ops.filter((o) => TAKES_OUT.includes(o.op));
    expect(ops.length).toBeGreaterThan(11);
    const boot = await runConversions(
      sql,
      { ...CONVERSION_MANIFEST, ops },
      BOOT
    );
    expect(boot.results.filter((r) => r.status !== "deferred")).toEqual([]);
    for (const p of await places()) expect(p.workspace_id).toBe(SPACE);
  });
});
