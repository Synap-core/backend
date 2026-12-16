/**
 * A proposal card's Approve (`approve-proposal`, a block action of a
 * renderer frame, frame contract 35) → `proposals.approve`, with the proof of
 * presence (W3): pages approve through `useApproveProposal`, a frame's card
 * through this, never by a raw call (tripwire
 * `__tripwires__/presence-approve-doors.test.ts`).
 *
 * The approval is bound to the revision the card showed (`expectedRevision`):
 * a request revised meanwhile is refused (CONFLICT, the card reads stale).
 * The frame host holds no read of the request, so nothing is proved up
 * front: the pod decides, and when it asks for a proof (`PRESENCE_*`) the
 * person is asked and the approval is sent again (`approveWithPresence`).
 * With no prover (a host outside the console's presence dialog) the approval
 * goes without a proof, and a refusal stays the pod's.
 */

import type { PresenceProof } from "@synap-core/types/presence";
import { approveWithPresence, type ProvePresence } from "./presence-model";

/** The slice of the console's tRPC client this door calls. */
export interface FrameApprovalClient {
  proposals: {
    approve: {
      mutate: (input: {
        proposalId: string;
        expectedRevision: number;
        presence?: PresenceProof;
      }) => Promise<unknown>;
    };
  };
}

/** Never asks: the approval goes without a proof and the pod decides. */
const NO_PROVER: ProvePresence = async () => null;

export function approveProposalFromFrame(args: {
  client: FrameApprovalClient;
  proposalId: string;
  expectedRevision: number;
  prove?: ProvePresence;
}): Promise<unknown> {
  const input = {
    proposalId: args.proposalId,
    expectedRevision: args.expectedRevision,
  };
  return approveWithPresence({
    subject: { proposalId: args.proposalId },
    prove: args.prove ?? NO_PROVER,
    attempt: (presence) =>
      args.client.proposals.approve.mutate(
        presence ? { ...input, presence } : input
      ),
  });
}
