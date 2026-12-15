/**
 * Test helper: the official duties — pod-wide personalities since 0506 — as
 * migrations 0506 and 0529 (the orchestrator's) seed them (their explicit
 * official INSERTs, read from the files, so a test seeds exactly what a pod
 * has). Tests that build their
 * tables from the drizzle schema (`pgliteAllTablesDdl`, `ddlFor`) get an
 * EMPTY `personalities` with no index; every door that sets a role reads it.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const MIGRATIONS = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../database/migrations"
);

/**
 * The SQL that gives `personalities` its pod-wide slug unique index (0471;
 * the table helpers emit no index, and every pod-wide insert conflicts on it)
 * and inserts the official duties as 0506 and 0529 do. Idempotent.
 */
export function officialAgentDutiesSeedSql(): string {
  const m0471 = readFileSync(
    join(MIGRATIONS, "0471_personalities.sql"),
    "utf8"
  );
  const m0506 = readFileSync(
    join(MIGRATIONS, "0506_personalities_one_object.sql"),
    "utf8"
  );
  const index = m0471.match(
    /CREATE UNIQUE INDEX IF NOT EXISTS "personalities_pod_slug_uidx"[\s\S]*?;/
  );
  const seed = m0506.match(
    /INSERT INTO "personalities"\s*\("slug", "name", "description", "skills", "write_mode", "worker",\s*"scope", "origin", "metadata"\)\s*VALUES[\s\S]*?ON CONFLICT \("slug"\) WHERE "scope" = 'pod' DO NOTHING;/
  );
  const m0529 = readFileSync(
    join(MIGRATIONS, "0529_orchestrator_pointer.sql"),
    "utf8"
  );
  const orchestrator = m0529.match(
    /INSERT INTO "personalities"[\s\S]*?ON CONFLICT \("slug"\) WHERE "scope" = 'pod' DO NOTHING;/
  );
  if (!index || !seed || !orchestrator)
    throw new Error(
      "0471 has no pod slug index, or 0506 / 0529 no official seed"
    );
  return `${index[0]}\n${seed[0]}\n${orchestrator[0]}`;
}

/** SQL for a pod-wide personality with no sentence (what 0469/0506 backfill). */
export function podDutySql(slug: string, label: string): string {
  const q = (v: string) => `'${v.replace(/'/g, "''")}'`;
  return `INSERT INTO "personalities" ("slug", "name", "scope", "origin") VALUES (${q(slug)}, ${q(label)}, 'pod', 'person') ON CONFLICT ("slug") WHERE "scope" = 'pod' DO NOTHING;`;
}
