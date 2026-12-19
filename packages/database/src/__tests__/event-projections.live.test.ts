/**
 * The event projections of migration 0548 (repo_state, session_activity),
 * against a REAL TimescaleDB (DATABASE_URL; PGlite has no TimescaleDB):
 *
 * 1. An AFTER INSERT ... FOR EACH ROW WHEN trigger (the shape of 0548's
 *    projection triggers) fires for a row that lands in a COMPRESSED chunk,
 *    and that DML is accepted. On a scratch hypertable in its own schema,
 *    never on `events`.
 * 2. On `events` itself: both projection triggers exist, and a snapshot
 *    inserted in a transaction is projected in it (rolled back).
 *
 * Probed once at load (advisory-lock.live.test.ts does the same): no database
 * or no TimescaleDB is reported SKIPPED, never PASSED.
 */
import { afterAll, describe, expect, it } from "vitest";
import { sql } from "../client-pg.js";
import {
  compressedProbeTableSql,
  compressedProbeTriggerSql,
} from "../testing/event-projections.js";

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
const SCHEMA = `l1_proj_${process.pid}`;

describe("event projections: live gate", () => {
  it("probed the database", () => {
    expect(typeof env.timescale).toBe("boolean");
  });
});

afterAll(async () => {
  if (env.timescale)
    await sql.unsafe(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`).catch(() => {});
  await sql.end({ timeout: 5 });
});

describe.skipIf(!env.timescale)("event projections (live)", () => {
  it("a row trigger fires for an insert into a compressed chunk", async () => {
    await sql.unsafe(compressedProbeTableSql(SCHEMA));
    const chunks = await sql<{ c: string }[]>`
      SELECT format('%I.%I', chunk_schema, chunk_name) AS c
      FROM timescaledb_information.chunks
      WHERE hypertable_schema = ${SCHEMA} AND hypertable_name = 'ev'`;
    expect(chunks).toHaveLength(1);
    await sql`SELECT compress_chunk(${chunks[0]!.c}::regclass)`;

    await sql.unsafe(compressedProbeTriggerSql(SCHEMA));
    const compressed = await sql<{ c: string }[]>`
      SELECT format('%I.%I', chunk_schema, chunk_name) AS c
      FROM timescaledb_information.chunks
      WHERE hypertable_schema = ${SCHEMA} AND hypertable_name = 'ev'
        AND is_compressed`;
    expect(compressed, "a compressed chunk to insert into").toHaveLength(1);
    // 2026-01-06 falls in the compressed chunk.
    await sql.unsafe(`
      INSERT INTO ${SCHEMA}.ev VALUES
        ('2026-01-06', 'u1', 'ci_run', 'ci.finished'),
        ('2026-01-06', 'u1', 'entity', 'entity.update.completed')`);
    const seen = await sql<{ id: string }[]>`
      SELECT id FROM ${sql(SCHEMA)}.seen`;
    expect(seen.map((r) => r.id.split("@")[0])).toEqual(["ci.finished"]);
  });

  it("events carries both projection triggers and projects a snapshot in its write", async () => {
    const triggers = await sql<{ tgname: string }[]>`
      SELECT tgname FROM pg_trigger
      WHERE tgrelid = 'public.events'::regclass AND NOT tgisinternal
      ORDER BY tgname`;
    expect(triggers.map((t) => t.tgname)).toEqual(
      expect.arrayContaining([
        "trg_events_project_repo_state",
        "trg_events_project_session_activity",
      ])
    );
    const repo = `l1-live-${process.pid}/repo`;
    const id = crypto.randomUUID();
    // The rows are read INSIDE the transaction, then a sentinel rolls it
    // back. Any other error is reported with its message, never folded
    // into "no rows".
    const ROLLBACK = new Error("rollback (expected)");
    let projected: string[] | undefined;
    const ended = await sql
      .begin(async (tx) => {
        await tx`
          INSERT INTO events (id, type, subject_id, subject_type, data, user_id)
          VALUES (${id}, 'dev.repo_snapshot', ${repo}, 'repo_snapshot',
                  ${JSON.stringify({ repo })}::jsonb, 'l1-live-test')`;
        const rows = await tx<{ event_id: string }[]>`
          SELECT event_id FROM repo_state WHERE repo = ${repo}`;
        projected = rows.map((r) => r.event_id);
        throw ROLLBACK;
      })
      .then(
        () => "committed",
        (e: unknown) => (e === ROLLBACK ? "rolled back" : e)
      );
    expect(
      projected,
      `the transaction failed before its read: ${String(ended)}`
    ).toEqual([id]);
    expect(ended).toBe("rolled back");
    const left = await sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM repo_state WHERE repo = ${repo}`;
    expect(left[0]!.n).toBe(0);
  });
});
