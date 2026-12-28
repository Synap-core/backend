import { deterministicUuidV5 } from "@synap/events/deterministic-uuid";

/**
 * The id of the ONE message a rule posts in this room for this fact: the same
 * on every delivery, so a repeat meets the row that is already there.
 */
export function factMessageId(factId: string, channelId: string): string {
  return deterministicUuidV5(`fact-message:${factId}:${channelId}`);
}
