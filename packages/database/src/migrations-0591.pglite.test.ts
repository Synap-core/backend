/**
 * REAL-POSTGRES (PGlite) test for migration 0591 — the "agents may push" grant
 * names a code host (`user_preferences.agent_code_push`, Plan 3 D1).
 *
 * Rules out: a person who allowed pushes losing that permission, or its
 * repositories or date, in the move; an odd or empty old grant becoming a
 * permission; a second run bringing back a grant withdrawn since; a fresh
 * install or the boot coherence list missing the column.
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

const grants = async (pg: PGlite) =>
  Object.fromEntries(
    (
      await pg.query<{ user_id: string; agent_code_push: unknown }>(
        `SELECT user_id, agent_code_push FROM user_preferences`
      )
    ).rows.map((r) => [r.user_id, r.agent_code_push])
  );

describe("migration 0591 — user_preferences.agent_code_push", () => {
  it("carries a standing grant over, in order, and nothing else", async () => {
    const pg = new PGlite();
    await pg.exec(PRE_0591);
    const grantedAt = "2026-12-20T14:00:00Z";
    const old: Record<string, unknown> = {
      on: { repositories: ["b/two", "a/one"], grantedAt },
      off: null,
      empty: { repositories: [], grantedAt },
      odd: { repositories: "a/one" },
    };
    for (const [id, grant] of Object.entries(old)) {
      await pg.query(
        `INSERT INTO user_preferences (user_id, agent_github_push) VALUES ($1, $2::jsonb)`,
        [id, grant && JSON.stringify(grant)]
      );
    }
    await pg.exec(M0591);
    expect(await grants(pg)).toEqual({
      on: {
        repos: [
          { host: "github.com", repo: "b/two" },
          { host: "github.com", repo: "a/one" },
        ],
        grantedAt,
      },
      off: null,
      empty: null,
      odd: null,
    });
    // Withdrawn since (the door clears both columns): a second run keeps it so.
    await pg.exec(
      `UPDATE user_preferences SET agent_code_push = NULL, agent_github_push = NULL WHERE user_id = 'on'`
    );
    await pg.exec(M0591);
    expect((await grants(pg)).on).toBeNull();
  });

  it("a fresh install has it, and the boot coherence list names it", async () => {
    expect(PRE_0591).not.toBe(PREFS);
    const pg = new PGlite();
    await pg.exec(PREFS);
    expect(await grants(pg)).toEqual({});
    expect(REQUIRED_COLUMNS.filter((c) => c.addedBy === FILE)).toEqual([
      expect.objectContaining({
        table: "user_preferences",
        column: "agent_code_push",
      }),
    ]);
  });
});
