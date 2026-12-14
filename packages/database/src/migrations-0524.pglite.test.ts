/**
 * REAL-POSTGRES (PGlite) test for migration 0524 — the nine second copies of
 * an index go (finding bf230412):
 *   - with its kept twin present, each copy is dropped and the twin stays;
 *   - with the twin ABSENT, the copy stays (a pod is never left with neither);
 *   - a second run changes nothing;
 *   - the baseline no longer creates any of the dropped copies.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (f: string) =>
  readFileSync(resolve(HERE, "../migrations", f), "utf8");
const M0524 = read("0524_drop_duplicate_indexes.sql");
const BASELINE = read("0000_baseline_schema.sql");

/** [copy dropped, twin kept] — the table and columns only make the DDL real. */
const PAIRS: Array<[string, string]> = [
  ["agents_active_idx", "idx_agents_active"],
  [
    "agents_intelligence_service_id_agent_slug_unique",
    "agents_service_slug_unique",
  ],
  ["agents_intelligence_service_id_idx", "agents_intelligence_service_idx"],
  ["chat_turn_events_turn_seq_idx", "chat_turn_events_turn_seq_unique"],
  [
    "channel_connections_channel_user_idx",
    "channel_connections_channel_user_unique",
  ],
  [
    "compacted_states_channel_version_idx",
    "compacted_states_channel_version_unique",
  ],
  ["channel_link_tokens_token_idx", "channel_link_tokens_token_key"],
  ["idx_admin_invitations_token_hash", "admin_invitations_token_hash_key"],
  ["idx_provisioning_tokens_token_hash", "provisioning_tokens_token_hash_key"],
];

// One scratch table per pair; the twin is a plain index (what matters to the
// migration is only that an index of that name exists).
const names = async (pg: PGlite) =>
  new Set(
    (
      await pg.query<{ indexname: string }>(
        `SELECT indexname FROM pg_indexes WHERE schemaname = current_schema()`
      )
    ).rows.map((r) => r.indexname)
  );

const build = async (withTwin: boolean) => {
  const pg = new PGlite();
  for (const [i, [copy, twin]] of PAIRS.entries()) {
    await pg.exec(`CREATE TABLE t${i} (a text, b text)`);
    await pg.exec(`CREATE INDEX "${copy}" ON t${i} (a, b)`);
    if (withTwin) await pg.exec(`CREATE INDEX "${twin}" ON t${i} (a, b)`);
  }
  return pg;
};

describe("0524 drops the second copy of an index", () => {
  it("drops every copy and keeps every twin; a second run is a no-op", async () => {
    const pg = await build(true);
    await pg.exec(M0524);
    const after = await names(pg);
    for (const [copy, twin] of PAIRS) {
      expect(after.has(copy), `${copy} dropped`).toBe(false);
      expect(after.has(twin), `${twin} kept`).toBe(true);
    }
    await pg.exec(M0524);
    expect(await names(pg)).toEqual(after);
    await pg.close();
  });

  it("keeps a copy whose twin is absent", async () => {
    const pg = await build(false);
    await pg.exec(M0524);
    const after = await names(pg);
    for (const [copy] of PAIRS) expect(after.has(copy), copy).toBe(true);
    await pg.close();
  });

  it("the baseline creates none of the dropped copies", () => {
    for (const [copy] of PAIRS) {
      expect(BASELINE.includes(`"${copy}"`), `baseline names ${copy}`).toBe(
        false
      );
    }
  });
});
