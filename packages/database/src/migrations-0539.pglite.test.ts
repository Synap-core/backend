/**
 * REAL-POSTGRES (PGlite) test for migration 0539 — the person's "agents may
 * push to GitHub" grant (`user_preferences.agent_github_push`, design
 * 2763e190 G2b). A pod that booted before 0539 (its `user_preferences` from
 * the baseline WITHOUT the column) gains it from the migration, idempotently,
 * keeping its rows with no grant (NULL = not allowed); a fresh install gets it
 * from the baseline. Either way the table carries every column the drizzle
 * schema declares, and the boot coherence list names it.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { getTableConfig } from "drizzle-orm/pg-core";
import { userPreferences } from "./schema/user-preferences.js";
import { REQUIRED_COLUMNS } from "./utils/schema-coherence.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const FILE = "0539_agent_github_push.sql";
const M0539 = readFileSync(resolve(HERE, "../migrations", FILE), "utf8");
const BASELINE = readFileSync(
  resolve(HERE, "../migrations/0000_baseline_schema.sql"),
  "utf8"
);
/** The baseline's own user_preferences block (CREATE + its ADD COLUMN guards). */
const BASELINE_PREFS = BASELINE.slice(
  BASELINE.indexOf("-- ─── 40. user_preferences"),
  BASELINE.indexOf("-- ─── 41.")
);
/** The same block as a pod that booted before 0539 ran it. */
const PRE_0539 = BASELINE_PREFS.split("\n")
  .filter((l) => !l.includes("agent_github_push"))
  .join("\n");
const declared = getTableConfig(userPreferences).columns.map((c) => c.name);

async function columnsOf(pg: PGlite): Promise<string[]> {
  const r = await pg.query<{ column_name: string }>(
    `SELECT column_name FROM information_schema.columns WHERE table_name = 'user_preferences'`
  );
  return r.rows.map((x) => x.column_name).sort();
}

describe("migration 0539 — user_preferences.agent_github_push", () => {
  it("non-vacuity: the schema declares it and the pre-0539 table lacks it", async () => {
    expect(BASELINE_PREFS.length).toBeGreaterThan(100);
    expect(declared).toContain("agent_github_push");
    const pg = new PGlite();
    await pg.exec(PRE_0539);
    expect(await columnsOf(pg)).not.toContain("agent_github_push");
  });

  it("an existing pod gains the column, idempotently, its rows with no grant", async () => {
    const pg = new PGlite();
    await pg.exec(PRE_0539);
    await pg.query(`INSERT INTO user_preferences (user_id) VALUES ('u-1')`);
    await pg.exec(M0539);
    await pg.exec(M0539);
    expect(await columnsOf(pg)).toEqual([...declared].sort());
    const row = await pg.query<{ agent_github_push: unknown }>(
      `SELECT agent_github_push FROM user_preferences WHERE user_id = 'u-1'`
    );
    expect(row.rows).toEqual([{ agent_github_push: null }]);
  });

  it("a fresh install gets it from the baseline", async () => {
    const pg = new PGlite();
    await pg.exec(BASELINE_PREFS);
    expect(await columnsOf(pg)).toEqual([...declared].sort());
  });

  it("the boot coherence list names it", () => {
    expect(REQUIRED_COLUMNS.filter((c) => c.addedBy === FILE)).toEqual([
      expect.objectContaining({
        table: "user_preferences",
        column: "agent_github_push",
      }),
    ]);
  });
});
