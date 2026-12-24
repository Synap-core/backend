/**
 * An import run whose every proposal was declined closes on the decision,
 * not at the ended-run sweep's next idle window (intake follow-ups, session
 * d9cadfed). Before, a run whose person rejected its one import proposal read
 * "Review" for hours, until move 4 of `session-lifecycle-sweep.ts` closed it.
 *
 * A declared rule on the proposal's TRANSITION
 * (`builtin:declined-import-run-closes`, W1 S2: it was a hand-wired reactor;
 * the proposal door owes one transition per move, `transitionProposal`;
 * tripwire `proposal-consumers-read-the-transition`), never the review door's
 * `proposal.rejected` event, so it runs once per move and also sees a
 * withdrawal or an expiry that settles the last pending one. The transition
 * carries the proposal's session (`sessionId`); a proposal filed in no
 * session is not a run's.
 *
 * Every rule (an import run, at review, nothing pending, at least one
 * rejected, none applied, nothing owed) is `closeDeclinedImportRun`'s, read
 * from the rows: this effect only says WHEN to ask. When the decline settles
 * the run's last pending graph and another one WAS applied, the run is not
 * declined but done: it reaches `commit` (`commitImportRun`, which holds that
 * rule; before, only an approval could commit, so a run whose last decision
 * was a rejection stayed at review). Idempotent: a closed session no longer
 * matches, the close door returns a terminal session as it stands, and a run
 * already at commit is not moved again.
 *
 * An ACT on the session: what moves it is the run's own doors (the close
 * door, the run's stage door), each re-reading the rows; the close carries
 * this rule as its cause.
 *
 * Queued, not inline: it ran in the move's delivery; it now runs in the
 * move's reactions job (a job hop, seconds), after the move committed: a
 * failure never undoes the decision. It is logged and re-thrown, so the job
 * is retried; the sweep stays the backstop.
 */
import { createLogger } from "@synap-core/core";
import type { ReactionEffect } from "@synap/jobs/utils/reaction-effects.js";
import { closeDeclinedImportRun } from "../focus-sessions/session-lifecycle-sweep.js";
import { commitImportRun } from "./run-commit.js";

const logger = createLogger({ module: "import/run-declined-reactor" });

/** The `close_declined_import_run` effect: an act on the proposal's session. */
export const closeDeclinedImportRunEffect: ReactionEffect = {
  key: "close_declined_import_run",
  async plan(t) {
    if (t.subjectType !== "proposal" || typeof t.sessionId !== "string") {
      return [];
    }
    return [
      {
        kind: "act",
        target: { subjectType: "focus_session", subjectId: t.sessionId },
        to: "close_declined_import_run",
        toCategory: t.category,
        expectedFrom: null,
        ownerUserId: t.userId,
        detail: { proposalId: t.subjectId },
        say: {
          name: "",
          applied: "Closed the import: you declined every proposal it made.",
        },
      },
    ];
  },
  async apply(write, ctx) {
    const sessionId = write.target.subjectId;
    const proposalId = write.detail.proposalId;
    try {
      const closed = await closeDeclinedImportRun(sessionId, ctx.cause);
      if (closed) {
        logger.info(
          { sessionId, proposalId },
          "import run closed: every proposal was declined"
        );
        return { status: "applied", transitionIds: [] };
      }
      // Never throws (it logs); a no-op unless the run is done deciding.
      await commitImportRun({ sessionId });
      return { status: "unchanged" };
    } catch (err) {
      logger.error(
        { err, sessionId, proposalId },
        "import run not closed after its proposals were declined; the job is retried"
      );
      throw err;
    }
  },
};

// NEGATIVE CONTROL: the hand-wired reactor registered again next to its rule.
import { registerReactor } from "@synap/events";
registerReactor({
  id: "import-run-declined-close",
  match: (payload) =>
    payload.subjectType === "proposal" &&
    payload.action === "transition" &&
    typeof payload.sessionId === "string" &&
    ["rejected", "withdrawn", "expired"].includes(String(payload.data?.to)),
  async handler(payload) {
    if (!(await closeDeclinedImportRun(payload.sessionId as string))) {
      await commitImportRun({ sessionId: payload.sessionId as string });
    }
  },
});
