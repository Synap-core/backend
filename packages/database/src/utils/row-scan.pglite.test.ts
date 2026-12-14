/**
 * The unreadable-row scan of deploy/pgdata-safety.sh (finding b5cac3b8), run
 * on real Postgres (PGlite).
 *
 * The SQL is the REAL one: `_pgs_scan_sql` is called through `sh`, exactly the
 * text the backup container sends to psql, and run inside BEGIN READ ONLY with
 * its settings set as `_pgs_scan` sets them.
 *
 * The 13 Dec row failed with "unknown type of jsonb container": a flipped bit
 * in shared memory. That cannot be made in a test. What stands in for it here
 * is a row whose whole-row text conversion fails in the same place: an enum
 * value whose pg_enum entry is removed, so its output function raises
 * ("invalid internal value for enum"). The scan reads every column through
 * `t::text`, so it does not care which type's output fails.
 *
 * Pinned: a clean table reads in one statement (auto); a bad row is named by
 * ctid and id, with its SQLSTATE and message, both in auto (after the whole
 * read fails) and rows mode; it stops at 20 bad rows; a 0 budget stops the
 * row-by-row pass at the first 1000-row check (partial); a name with SQL in it
 * reaches SQL only as a setting (missing, nothing dropped); the scan runs in a
 * READ ONLY transaction.
 *
 * NOT covered: real jsonb corruption, a structural heap error that stops the
 * ctid scan itself, psql's transport of the NOTICE lines (the deploy shell
 * test parses lines in psql's format from a stub), the server-side cost
 * (measured on the founder's pod, recorded in pgdata-safety.sh).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";

const HERE = dirname(fileURLToPath(import.meta.url));
const SAFETY = resolve(HERE, "../../../../deploy/pgdata-safety.sh");

/** The DO block the backup container sends, read from the real script. */
const SCAN_SQL = execFileSync("sh", ["-c", '. "$SAFETY"; _pgs_scan_sql'], {
  env: { ...process.env, SAFETY },
  encoding: "utf8",
});

let pg: PGlite;

const lit = (v: string) => `'${v.replace(/'/g, "''")}'`;

/** Run the scan as `_pgs_scan` does; return its `synap-scan` lines, prefix cut. */
async function scan(
  table: string,
  mode: "auto" | "rows",
  budgetMs = 600_000
): Promise<string[]> {
  const lines: string[] = [];
  await pg.exec(
    [
      "BEGIN READ ONLY;",
      `SELECT set_config('synap.scan_table', ${lit(table)}, true), set_config('synap.scan_mode', ${lit(mode)}, true), set_config('synap.scan_budget_ms', ${lit(String(budgetMs))}, true), set_config('synap.scan_max_bad', '20', true);`,
      SCAN_SQL,
      "COMMIT;",
    ].join("\n"),
    {
      onNotice: (n) => {
        const m = /synap-scan (.*)$/.exec(n.message ?? "");
        if (m) lines.push(m[1]);
      },
    }
  );
  return lines;
}

beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(`
    CREATE TYPE flag AS ENUM ('fine', 'gone');
    CREATE TABLE clean_t (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), data jsonb, note text);
    INSERT INTO clean_t (data, note) SELECT jsonb_build_object('n', g), 'row ' || g FROM generate_series(1, 1500) g;
    CREATE TABLE bad_t (id text PRIMARY KEY, data jsonb, f flag);
    INSERT INTO bad_t SELECT 'ok-' || g, jsonb_build_object('n', g), 'fine' FROM generate_series(1, 50) g;
    INSERT INTO bad_t VALUES ('broken-1', '{"k": 1}', 'gone');
    INSERT INTO bad_t SELECT 'ok2-' || g, '{}', 'fine' FROM generate_series(1, 50) g;
    CREATE TABLE many_bad (id text, f flag);
    INSERT INTO many_bad SELECT 'b-' || g, 'gone' FROM generate_series(1, 25) g;
    CREATE TABLE no_id (f flag, x int);
    INSERT INTO no_id VALUES ('fine', 1), ('gone', 2);
  `);
  // The controlled corruption: the stored enum OID no longer names a label.
  await pg.exec(
    "DELETE FROM pg_enum WHERE enumtypid = 'flag'::regtype AND enumlabel = 'gone'"
  );
});

afterAll(async () => {
  await pg?.close();
});

describe("_pgs_scan_sql (the one unreadable-row scan)", () => {
  it("non-vacuity: the corrupted row really fails a whole-row read, the others do not", async () => {
    await expect(
      pg.query("SELECT t::text FROM bad_t t WHERE id = 'broken-1'")
    ).rejects.toThrow(/enum/);
    const ok = await pg.query("SELECT t::text FROM bad_t t WHERE id = 'ok-1'");
    expect(ok.rows).toHaveLength(1);
  });

  it("auto, clean table: one whole read, status ok with the row count, no bad line", async () => {
    const lines = await scan("public.clean_t", "auto");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(
      /^result table=clean_t status=ok rows=1500 bad=0 ms=\d+$/
    );
  });

  it("auto, bad row: the whole read fails, then the row is named by ctid and id with its error", async () => {
    const lines = await scan("bad_t", "auto");
    const ctid = (
      await pg.query<{ c: string }>(
        "SELECT ctid::text AS c FROM bad_t WHERE id = 'broken-1'"
      )
    ).rows[0].c;
    expect(lines[0]).toMatch(/^wholeread table=bad_t error=\w{5} .*enum/);
    const bad = lines.filter((l) => l.startsWith("bad "));
    expect(bad).toHaveLength(1);
    expect(bad[0]).toMatch(
      new RegExp(
        `^bad table=bad_t ctid=${ctid.replace(/[()]/g, "\\$&")} id=broken-1 error=\\w{5} .*enum`
      )
    );
    expect(lines.at(-1)).toMatch(
      /^result table=bad_t status=bad rows=101 bad=1 ms=\d+$/
    );
  });

  it("rows mode: the same row, without the whole read first", async () => {
    const lines = await scan("bad_t", "rows");
    expect(lines.some((l) => l.startsWith("wholeread"))).toBe(false);
    expect(lines.filter((l) => l.startsWith("bad "))).toHaveLength(1);
    expect(lines.at(-1)).toMatch(/status=bad rows=101 bad=1 /);
  });

  it("stops after 20 bad rows", async () => {
    const lines = await scan("many_bad", "rows");
    expect(lines.filter((l) => l.startsWith("bad "))).toHaveLength(20);
    expect(lines.at(-1)).toMatch(/status=bad rows=20 bad=20 /);
  });

  it("a table without an id column: id '-'", async () => {
    const lines = await scan("no_id", "rows");
    expect(lines.find((l) => l.startsWith("bad "))).toMatch(/ id=- error=/);
  });

  it("budget spent: the row-by-row pass stops at a 1000-row check and says partial", async () => {
    const lines = await scan("clean_t", "rows", 0);
    expect(lines.at(-1)).toMatch(/status=partial rows=1000 bad=0 /);
  });

  it("a name carrying SQL reaches SQL only as a setting: missing, nothing dropped", async () => {
    const lines = await scan("clean_t; DROP TABLE clean_t; --", "auto");
    expect(lines).toEqual([
      "result table=clean_t; DROP TABLE clean_t; -- status=missing rows=0 bad=0 ms=0",
    ]);
    const n = await pg.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM clean_t"
    );
    expect(n.rows[0].n).toBe(1500);
  });

  it("writes nothing: the DO block itself runs inside a READ ONLY transaction", async () => {
    // Non-vacuity of the READ ONLY wrapper: a write in it is refused.
    await expect(
      pg.exec(
        "BEGIN READ ONLY; INSERT INTO clean_t (note) VALUES ('x'); COMMIT;"
      )
    ).rejects.toThrow(/read-only/);
    await pg.exec("ROLLBACK");
    expect(SCAN_SQL).not.toMatch(
      /\b(INSERT|UPDATE|DELETE|TRUNCATE|ALTER|DROP)\b/i
    );
  });
});
