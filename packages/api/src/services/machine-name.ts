/**
 * A computer's display name: THE rule, in a module that imports no service.
 * The run fence (`focus-sessions/run-fence.ts`) names the computer a run ran
 * on from the governance gate's path (`permission-check`), and the roster
 * (`machine-roster.ts`) reads machine-connect, which reads the gate: a leaf
 * here keeps that a line, not a module cycle. `machine-roster.ts` re-exports
 * it for its readers.
 */
import type { AgentMetadata } from "@synap/database/schema";
import { resolveObjectNoun } from "@synap-core/types/vocabulary";

/**
 * A computer's display name: the name a person gave it ("devbox"), else its
 * hostname, else the noun. The ONE rule — the Computers roster and the
 * hand-off roster (`readAgentsForHandoff`) and an agent's host link
 * (`loadMachineNames`) and the run fence all read it.
 */
export function machineName(row: {
  name: string | null;
  agentMetadata: unknown;
}): string {
  const meta = (row.agentMetadata ?? {}) as AgentMetadata;
  const hostname =
    typeof meta.hostname === "string" ? meta.hostname.trim() : "";
  return row.name?.trim() || hostname || resolveObjectNoun("machine");
}
