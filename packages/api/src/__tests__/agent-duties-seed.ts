/**
 * Test helper: the official duty rows, as migration 0469 seeds them (its
 * first INSERT, read from the file, so a test seeds exactly what a pod has).
 * Tests that build their tables from the drizzle schema (`pgliteAllTablesDdl`,
 * `ddlFor`) get an EMPTY `agent_duties`; every door that sets a role reads it.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const MIGRATION = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../database/migrations/0469_agent_duties.sql"
);

/**
 * The SQL that gives `agent_duties` its slug unique index (the table helpers
 * emit no index, and every duty insert conflicts on it) and inserts the
 * official duties. Idempotent.
 */
export function officialAgentDutiesSeedSql(): string {
  const sql = readFileSync(MIGRATION, "utf8");
  const index = sql.match(
    /CREATE UNIQUE INDEX IF NOT EXISTS "agent_duties_slug_unique"[\s\S]*?;/
  );
  const seed = sql.match(
    /INSERT INTO "agent_duties"[\s\S]*?ON CONFLICT \("slug"\) DO NOTHING;/
  );
  if (!index || !seed)
    throw new Error("0469 has no slug index or official seed");
  return `${index[0]}\n${seed[0]}`;
}

/** SQL for a pod-local duty with no sentence (what 0469 backfills). */
export function podDutySql(slug: string, label: string): string {
  const q = (v: string) => `'${v.replace(/'/g, "''")}'`;
  return `INSERT INTO "agent_duties" ("slug", "label", "source") VALUES (${q(slug)}, ${q(label)}, 'pod') ON CONFLICT ("slug") DO NOTHING;`;
}
