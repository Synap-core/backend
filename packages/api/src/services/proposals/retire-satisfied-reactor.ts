/**
 * THE ONE TRANSITION REACTOR that retires the proposals a move made moot
 * (wave 73ecd5cb, decision plan 4c68f882 D1: retire with a visible reason
 * and a receipt).
 *
 * Shaped like `holdResumeReactor` (`@synap/jobs` hold-resume.ts): registered
 * once, in every process role (`side-effect-reactors` starter), it sees EVERY
 * transition of the six subject types from every writer: a person's move
 * (`moveStatus`), an agent's, an automation step (`jobs/utils/lifecycle-move.ts`),
 * a hold resume, a reaction, a webhook, a stage moving its subject, a session's
 * or a goal's status door. Before it, only a PERSON's move through `moveStatus`
 * expired stale proposals, so a finding an automation moved to `fixed` kept an
 * agent's "move it to fixed" pending until the approval failed "Stale".
 *
 * It calls ONE function, `retireProposalsSatisfiedBy` (`@synap/database`),
 * which holds every rule (undecided only, never what a person touched, never
 * the proposal that made the move, only retires). The expiry goes through the
 * status door, so the waits on those proposals wake (their own transitions
 * reach `holdResumeReactor`); this reactor clears their notifications.
 *
 * Not a `BUILT_IN_REACTIONS` rule on purpose: that engine skips a move made by
 * a reaction that does not chain, and turns a move into a `lost` status (an
 * expiry is `lost`) into a proposal (`jobs/utils/reactions.ts`).
 *
 * Runs in the move's delivery, after the move committed: a failure can never
 * undo or fail the move. It is logged at error level and re-thrown, so the
 * fan-out records this reactor as undelivered and the outbox sweeper retries
 * it (a retry re-reads the rows: the rule is idempotent).
 */
import { createLogger } from "@synap-core/core";
import { registerReactor, type Reactor } from "@synap/events";
import { retireProposalsSatisfiedBy } from "@synap/database";
import type { TransitionSubjectType } from "@synap-core/types/lifecycle";
import { markProposalNotificationsActioned } from "../../notifications/mark-proposal-notifications-actioned.js";

const logger = createLogger({ module: "retire-satisfied-reactor" });

const SUBJECT_TYPES: ReadonlySet<string> = new Set<TransitionSubjectType>([
  "entity",
  "track",
  "focus_session",
  "playbook_run",
  "proposal",
  "slot",
]);

export const retireSatisfiedProposalsReactor: Reactor = {
  id: "retire-satisfied-proposals",
  match: (payload) => payload.action === "transition",
  async handler(payload) {
    const d: Record<string, unknown> = payload.data ?? {};
    if (d.actorKind !== "human") return;
    const subjectType = d.subjectType;
    const subjectId =
      typeof d.subjectId === "string" ? d.subjectId : payload.subjectId;
    const to = d.to;
    if (
      typeof subjectType !== "string" ||
      !SUBJECT_TYPES.has(subjectType) ||
      typeof subjectId !== "string" ||
      typeof to !== "string"
    ) {
      return;
    }
    try {
      const expired = await retireProposalsSatisfiedBy({
        kind: "status_move",
        transition: {
          subjectType: subjectType as TransitionSubjectType,
          subjectId,
          facetId: typeof d.facetId === "string" ? d.facetId : null,
          to,
          proposalId: typeof d.proposalId === "string" ? d.proposalId : null,
        },
      });
      if (expired.length > 0) {
        markProposalNotificationsActioned(expired);
        logger.info(
          {
            transitionId: d.transitionId,
            subjectType,
            subjectId,
            expired,
          },
          "proposals made moot by a move were retired"
        );
      }
    } catch (err) {
      logger.error(
        { err, transitionId: d.transitionId, subjectType, subjectId },
        "proposals made moot by a move were not retired; the move stands and the delivery is retried"
      );
    }
  },
};

let registered = false;

/** Register the reactor. Called by apps/api's side-effect-reactors starter, in every role. */
export function registerRetireSatisfiedProposalsReactor(): void {
  if (registered) return;
  registered = true;
  registerReactor(retireSatisfiedProposalsReactor);
}
