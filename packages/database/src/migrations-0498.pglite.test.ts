/**
 * REAL-POSTGRES (PGlite) test for migration 0498 — a host job that adds an
 * agent to a computer (`agent_add`, decision 6d3306dd):
 *   - on a pod at the 0409 + 0415 shape, the migration (twice: idempotent)
 *     adds the kind, the key claim column and the one-open-add index; the
 *     coherence list and the baseline carry them;
 *   - only `agent_add` may name no installation; every other kind still must;
 *   - one OPEN add per agent: a second queued add for the same agent is
 *     refused, a settled one makes room, another agent is its own.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { REQUIRED_COLUMNS } from "./utils/schema-coherence.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (f: string) =>
  readFileSync(resolve(HERE, "../migrations", f), "utf8");
const FILE = "0498_host_jobs_agent_add.sql";
const M0498 = read(FILE);
const BASELINE = read("0000_baseline_schema.sql");

const STUBS = `
  CREATE TABLE capabilities (id uuid PRIMARY KEY);
  CREATE TABLE api_keys (id uuid PRIMARY KEY);
  CREATE TABLE skills (id uuid PRIMARY KEY);
`;

async function at0498(): Promise<PGlite> {
  const pg = new PGlite();
  await pg.exec(STUBS);
  await pg.exec(read("0409_installations.sql"));
  await pg.exec(read("0415_host_jobs_verb_runs.sql"));
  await pg.exec(M0498);
  await pg.exec(M0498);
  return pg;
}

const addFor = (pg: PGlite, agent: string, status = "queued") =>
  pg.query<{ id: string }>(
    `INSERT INTO host_jobs (kind, user_id, machine_user_id, spec, status)
     VALUES ('agent_add', 'u', 'm', $1::jsonb, $2) RETURNING id`,
    [JSON.stringify({ op: "agent_add", agentUserId: agent }), status]
  );

describe("migration 0498 — agent_add host jobs", () => {
  it("adds the kind, the claim column and the index, idempotently; baseline and coherence carry them", async () => {
    const pg = await at0498();
    const cols = await pg.query<{ column_name: string; is_nullable: string }>(
      `SELECT column_name, is_nullable FROM information_schema.columns
       WHERE table_name = 'host_jobs' AND column_name IN ('key_collected_at', 'collected_key_id', 'installation_id')`
    );
    expect(
      Object.fromEntries(cols.rows.map((r) => [r.column_name, r.is_nullable]))
    ).toEqual({
      key_collected_at: "YES",
      collected_key_id: "YES",
      installation_id: "YES",
    });
    const idx = await pg.query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes WHERE tablename = 'host_jobs'`
    );
    expect(idx.rows.map((r) => r.indexname)).toContain(
      "uq_host_jobs_one_open_agent_add"
    );
    for (const column of ["key_collected_at", "collected_key_id"])
      expect(REQUIRED_COLUMNS).toContainEqual({
        table: "host_jobs",
        column,
        addedBy: FILE,
      });
    for (const name of [
      '"key_collected_at"',
      '"collected_key_id"',
      '"host_jobs_installation_required"',
      '"uq_host_jobs_one_open_agent_add"',
      "'verb', 'agent_add'",
    ])
      expect(BASELINE).toContain(name);
    await pg.close();
  }, 60_000);

  it("only agent_add may name no installation", async () => {
    const pg = await at0498();
    await addFor(pg, "agent-1");
    for (const kind of ["install", "verify", "verb"]) {
      await expect(
        pg.query(
          `INSERT INTO host_jobs (kind, user_id, machine_user_id, spec)
           VALUES ($1, 'u', 'm', '{}'::jsonb)`,
          [kind]
        )
      ).rejects.toThrow(/host_jobs_installation_required/);
    }
    const inst = await pg.query<{ id: string }>(
      `INSERT INTO installations (user_id, kind, capability_key, machine_user_id)
       VALUES ('u', 'tool', 'k', 'm') RETURNING id`
    );
    await expect(
      pg.query(
        `INSERT INTO host_jobs (kind, installation_id, user_id, machine_user_id, spec)
         VALUES ('agent_remove', $1, 'u', 'm', '{}'::jsonb)`,
        [inst.rows[0]!.id]
      )
    ).rejects.toThrow(/host_jobs_kind_check/);
    await pg.close();
  }, 60_000);

  it("one open add per agent; a settled one makes room", async () => {
    const pg = await at0498();
    const first = (await addFor(pg, "agent-1")).rows[0]!.id;
    for (const status of ["queued", "leased", "running"]) {
      await pg.query(`UPDATE host_jobs SET status = $1 WHERE id = $2`, [
        status,
        first,
      ]);
      await expect(addFor(pg, "agent-1")).rejects.toThrow(
        /uq_host_jobs_one_open_agent_add/
      );
    }
    await addFor(pg, "agent-2");
    await pg.query(`UPDATE host_jobs SET status = 'failed' WHERE id = $1`, [
      first,
    ]);
    await addFor(pg, "agent-1");
    await pg.close();
  }, 60_000);
});
