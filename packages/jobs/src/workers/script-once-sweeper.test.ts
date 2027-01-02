/**
 * The script-once sweeper is the TIMER behind the key's erasure: a tick calls
 * the api-side sweeper that ends every script out of time and erases its key,
 * and it is declared as a cron (every minute, one at a time) and as a
 * scheduled-only queue.
 */
import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  SCRIPT_ONCE_SWEEPER_CRON,
  SCRIPT_ONCE_SWEEPER_QUEUE,
  handleScriptOnceSweep,
  registerScriptOnceSweeper,
} from "./script-once-sweeper.js";
import { SCHEDULED_ONLY_QUEUES } from "./work-policy.js";

describe("script-once sweeper", () => {
  it("a tick with no sweeper registered does not throw (it logs loudly and skips)", async () => {
    await expect(handleScriptOnceSweep()).resolves.toBeUndefined();
  });

  it("a tick runs the registered sweeper, and a failing sweeper does not kill the worker", async () => {
    const sweeper = vi.fn(async () => ({ ended: 1, erased: 1 }));
    registerScriptOnceSweeper(sweeper);
    await handleScriptOnceSweep();
    expect(sweeper).toHaveBeenCalledTimes(1);
    registerScriptOnceSweeper(async () => {
      throw new Error("db down");
    });
    await expect(handleScriptOnceSweep()).resolves.toBeUndefined();
  });

  it("is a cron every minute, scheduled once, a worker, and a scheduled-only queue", () => {
    expect(SCRIPT_ONCE_SWEEPER_CRON).toBe("* * * * *");
    expect(SCHEDULED_ONLY_QUEUES.has(SCRIPT_ONCE_SWEEPER_QUEUE)).toBe(true);
    const cron = readFileSync(join(__dirname, "../cron.ts"), "utf8");
    expect(cron).toMatch(
      /scheduleSafe\(\s*boss,\s*SCRIPT_ONCE_SWEEPER_QUEUE,\s*SCRIPT_ONCE_SWEEPER_CRON/
    );
    const workers = readFileSync(join(__dirname, "index.ts"), "utf8");
    expect(workers).toMatch(/boss\.work\(SCRIPT_ONCE_SWEEPER_QUEUE/);
  });

  it("the api fills its slot at boot", () => {
    const boot = readFileSync(
      join(
        __dirname,
        "../../../../apps/api/src/process-role/background-starters.ts"
      ),
      "utf8"
    );
    expect(boot).toContain(
      "registerScriptOnceSweeper(() => api.sweepScriptOnce())"
    );
  });
});
