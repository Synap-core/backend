/**
 * The move of inbound webhooks' signing secrets into the vault
 * (`moveLegacyInboundSecrets`, @synap/api) runs once this version is the one
 * that serves, and no update can put the previous version back by itself.
 *
 * The previous version reads the plain column, which the move empties. So it
 * never runs in the update's canary, and it waits while the host's update
 * engine is at work: `deploy/state/update-run` is there from the engine's
 * first step until it records an outcome, after its last check or after its
 * rollback (`synap`, `_ue_phase` and `_ue_record`). A process that waits
 * looks again every minute; no restart is needed.
 */
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { createLogger } from "@synap-core/core";
import { DAY_MS } from "@synap-core/types/time";
import { podStateDir } from "../status/pod-data-status.js";

const logger = createLogger({ module: "move-webhook-secrets" });

const LOOK_EVERY_MS = 60_000;
/**
 * The engine rewrites its run file at every phase, and none lasts this long:
 * an older file was left by an engine that was killed, and rolls nothing back.
 */
export const UPDATE_RUN_STALE_MS = DAY_MS;

export type ServingState = "serving" | "updating" | "canary";

/** Is this process the serving version, for good? Throws when it cannot tell. */
export async function readServingState(
  env: Record<string, string | undefined> = process.env,
  stateDir: string = podStateDir(),
  now: number = Date.now()
): Promise<ServingState> {
  // Set by docker-compose.yml on `backend-canary` only.
  if (env.SYNAP_UPDATE_CANARY === "1") return "canary";
  try {
    const { mtimeMs } = await stat(join(stateDir, "update-run"));
    return now - mtimeMs < UPDATE_RUN_STALE_MS ? "updating" : "serving";
  } catch (err) {
    // No update runs, or this pod has no update engine.
    if ((err as { code?: unknown } | null)?.code === "ENOENT") return "serving";
    throw err;
  }
}

export interface MoveOnceServingDeps {
  move: () => Promise<{ moved: number; failed: number }>;
  state?: () => Promise<ServingState>;
}

/** Move now when this version serves; while an update runs, in the background. */
export async function moveWebhookSecretsOnceServing({
  move,
  state = readServingState,
}: MoveOnceServingDeps): Promise<void> {
  let saidUnreadable = false;
  const look = async (): Promise<void> => {
    let current: ServingState;
    try {
      current = await state();
    } catch (err) {
      // Not known to be over: wait, and say so once.
      if (!saidUnreadable)
        logger.warn(
          { err },
          "Could not tell whether an update is running: inbound webhook secrets wait to move into the vault"
        );
      saidUnreadable = true;
      current = "updating";
    }
    if (current === "canary") return;
    if (current === "updating") {
      setTimeout(() => void look(), LOOK_EVERY_MS).unref();
      return;
    }
    try {
      const result = await move();
      if (result.moved > 0 || result.failed > 0)
        logger.info(result, "Moved inbound webhook secrets into the vault");
    } catch (err) {
      logger.warn(
        { err },
        "Failed to move inbound webhook secrets into the vault (non-fatal; retried at the next boot)"
      );
    }
  };
  await look();
}
