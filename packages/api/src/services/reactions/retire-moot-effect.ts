/**
 * The `retire_moot` effect of `builtin:moot-proposals-retire`: a move retires
 * the undecided proposals it made moot (wave 73ecd5cb, decision plan 4c68f882
 * D1: retire with a visible reason and a receipt). The rule hears every
 * transition from every writer, so a finding an automation moved to `fixed`
 * no longer leaves an agent's "move it to fixed" pending until it fails stale.
 *
 * The effect calls ONE function, `retireProposalsSatisfiedBy`
 * (`@synap/database`), which holds every rule (undecided only, never what a
 * person touched, never the proposal that made the move). The expiry goes
 * through the proposal door, so the waits on those proposals wake; this effect
 * clears their notifications.
 *
 * An act on the thing that moved, never a planned move per proposal: the
 * retire is ONE statement that re-checks inside the write that the thing still
 * holds the move's status, so a late delivery retires nothing. Planning the
 * proposals first would reopen the read-then-write gap that statement closes.
 * Hence D3 does not apply: the expiry is the proposal door's, with the move as
 * its cause.
 *
 * Runs in the move's reactions job, after the move committed. A failure is
 * logged and re-thrown so the job retries; the retire is idempotent.
 */
import { createLogger } from "@synap-core/core";
import {
  targetedReactionEffect,
  type TargetedEffect,
} from "@synap/jobs/utils/reaction-effects.js";
import { isReactionFact } from "@synap/jobs/utils/reactions.js";
import {
  db,
  eq,
  focusSessions,
  resolveStatusMoveTarget,
  retireProposalsSatisfiedBy,
} from "@synap/database";
import { deriveSlotKeys } from "@synap-core/types/units";
import { runRequestsMovedOn } from "../playbooks/start-moved-on.js";
import { markProposalNotificationsActioned } from "../../notifications/mark-proposal-notifications-actioned.js";

const logger = createLogger({ module: "retire-moot-effect" });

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

const retireMootEffect: TargetedEffect<"retire_moot"> = {
  key: "retire_moot",
  async planFor(target, _params, { transition }) {
    if (isReactionFact(transition)) return null;
    // One act on the thing that moved; what it retires is read in the write.
    return {
      kind: "act",
      target,
      to: "retire_moot",
      toCategory: "active",
      expectedFrom: null,
      ownerUserId: transition.userId,
      detail: {},
      say: {
        // No name read: this plans on EVERY move, and a read per move costs
        // more than the log line is worth.
        name: "",
        applied: "Closed the proposals this change made unnecessary.",
      },
    };
  },
  async apply(_write, ctx) {
    const t = ctx.transition;
    if (isReactionFact(t)) return { status: "unchanged" };
    const { subjectType, subjectId, transitionId } = t;
    try {
      const move = {
        proposalId: t.proposalId,
        // Recorded on each expiry as its cause: which move retired it.
        transitionId,
        cause: t.cause ?? null,
      };
      // A request that still applies forward from here is not stale: its
      // lifecycle decides. A thing with no resolvable lifecycle spares none.
      const facetId = t.subjectType === "entity" ? t.facetId : null;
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
      const moved = { subjectType, subjectId, facetId, to: t.to, ...move };
      const expired = await retireProposalsSatisfiedBy(
        slots
          ? { ...slots, transition: move }
          : { kind: "status_move", lifecycle, transition: moved }
      );
      // A rule's requests to start a playbook on the record that moved.
      const requests =
        t.subjectType === "entity"
          ? await runRequestsMovedOn({ entityId: subjectId, role: t.role })
          : [];
      if (requests.length > 0)
        expired.push(
          ...(await retireProposalsSatisfiedBy({
            kind: "run_requests_moved_on",
            requests,
            transition: moved,
          }))
        );
      if (expired.length > 0) {
        markProposalNotificationsActioned(expired);
        logger.info(
          { transitionId, subjectType, subjectId, expired },
          "proposals made moot by a move were retired"
        );
        return { status: "applied", transitionIds: [] };
      }
      return { status: "unchanged" };
    } catch (err) {
      logger.error(
        { err, transitionId, subjectType, subjectId },
        "proposals made moot by a move were not retired; the move stands and the job is retried"
      );
      throw err;
    }
  },
};

export const retireMootReactionEffect =
  targetedReactionEffect(retireMootEffect);
