/**
 * REAL-POSTGRES (PGlite) test for migration 0494: a `starter` row whose
 * automation's stored flow no longer names its playbook is removed (a lost
 * race or a template overwrite left it before every flow write healed by the
 * table):
 *   - a starter row its flow names (an upper-cased, padded id too) stays;
 *   - a starter row its flow no longer names goes;
 *   - a starter row of an automation that is gone goes;
 *   - a row of another role stays, named by the flow or not;
 *   - re-running changes nothing.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";

const HERE = dirname(fileURLToPath(import.meta.url));
const M0494 = readFileSync(
  resolve(HERE, "../migrations/0494_playbook_run_starters_heal.sql"),
  "utf8"
);

const PB1 = "11111111-1111-4111-8111-111111111111";
const PB2 = "22222222-2222-4222-8222-222222222222";
const PB3 = "33333333-3333-4333-8333-333333333333";
const A = "a1111111-1111-4111-8111-111111111111";
const GONE = "a2222222-2222-4222-8222-222222222222";

let pg: PGlite;
beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(`
    CREATE TABLE "automations" ("id" uuid PRIMARY KEY, "flow_definition" jsonb NOT NULL);
    CREATE TABLE "playbook_automations" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "playbook_id" uuid NOT NULL,
      "automation_id" uuid NOT NULL,
      "role" text
    );
  `);
  // A's flow starts PB1 (written upper-cased and padded).
  await pg.query(`INSERT INTO automations VALUES ($1, $2::jsonb)`, [
    A,
    JSON.stringify({
      nodes: [
        {
          id: "n",
          type: "playbook_run",
          data: { playbookId: ` ${PB1.toUpperCase()} ` },
        },
      ],
      edges: [],
    }),
  ]);
  await pg.query(
    `INSERT INTO playbook_automations (playbook_id, automation_id, role) VALUES
      ($1, $4, 'starter'),   -- named: stays
      ($2, $4, 'starter'),   -- no longer named: goes
      ($3, $4, 'activator'), -- another role: stays
      ($1, $5, 'starter'),   -- its automation is gone: goes
      ($2, $5, NULL)         -- another role (none): stays`,
    [PB1, PB2, PB3, A, GONE]
  );
  await pg.exec(M0494);
});
afterAll(async () => {
  await pg.close();
});

const rows = async () =>
  (
    await pg.query<{
      playbook_id: string;
      automation_id: string;
      role: string | null;
    }>(
      `SELECT playbook_id, automation_id, role FROM playbook_automations
        ORDER BY automation_id, playbook_id`
    )
  ).rows;

const EXPECTED = [
  { playbook_id: PB1, automation_id: A, role: "starter" },
  { playbook_id: PB3, automation_id: A, role: "activator" },
  { playbook_id: PB2, automation_id: GONE, role: null },
];

describe("migration 0494: stray starter rows", () => {
  it("removes the starter rows the stored flow no longer names, and nothing else", async () => {
    expect(await rows()).toEqual(EXPECTED);
  });

  it("re-running changes nothing", async () => {
    await pg.exec(M0494);
    expect(await rows()).toEqual(EXPECTED);
  });
});
