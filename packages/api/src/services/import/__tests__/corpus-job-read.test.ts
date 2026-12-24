/**
 * The corpus-job poll reads the job row WITHOUT its payload. pg-boss's
 * `getJobById` selects every column, `data` included, and a corpus job's
 * `data` is the whole corpus (up to 48 MB): the CLI's poll every few seconds
 * shipped it back each time.
 *
 * DB-free: a fake `execute` records the SQL each read sends (rendered with the
 * Postgres dialect) and answers from a table of rows. What it cannot see: the
 * statement against a real pgboss schema (live pod only).
 */
import { describe, it, expect } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import { readCorpusJob } from "../corpus-job-read.js";

const JOB = "22222222-2222-4222-8222-222222222222";

function fakeDb(rowsByTable: Record<string, unknown[]>) {
  const sent: Array<{ sql: string; params: unknown[] }> = [];
  const database = {
    execute: async (q: unknown) => {
      const rendered = new PgDialect().sqlToQuery(q as never) as {
        sql: string;
        params: unknown[];
      };
      sent.push(rendered);
      const table = /pgboss\.(job|archive)/.exec(rendered.sql)?.[1] ?? "";
      return rowsByTable[table] ?? [];
    },
  };
  return { database: database as never, sent };
}

const ROW = {
  state: "created",
  user_id: "user-1",
  output: null,
  created_on: "2026-12-09T10:00:00.000Z",
  started_on: null,
  completed_on: null,
};

describe("readCorpusJob", () => {
  it("selects the poll's fields and never the payload column", async () => {
    const { database, sent } = fakeDb({ job: [ROW] });
    const job = await readCorpusJob(JOB, database);

    expect(job).toEqual({
      state: "created",
      userId: "user-1",
      sessionId: null,
      apiKeyId: null,
      output: null,
      createdOn: "2026-12-09T10:00:00.000Z",
      startedOn: null,
      completedOn: null,
    });
    expect(sent).toHaveLength(1);
    const select = sent[0]!.sql.split(/\bFROM\b/i)[0]!;
    // Non-vacuity: the scan sees the select list it judges.
    expect(select).toMatch(/\bstate\b/);
    // `data` appears only as the keys the poll reads: the owner (the
    // ownership floor), the run session and the key that queued it.
    expect(select).toContain("data->>'sessionId'");
    expect(select).toContain("data->>'apiKeyId'");
    expect(
      select.replace(/data->>'(userId|sessionId|apiKeyId)'/g, "")
    ).not.toMatch(/\bdata\b/);
    expect(sent[0]!.params).toEqual(["import-corpus", JOB]);
  });

  it("falls back to the archive, where a completed job moves", async () => {
    const { database, sent } = fakeDb({
      archive: [{ ...ROW, state: "completed" }],
    });
    const job = await readCorpusJob(JOB, database);

    expect(job?.state).toBe("completed");
    expect(sent.map((q) => /pgboss\.(\w+)/.exec(q.sql)?.[1])).toEqual([
      "job",
      "archive",
    ]);
  });

  it("returns the run session the job was queued for", async () => {
    const { database } = fakeDb({
      job: [{ ...ROW, session_id: "00000000-0000-4000-8000-000000000001" }],
    });
    const job = await readCorpusJob(JOB, database);
    expect(job?.sessionId).toBe("00000000-0000-4000-8000-000000000001");
  });

  it("no such job in either table is null", async () => {
    const { database } = fakeDb({});
    expect(await readCorpusJob(JOB, database)).toBeNull();
  });
});
