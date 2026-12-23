/**
 * The trial's pod database: PGlite, holding the REAL schema,
 * behind the module every package reads its connection from (`client-pg.js`).
 */
import { readdirSync, readFileSync } from "node:fs";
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
  const { PGlite } = await import("@electric-sql/pglite");
  const { pgcrypto } = await import("@electric-sql/pglite/contrib/pgcrypto");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const pg = new PGlite({ extensions: { pgcrypto } });
  const client = pg as unknown as Client;
  pod = { client, db: drizzle(pg, { schema }), sql: postgresTag(client) };
  await migrate();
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
async function migrate(): Promise<void> {
  const dir = join(
    dirname(fileURLToPath(import.meta.url)),
    "../../../../../packages/database/migrations"
  );
  for (const file of readdirSync(dir).sort()) {
    if (!/^\d{4}.*\.sql$/.test(file)) continue;
    const sql = readFileSync(join(dir, file), "utf8")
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
