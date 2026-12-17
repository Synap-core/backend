/**
 * The proposal types an import graph is filed under: `capture.graph` today,
 * `import.graph` for the rows filed before the two were unified (they still
 * approve and revert). ONE list, read by every door that asks "is this an
 * import graph?" (the approval's run-stage move, the duplicate door, the
 * pending-capture recall, the connection-sync lookup).
 */
import { IMPORT_GRAPH_PROPOSAL_TYPES } from "@synap-core/types/proposals/readings";

// The list itself lives with the import's reading (its title, its decision
// bar), so the pod and every surface read the same one.
export { IMPORT_GRAPH_PROPOSAL_TYPES };

export type ImportGraphProposalType =
  (typeof IMPORT_GRAPH_PROPOSAL_TYPES)[number];

/** Is `proposalType` an import graph? Pure. */
export function isImportGraphProposalType(
  proposalType: string | null | undefined
): proposalType is ImportGraphProposalType {
  return (IMPORT_GRAPH_PROPOSAL_TYPES as readonly string[]).includes(
    proposalType ?? ""
  );
}
