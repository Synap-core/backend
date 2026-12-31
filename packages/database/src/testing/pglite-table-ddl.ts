/**
 * PGlite DDL DERIVED from the real Drizzle schema, for the database package's
 * own tests (the API's twin is `packages/api/src/__tests__/pglite-ddl.ts`; a
 * database test cannot import from the API). A hand-written `create table`
 * in a test is a second copy of the schema that falls behind silently; this
 * reads the columns from `getTableConfig`, so a new column joins the fixture
 * by existing. Every column, its primary key (one over several columns too)
 * and simple defaults only: no NOT NULL, foreign keys, indexes or checks (a test that needs one adds it on purpose). Enums
 * and other non-basic types map to `text`.
 */
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";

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

/** `create table if not exists "<name>" (…)` for one Drizzle table. */
export function pgliteTableDdl(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = (cfg.columns as unknown as ColumnLike[]).map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}${defaultFor(c, type)}`;
  });
  // A key over several columns, which an ON CONFLICT names. As `unique`, not
  // `primary key`: the latter would add the NOT NULLs left out on purpose.
  const keys = cfg.primaryKeys.map(
    (k) => `unique (${k.columns.map((c) => `"${c.name}"`).join(", ")})`
  );
  return `create table if not exists "${cfg.name}" (${[...cols, ...keys].join(", ")});`;
}
