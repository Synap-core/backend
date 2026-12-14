/**
 * THE QUESTION DOOR (plan b4e8769a §11.4, A3): every question the person is
 * asked is filed through this module, whoever asks it.
 *
 * A question is a slot handed to the person (`owner: 'human'`, its `ask`).
 * Fourteen producers file one, each inside its OWN locked write of the
 * session's slots (`updateExpectedOutputsLocked`, a session insert, a
 * transaction of its own), so the door has two entrances, one per shape:
 *
 *   - {@link fileAsk}: hand ONE declared slot to the person. The door for an
 *     agent or a system cause that asks on a slot that exists; the writer
 *     behind it is `blockExpectedOutput` (block-output.ts), and only this
 *     module calls it (tripwire `ask-one-door`).
 *   - {@link fileAskList}: the ONE step a producer that writes a whole slot
 *     list runs on that list, under its own lock, before it writes. It names
 *     its door ({@link FILE_ASK_DOORS}) and stamps who asked
 *     (`stampAskProvenance`, which only this module calls).
 *
 * WARNING ONLY (A3). What the question envelope insists on
 * (`askEnvelopeProblems`, `@synap-core/types/ask/envelope`: a `why`, one
 * recommended answer, what the agent looked at, its stakes) is SAID to the
 * agent that asked ({@link envelopeShortfalls}, {@link envelopeAdvisedMessage})
 * and never refused: the refusals arrive in A10, after the producers carry
 * the fields. `unblocks` is not repeated here: the doors already advise it
 * and stamp its default (decision E, `slotsMissingUnblocks`).
 *
 * THE CHECKS BEFORE FILING (A4: a twin, the same subject, a property already
 * set, a question parked on a machine fact) plug in here, so they reach every
 * producer at once.
 */

import {
  blockExpectedOutput,
  type BlockExpectedOutputParams,
  type BlockExpectedOutputResult,
} from "./block-output.js";

export {
  envelopeAdvisedMessage,
  envelopeShortfalls,
  fileAskList,
  FILE_ASK_DOORS,
  type EnvelopeShortfall,
  type FileAskContext,
  type FileAskDoor,
} from "./file-ask-list.js";

/**
 * Hand ONE declared slot to the person: THE door for a question on a slot
 * that exists. Its writer is `blockExpectedOutput` (the lock, the stamp, the
 * person told); this door is where the checks before filing run (A4).
 */
export async function fileAsk(
  params: BlockExpectedOutputParams
): Promise<BlockExpectedOutputResult> {
  return blockExpectedOutput(params);
}

export type {
  BlockExpectedOutputParams as FileAskParams,
  BlockExpectedOutputResult as FileAskOutcome,
};
