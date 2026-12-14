/**
 * An import run whose every proposal was declined closes on the decision,
 * not at the ended-run sweep's next idle window (intake follow-ups, session
 * d9cadfed). Before, a run whose person rejected its one import proposal read
 * "Review" for hours, until move 4 of `session-lifecycle-sweep.ts` closed it.
 *
 * Hangs off the proposal's TRANSITION (the proposal door owes one per move,
 * `transitionProposal`; tripwire `proposal-consumers-read-the-transition`),
 * never the review door's `proposal.rejected` event, so it runs once per move
 * and also sees a withdrawal or an expiry that settles the last pending one.
 * The transition carries the proposal's session (`sessionId`); a proposal
 * filed in no session is not a run's.
 *
 * Every rule (an import run, at review, nothing pending, at least one
 * rejected, none applied, nothing owed) is `closeDeclinedImportRun`'s, read
 * from the rows: this reactor only says WHEN to ask. When the decline settles
 * the run's last pending graph and another one WAS applied, the run is not
 * declined but done: it reaches `commit` (`commitImportRun`, which holds that
 * rule; before, only an approval could commit, so a run whose last decision
 * was a rejection stayed at review). Idempotent: a closed session no longer
 * matches, the close door returns a terminal session as it stands, and a run
 * already at commit is not moved again.
 *
 * Runs in the move's delivery, after the move committed: a failure never
 * undoes the decision. It is logged and re-thrown, so the fan-out records this
 * reactor as undelivered and the outbox sweeper retries it; the sweep stays
 * the backstop.
 */
import { createLogger } from "@synap-core/core";
import { registerReactor, type Reactor } from "@synap/events";
import { closeDeclinedImportRun } from "../focus-sessions/session-lifecycle-sweep.js";
import { commitImportRun } from "./run-commit.js";

const logger = createLogger({ module: "import/run-declined-reactor" });

/** The moves that can settle a run's last open proposal without applying it. */
const DECLINING_MOVES: ReadonlySet<string> = new Set([
  "rejected",
  "withdrawn",
  "expired",
]);

export const importRunDeclinedReactor: Reactor = {
  id: "import-run-declined-close",
  match: (payload) =>
    payload.subjectType === "proposal" &&
    payload.action === "transition" &&
    typeof payload.sessionId === "string" &&
    DECLINING_MOVES.has(String(payload.data?.to)),
  async handler(payload) {
    const sessionId = payload.sessionId as string;
    try {
      const closed = await closeDeclinedImportRun(sessionId);
      if (closed) {
        logger.info(
          { sessionId, proposalId: payload.subjectId },
          "import run closed: every proposal was declined"
        );
      } else {
        // Never throws (it logs); a no-op unless the run is done deciding.
        await commitImportRun({ sessionId });
      }
    } catch (err) {
      logger.error(
        { err, sessionId, proposalId: payload.subjectId },
        "import run not closed after its proposals were declined; the delivery is retried"
      );
      throw err;
    }
  },
};

let registered = false;

/** Register the reactor. Called by apps/api's side-effect-reactors starter, in every role. */
export function registerImportRunDeclinedReactor(): void {
  if (registered) return;
  registered = true;
  registerReactor(importRunDeclinedReactor);
}
