/**
 * What a template gave a space (`settings.templateGiven`), written by the REAL
 * re-sync on PGlite.
 *
 * Rows rule out: a removed item dropped from the record, so that it reads as
 * new; an item an older space lacks listed as given or as new; a new item of a
 * later version read as removed; one extension's record written over another's.
 * What a birth records: `layer-one.records-birth.pglite.test.ts` (@synap/api).
 */
import { describe, it, expect, vi, beforeAll } from "vitest";

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("../schema/index.js");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        state.db = drizzle(client, { schema });
      }
      return state.db;
    },
  };
  return state;
});

vi.mock("../client-pg.js", async () => {
  const db = await h.init();
  // EventRepository speaks postgres-js `sql.unsafe(text, params)`.
  const sql = {
    unsafe: async (text: string, params?: unknown[]) =>
      (await h.client!.query(text, params ?? [])).rows,
  };
  return { db, sql, getDb: async () => db };
});

import { PgTable } from "drizzle-orm/pg-core";
import * as schema from "../schema/index.js";
import { pgliteTableDdl } from "../testing/pglite-table-ddl.js";
import { reconcileWorkspaceFromDefinition } from "./reconcile-workspace-from-definition.js";
import {
  templateItemKey as key,
  type TemplateGiven,
} from "./template-given.js";

const q = async <T = Record<string, unknown>>(
  sql: string,
  params?: unknown[]
) => (await h.client!.query<T>(sql, params)).rows;

const USER = "00000000-0000-4000-8000-0000000000aa";

beforeAll(async () => {
  await h.init();
  for (const value of Object.values(schema)) {
    if (value instanceof PgTable) {
      try {
        await h.client!.exec(pgliteTableDdl(value));
      } catch {
        // A table PGlite cannot express is not one this path writes.
      }
    }
  }
  await q(`insert into users (id, email) values ($1, 'u@x.test')`, [USER]);
}, 120_000);

const field = (slug: string) => ({
  slug,
  label: slug,
  valueType: "string",
});
const stage = (...states: Array<[string, string]>) => ({
  slug: "stage",
  label: "Stage",
  valueType: "string",
  enumValues: states.map(([k]) => k),
  enumOptions: states.map(([k, label]) => ({ key: k, label })),
});
const template = (
  kind: string,
  extra: { fields?: string[]; states?: Array<[string, string]> } = {}
) => ({
  profiles: [
    {
      slug: kind,
      displayName: kind,
      properties: [
        field("name"),
        ...(extra.fields ?? []).map(field),
        stage(...(extra.states ?? [["open", "Open"]])),
      ],
    },
  ],
  views: [{ name: `${kind} list`, type: "table", scopeProfileSlug: kind }],
  bentoLayout: [
    { widgetType: "clock", pos: { x: 0, y: 0, w: 2, h: 2 }, config: {} },
  ],
  layoutConfig: { sidebarItems: [{ kind: "profile", profileSlug: kind }] },
});

let n = 0;
async function space(): Promise<string> {
  const id = globalThis.crypto.randomUUID();
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,$2,$3,'{}'::jsonb)`,
    [id, `Space ${++n}`, USER]
  );
  return id;
}
/** A pass; `accepted` as an update a person said yes to. */
const pass = (
  workspaceId: string,
  definition: unknown,
  opts: { accepted?: boolean; by?: string } = {}
) =>
  reconcileWorkspaceFromDefinition({
    workspaceId,
    userId: USER,
    definition: definition as never,
    installedByPackage: opts.by ?? "tpl",
    stampNames: !!opts.accepted,
  });
async function recordOf(id: string, by = "tpl"): Promise<TemplateGiven> {
  const [row] = await q<{ r: TemplateGiven }>(
    `select settings->'templateGiven'->$2::text as r from workspaces where id = $1`,
    [id, by]
  );
  return row!.r;
}
const dropField = (kind: string, slug: string) =>
  q(
    `delete from property_defs where slug = $2 and profile_id in (select id from profiles where slug = $1)`,
    [kind, slug]
  );

describe("what a template gave a space", () => {
  it("an accepted pass lists every item it brings, states with their labels", async () => {
    const id = await space();
    await pass(id, template("alpha", { fields: ["note"] }), { accepted: true });
    expect(await recordOf(id)).toEqual({
      given: {
        [key.kind("alpha")]: "",
        [key.field("alpha", "name")]: "",
        [key.field("alpha", "note")]: "",
        [key.field("alpha", "stage")]: "",
        [key.state("alpha", "stage", "open")]: "Open",
        [key.view("alpha list")]: "",
        [key.home("clock:{}")]: "",
        [key.menu("profile:alpha")]: "",
      },
      unsure: [],
    });
  });

  it("a field the person deleted stays listed after a start", async () => {
    const id = await space();
    const t = template("bravo", { fields: ["note"] });
    await pass(id, t, { accepted: true });
    await dropField("bravo", "note");
    // The same template without the field: the pass neither sees nor adds it.
    await pass(id, template("bravo"));
    expect((await recordOf(id)).given).toHaveProperty([
      key.field("bravo", "note"),
    ]);
  });

  it("on a space older than the record, what it lacks is unsure, and what a later version adds is new", async () => {
    const id = await space();
    const v1 = template("charlie", { fields: ["note"] });
    await pass(id, v1, { accepted: true });
    await dropField("charlie", "note");
    await q(
      `update workspaces set settings = settings - 'templateGiven' where id = $1`,
      [id]
    );

    await pass(id, v1);
    const first = await recordOf(id);
    expect(first.unsure).toEqual([key.field("charlie", "note")]);
    expect(first.given).not.toHaveProperty([key.field("charlie", "note")]);
    expect(first.given).toHaveProperty([key.field("charlie", "name")]);

    await pass(id, template("charlie", { fields: ["note", "size"] }));
    const later = await recordOf(id);
    expect(later.given).toHaveProperty([key.field("charlie", "size")]);
    expect(later.unsure).not.toContain(key.field("charlie", "size"));
  });

  it("a label the person changed is not recorded as the template's", async () => {
    const id = await space();
    await pass(id, template("delta"), { accepted: true });
    await q(
      `update workspaces set settings = settings - 'templateGiven' where id = $1`,
      [id]
    );
    await q(
      `update property_defs set constraints = jsonb_set(constraints, '{enumOptions,0,label}', '"Mine"') where slug = 'stage' and profile_id in (select id from profiles where slug = 'delta')`
    );
    await pass(id, template("delta"));
    expect(
      (await recordOf(id)).given[key.state("delta", "stage", "open")]
    ).toBe("");
  });

  it("two extensions on one space keep separate lists", async () => {
    const id = await space();
    await pass(id, template("echo"), { accepted: true, by: "one" });
    await pass(id, template("foxtrot"), { accepted: true, by: "two" });
    expect((await recordOf(id, "one")).given).toHaveProperty([
      key.kind("echo"),
    ]);
    expect((await recordOf(id, "two")).given).toHaveProperty([
      key.kind("foxtrot"),
    ]);
    expect((await recordOf(id, "two")).given).not.toHaveProperty([
      key.kind("echo"),
    ]);
  });

  it("a kind of another space stays unsure, start after start: it was never given here", async () => {
    const other = await space();
    const id = await space();
    await pass(other, template("hotel"), { accepted: true, by: "theirs" });
    for (const start of [1, 2, 3]) {
      await pass(id, template("hotel"));
      const { given, unsure } = await recordOf(id);
      expect(unsure, `start ${start}`).toContain(key.kind("hotel"));
      expect(
        Object.keys(given).filter(
          (k) => k.includes("hotel.") || k === key.kind("hotel")
        ),
        `start ${start}`
      ).toEqual([]);
    }

    // The same on a space the pod knows already.
    const known = await space();
    await pass(known, template("india"), { accepted: true });
    for (const start of [1, 2, 3]) {
      await pass(known, template("hotel"));
      expect((await recordOf(known)).unsure, `start ${start}`).toContain(
        key.kind("hotel")
      );
    }
  });

  it("a removed view stays known when the template renames it, with its Home block and menu item", async () => {
    const id = await space();
    const named = (name: string, formerNames?: string[]) => ({
      ...template("juliet"),
      views: [{ name, formerNames, type: "table", scopeProfileSlug: "juliet" }],
      bentoLayout: [],
      bentoViewBlocks: [{ viewName: name, pos: { x: 0, y: 0, w: 2, h: 2 } }],
      layoutConfig: { sidebarItems: [{ kind: "view", viewName: name }] },
    });
    await pass(id, named("Apps"), { accepted: true });
    const before = await recordOf(id);
    for (const k of [
      key.view("Apps"),
      key.homeView("Apps"),
      key.menuView("Apps"),
    ])
      expect(before.given).toHaveProperty([k]);

    // Deleted, then made again by hand: another row, the same item.
    await q(`delete from views where workspace_id = $1 and type = 'table'`, [
      id,
    ]);
    await pass(id, named("Apps"));
    expect(Object.keys((await recordOf(id)).given).sort()).toEqual(
      Object.keys(before.given).sort()
    );

    await q(`delete from views where workspace_id = $1 and type = 'table'`, [
      id,
    ]);
    await pass(id, named("All software", ["Apps"]));
    const after = await recordOf(id);
    for (const k of [
      key.view("All software"),
      key.homeView("All software"),
      key.menuView("All software"),
    ])
      expect(after.given).toHaveProperty([k]);
    expect(Object.keys(after.given).filter((k) => k.includes("Apps"))).toEqual(
      []
    );
    expect(after.unsure).toEqual([]);
  });

  it("a removed view renamed twice stays known, whether or not a pass ran between the two", async () => {
    const named = (name: string, formerNames?: string[]) => ({
      views: [{ name, formerNames, type: "whiteboard" }],
    });
    for (const between of [true, false]) {
      const id = await space();
      await pass(id, named("Apps"), { accepted: true });
      const drop = () => q(`delete from views where workspace_id = $1`, [id]);
      await drop();
      if (between) {
        await pass(id, named("Software", ["Apps"]));
        await drop();
      }
      await pass(id, named("All software", ["Software", "Apps"]));
      expect(await recordOf(id)).toEqual({
        given: { [key.view("All software")]: "" },
        unsure: [],
      });
    }
  });

  it("a dry run records nothing", async () => {
    const id = await space();
    await reconcileWorkspaceFromDefinition({
      workspaceId: id,
      userId: USER,
      definition: template("golf") as never,
      installedByPackage: "tpl",
      dryRun: true,
    });
    expect(await recordOf(id)).toBeNull();
  });
});
