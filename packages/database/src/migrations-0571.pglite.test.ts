/**
 * REAL-POSTGRES (PGlite) test for migration 0571 — a grade keeps what it
 * graded (`session_evaluations.criterion`). A booted pod (the column added
 * twice, a grade already there) and a fresh install (the baseline's own table)
 * hold the same column, and the boot check asks for it.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { sessionEvaluations } from "./schema/session-evaluations.js";
import { ddlFor } from "./services/lifecycle/__tests__/lifecycle-pglite.js";
import { REQUIRED_COLUMNS } from "./utils/schema-coherence.js";

const read = (file: string) =>
  readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), "../migrations", file),
    "utf8"
  );
const M0571 = read("0571_session_evaluations_criterion.sql");

describe("0571 — a grade keeps what it graded", () => {
  it("adds a nullable column, twice without harm, and leaves an older grade as it was", async () => {
    const pg = new PGlite();
    await pg.exec(
      ddlFor(sessionEvaluations) +
        `ALTER TABLE "session_evaluations" DROP COLUMN "criterion";
         INSERT INTO "session_evaluations" (session_id, user_id, criterion_key, verdict, evaluator_kind)
         VALUES (gen_random_uuid(), 'u', 'cov', 'pass', 'evidence');`
    );
    await pg.exec(M0571);
    await pg.exec(M0571);
    const { rows } = await pg.query(
      `SELECT criterion_key, verdict, criterion FROM session_evaluations`
    );
    expect(rows).toEqual([
      { criterion_key: "cov", verdict: "pass", criterion: null },
    ]);
  });

  it("the baseline and the boot check hold it too", () => {
    const baseline = read("0000_baseline_schema.sql");
    const at = baseline.indexOf(
      'CREATE TABLE IF NOT EXISTS "session_evaluations" ('
    );
    expect(at).toBeGreaterThan(0);
    expect(baseline.slice(at, baseline.indexOf(");", at))).toMatch(
      /"criterion"\s+jsonb/
    );
    expect(REQUIRED_COLUMNS).toContainEqual(
      expect.objectContaining({
        table: "session_evaluations",
        column: "criterion",
      })
    );
  });
});
