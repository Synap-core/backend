/**
 * REAL-POSTGRES (PGlite) test for migration 0489: an automation whose own flow
 * starts a playbook (a `playbook_run` node with `data.playbookId`) gets its
 * `playbook_automations` row, role `starter`, so the Process read lists it
 * under the playbook (automation cd806df5 was "outside any process"):
 *   - one row per (playbook, automation), two nodes for one playbook included;
 *   - a by-name node, a malformed id, an id naming no playbook: no row;
 *   - an archived automation: no row;
 *   - a pair already in the table keeps its row and role (an activator's);
 *   - a flow with no node array is skipped, not an error;
 *   - re-running changes nothing.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";

const HERE = dirname(fileURLToPath(import.meta.url));
const M0489 = readFileSync(
  resolve(HERE, "../migrations/0489_playbook_run_starters.sql"),
  "utf8"
);

const PB1 = "11111111-1111-4111-8111-111111111111";
const PB2 = "22222222-2222-4222-8222-222222222222";
const PB_GONE = "33333333-3333-4333-8333-333333333333";
const A_RUNS = "a1111111-1111-4111-8111-111111111111";
const A_ARCHIVED = "a2222222-2222-4222-8222-222222222222";
const A_ACTIVATOR = "a3333333-3333-4333-8333-333333333333";
const A_ODD = "a4444444-4444-4444-8444-444444444444";
const A_NONE = "a5555555-5555-4555-8555-555555555555";

const node = (data: Record<string, unknown>, type = "playbook_run") => ({
  id: "n",
  type,
  data,
});
const flow = (...nodes: unknown[]) => JSON.stringify({ nodes, edges: [] });

let pg: PGlite;
beforeAll(async () => {
  pg = new PGlite();
  // The tables as they stand before 0489 (the columns it reads and writes).
  await pg.exec(`
    CREATE TABLE "automations" (
      "id" uuid PRIMARY KEY,
      "status" text NOT NULL,
      "flow_definition" jsonb NOT NULL
    );
    CREATE TABLE "playbooks" ("id" uuid PRIMARY KEY);
    CREATE TABLE "playbook_automations" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "playbook_id" uuid NOT NULL,
      "automation_id" uuid NOT NULL,
      "role" text,
      "sort_order" integer,
      "created_at" timestamptz NOT NULL DEFAULT now(),
      "updated_at" timestamptz NOT NULL DEFAULT now()
    );
    CREATE UNIQUE INDEX "idx_playbook_automations_unique"
      ON "playbook_automations" ("playbook_id", "automation_id");
    INSERT INTO "playbooks" VALUES ('${PB1}'), ('${PB2}');
  `);
  const insert = (id: string, status: string, f: string) =>
    pg.query(
      `INSERT INTO automations (id, status, flow_definition) VALUES ($1, $2, $3::jsonb)`,
      [id, status, f]
    );
  // Starts PB1 twice (one row), PB2 with an upper-cased padded id, and names
  // a playbook by name only, a gone playbook and a malformed id (no rows).
  await insert(
    A_RUNS,
    "active",
    flow(
      node({ playbookId: PB1 }),
      node({ playbookId: PB1 }),
      node({ playbookId: ` ${PB2.toUpperCase()} ` }),
      node({ playbookName: "Relancer" }),
      node({ playbookId: PB_GONE }),
      node({ playbookId: "not-a-uuid" }),
      node({ playbookId: PB2 }, "skill")
    )
  );
  await insert(A_ARCHIVED, "archived", flow(node({ playbookId: PB1 })));
  await insert(A_ACTIVATOR, "active", flow(node({ playbookId: PB1 })));
  await insert(A_ODD, "draft", JSON.stringify({ nodes: "oops" }));
  await insert(A_NONE, "active", flow(node({ playbookId: PB2 }, "skill")));
  await pg.query(
    `INSERT INTO playbook_automations (playbook_id, automation_id, role) VALUES ($1, $2, 'activator')`,
    [PB1, A_ACTIVATOR]
  );
  await pg.exec(M0489);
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
  { playbook_id: PB1, automation_id: A_RUNS, role: "starter" },
  { playbook_id: PB2, automation_id: A_RUNS, role: "starter" },
  { playbook_id: PB1, automation_id: A_ACTIVATOR, role: "activator" },
];

describe("migration 0489: playbook_run starters", () => {
  it("writes one starter row per playbook a live automation's flow starts by id, and keeps an existing row's role", async () => {
    expect(await rows()).toEqual(EXPECTED);
  });

  it("re-running changes nothing", async () => {
    await pg.exec(M0489);
    expect(await rows()).toEqual(EXPECTED);
  });
});
