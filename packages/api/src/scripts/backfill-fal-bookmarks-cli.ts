/**
 * CLI: hold, as pod files, the fal images a space still keeps as bookmarks of
 * fal's CDN (`backfillFalBookmarkMedia`, design "one door for outside media"
 * a16285af, phase 6). Operator-triggered only: nothing runs it on boot. Run
 * from the deploy directory on the pod host (DATABASE_URL and the storage are
 * already set in the container; `synap exec` runs it there):
 *
 *   ./synap exec backend node dist/scripts/backfill-fal-bookmarks.js --workspace <space id>
 *       DRY RUN (default): counts and probes, writes nothing
 *   ./synap exec backend node dist/scripts/backfill-fal-bookmarks.js --workspace <space id> --apply [--limit <n>]
 *       holds each unprocessed bookmark's image through the one door
 *
 * SHIPPED: this file is an entry of `tsup.provision.config.ts` (the image
 * carries only `dist/scripts`, built from it); the
 * `__tripwires__/scripts-are-shipped.test.ts` tripwire fails when a CLI here
 * is not one.
 *
 * `--workspace` is required (one space at a time, never all of them).
 * `--limit` caps the bookmarks one run looks at (default 200); run again to
 * continue: processed bookmarks are marked and skipped. Read the dry run
 * first. The bookmarks are kept.
 *
 * QUEUE: an apply starts the pg-boss queue before it writes and stops it when
 * it ends: each file it creates queues its embedding and search jobs, and a
 * pg-boss that was never started fails every send (finding 838195e4: the
 * first real run left 9 files with no embedding). A dry run writes nothing and
 * starts no queue. Exit codes: 0 done, 1 failed, 2 bad arguments, 3 stopped
 * early (`Stopped early: …`, run again once it is fixed).
 */

import "dotenv/config";
import { startBoss, stopBoss } from "@synap/events";
import { isUuid } from "@synap-core/types/property-render";
import {
  backfillFalBookmarkMedia,
  FAL_BOOKMARK_BACKFILL_RUN_CEILING,
} from "../services/media-copy/backfill-fal-bookmark-media.js";

function arg(name: string): string | undefined {
  const argv = process.argv.slice(2);
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

const argv = process.argv.slice(2);
const apply = argv.includes("--apply");
const workspaceId = arg("--workspace");
const limitRaw = arg("--limit");
const limit = limitRaw === undefined ? undefined : Number(limitRaw);

async function main(): Promise<number> {
  // The arguments are checked before any database or queue work.
  if (!workspaceId || !isUuid(workspaceId)) {
    console.error(
      "usage: backfill-fal-bookmarks --workspace <space id> [--apply] [--limit <n>]"
    );
    return 2;
  }
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
    console.error("--limit takes a whole number of bookmarks, 1 or more");
    return 2;
  }

  if (apply) await startBoss();
  try {
    const r = await backfillFalBookmarkMedia({
      workspaceId,
      apply,
      ...(limit !== undefined ? { limit } : {}),
    });
    console.log(
      `fal image bookmarks in space ${r.workspaceId}: ${r.inSpace.total} — ${apply ? "APPLY" : "DRY RUN (no writes)"}`
    );
    console.log(
      `  by earlier runs: ${
        Object.entries(r.inSpace.byState)
          .map(([state, n]) => `${state} ${n}`)
          .join(", ") || "none"
      }`
    );
    console.log(`  in other spaces or none (not this run's): ${r.elsewhere}`);
    console.log(
      `Looked at now: ${r.scanned} (linked to a post: ${r.withPost}); not reached (run again): ${r.notReached}` +
        (limit !== undefined && limit > FAL_BOOKMARK_BACKFILL_RUN_CEILING
          ? ` — --limit capped at ${FAL_BOOKMARK_BACKFILL_RUN_CEILING}`
          : "")
    );
    for (const [outcome, slot] of Object.entries(r.outcomes)) {
      if (!slot) continue;
      console.log(`  ${outcome}: ${slot.count}`);
      for (const s of slot.sample) {
        const parts = [
          `bookmark ${s.bookmarkId}`,
          s.fileEntityId ? `file ${s.fileEntityId}` : "",
          s.proposalId ? `proposal ${s.proposalId}` : "",
          s.reason ? `reason ${s.reason}` : "",
          s.links?.length
            ? `posts ${s.links.map((l) => `${l.target}:${l.state}`).join(" ")}`
            : "",
        ].filter(Boolean);
        console.log(`    ${parts.join(", ")}`);
      }
    }
    if (r.stopped) {
      console.log(`Stopped early: ${r.stopped} (run again once it is fixed)`);
      return 3;
    }
    return 0;
  } finally {
    if (apply) await stopBoss();
  }
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    console.error("[backfill-fal-bookmarks] failed:", error);
    process.exit(1);
  }
);
