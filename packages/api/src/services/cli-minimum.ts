/**
 * The minimum Synap CLI this pod lets start work (plan d8d386c6 §2): the
 * shipped constant `CLI_MIN_VERSION` (`@synap-core/types/agents`), raised
 * (never lowered) by the pod's `SYNAP_MIN_CLI_VERSION` for an emergency.
 *
 * One check for every door a computer's CLI calls to START work: the waker's
 * poll (`GET /computers/me/wakes`) and the run claim
 * (`POST /focus-sessions/:id/run-claim`). Each answers
 * {@link cliOutdatedRefusal}'s body with HTTP 426. A run already claimed is
 * never cut by a deploy: the check is at the start, not on every write.
 */

import {
  CLI_MIN_VERSION,
  CLI_OUTDATED,
  cliVersionBelow,
  raiseCliMinimum,
} from "@synap-core/types/agents";
import { workerRunnerVersion } from "./worker-served.js";

/** The pod's override env: raise-only; a value that is not a version is ignored. */
export const CLI_MIN_VERSION_ENV = "SYNAP_MIN_CLI_VERSION";

/** The minimum this pod enforces now. */
export function cliMinimumVersion(
  env: NodeJS.ProcessEnv = process.env
): string {
  return raiseCliMinimum(CLI_MIN_VERSION, env[CLI_MIN_VERSION_ENV]);
}

/** What a door answers a CLI below the minimum (HTTP 426). */
export interface CliOutdatedRefusal {
  code: typeof CLI_OUTDATED;
  /** The oldest version this pod takes. */
  minimum: string;
  /** The version the CLI said. */
  current: string;
  error: string;
}

/**
 * The refusal for a request whose `X-Synap-Runner` names the waker or the
 * worker at a version below the minimum; `null` otherwise. A request with no
 * runner header, another runner, or a runner that says no version is not
 * refused (older shapes, other clients: wire contract of plan d8d386c6).
 */
export function cliOutdatedRefusal(
  runnerHeader: string | null | undefined,
  minimum: string = cliMinimumVersion()
): CliOutdatedRefusal | null {
  const current = workerRunnerVersion(runnerHeader);
  if (!current || !cliVersionBelow(current, minimum)) return null;
  return {
    code: CLI_OUTDATED,
    minimum,
    current,
    error: `Synap ${current} on this computer is older than this pod takes (${minimum}). Run \`synap update\` on it.`,
  };
}
