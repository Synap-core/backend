/**
 * The trial's pod database: PGlite, holding the REAL schema,
 * behind the module every package reads its connection from (`client-pg.js`).
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Query } from "./harness.js";

type Client = {
  exec: (sql: string) => Promise<unknown>;
  query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
};

interface Pod {
  client: Client;
  db: object;
  sql: ReturnType<typeof postgresTag>;
}
let pod: Pod | null = null;

/** A new, empty pod database: everything reads this one from now on. */
export async function openPod(): Promise<void> {
  await openEmpty();
  await migrate(() => true);
}

async function openEmpty(): Promise<void> {
  const { PGlite } = await import("@electric-sql/pglite");
  const { pgcrypto } = await import("@electric-sql/pglite/contrib/pgcrypto");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const pg = new PGlite({ extensions: { pgcrypto } });
  const client = pg as unknown as Client;
  pod = { client, db: drizzle(pg, { schema }), sql: postgresTag(client) };
}

/** A pod's data, to open it again on another version of the software. */
export interface SavedPod {
  migrations: string[];
  /** Table → its rows, as JSON. */
  tables: Record<string, unknown[]>;
}

const tableNames = async () =>
  (
    await q<{ name: string }>(
      `select format('%I.%I', table_schema, table_name) as name
         from information_schema.tables
        where table_type = 'BASE TABLE'
          and table_schema not in ('pg_catalog', 'information_schema')
        order by 1`
    )
  ).map((t) => t.name);

export async function savePod(): Promise<SavedPod> {
  const tables: Record<string, unknown[]> = {};
  for (const name of await tableNames()) {
    const rows = await q<{ row: unknown }>(
      `select to_jsonb(t) as row from ${name} t`
    );
    if (rows.length > 0) tables[name] = rows.map((r) => r.row);
  }
  return { migrations: migrationFiles(), tables };
}

/** The saved pod as it was, then the migrations it has not seen. */
export async function openSavedPod(saved: SavedPod): Promise<void> {
  const seen = new Set(saved.migrations);
  const gone = saved.migrations.filter((f) => !existsSync(join(MIGRATIONS, f)));
  if (gone.length > 0)
    throw new Error(`migrations this version lacks: ${gone.join(", ")}`);
  await openEmpty();
  await migrate((f) => seen.has(f));
  await q(`set session_replication_role = replica`);
  await q(`truncate ${(await tableNames()).join(", ")} cascade`);
  for (const [name, rows] of Object.entries(saved.tables)) {
    const has = new Set(Object.keys(rows[0] as object));
    const columns = (
      await q<{ name: string; made: string }>(
        `select column_name as name, is_generated as made
           from information_schema.columns
          where format('%I.%I', table_schema, table_name) = $1`,
        [name]
      )
    )
      .filter((c) => c.made === "NEVER" && has.has(c.name))
      .map((c) => `"${c.name}"`)
      .join(", ");
    for (let i = 0; i < rows.length; i += 200)
      await q(
        `insert into ${name} (${columns}) overriding system value
         select ${columns} from jsonb_populate_recordset(null::${name}, $1::jsonb)`,
        [JSON.stringify(rows.slice(i, i + 200))]
      );
  }
  for (const s of await q<{ seq: string; tbl: string; col: string }>(
    `select pg_get_serial_sequence(format('%I.%I', table_schema, table_name), column_name) as seq,
            format('%I.%I', table_schema, table_name) as tbl,
            quote_ident(column_name) as col
       from information_schema.columns
      where table_schema not in ('pg_catalog', 'information_schema')
        and pg_get_serial_sequence(format('%I.%I', table_schema, table_name), column_name) is not null`
  ))
    await q(
      `select setval($1::regclass, coalesce((select max(${s.col}) from ${s.tbl}), 0) + 1, false)`,
      [s.seq]
    );
  await q(`set session_replication_role = origin`);
  await migrate((f) => !seen.has(f));
  await recordShapeProof(seen);
}

/**
 * What the migration runner stores once on a pod that had run before: which of
 * the migrations that prove a built-in field new it had not applied
 * (`recordShapeProof` in `packages/database/src/scripts/migrate.ts`, a script
 * that runs when it is imported).
 */
async function recordShapeProof(applied: ReadonlySet<string>): Promise<void> {
  const file = join(MIGRATIONS, "../src/utils/builtin-shape.ts");
  // A version from before that rule.
  if (!existsSync(file)) return;
  const shape = (await import(/* @vite-ignore */ file)) as {
    BUILTIN_SHAPE_SETTINGS_KEY: string;
    SHAPE_PROOF_MIGRATIONS: readonly string[];
  };
  const proof = JSON.stringify({
    [shape.BUILTIN_SHAPE_SETTINGS_KEY]: {
      proofBefore: shape.SHAPE_PROOF_MIGRATIONS.filter((m) => !applied.has(m)),
    },
  });
  const rows = await q(`select 1 from pod_settings limit 1`);
  await q(
    rows.length === 0
      ? `insert into pod_settings (settings) values ($1::jsonb)`
      : `update pod_settings set settings = $1::jsonb || coalesce(settings, '{}'::jsonb)`,
    [proof]
  );
}

export const q: Query = async <T>(sql: string, params?: unknown[]) =>
  (await pod!.client.query<T>(sql, params)).rows;

/** Stands for the pod that is open when it is used, not when it is read. */
function openOne(which: "db" | "sql"): unknown {
  const now = () => pod![which] as object;
  return new Proxy(() => undefined, {
    get: (_t, key) => {
      const v = Reflect.get(now(), key) as unknown;
      return typeof v === "function" ? v.bind(now()) : v;
    },
    apply: (_t, _this, args) =>
      (now() as (...a: unknown[]) => unknown)(...args),
  });
}

export function clientPgModule(): Record<string, unknown> {
  const db = openOne("db");
  return {
    db,
    sql: openOne("sql"),
    getDb: async () => db,
    setCurrentUser: async () => undefined,
    clearCurrentUser: async () => undefined,
    closeDatabase: async () => undefined,
  };
}

/** The part of postgres.js the pod uses: the tag, `unsafe`, `reserve`. */
function postgresTag(client: Client) {
  type Piece = { strings: readonly string[]; values: unknown[] };
  const isPiece = (v: unknown): v is Piece =>
    !!v && typeof v === "object" && "strings" in v && "values" in v;
  const flatten = (p: Piece, params: unknown[]): string =>
    p.strings
      .map((text, i) => {
        if (i >= p.values.length) return text;
        const v = p.values[i];
        if (isPiece(v)) return text + flatten(v, params);
        params.push(v === undefined ? null : v);
        return `${text}$${params.length}`;
      })
      .join("");
  const run = async (text: string, params: unknown[]) => {
    const result = (await client.query(text, params)) as {
      rows: unknown[];
      affectedRows?: number;
    };
    // postgres.js: `count` is the rows returned, or the rows written.
    return Object.assign(result.rows, {
      count: result.rows.length || (result.affectedRows ?? 0),
    });
  };
  const tag = (first: unknown, ...values: unknown[]) => {
    if (!Array.isArray(first) || !("raw" in first)) {
      // sql(["a","b"]): the list form.
      const list = Array.isArray(first) ? first : [first];
      return {
        strings: ["(", ...list.slice(1).map(() => ","), ")"],
        values: list,
      };
    }
    const piece: Piece = { strings: first as string[], values };
    return {
      ...piece,
      then: (ok: (v: unknown) => unknown, ko: (e: unknown) => unknown) => {
        const params: unknown[] = [];
        return run(flatten(piece, params), params).then(ok, ko);
      },
    };
  };
  const full = Object.assign(tag, {
    unsafe: (text: string, params?: unknown[]) => run(text, params ?? []),
    json: (v: unknown) => JSON.stringify(v),
    array: (v: unknown) => v,
    begin: async (fn: (t: unknown) => Promise<unknown>) => {
      await client.exec("BEGIN");
      try {
        const out = await fn(full);
        await client.exec("COMMIT");
        return out;
      } catch (err) {
        await client.exec("ROLLBACK");
        throw err;
      }
    },
    reserve: async () => Object.assign(tag, { release: () => undefined }),
  });
  return full;
}

/** The real schema. PGlite has no `vector`: that column type reads as text. */
const MIGRATIONS = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../../packages/database/migrations"
);
const migrationFiles = () =>
  readdirSync(MIGRATIONS)
    .filter((f) => /^\d{4}.*\.sql$/.test(f))
    .sort();
async function migrate(wanted: (file: string) => boolean): Promise<void> {
  for (const file of migrationFiles().filter(wanted)) {
    const sql = readFileSync(join(MIGRATIONS, file), "utf8")
      .replace(/\bCONCURRENTLY\b/gi, "")
      .replace(/CREATE EXTENSION[^;]*vector[^;]*;/gi, "")
      .replace(/(?<![\w"])vector\s*\(\d+\)/gi, "text")
      .replace(/CREATE INDEX[^;]*USING\s+(hnsw|ivfflat)[^;]*;/gi, "");
    try {
      await pod!.client.exec(sql);
    } catch (err) {
      throw new Error(`migration ${file}: ${(err as Error).message}`);
    }
  }
}
