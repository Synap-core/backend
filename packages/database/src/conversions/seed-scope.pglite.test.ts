/**
 * REAL-POSTGRES (PGlite) test for `seed.reconcile-scope.question`: a template's
 * own, untouched seeds of a pod-wide kind filed IN a space move pod-wide, filed
 * FOR that space, at boot and without a question. Driven through the REAL
 * `CONVERSION_MANIFEST` entry and `runConversions`.
 *
 * Pinned:
 *  - the people who read a seed before read it after (a private space: its
 *    member and its owner yes, an outsider no), the same read the create door's
 *    pod-wide rows get (`homeSpaceSharedWhere`, mirrored in `readers`);
 *  - a seed that was edited, commented on, proposed on, given a role, linked to
 *    a person's record, or made by a person stays and is NOT moved;
 *  - a second run moves nothing; it counts what it moved; a dry run writes
 *    nothing; the operator's plain op is still there for what stayed.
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
CREATE TABLE workspaces (id uuid PRIMARY KEY, owner_id text);
CREATE TABLE workspace_members (workspace_id uuid, user_id text);
CREATE TABLE entity_facets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_id uuid, profile_id uuid, properties jsonb, deleted_at timestamptz
);
CREATE TABLE events (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), subject_id text, type text);
CREATE TABLE message_links (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), target_type text, target_id uuid);
CREATE TABLE proposals (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), target_type text, target_id text);
CREATE TABLE relations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_entity_id uuid, target_entity_id uuid, created_at timestamptz DEFAULT now()
);
`;

const OP_KEY = "seed.reconcile-scope.question";
const PRIVATE = "00000000-0000-4000-8000-0000000000a1";
const OWNER = "owner-user";
const MEMBER = "member-user";
const OUTSIDER = "outsider-user";

const BOOT: RunOptions = {
  dryRun: false,
  destructiveTail: false,
  deferDestructive: true,
  skipDeferred: true,
};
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
    ALTER TABLE entities ADD COLUMN IF NOT EXISTS home_workspace_id uuid;
    ALTER TABLE entities ADD COLUMN IF NOT EXISTS user_id text;
    ALTER TABLE entities ADD COLUMN IF NOT EXISTS title text;
    ALTER TABLE entities ADD COLUMN IF NOT EXISTS system_data jsonb DEFAULT '{}';
    ALTER TABLE entities ADD COLUMN IF NOT EXISTS created_by_kind text;
    ALTER TABLE entities ADD COLUMN IF NOT EXISTS created_at timestamptz DEFAULT now();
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
    `DROP TABLE IF EXISTS "_conversions";
     TRUNCATE entities, events, message_links, proposals, relations, entity_facets, workspaces, workspace_members;`
  );
  await q(`INSERT INTO workspaces (id, owner_id) VALUES ($1, $2)`, [
    PRIVATE,
    OWNER,
  ]);
  await q(`INSERT INTO workspace_members VALUES ($1, $2)`, [PRIVATE, MEMBER]);
});
afterAll(async () => {
  await db?.close();
});

/** A seed as the installer wrote it: marker, system author, in the space. */
async function seed(
  title: string,
  over: { by?: string; marker?: boolean } = {}
): Promise<string> {
  const [r] = await q(
    `INSERT INTO entities (profile_id, user_id, workspace_id, title, system_data, created_by_kind, properties)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6, '{}'::jsonb) RETURNING id`,
    [
      QUESTION,
      OWNER,
      PRIVATE,
      title,
      JSON.stringify(over.marker === false ? {} : { onboardingScaffold: true }),
      over.by ?? "system",
    ]
  );
  await q(
    `INSERT INTO events (subject_id, type) VALUES ($1, 'entities.create.completed')`,
    [r.id]
  );
  return r.id;
}
const row = async (id: string) =>
  (
    await q(
      `SELECT workspace_id, home_workspace_id FROM entities WHERE id = $1`,
      [id]
    )
  )[0];

/** Who reads a row: the floor the create door's pod-wide rows get. */
async function readers(id: string): Promise<string[]> {
  const out: string[] = [];
  for (const u of [OWNER, MEMBER, OUTSIDER]) {
    const [r] = await q(
      `SELECT 1 AS ok FROM entities e WHERE e.id = $1 AND (
         (e.workspace_id IS NOT NULL AND (
            e.workspace_id IN (SELECT workspace_id FROM workspace_members WHERE user_id = $2)
            OR e.workspace_id IN (SELECT id FROM workspaces WHERE owner_id = $2)))
         OR (e.workspace_id IS NULL AND (
            e.user_id = $2
            OR e.home_workspace_id IN (SELECT workspace_id FROM workspace_members WHERE user_id = $2)
            OR e.home_workspace_id IN (SELECT id FROM workspaces WHERE owner_id = $2))))`,
      [id, u]
    );
    if (r) out.push(u);
  }
  return out;
}

describe("seed.reconcile-scope.question", () => {
  it("is in the manifest, runs at boot (not deferred)", () => {
    const op = CONVERSION_MANIFEST.ops.find((o) => o.opKey === OP_KEY);
    expect(op).toMatchObject({ op: "reconcileEntityScope", seedsOnly: true });
    expect((op as { deferAtBoot?: boolean }).deferAtBoot).toBeFalsy();
  });

  it("moves an untouched seed pod-wide, homed in its space: the same people read it", async () => {
    const a = await seed("Porteur");
    const b = await seed("Value proposition");
    await q(
      `INSERT INTO relations (source_entity_id, target_entity_id) VALUES ($1, $2)`,
      [a, b]
    );
    const before = await readers(a);
    expect(before).toEqual([OWNER, MEMBER]);

    const run = await runConversions(sql, ops(), BOOT);
    expect(run.results[0].status).not.toBe("deferred");
    expect(run.results[0].counts).toMatchObject({ entitiesRescoped: 2 });
    expect(await row(a)).toEqual({
      workspace_id: null,
      home_workspace_id: PRIVATE,
    });
    expect(await readers(a)).toEqual(before);
    expect(await readers(b)).toEqual(before);
    expect(await readers(a)).not.toContain(OUTSIDER);
  });

  it("is idempotent: a second run moves nothing", async () => {
    await seed("Porteur");
    await runConversions(sql, ops(), BOOT);
    await db.exec(`DROP TABLE IF EXISTS "_conversions"`);
    const again = await runConversions(sql, ops(), BOOT);
    expect(again.results[0].counts).toEqual({});
  });

  it("a dry run counts and writes nothing", async () => {
    const a = await seed("Porteur");
    const dry = await runConversions(sql, ops(), DRY);
    expect(dry.results[0].counts).toMatchObject({ entitiesRescoped: 1 });
    expect((await row(a)).workspace_id).toBe(PRIVATE);
  });

  it.each([
    ["a person made it", async () => seed("x", { by: "human" })],
    ["it has no scaffold marker", async () => seed("x", { marker: false })],
    [
      "it was edited",
      async () => {
        const id = await seed("x");
        await q(
          `INSERT INTO events (subject_id, type) VALUES ($1, 'entities.update.completed')`,
          [id]
        );
        return id;
      },
    ],
    [
      "its updated_at moved",
      async () => {
        const id = await seed("x");
        await q(
          `UPDATE entities SET updated_at = created_at + interval '1 hour' WHERE id = $1`,
          [id]
        );
        return id;
      },
    ],
    [
      "it has a comment",
      async () => {
        const id = await seed("x");
        await q(
          `INSERT INTO message_links (target_type, target_id) VALUES ('entity', $1)`,
          [id]
        );
        return id;
      },
    ],
    [
      "a proposal names it",
      async () => {
        const id = await seed("x");
        await q(
          `INSERT INTO proposals (target_type, target_id) VALUES ('entity', $1)`,
          [id]
        );
        return id;
      },
    ],
    [
      "it wears a role",
      async () => {
        const id = await seed("x");
        await q(
          `INSERT INTO entity_facets (entity_id, profile_id) VALUES ($1, $2)`,
          [id, QUESTION]
        );
        return id;
      },
    ],
    [
      "it is linked to a record a person made",
      async () => {
        const id = await seed("x");
        const [o] = await q(
          `INSERT INTO entities (profile_id, user_id, workspace_id, title, created_by_kind) VALUES ($1,$2,$3,'mine','human') RETURNING id`,
          [QUESTION, OWNER, PRIVATE]
        );
        await q(
          `INSERT INTO relations (source_entity_id, target_entity_id) VALUES ($1, $2)`,
          [id, o.id]
        );
        return id;
      },
    ],
    [
      "a link to it was added long after",
      async () => {
        const id = await seed("x");
        const other = await seed("y");
        await q(
          `INSERT INTO relations (source_entity_id, target_entity_id, created_at) VALUES ($1, $2, now() + interval '2 days')`,
          [id, other]
        );
        return id;
      },
    ],
  ])("leaves it where it is when %s", async (_why, make) => {
    const id = await make();
    // a lone seed row for the "linked" cases must not be moved either
    await runConversions(sql, ops(), BOOT);
    expect((await row(id)).workspace_id).toBe(PRIVATE);
    expect((await row(id)).home_workspace_id).toBeNull();
  });

  it("never moves a workspace-scope kind", async () => {
    const [p] = await q(
      `INSERT INTO profiles (slug, entity_scope) VALUES ('task','workspace') RETURNING id`
    );
    const [e] = await q(
      `INSERT INTO entities (profile_id, user_id, workspace_id, title, system_data, created_by_kind)
       VALUES ($1,$2,$3,'t','{"onboardingScaffold":true}','system') RETURNING id`,
      [p.id, OWNER, PRIVATE]
    );
    await runConversions(sql, ops(), BOOT);
    expect((await row(e.id)).workspace_id).toBe(PRIVATE);
  });

  it("after boot nobody is asked about untouched seeds; an edited one is still asked", async () => {
    await seed("Porteur");
    const edited = await seed("Edited");
    await q(
      `INSERT INTO events (subject_id, type) VALUES ($1, 'entities.update.completed')`,
      [edited]
    );
    await runConversions(sql, ops(), BOOT);
    // the engine ledger now holds the seed op; the operator's plain op is the
    // one that asks, and it counts ONLY the edited seed left in the space
    const asks = await pendingTemplateDataChanges(sql, ["question"]);
    const plain = asks.find((c) => c.opKey === "w2b.reconcile.question");
    expect(plain?.affected).toBe(1);
    expect(asks.map((c) => c.opKey)).not.toContain(OP_KEY);
  });

  it("a seed already filed pod-wide (the new install) leaves nothing to ask", async () => {
    const [e] = await q(
      `INSERT INTO entities (profile_id, user_id, workspace_id, home_workspace_id, title, system_data, created_by_kind)
       VALUES ($1,$2,NULL,$3,'t','{"onboardingScaffold":true}','system') RETURNING id`,
      [QUESTION, OWNER, PRIVATE]
    );
    await runConversions(sql, ops(), BOOT);
    const asks = await pendingTemplateDataChanges(sql, ["question"]);
    expect(
      asks.filter(
        (c) => c.opKey === "w2b.reconcile.question" || c.opKey === OP_KEY
      )
    ).toEqual([]);
    expect(await readers(e.id)).toEqual([OWNER, MEMBER]);
  });
});
