/**
 * What the start seeds for the pod's owner (`seedForOwner`, @synap/api), also
 * on a pod that has no owner yet.
 *
 * The owner is made by several doors, one of them another process (the
 * create-admin command), so the running pod looks for one: every few seconds
 * until it exists, then it seeds, and stops. No restart is needed. A seed that
 * fails is tried again, less and less often.
 */
import { createLogger } from "@synap-core/core";

const logger = createLogger({ module: "owner-seeds" });

const LOOK_EVERY_MS = 3_000;
const RETRY_AT_MOST_MS = 300_000;

export interface OwnerSeedsDeps {
  /** The pod's owner, or null while it has none. */
  owner: () => Promise<string | null>;
  /** Seeds what needs an owner; `false` = its built-in tools are not all there. */
  seed: () => Promise<boolean>;
}

/** Seed now; when that cannot be done yet, watch for the owner in the background. */
export async function seedForOwnerAtStart(deps: OwnerSeedsDeps): Promise<void> {
  if (!(await deps.seed())) watchForOwner(deps);
}

function watchForOwner(deps: OwnerSeedsDeps): void {
  let retryIn = LOOK_EVERY_MS;
  const again = (ms: number) => {
    setTimeout(() => void look(), ms).unref();
  };
  const look = async () => {
    try {
      if (!(await deps.owner())) return again(LOOK_EVERY_MS);
      if (await deps.seed()) {
        logger.info("The pod has an owner: its built-in tools are ready");
        return;
      }
    } catch (err) {
      logger.warn({ err }, "Seeding for the pod's owner failed; tried again");
    }
    retryIn = Math.min(retryIn * 2, RETRY_AT_MOST_MS);
    again(retryIn);
  };
  again(LOOK_EVERY_MS);
}
