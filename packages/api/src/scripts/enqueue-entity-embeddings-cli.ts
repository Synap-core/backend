/**
 * CLI: re-enqueue an `entity-embedding` job for every live entity with no
 * vector (`enqueueEntityEmbeddings`, `@synap/jobs`; the same logic as
 * `pnpm --filter @synap/jobs index-entities` from a checkout). Operator-
 * triggered only. Run from the deploy directory on the pod host:
 *
 *   ./synap exec backend node dist/scripts/enqueue-entity-embeddings.js
 *       one job per live entity that has no row in entity_vectors
 *   ./synap exec backend node dist/scripts/enqueue-entity-embeddings.js --all
 *       one job per live entity (re-embed everything)
 *
 * Like the checkout script, a run with no argument enqueues (the vector-less
 * entities); any argument other than `--all` prints the usage and exits 2
 * before touching the database or the queue.
 *
 * SHIPPED: an entry of `tsup.provision.config.ts`
 * (`__tripwires__/scripts-are-shipped.test.ts`).
 */

import "dotenv/config";
import { startBoss, stopBoss } from "@synap/events";
import { enqueueEntityEmbeddings } from "@synap/jobs/utils/enqueue-entity-embeddings.js";

const argv = process.argv.slice(2);
if (argv.some((a) => a !== "--all")) {
  console.error("usage: enqueue-entity-embeddings [--all]");
  process.exit(2);
}
const all = argv.includes("--all");

async function main(): Promise<void> {
  await startBoss();
  try {
    const { found, enqueued } = await enqueueEntityEmbeddings({
      all,
      onProgress: (n, total) => console.log(`  enqueued ${n}/${total}`),
    });
    console.log(
      `Enqueued ${enqueued} entity-embedding jobs (${all ? "every live entity" : "live entities with no vector"}: ${found} found).`
    );
    console.log(
      "Watch: SELECT state, count(*) FROM pgboss.job WHERE name='entity-embedding' GROUP BY state;"
    );
  } finally {
    await stopBoss();
  }
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    console.error("[enqueue-entity-embeddings] failed:", error);
    process.exit(1);
  }
);
