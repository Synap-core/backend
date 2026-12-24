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
import {
  db,
  eq,
  focusSessions,
  resolveStatusMoveTarget,
  retireProposalsSatisfiedBy,
} from "@synap/database";
import { deriveSlotKeys } from "@synap-core/types/units";
import type {
  TransitionCause,
  TransitionSubjectType,
} from "@synap-core/types/lifecycle";
import { markProposalNotificationsActioned } from "../../notifications/mark-proposal-notifications-actioned.js";

const logger = createLogger({ module: "retire-satisfied-reactor" });

/** The move's own cause, when the transition carries a well-formed one. */
function causeOf(raw: unknown): TransitionCause | null {
  if (!raw || typeof raw !== "object") return null;
  const c = raw as Record<string, unknown>;
  return typeof c.transitionId === "string" &&
    typeof c.chainId === "string" &&
    typeof c.depth === "number"
    ? {
        transitionId: c.transitionId,
        chainId: c.chainId,
        depth: c.depth,
        ...(typeof c.reactionId === "string"
          ? { reactionId: c.reactionId }
          : {}),
      }
    : null;
}

/**
 * A slot's move, as the fact the rule reads: the names that still name a slot
 * waiting on the person, by the gate's own rule (`humanSlotsNamed`). Read NOW,
 * not from the move, so a late delivery judges the session as it stands. null
 * when the session is gone.
 */
async function slotsMovedFact(sessionId: string) {
  const [row] = await db
    .select({ expectedOutputs: focusSessions.expectedOutputs })
    .from(focusSessions)
    .where(eq(focusSessions.id, sessionId))
    .limit(1);
  if (!row) return null;
  // Lazy: the session update door sits above this module.
  const { humanSlotsNamed } =
    await import("../focus-sessions/update-session.js");
  const slots = Array.isArray(row.expectedOutputs)
    ? (row.expectedOutputs as Parameters<typeof humanSlotsNamed>[0])
    : [];
  const keys = deriveSlotKeys(slots);
  return {
    kind: "slots_moved" as const,
    sessionId,
    namesWaitingOnPerson: slots
      .flatMap((slot, i) => [slot.label, keys[i]])
      .filter(
        (name): name is string =>
          typeof name === "string" && humanSlotsNamed(slots, name).length > 0
      ),
  };
}

export const retireSatisfiedProposalsReactor: Reactor = {
  id: "retire-satisfied-proposals",
  match: (payload) => payload.action === "transition",
  async handler(payload) {
    const d: Record<string, unknown> = payload.data ?? {};
    const subjectType = d.subjectType;
    const subjectId =
      typeof d.subjectId === "string" ? d.subjectId : payload.subjectId;
    const to = d.to;
    // Which subject types have a retire rule is the rule's to say (entity
    // and slot today): every transition is handed over.
    if (
      typeof subjectType !== "string" ||
      typeof subjectId !== "string" ||
      typeof to !== "string"
    ) {
      return;
    }
    try {
      const move = {
        proposalId: typeof d.proposalId === "string" ? d.proposalId : null,
        // Recorded on each expiry as its cause: which move retired it.
        transitionId:
          typeof d.transitionId === "string" ? d.transitionId : null,
        cause: causeOf(d.cause),
      };
      // A request that still applies forward from here is not stale: its
      // lifecycle decides. A thing with no resolvable lifecycle spares none.
      const facetId = typeof d.facetId === "string" ? d.facetId : null;
      const lifecycle =
        subjectType === "entity"
          ? await resolveStatusMoveTarget(db, {
              entityId: subjectId,
              facetId,
            }).then((r) => (r.ok ? r.target.lifecycle : null))
          : null;
      // A slot's subject id is `<session id>/<slot key>`.
      const slots =
        subjectType === "slot"
          ? await slotsMovedFact(subjectId.split("/", 1)[0]!)
          : null;
      const expired = await retireProposalsSatisfiedBy(
        slots
          ? { ...slots, transition: move }
          : {
              kind: "status_move",
              lifecycle,
              transition: {
                subjectType: subjectType as TransitionSubjectType,
                subjectId,
                facetId,
                to,
                ...move,
              },
            }
      );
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
      throw err;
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
