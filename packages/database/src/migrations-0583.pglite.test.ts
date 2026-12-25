/**
 * REAL-POSTGRES (PGlite) test for migration 0583: the sentence a rule was
 * turned off with loses its last run's error text, on the rule and on its
 * notification; any other text is left as it is.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import * as schema from "./schema/index.js";
import { pgliteSchemaDdl } from "../../api/src/__tests__/pglite-ddl.js";

const M0583 = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../migrations/0583_rule_off_sentence_without_cause.sql"
  ),
  "utf8"
);

const LEAD =
  "Turned off automatically after 10 failed runs in a row (it had worked before).";
const WITHOUT = `${LEAD} Open its last run to see why, fix it, then resume the rule.`;
const TEXTS: Array<[string, string]> = [
  [
    `${LEAD} Last failure: Dupin has\nno address. Last failure: again Fix it, then resume the rule.`,
    WITHOUT,
  ],
  // The wording before 5 Oct 2026.
  [
    "Turned off automatically after 10 failed runs and no successes. Last failure: Dupin has no address. Fix the flow, then set this automation back to Active to resume it.",
    "Turned off automatically after 10 failed runs and no successes. Open its last run to see why, fix it, then resume the rule.",
  ],
  [
    `${LEAD} Fix it, then resume the rule.`,
    `${LEAD} Fix it, then resume the rule.`,
  ],
  [
    "Paused: the person it runs for is no longer a member of this space.",
    "Paused: the person it runs for is no longer a member of this space.",
  ],
];

describe("0583: a rule's own sentence carries no run content", () => {
  it("cleans the breakers' sentence only, twice without harm", async () => {
    const pg = new PGlite();
    await pg.exec(pgliteSchemaDdl([schema.automations, schema.notifications]));
    for (const [text] of TEXTS) {
      await pg.query(
        `INSERT INTO automations (id, name, error_message) VALUES ($1, $2, $2)`,
        [randomUUID(), text]
      );
      await pg.query(
        `INSERT INTO notifications (id, type, title, body) VALUES ($1, 'automation.broken', $2, $2)`,
        [randomUUID(), text]
      );
    }
    await pg.query(
      `INSERT INTO notifications (id, type, title, body) VALUES ($1, 'other', 'other', $2)`,
      [randomUUID(), TEXTS[0]![0]]
    );

    await pg.exec(M0583);
    await pg.exec(M0583);

    for (const [text, now] of TEXTS) {
      const rule = await pg.query<{ t: string }>(
        `SELECT error_message AS t FROM automations WHERE name = $1`,
        [text]
      );
      const told = await pg.query<{ t: string }>(
        `SELECT body AS t FROM notifications WHERE title = $1`,
        [text]
      );
      expect([rule.rows[0]!.t, told.rows[0]!.t]).toEqual([now, now]);
    }
    const other = await pg.query<{ t: string }>(
      `SELECT body AS t FROM notifications WHERE type = 'other'`
    );
    expect(other.rows[0]!.t).toBe(TEXTS[0]![0]);
  });
});
