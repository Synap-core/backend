/**
 * Backfill Entity Embeddings
 *
 * Enqueues an `entity-embedding` job for every live entity that has no row
 * in `entity_vectors`, through the canonical pg-boss queue — the same one
 * door the per-entity CRUD reactors use. The worker owns text building
 * (title + preview + properties + facets), the IS call, and the upsert;
 * this script never talks to the IS directly.
 *
 * Recovery tool for provider outages: failed pg-boss jobs exhaust their
 * retries and never self-heal, so re-running this after the embedding
 * provider is restored re-enqueues exactly the entities left vector-less.
 *
 * The logic is `enqueueEntityEmbeddings` (utils), shared with the pod image's
 * `node dist/scripts/enqueue-entity-embeddings.js` (`@synap/api`).
 *
 * Usage:
 *   pnpm --filter @synap/jobs index-entities            # only vector-less entities
 *   pnpm --filter @synap/jobs index-entities -- --all   # re-embed everything
 */

import { startBoss, stopBoss } from "@synap/events";
import { enqueueEntityEmbeddings } from "../utils/enqueue-entity-embeddings.js";

async function indexExistingEntities() {
  const reembedAll = process.argv.includes("--all");
  console.log(
    `🚀 Enqueueing embedding jobs for ${reembedAll ? "ALL live" : "vector-less"} entities...`
  );

  await startBoss();
  try {
    const { found, enqueued } = await enqueueEntityEmbeddings({
      all: reembedAll,
      onProgress: (n, total) => console.log(`✅ Enqueued ${n}/${total}`),
    });
    console.log(`📊 Found ${found} entities to enqueue`);
    console.log(`\n🎉 Enqueued ${enqueued} embedding jobs.`);
    console.log(
      "Watch progress: SELECT state, count(*) FROM pgboss.job WHERE name='entity-embedding' GROUP BY state;"
    );
  } finally {
    await stopBoss();
  }
}

// Run if called directly
if (import.meta.url === `file://${process.argv[1]}`) {
  indexExistingEntities()
    .then(() => {
      console.log("\n✨ Done!");
      process.exit(0);
    })
    .catch((error) => {
      console.error("\n💥 Fatal error:", error);
      process.exit(1);
    });
}

export { indexExistingEntities };
