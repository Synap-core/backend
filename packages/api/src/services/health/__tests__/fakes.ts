/**
 * Test helpers for pod health: fake metric definitions (no SQL), and a
 * PGlite database carrying `health_snapshots` exactly as migration 0476
 * creates it (its SQL file, not a DDL rebuilt from the schema).
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "@synap/database/schema";
import type { db as DatabaseHandle } from "@synap/database";
import type {
  HealthSectionKey,
  MetricCadence,
  MetricContext,
  MetricDefinition,
  MetricValue,
} from "../metrics/types.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const M0476 = readFileSync(
  resolve(HERE, "../../../../../database/migrations/0476_health_snapshots.sql"),
  "utf8"
);

export async function snapshotDb(): Promise<{
  client: PGlite;
  database: typeof DatabaseHandle;
}> {
  const client = new PGlite();
  await client.exec(M0476);
  const database = drizzle(client, {
    schema,
  }) as unknown as typeof DatabaseHandle;
  return { client, database };
}

export function fakeMetric(
  over: Partial<MetricDefinition> & {
    key: `${HealthSectionKey}.${string}`;
    value?: MetricValue | (() => Promise<MetricValue>);
    cadence?: MetricCadence;
  }
): MetricDefinition & { reads: Date[] } {
  const reads: Date[] = [];
  const { value, ...rest } = over;
  const section = over.key.split(".")[0] as HealthSectionKey;
  return {
    section,
    label: `Metric ${over.key}`,
    unit: "count",
    cadence: "live",
    windowDays: 7,
    subject: "session",
    async read(ctx: MetricContext) {
      reads.push(ctx.now);
      if (typeof value === "function") return value();
      return value ?? { value: 1, mark: "ok", reason: "One." };
    },
    ...rest,
    reads,
  };
}
