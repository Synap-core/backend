/**
 * ONE SWEEPER (push plan step 7, decision D4): hold-resume's duplicate run is
 * retired. A date hold is ONE Wait; the only schedule over Waits and holds is
 * the waits sweeper. A schedule of the hold-resume queue brings back a second
 * run of the same hold; a boot that does not drop the old schedule leaves it
 * running in pg-boss's table after the code is gone.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const cron = readFileSync(join(here, "..", "cron.ts"), "utf8");

describe("one waits sweeper", () => {
  it("never schedules the hold-resume queue", () => {
    expect(cron).not.toMatch(/scheduleSafe\(\s*boss,\s*HOLD_RESUME_QUEUE/);
    expect(cron).not.toMatch(/HOLD_RESUME_CRON/);
  });

  it("drops the hold-resume schedule an older boot left in pg-boss", () => {
    expect(cron).toMatch(/boss\.unschedule\(HOLD_RESUME_QUEUE\)/);
  });

  it("schedules the waits sweeper, every 5 minutes", () => {
    expect(cron).toMatch(/scheduleSafe\(boss, WAITS_QUEUE, WAITS_TICK_CRON/);
    const waits = readFileSync(join(here, "..", "workers", "waits.ts"), "utf8");
    expect(waits).toMatch(/WAITS_TICK_CRON = "\*\/5 \* \* \* \*"/);
  });
});
