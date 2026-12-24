/**
 * The one check on an agent's capabilities before they are written or
 * proposed — shared by `agentUsers.update` and `access.change` (Access in pod
 * admin P1), so both refuse the same lists in the same words.
 */

import { TRPCError } from "@trpc/server";
import {
  InvalidPermissionError,
  MAX_GRANT_PERMISSIONS,
  agentKeyGrantPermissions,
  parsePermission,
} from "@synap-core/types/grants";

/**
 * Capabilities are the agent's key grant (`agentKeyGrantPermissions`), so they
 * must be grant patterns and fit one grant. `*.*` is the legacy full-access
 * spelling and stays accepted. 400 before anything is written or proposed.
 */
export function assertAgentCapabilities(capabilities: readonly string[]): void {
  const patterns = capabilities.filter((c) => c.trim() !== "*.*");
  try {
    for (const p of patterns) parsePermission(p);
  } catch (err) {
    if (err instanceof InvalidPermissionError)
      throw new TRPCError({ code: "BAD_REQUEST", message: err.message });
    throw err;
  }
  const count = agentKeyGrantPermissions(capabilities).permissions.length;
  if (count > MAX_GRANT_PERMISSIONS)
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `These limits come to ${count} separate permissions; an agent holds at most ${MAX_GRANT_PERMISSIONS}. Tick a broader row instead of many single ones.`,
    });
}
