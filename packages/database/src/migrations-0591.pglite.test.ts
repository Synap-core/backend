/**
 * REAL-POSTGRES (PGlite) test for migration 0591 — the "agents may push" grant
 * names a code host (`user_preferences.agent_code_push`, Plan 3 D1).
 *
 * Rules out: a standing grant (the old column) changed by the move, or copied
 * once (a copy outlives a withdrawal made on the version before); a second run
 * touching a grant; a fresh install or the boot coherence list missing the
 * column. What each version reads: github-pass.pglite.test.ts (`@synap/api`).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { REQUIRED_COLUMNS } from "./utils/schema-coherence.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const FILE = "0591_agent_code_push.sql";
const read = (f: string) =>
  readFileSync(resolve(HERE, "../migrations", f), "utf8");
const M0591 = read(FILE);
const BASELINE = read("0000_baseline_schema.sql");
const PREFS = BASELINE.slice(
  BASELINE.indexOf("-- ─── 40. user_preferences"),
  BASELINE.indexOf("-- ─── 41.")
);
/** The table as a pod that booted before 0591 has it. */
const PRE_0591 = PREFS.split("\n")
  .filter((l) => !l.includes("agent_code_push"))
  .join("\n");

const rows = async (pg: PGlite) =>
  (
    await pg.query<{ agent_github_push: unknown; agent_code_push: unknown }>(
      `SELECT agent_github_push, agent_code_push FROM user_preferences`
    )
  ).rows;

describe("migration 0591 — user_preferences.agent_code_push", () => {
  it("adds the column, copies nothing, and leaves every grant as it is when run again", async () => {
    const pg = new PGlite();
    await pg.exec(PRE_0591);
    const old = { repositories: ["a/one"], grantedAt: "2026-12-20T14:00:00Z" };
    await pg.query(
      `INSERT INTO user_preferences (user_id, agent_github_push) VALUES ('u', $1::jsonb)`,
      [JSON.stringify(old)]
    );
    await pg.exec(M0591);
    expect(await rows(pg)).toEqual([
      { agent_github_push: old, agent_code_push: null },
    ]);
    const grant = {
      repos: [{ host: "github.com", repo: "a/one" }],
      grantedAt: old.grantedAt,
    };
    await pg.query(`UPDATE user_preferences SET agent_code_push = $1::jsonb`, [
      JSON.stringify(grant),
    ]);
    await pg.exec(M0591);
    expect(await rows(pg)).toEqual([
      { agent_github_push: old, agent_code_push: grant },
    ]);
  });

  it("a fresh install has it, and the boot coherence list names it", async () => {
    expect(PRE_0591).not.toBe(PREFS);
    const pg = new PGlite();
    await pg.exec(PREFS);
    expect(await rows(pg)).toEqual([]);
    expect(REQUIRED_COLUMNS.filter((c) => c.addedBy === FILE)).toEqual([
      expect.objectContaining({
        table: "user_preferences",
        column: "agent_code_push",
      }),
    ]);
  });
});
