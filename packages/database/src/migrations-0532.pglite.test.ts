/**
 * REAL-POSTGRES (PGlite) test for migration 0532, the scheduled jobs' run
 * ledger, and its one write (`recordScheduledJobRun`):
 *  - idempotent, mirrored in the baseline, its columns in the coherence list;
 *  - a failure counts and keeps its (clipped) message; a success stamps its
 *    time and resets the count; each queue is one row.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import {
  recordScheduledJobRun,
  SCHEDULED_JOB_ERROR_MAX_CHARS,
} from "./services/scheduled-job-runs.js";
import { REQUIRED_COLUMNS } from "./utils/schema-coherence.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (f: string) =>
  readFileSync(resolve(HERE, "../migrations", f), "utf8");
const M0532 = read("0532_scheduled_job_runs.sql");
const BASELINE = read("0000_baseline_schema.sql");

let pg: PGlite;
let db: any;

beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(M0532);
  await pg.exec(M0532);
  db = drizzle(pg);
}, 60_000);
afterAll(async () => pg?.close());
beforeEach(async () => {
  await pg.exec(`DELETE FROM "scheduled_job_runs"`);
});

type Row = {
  queue: string;
  last_success_at: Date | null;
  last_failure_at: Date | null;
  consecutive_failures: number;
  last_error: string | null;
};
const rowOf = async (queue: string) =>
  (
    await pg.query<Row>(`SELECT * FROM "scheduled_job_runs" WHERE queue = $1`, [
      queue,
    ])
  ).rows[0];

describe("0532 scheduled_job_runs", () => {
  it("is mirrored in the baseline and named in the coherence list", () => {
    expect(BASELINE).toContain(
      'CREATE TABLE IF NOT EXISTS "scheduled_job_runs"'
    );
    const cols = REQUIRED_COLUMNS.filter(
      (c) => c.table === "scheduled_job_runs"
    ).map((c) => c.column);
    expect(cols).toEqual(["consecutive_failures", "last_success_at"]);
    for (const c of REQUIRED_COLUMNS.filter(
      (x) => x.table === "scheduled_job_runs"
    ))
      expect(c.addedBy).toBe("0532_scheduled_job_runs.sql");
  });

  it("failures count and keep the newest message; a success resets the count", async () => {
    await recordScheduledJobRun(db, {
      queue: "sync-pull",
      ok: false,
      error: "first",
    });
    await recordScheduledJobRun(db, {
      queue: "sync-pull",
      ok: false,
      error: "x".repeat(SCHEDULED_JOB_ERROR_MAX_CHARS + 50),
    });
    const failing = await rowOf("sync-pull");
    expect(failing).toMatchObject({
      consecutive_failures: 2,
      last_success_at: null,
    });
    expect(failing!.last_failure_at).not.toBeNull();
    expect(failing!.last_error).toHaveLength(SCHEDULED_JOB_ERROR_MAX_CHARS);

    await recordScheduledJobRun(db, { queue: "sync-pull", ok: true });
    const ok = await rowOf("sync-pull");
    expect(ok!.consecutive_failures).toBe(0);
    expect(ok!.last_success_at).not.toBeNull();
    // The last failure is history: kept, with its message.
    expect(ok!.last_failure_at).toEqual(failing!.last_failure_at);
    expect(ok!.last_error).toBe(failing!.last_error);

    await recordScheduledJobRun(db, { queue: "waits", ok: true });
    const all = await pg.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM "scheduled_job_runs"`
    );
    expect(all.rows[0]!.n).toBe(2);
    expect((await rowOf("waits"))!.last_failure_at).toBeNull();
  });
});
