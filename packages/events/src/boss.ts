/**
 * pg-boss Client
 *
 * Postgres-native job queue that replaces Inngest.
 * Uses the same DATABASE_URL as the rest of the app.
 * All tables are created in the "pgboss" schema automatically.
 */

import PgBoss from "pg-boss";
import { createLogger } from "@synap-core/core";
import { applyArrivalNotify } from "./job-arrival.js";
import { parseProcessRole, pgBossProcessOptions } from "./process-role.js";

const logger = createLogger({ module: "pg-boss" });

// Use globalThis to share the singleton across pnpm module instances.
// pnpm can create multiple copies of @synap/events when packages resolve
// peer dependencies differently, giving each copy its own module-level
// _boss variable. Storing on globalThis ensures all copies share one instance.
/** The schema pg-boss keeps its tables in. */
export const PGBOSS_SCHEMA = "pgboss";

const GLOBAL_KEY = "__synap_pg_boss__";

function getGlobal(): PgBoss | null {
  return (
    ((globalThis as Record<string, unknown>)[GLOBAL_KEY] as PgBoss | null) ??
    null
  );
}

function setGlobal(boss: PgBoss | null): void {
  (globalThis as Record<string, unknown>)[GLOBAL_KEY] = boss;
}

// pg-boss's OWN pool (a `pg.Pool`, separate from the Drizzle pool in
// @synap/database client-pg.ts). Unset, pg-pool caps it at 10; it is named
// here so the pod's Postgres connection budget (client-pg.ts) can count it,
// and so the update canary can run with a smaller one (docker-compose.yml).
const DEFAULT_PGBOSS_POOL_SIZE = 10;

export function pgBossPoolSize(raw = process.env.PGBOSS_POOL_SIZE): number {
  const n = parseInt(raw || "", 10);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_PGBOSS_POOL_SIZE;
}

function createBoss(): PgBoss {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL is required for pg-boss");
  }

  const boss = new PgBoss({
    connectionString,
    // pg-boss 10 hands its config to `new pg.Pool(config)` (src/db.js).
    max: pgBossPoolSize(),
    // The API of a split pod (SYNAP_PROCESS_ROLE=api) only sends: no
    // maintenance and no cron clock, which the worker process runs. Read here
    // because the instance is built at import (`boss` below), before any boot
    // code could pass options; an invalid role throws, as the boot does.
    ...pgBossProcessOptions(parseProcessRole()),
    schema: PGBOSS_SCHEMA,
    // No state monitor (finding 95a2b0fb): `monitorStateIntervalSeconds` only
    // makes pg-boss run `SELECT … FROM pgboss.job GROUP BY rollup(name),
    // rollup(state)` (a scan of every job row, 246 ms on the live pod, 13k
    // times since 27 Nov) to emit a `monitor-states` event nothing here
    // listens to. Left unset, pg-boss starts no monitor (src/index.js).
    // Polling is per worker: packages/jobs/src/workers/work-policy.ts.
    // Archive completed jobs after 7 days
    archiveCompletedAfterSeconds: 7 * 24 * 60 * 60,
    // Delete archived jobs after 7 days (decision ce5fb987, 2026-11-27): at
    // 30 days `pgboss.archive` held 1.46M rows, 1.4 GB, 31% of the pod's
    // database, copied by every nightly backup. Nothing reads the archive.
    // A finished job stays 7 days in `pgboss.job`, then 7 in the archive.
    deleteAfterSeconds: 7 * 24 * 60 * 60,
    // Retry failed jobs up to 3 times
    retryLimit: 3,
    retryDelay: 5,
    retryBackoff: true,
  });
  // Every send path of every process pushes its job's arrival (step 6, D5).
  applyArrivalNotify(boss);
  return boss;
}

/**
 * Get the pg-boss singleton instance.
 * Creates if not yet initialized but does NOT start it.
 */
export function getBoss(): PgBoss {
  let boss = getGlobal();
  if (!boss) {
    boss = createBoss();
    setGlobal(boss);
  }
  return boss;
}

/**
 * Start the pg-boss worker. Must be called once on server startup.
 */
export async function startBoss(): Promise<void> {
  const boss = getBoss();
  await boss.start();
  logger.info("pg-boss started");
}

/**
 * Stop the pg-boss worker gracefully. Call on server shutdown.
 */
export async function stopBoss(): Promise<void> {
  const boss = getGlobal();
  if (boss) {
    await boss.stop({ graceful: true, timeout: 10_000 });
    logger.info("pg-boss stopped");
    setGlobal(null);
  }
}

// Default export for convenience
export const boss = getBoss();
