/**
 * REAL-POSTGRES (PGlite) test for migration 0464: a cron automation stored
 * with no zone (or a blank one) was read in UTC, and is stamped "UTC" so the
 * owner's-zone default (decision 4dd3094e) never moves its hour. A zone it
 * names, a config that is not an object, and every other trigger type are
 * kept as they are.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";

const HERE = dirname(fileURLToPath(import.meta.url));
const M0464 = readFileSync(
  resolve(HERE, "../migrations/0464_cron_names_its_timezone.sql"),
  "utf8"
);

const ROWS: Array<{
  id: string;
  triggerType: string;
  status: string;
  config: Record<string, unknown> | null;
}> = [
  {
    id: "no-zone",
    triggerType: "cron",
    status: "active",
    config: { expression: "50 6 * * *" },
  },
  {
    id: "blank-zone",
    triggerType: "cron",
    status: "paused",
    config: { expression: "50 6 * * *", timezone: " " },
  },
  {
    id: "null-zone",
    triggerType: "cron",
    status: "draft",
    config: { expression: "50 6 * * *", timezone: null },
  },
  {
    // Not an object: concatenating a zone would turn it into an array.
    id: "json-null",
    triggerType: "cron",
    status: "error",
    config: null,
  },
  {
    id: "paris",
    triggerType: "cron",
    status: "active",
    config: { expression: "50 6 * * *", timezone: "Europe/Paris" },
  },
  {
    id: "event",
    triggerType: "event",
    status: "active",
    config: { eventPattern: "entity.create.completed" },
  },
];

let pg: PGlite;

async function configs(): Promise<
  Record<string, Record<string, unknown> | null>
> {
  const res = await pg.query<{
    id: string;
    trigger_config: Record<string, unknown> | null;
  }>(`SELECT id, trigger_config FROM automations ORDER BY id`);
  return Object.fromEntries(res.rows.map((r) => [r.id, r.trigger_config]));
}

beforeAll(async () => {
  pg = new PGlite();
  // The columns the migration reads and writes, as they stand on main.
  await pg.exec(`
    CREATE TABLE automations (
      id text PRIMARY KEY,
      trigger_type text NOT NULL,
      trigger_config jsonb NOT NULL DEFAULT '{}'::jsonb,
      status text NOT NULL
    );
  `);
  for (const r of ROWS) {
    await pg.query(
      `INSERT INTO automations (id, trigger_type, trigger_config, status)
       VALUES ($1, $2, $3::jsonb, $4)`,
      [r.id, r.triggerType, JSON.stringify(r.config), r.status]
    );
  }
});

afterAll(async () => {
  await pg.close();
});

const AFTER = {
  "blank-zone": { expression: "50 6 * * *", timezone: "UTC" },
  event: { eventPattern: "entity.create.completed" },
  "json-null": null,
  "no-zone": { expression: "50 6 * * *", timezone: "UTC" },
  "null-zone": { expression: "50 6 * * *", timezone: "UTC" },
  paris: { expression: "50 6 * * *", timezone: "Europe/Paris" },
};

describe("0464 — a stored cron automation names the zone it was read in", () => {
  it("stamps UTC on a cron row with no zone, and keeps every other row", async () => {
    await pg.exec(M0464);
    expect(await configs()).toEqual(AFTER);
  });

  it("runs twice with the same result", async () => {
    await pg.exec(M0464);
    expect(await configs()).toEqual(AFTER);
  });
});
