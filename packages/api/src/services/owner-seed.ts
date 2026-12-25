/**
 * Ask for what the pod seeds for its owner (`seed-for-owner.ts`), from code
 * that must not import it.
 *
 * That module reads `skills/` from disk, and nearly every module reaches the
 * template apply: importing it there, an edited skill file would select nearly
 * every test (`scripts/ci-changes.tripwire.test.ts`). So it hands its function
 * in when it loads, and the package's entry always loads it.
 */
import { createLogger } from "@synap-core/core";

const logger = createLogger({ module: "owner-seed" });

type Seed = (opts?: { onlyIfNever?: boolean }) => Promise<boolean>;
let seed: Seed | null = null;

export function provideOwnerSeed(run: Seed): void {
  seed = run;
}

/**
 * Seed a pod that never was; on any other, only wait for a seed that runs.
 * `true` = the built-in tools are all there. Never throws.
 */
export async function runOwnerSeed(): Promise<boolean> {
  if (!seed) {
    logger.error("The pod's own seed was not loaded: nothing was seeded");
    return false;
  }
  return seed({ onlyIfNever: true });
}
