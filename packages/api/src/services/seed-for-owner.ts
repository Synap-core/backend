/**
 * What the pod seeds for its owner: the built-in tools (`entity.query`, …),
 * Synap's own skills, the capture agent and the Import playbook.
 *
 * Each belongs to the pod's owner, so a pod that has none yet cannot have
 * them. Three moments call this ONE function: the start; the moment a pod
 * that started without an owner has one (`seedForOwnerAtStart`, apps/api); and an
 * install that needs a built-in tool before either (`missingBuiltInVerbs`).
 * They used to be seeded only by a start, so on a new pod an install dropped
 * every automation that runs a built-in tool until somebody restarted it.
 *
 * Idempotent, and one at a time across processes: a second caller waits, then
 * finds it done. Never throws.
 */
import { createLogger } from "@synap-core/core";
import { withAdvisoryLock } from "@synap/database";

import {
  anyBuiltInVerb,
  builtInVerbsReady,
  ensureSynapCoreCapability,
} from "./capabilities/ensure-synap-core.js";
import { ensureSystemSkills } from "./capabilities/ensure-system-skills.js";
import { ensureCaptureAgent } from "./capture-agent/ensure-capture-agent.js";
import { ensureImportPlaybookSafely } from "./import/import-playbook.js";
import { provideOwnerSeed } from "./owner-seed.js";

const logger = createLogger({ module: "seed-for-owner" });

/**
 * `true` = the built-in tools are all there. `onlyIfNever` (an install): seed
 * only a pod that has none of them at all. Where one is missing beside others,
 * somebody may have removed it, and an install is no reason to bring it back.
 * Asked under the lock, so an install beside a running seed waits for it.
 */
export async function seedForOwner(
  opts: { onlyIfNever?: boolean } = {}
): Promise<boolean> {
  try {
    return await withAdvisoryLock("synap:seed", "for-owner", async () => {
      if (opts.onlyIfNever && (await anyBuiltInVerb()))
        return builtInVerbsReady();
      // Each logs its own failure and never stops the next one.
      await ensureSynapCoreCapability();
      await ensureSystemSkills();
      await ensureCaptureAgent();
      await ensureImportPlaybookSafely();
      return builtInVerbsReady();
    });
  } catch (err) {
    logger.warn({ err }, "What the pod seeds for its owner was not all seeded");
    return false;
  }
}

provideOwnerSeed(seedForOwner);
