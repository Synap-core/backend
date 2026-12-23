/**
 * CLI: grade old playbook runs, one capped batch at a time
 * (`services/focus-sessions/old-run-batch.ts`). Operator-triggered only. Run
 * from the deploy directory on the pod host:
 *
 *   ./synap exec backend node dist/scripts/grade-old-runs.js            DRY RUN (default): what is left, what one batch takes
 *   ./synap exec backend node dist/scripts/grade-old-runs.js --start    queue one batch (refused while one is unfinished)
 *   ./synap exec backend node dist/scripts/grade-old-runs.js --stop     cancel what still waits
 *
 * Any other argument prints the usage and exits 2 before any work.
 */

import "dotenv/config";
import { startBoss, stopBoss } from "@synap/events";
import { backfillQueue } from "@synap/jobs/workers/ended-run-grade-worker.js";
import {
  planOldRunBatch,
  startOldRunBatch,
  type OldRunPlan,
} from "../services/focus-sessions/old-run-batch.js";

const argv = process.argv.slice(2);
if (argv.length > 1 || argv.some((a) => a !== "--start" && a !== "--stop")) {
  console.error("usage: grade-old-runs [--start | --stop]");
  process.exit(2);
}

const say = ({ total, batch }: OldRunPlan, verb: string) =>
  console.log(
    `Old runs to grade: ${total.runs} (${total.criteria} criteria). ${verb}: ${batch.sessionIds.length} runs, ${batch.criteria} criteria, so at most ${batch.criteria} AI judge requests.`
  );

async function main(): Promise<void> {
  if (argv.length === 0) {
    say(await planOldRunBatch(), "DRY RUN, one batch would take");
    return;
  }
  await startBoss();
  try {
    if (argv[0] === "--stop") {
      console.log(`Cancelled: ${await backfillQueue.stop()} waiting runs.`);
      return;
    }
    const res = await startOldRunBatch();
    if (res.status === "busy") {
      console.log(
        `Not started: ${res.unfinished} runs of the last batch are not finished.`
      );
      return;
    }
    say(res.plan, "Queued");
  } finally {
    await stopBoss();
  }
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    console.error("[grade-old-runs] failed:", error);
    process.exit(1);
  }
);
