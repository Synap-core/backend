/**
 * REAL-POSTGRES (PGlite) test for migration 0577: an inbound source can belong
 * to a service (`webhook_subscriptions.service`) and a delivery keeps what it
 * became (`inbound_deliveries.arrival`). Additive and idempotent; a fresh
 * install gets both from the baseline; the coherence list names both.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { webhookSubscriptions } from "./schema/webhook_subscriptions.js";
import { inboundDeliveries } from "./schema/inbound-deliveries.js";
import { workspaces } from "./schema/workspaces.js";
import { apiKeys } from "./schema/api-keys.js";
import { ddlFor } from "./services/lifecycle/__tests__/lifecycle-pglite.js";
import { REQUIRED_COLUMNS } from "./utils/schema-coherence.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (file: string) =>
  readFileSync(resolve(HERE, "../migrations", file), "utf8");
const M0577 = read("0577_inbound_source_service.sql");
const BASELINE = read("0000_baseline_schema.sql");

/** The two tables as 0575 left them: today's columns, minus the new two. */
const BEFORE =
  ddlFor(workspaces) +
  ddlFor(apiKeys) +
  ddlFor(webhookSubscriptions) +
  ddlFor(inboundDeliveries) +
  `ALTER TABLE "webhook_subscriptions" DROP COLUMN "service";
   ALTER TABLE "inbound_deliveries" DROP COLUMN "arrival";`;

const columns = async (pg: PGlite, table: string) =>
  (
    await pg.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_name = $1`,
      [table]
    )
  ).rows.map((r) => r.column_name);

describe("migration 0577: inbound source service and delivery arrival", () => {
  it("adds both columns, and a second run changes nothing", async () => {
    const pg = new PGlite();
    await pg.exec(BEFORE);
    expect(await columns(pg, "webhook_subscriptions")).not.toContain("service");
    expect(await columns(pg, "inbound_deliveries")).not.toContain("arrival");
    await pg.exec(M0577);
    await pg.exec(M0577);
    expect(await columns(pg, "webhook_subscriptions")).toContain("service");
    expect(await columns(pg, "inbound_deliveries")).toContain("arrival");
  });

  it("the baseline and the coherence list carry both (non-vacuous)", () => {
    expect(BASELINE).toMatch(
      /ALTER TABLE "webhook_subscriptions" ADD COLUMN IF NOT EXISTS "service" text;/
    );
    expect(BASELINE).toMatch(
      /ALTER TABLE "inbound_deliveries" ADD COLUMN IF NOT EXISTS "arrival" jsonb;/
    );
    for (const [table, column] of [
      ["webhook_subscriptions", "service"],
      ["inbound_deliveries", "arrival"],
    ]) {
      expect(
        REQUIRED_COLUMNS.some((c) => c.table === table && c.column === column)
      ).toBe(true);
    }
  });
});
