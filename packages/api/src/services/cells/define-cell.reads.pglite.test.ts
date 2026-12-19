/**
 * `defineCell` never leaves a cell undeclared (finding e8258461): the frame
 * read door refuses every read of a cell that declares nothing, so every
 * write stores a declaration. Proven on REAL rows through the real upsert
 * SQL on PGlite, both scope branches (the ON CONFLICT path of a space cell
 * and the manual UPDATE of a pod-wide one):
 *   - INSERT with no `reads`: the read ops the source names, in the ceiling,
 *     once, sorted (rules out "NULL, the door then blanks it" and "a name
 *     outside the ceiling stored");
 *   - UPDATE with no `reads`: the stored declaration kept whole (its pinned
 *     params) plus the ops the new source names that it lacks (rules out
 *     "a source-only write widens a pinned read" and "a new op the source
 *     calls is refused forever");
 *   - `reads: null`: restated from the source (rules out "null = undeclared");
 *   - stated `reads`: stored as stated.
 * Negative control: `readsAsWritten` returning the old `declaredOrRefuse`
 * value (undefined / null) leaves NULL rows: the first row goes red.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  h.db = drizzle(client, { schema });
  return { ...actual, db: h.db, getDb: async () => h.db };
});
vi.mock("../../utils/domain-event-bridge.js", () => ({
  emitHubRealtimeEvent: () => undefined,
}));

import { widgetDefinitions, widgetDefinitionVersions } from "@synap/database";
import {
  CELL_BRIDGE_DECLARED_MAX,
  CELL_BRIDGE_READ_OPS,
} from "@synap-core/types/cell-bridge";
import { defineCell } from "./define-cell.js";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    const pk = c.primary ? " primary key" : "";
    const defaults =
      type === "uuid" && c.primary ? " DEFAULT gen_random_uuid()" : "";
    return `"${c.name}" ${type}${pk}${defaults}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

const WS = "11111111-1111-4111-8111-111111111111";
/** Names two ceiling reads (one twice), a write, and an op outside the ceiling. */
const SOURCE_V1 = `export default function Cell({ synap }) {
  synap.query("entities.list", { profileSlug: "deal" });
  synap.query('entities.get', { id: "x" });
  synap.query("entities.list", {});
  synap.query("users.list");
  synap.mutate("update_entity", {});
  return null;
}`;
/** The next version also asks for the graph skeleton. */
const SOURCE_V2 = `${SOURCE_V1}\nsynap.query("graph.skeleton", {});`;

const readsOf = async (typeKey: string, workspaceId: string | null) => {
  const r = await h.client!.query<{ reads: unknown }>(
    `select reads from widget_definitions where type_key = $1 and workspace_id is not distinct from $2`,
    [typeKey, workspaceId]
  );
  expect(r.rows).toHaveLength(1);
  return r.rows[0]!.reads;
};

const define = (
  typeKey: string,
  workspaceId: string | null,
  rendererSource: string,
  extra: Record<string, unknown> = {}
) =>
  defineCell({
    name: typeKey,
    typeKey,
    workspaceId,
    rendererSource,
    ...extra,
    userId: "user-1",
  });

beforeAll(async () => {
  await h.client!.exec(ddlFor(widgetDefinitions as never));
  await h.client!.exec(ddlFor(widgetDefinitionVersions as never));
  await h.client!.exec(
    `CREATE UNIQUE INDEX widget_def_type_key_workspace_uniq ON widget_definitions (type_key, workspace_id);`
  );
});

beforeEach(async () => {
  await h.client!.exec(`delete from widget_definitions`);
});

describe.each([
  ["a space cell (ON CONFLICT upsert)", WS],
  ["a pod-wide cell (manual update)", null],
] as const)("defineCell reads — %s", (_label, ws) => {
  it("INSERT with no reads: the read ops the source names, in the ceiling, once, sorted", async () => {
    await define("generated:named", ws, SOURCE_V1);
    expect(await readsOf("generated:named", ws)).toEqual([
      { op: "entities.get" },
      { op: "entities.list" },
    ]);
    // A source that names none declares that it reads nothing.
    await define("generated:none", ws, "export default () => null;");
    expect(await readsOf("generated:none", ws)).toEqual([]);
  });

  it("UPDATE with no reads keeps the stored declaration whole and adds the ops the new source names", async () => {
    const pinned = [{ op: "entities.list", params: { profileSlug: "deal" } }];
    await define("generated:kept", ws, SOURCE_V1, { reads: pinned });
    expect(await readsOf("generated:kept", ws)).toEqual(pinned);
    await define("generated:kept", ws, SOURCE_V2);
    expect(await readsOf("generated:kept", ws)).toEqual([
      ...pinned,
      { op: "entities.get" },
      { op: "graph.skeleton" },
    ]);
  });

  it("reads: null restates the declaration from the source", async () => {
    await define("generated:restated", ws, SOURCE_V1, {
      reads: [{ op: "documents.get" }],
    });
    await define("generated:restated", ws, SOURCE_V2, { reads: null });
    expect(await readsOf("generated:restated", ws)).toEqual([
      { op: "entities.get" },
      { op: "entities.list" },
      { op: "graph.skeleton" },
    ]);
  });

  it("stated reads are stored as stated", async () => {
    await define("generated:stated", ws, SOURCE_V2, {
      reads: [{ op: "documents.get" }],
    });
    expect(await readsOf("generated:stated", ws)).toEqual([
      { op: "documents.get" },
    ]);
  });
});

describe("defineCell reads: the cap (finding cc552a04)", () => {
  /** More distinct ceiling reads than a hand-written declaration may hold. */
  const many = Object.keys(CELL_BRIDGE_READ_OPS)
    .slice(0, CELL_BRIDGE_DECLARED_MAX + 5)
    .map((op) => ({ op }));

  it("a hand-written declaration over 50 is still refused, nothing written", async () => {
    expect(many.length).toBe(CELL_BRIDGE_DECLARED_MAX + 5);
    await expect(
      define("generated:many", WS, SOURCE_V1, { reads: many })
    ).rejects.toThrow(
      `\`reads\` holds at most ${CELL_BRIDGE_DECLARED_MAX} entries.`
    );
    const r = await h.client!.query<{ n: number }>(
      `select count(*)::int as n from widget_definitions`
    );
    expect(r.rows[0]!.n).toBe(0);
  });

  it("a renderer bundle's declaration (bundleReads) over 50 and within the ceiling is stored whole", async () => {
    await define("generated:bundle", WS, SOURCE_V1, {
      reads: many,
      bundleReads: true,
    });
    expect(await readsOf("generated:bundle", WS)).toEqual(many);
  });
});
