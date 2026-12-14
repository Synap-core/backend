/**
 * REAL-POSTGRES (PGlite) test for migration 0511 — a host job that updates
 * the Synap CLI on a computer (`cli_update`, plan d8d386c6 §2):
 *   - on a pod at the 0498 shape, the migration (twice: idempotent) adds the
 *     kind and the one-open-update index; the baseline carries them;
 *   - `agent_add` and `cli_update` may name no installation; every other
 *     kind still must;
 *   - one OPEN update per computer: a second queued update for the same
 *     computer is refused, a settled one makes room, another computer is its
 *     own.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { HOST_JOB_KINDS } from "./schema/host-jobs.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (f: string) =>
  readFileSync(resolve(HERE, "../migrations", f), "utf8");
const M0511 = read("0511_host_jobs_cli_update.sql");
const BASELINE = read("0000_baseline_schema.sql");

const STUBS = `
  CREATE TABLE capabilities (id uuid PRIMARY KEY);
  CREATE TABLE api_keys (id uuid PRIMARY KEY);
  CREATE TABLE skills (id uuid PRIMARY KEY);
`;

async function at0511(): Promise<PGlite> {
  const pg = new PGlite();
  await pg.exec(STUBS);
  await pg.exec(read("0409_installations.sql"));
  await pg.exec(read("0415_host_jobs_verb_runs.sql"));
  await pg.exec(read("0498_host_jobs_agent_add.sql"));
  await pg.exec(M0511);
  await pg.exec(M0511);
  return pg;
}

const updateFor = (pg: PGlite, machine: string, status = "queued") =>
  pg.query<{ id: string }>(
    `INSERT INTO host_jobs (kind, user_id, machine_user_id, spec, status)
     VALUES ('cli_update', 'u', $1, '{}'::jsonb, $2) RETURNING id`,
    [machine, status]
  );

describe("migration 0511 — cli_update host jobs", () => {
  it("adds the kind and the index, idempotently; the baseline and the schema's kinds carry them", async () => {
    const pg = await at0511();
    const idx = await pg.query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes WHERE tablename = 'host_jobs'`
    );
    expect(idx.rows.map((r) => r.indexname)).toContain(
      "uq_host_jobs_one_open_cli_update"
    );
    for (const line of [
      "'verb', 'agent_add', 'cli_update'",
      `"kind" IN ('agent_add', 'cli_update')`,
      '"uq_host_jobs_one_open_cli_update"',
    ])
      expect(BASELINE).toContain(line);
    expect(HOST_JOB_KINDS).toContain("cli_update");
    // Every kind the schema declares is one the database takes.
    const inst = await pg.query<{ id: string }>(
      `INSERT INTO installations (user_id, kind, capability_key, machine_user_id)
       VALUES ('u', 'tool', 'k', 'm') RETURNING id`
    );
    for (const kind of HOST_JOB_KINDS)
      await pg.query(
        `INSERT INTO host_jobs (kind, installation_id, user_id, machine_user_id, spec, status)
         VALUES ($1, $2, 'u', 'm', '{}'::jsonb, 'done')`,
        [kind, inst.rows[0]!.id]
      );
    await pg.close();
  }, 60_000);

  it("only agent_add and cli_update may name no installation", async () => {
    const pg = await at0511();
    await updateFor(pg, "m1");
    await pg.query(
      `INSERT INTO host_jobs (kind, user_id, machine_user_id, spec)
       VALUES ('agent_add', 'u', 'm1', '{"agentUserId":"a1"}'::jsonb)`
    );
    for (const kind of ["install", "update", "verify", "verb"]) {
      await expect(
        pg.query(
          `INSERT INTO host_jobs (kind, user_id, machine_user_id, spec)
           VALUES ($1, 'u', 'm', '{}'::jsonb)`,
          [kind]
        )
      ).rejects.toThrow(/host_jobs_installation_required/);
    }
    await pg.close();
  }, 60_000);

  it("one open update per computer; a settled one makes room", async () => {
    const pg = await at0511();
    const first = (await updateFor(pg, "m1")).rows[0]!.id;
    for (const status of ["queued", "leased", "running"]) {
      await pg.query(`UPDATE host_jobs SET status = $1 WHERE id = $2`, [
        status,
        first,
      ]);
      await expect(updateFor(pg, "m1")).rejects.toThrow(
        /uq_host_jobs_one_open_cli_update/
      );
    }
    await updateFor(pg, "m2");
    await pg.query(`UPDATE host_jobs SET status = 'done' WHERE id = $1`, [
      first,
    ]);
    await updateFor(pg, "m1");
    await pg.close();
  }, 60_000);
});
