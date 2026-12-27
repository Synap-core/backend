/**
 * What the previous release left us is drained for ONE release, then deleted.
 *
 * `PREVIOUS_RELEASE_QUEUES` (workers/previous-release.ts) keeps five replaced
 * queues alive so that a pod that updates loses no waiting job. It must not
 * stay: this fails 30 days after its date, saying what to delete. Until then
 * its queues are created and worked, and never in `RETIRED_QUEUES`, whose
 * queues are deleted at boot with every job in them.
 *
 * Negative controls: put `since` 31 days back and the first case goes red;
 * put one of the names back in `RETIRED_QUEUES` and the second does.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { stripComments } from "../../../../scripts/strip-comments.mjs";
import { DAY_MS } from "@synap-core/types/time";
import { PREVIOUS_RELEASE_QUEUES } from "../workers/previous-release.js";

const { since, maxDays, drains } = PREVIOUS_RELEASE_QUEUES;
const names = Object.keys(drains);
const workersIdx = stripComments(
  readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "..", "workers", "index.ts"),
    "utf8"
  ),
  "ts"
);

describe("the previous release's queues", () => {
  it(`are deleted within ${maxDays} days`, () => {
    expect(maxDays).toBeLessThanOrEqual(30);
    const at = Date.parse(since);
    expect(Number.isNaN(at)).toBe(false);
    const age = Math.floor((Date.now() - at) / DAY_MS);
    expect(
      age,
      `The queues replaced on ${since} are ${age} days old. Every pod has ` +
        `updated by now: delete workers/previous-release.ts as its header ` +
        `says, and move ${names.join(", ")} to RETIRED_QUEUES in ` +
        `workers/index.ts. Never move the date to pass this.`
    ).toBeLessThanOrEqual(maxDays);
  });

  it("are created and worked, and not deleted at boot", () => {
    expect(names).toEqual([
      "connection-sync-approval",
      "interaction-note",
      "dev-loop-observation",
      "hydration-summary-post",
      "cross-thread-notify",
    ]);
    const created =
      /const ALL_QUEUES = \[([\s\S]*?)\n\];/.exec(workersIdx)?.[1] ?? "";
    expect(created).toContain("...Object.keys(PREVIOUS_RELEASE_QUEUES.drains)");
    expect(workersIdx).toContain("await workPreviousReleaseQueues(boss);");
    const retired =
      /const RETIRED_QUEUES: string\[\] = \[([\s\S]*?)\n\];/.exec(
        workersIdx
      )?.[1] ?? "";
    // A retired queue that is there: the scan sees the list.
    expect(retired).toContain('"event-end-cron"');
    for (const name of names) expect(retired).not.toContain(`"${name}"`);
  });
});
