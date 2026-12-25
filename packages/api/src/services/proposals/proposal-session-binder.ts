/**
 * The api half of `@synap/database`'s proposal session binder: the session a
 * pending proposal filed with none belongs to (`sessionForAsk`, never null).
 */
import type { ProposalSessionBinder } from "@synap/database";

export const bindProposalToStandingSession: ProposalSessionBinder = async (
  input
) => {
  const { sessionForAsk } =
    await import("../focus-sessions/standing-sessions.js");
  return (await sessionForAsk(input)).sessionId;
};
