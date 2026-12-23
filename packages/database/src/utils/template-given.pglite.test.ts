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

import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "../schema/index.js";
import { reconcileWorkspaceFromDefinition } from "./reconcile-workspace-from-definition.js";
import {
  templateItemKey as key,
  type TemplateGiven,
} from "./template-given.js";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;

type ColumnLike = {
  name: string;
  primary: boolean;
  hasDefault: boolean;
  default: unknown;
  getSQLType(): string;
};

function defaultFor(c: ColumnLike, type: string): string {
  if (!c.hasDefault) return "";
  const d = c.default;
  if (type.endsWith("[]")) return " default '{}'";
  if (typeof d === "number" || typeof d === "boolean") return ` default ${d}`;
  if (typeof d === "string") return ` default '${d.replace(/'/g, "''")}'`;
  if (d && typeof d === "object" && !("queryChunks" in d)) {
    return ` default '${JSON.stringify(d).replace(/'/g, "''")}'::jsonb`;
  }
  if (type === "uuid") return " default gen_random_uuid()";
  if (type.startsWith("timestamp")) return " default now()";
  return "";
}

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = (cfg.columns as unknown as ColumnLike[]).map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}${defaultFor(c, type)}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}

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
        await h.client!.exec(ddlFor(value));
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
