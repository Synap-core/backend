/**
 * The `events` hypertable's TimescaleDB behaviour that design L1 relies on
 * (pod document 4bf699b6, migration 0547), against a REAL TimescaleDB
 * (DATABASE_URL; PGlite has no TimescaleDB):
 *
 * 1. After the migrations, `events` compresses new chunks segmented by
 *    (subject_type, type) (0547).
 * 2. The segmentby of a hypertable that ALREADY has compressed chunks can be
 *    changed: the old chunk keeps its settings, a chunk compressed afterwards
 *    takes the new ones (settings are per chunk). On a scratch hypertable in
 *    its own schema, never on `events`.
 *
 * Probed once at load (advisory-lock.live.test.ts does the same): no database
 * or no TimescaleDB is reported SKIPPED, never PASSED.
 */
import { afterAll, describe, expect, it } from "vitest";
import { sql } from "../client-pg.js";

async function probe(): Promise<{ db: boolean; timescale: boolean }> {
  if (!process.env.DATABASE_URL) return { db: false, timescale: false };
  try {
    const rows = await sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM pg_extension WHERE extname = 'timescaledb'`;
    return { db: true, timescale: rows[0]!.n > 0 };
  } catch {
    return { db: false, timescale: false };
  }
}
const env = await probe();
const SCHEMA = `l1_ts_${process.pid}`;

describe("events TimescaleDB: live gate", () => {
  it("probed the database", () => {
    expect(typeof env.timescale).toBe("boolean");
  });
});

afterAll(async () => {
  if (env.timescale)
    await sql.unsafe(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`).catch(() => {});
  await sql.end({ timeout: 5 });
});

/** The segmentby of a hypertable, or of one of its chunks, as a list. */
async function hypertableSegmentby(schema: string, table: string) {
  const rows = await sql<{ attname: string }[]>`
    SELECT attname FROM timescaledb_information.compression_settings
    WHERE hypertable_schema = ${schema} AND hypertable_name = ${table}
      AND segmentby_column_index IS NOT NULL
    ORDER BY segmentby_column_index`;
  return rows.map((r) => r.attname);
}
async function chunkSegmentby(chunk: string) {
  const rows = await sql<{ segmentby: string | null }[]>`
    SELECT segmentby FROM timescaledb_information.chunk_compression_settings
    WHERE chunk = ${chunk}::regclass`;
  return rows[0]?.segmentby ?? null;
}

describe.skipIf(!env.timescale)("events TimescaleDB (live)", () => {
  it("events compresses new chunks by (subject_type, type) after 0547", async () => {
    const ht = await sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM timescaledb_information.hypertables
      WHERE hypertable_name = 'events' AND compression_enabled`;
    expect(ht[0]!.n, "events is a compressed hypertable here").toBe(1);
    expect(await hypertableSegmentby("public", "events")).toEqual([
      "subject_type",
      "type",
    ]);
  });

  it("the segmentby changes with a compressed chunk in place; per chunk", async () => {
    await sql.unsafe(`
      CREATE SCHEMA ${SCHEMA};
      CREATE TABLE ${SCHEMA}.ev (
        "timestamp" timestamptz NOT NULL,
        user_id text NOT NULL,
        subject_type text NOT NULL,
        type text NOT NULL
      );
      SELECT create_hypertable('${SCHEMA}.ev', 'timestamp', chunk_time_interval => INTERVAL '7 days');
      ALTER TABLE ${SCHEMA}.ev SET (
        timescaledb.compress,
        timescaledb.compress_segmentby = 'user_id, subject_type',
        timescaledb.compress_orderby = 'timestamp DESC'
      );
      INSERT INTO ${SCHEMA}.ev VALUES
        ('2026-01-05', 'u1', 'entity', 'entity.create.completed'),
        ('2026-01-20', 'u1', 'ci_run', 'ci.finished');
    `);
    const chunks = await sql<{ c: string }[]>`
      SELECT format('%I.%I', chunk_schema, chunk_name) AS c
      FROM timescaledb_information.chunks
      WHERE hypertable_schema = ${SCHEMA} AND hypertable_name = 'ev'
      ORDER BY range_start`;
    expect(chunks).toHaveLength(2);
    const [older, newer] = [chunks[0]!.c, chunks[1]!.c];
    await sql`SELECT compress_chunk(${older}::regclass)`;
    expect(await chunkSegmentby(older)).toBe("user_id,subject_type");

    await sql.unsafe(`
      ALTER TABLE ${SCHEMA}.ev SET (
        timescaledb.compress_segmentby = 'subject_type, type',
        timescaledb.compress_orderby = 'timestamp DESC'
      )`);
    await sql`SELECT compress_chunk(${newer}::regclass)`;

    expect(await chunkSegmentby(older)).toBe("user_id,subject_type");
    expect(await chunkSegmentby(newer)).toBe("subject_type,type");
    const all = await sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM ${sql(SCHEMA)}.ev`;
    expect(all[0]!.n).toBe(2);
  });
});
