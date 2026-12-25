/**
 * The `close_declined_import_run` effect of `builtin:declined-import-run-closes`:
 * an import run whose every proposal was declined closes on the decision, not
 * at the ended-run sweep's next idle window (intake follow-ups, session
 * d9cadfed).
 *
 * The rule hears the proposal's TRANSITION (`transitionProposal`, tripwire
 * `proposal-consumers-read-the-transition`), never the review door's
 * `proposal.rejected` event, so it runs once per move and also sees a
 * withdrawal or an expiry that settles the last pending one. The transition
 * carries the proposal's session; a proposal filed in no session is not a
 * run's.
 *
 * Every rule (an import run, at review, nothing pending, one rejected, none
 * applied, nothing owed) is `closeDeclinedImportRun`'s, read from the rows;
 * this effect only says WHEN to ask. When the decline settles the run's last
 * pending graph and another one WAS applied, the run is done, not declined: it
 * reaches `commit` (`commitImportRun`). Idempotent: a closed session no longer
 * matches, and a run already at commit is not moved again.
 *
 * An act on the session, not on the via target (the proposal), so this is not
 * a `targetedReactionEffect`. The close carries this rule as its cause. A
 * failure is logged and re-thrown so the job retries; the sweep stays the
 * backstop.
 */
import { createLogger } from "@synap-core/core";
import type { ReactionEffect } from "@synap/jobs/utils/reaction-effects.js";
import { closeDeclinedImportRun } from "../focus-sessions/session-lifecycle-sweep.js";
import { commitImportRun } from "../import/run-commit.js";

const logger = createLogger({
  module: "reactions/close-declined-import-run-effect",
});

/** The `close_declined_import_run` effect: an act on the proposal's session. */
export const closeDeclinedImportRunEffect: ReactionEffect = {
  key: "close_declined_import_run",
  async plan(t) {
    if (t.subjectType !== "proposal" || typeof t.sessionId !== "string") {
      return [];
    }
    const target = {
      subjectType: "focus_session" as const,
      subjectId: t.sessionId,
    };
    return [
      {
        kind: "act",
        target,
        to: "close_declined_import_run",
        toCategory: "active",
        expectedFrom: null,
        ownerUserId: t.userId,
        detail: { proposalId: t.subjectId },
        say: {
          // No name read: this plans on every declined proposal in a session.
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
