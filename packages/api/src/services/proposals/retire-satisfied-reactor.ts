/**
 * THE ONE RULE that retires the proposals a move made moot (wave 73ecd5cb,
 * decision plan 4c68f882 D1: retire with a visible reason and a receipt), as
 * a declared rule on every move (`builtin:moot-proposals-retire`, W1 S2: it
 * was a hand-wired reactor, shaped like `holdResumeReactor`).
 *
 * It hears EVERY transition, from every writer: a person's move
 * (`moveStatus`), an agent's, an automation step (`jobs/utils/lifecycle-move.ts`),
 * a hold resume, a reaction, a webhook, a stage moving its subject, a session's
 * or a goal's status door. Before it, only a PERSON's move through `moveStatus`
 * expired stale proposals, so a finding an automation moved to `fixed` kept an
 * agent's "move it to fixed" pending until the approval failed "Stale".
 *
 * Its effect calls ONE function, `retireProposalsSatisfiedBy`
 * (`@synap/database`), which holds every rule (undecided only, never what a
 * person touched, never the proposal that made the move, only retires). The
 * expiry goes through the status door, so the waits on those proposals wake
 * (their own transitions reach `holdResumeReactor`); this effect clears their
 * notifications.
 *
 * An ACT on the thing that moved, never a planned move per proposal: the
 * retire is ONE statement that re-checks, inside the write, that the thing
 * still holds the move's status (a late delivery after a later move retires
 * nothing). A plan that listed the proposals first would open the
 * read-then-write gap that statement exists to close. So the D3 guard (a
 * rule's move into done or lost is proposed) does not apply: the expiry is
 * the proposal door's, recording the move as its cause.
 *
 * Queued, not inline: it ran in the move's delivery; it now runs in the
 * move's reactions job (a job hop, seconds), after the move committed, so a
 * failure can never undo or fail the move. A failure is logged at error level
 * and re-thrown, so the job is retried (a retry re-reads the rows: the rule is
 * idempotent).
 */
import { createLogger } from "@synap-core/core";
import type { ReactionEffect } from "@synap/jobs/utils/reaction-effects.js";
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

export const retireMootEffect: ReactionEffect = {
  key: "retire_moot",
  async plan(t) {
    // One act on the thing that moved; what it retires is read in the write.
    return [
      {
        kind: "act",
        target: { subjectType: t.subjectType, subjectId: t.subjectId },
        to: "retire_moot",
        toCategory: t.category,
        expectedFrom: null,
        ownerUserId: t.userId,
        detail: {},
        say: {
          name: "",
          applied: "Closed the requests this change made unnecessary.",
        },
      },
    ];
  },
  async apply(_write, ctx) {
    // The move, as its transition carries it (flat, as the reactor read it).
    const d = ctx.transition as unknown as Record<string, unknown>;
    const subjectType = d.subjectType;
    const subjectId = d.subjectId;
    const to = d.to;
    // Which subject types have a retire rule is the rule's to say (entity
    // and slot today): every transition is handed over.
    if (
      typeof subjectType !== "string" ||
      typeof subjectId !== "string" ||
      typeof to !== "string"
    ) {
      return { status: "unchanged" };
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
        return { status: "applied", transitionIds: [] };
      }
      return { status: "unchanged" };
    } catch (err) {
      logger.error(
        { err, transitionId: d.transitionId, subjectType, subjectId },
        "proposals made moot by a move were not retired; the move stands and the job is retried"
      );
      throw err;
    }
  },
};

// NEGATIVE CONTROL: the hand-wired reactor registered again next to its rule.
import { registerReactor } from "@synap/events";
registerReactor({
  id: "retire-satisfied-proposals",
  match: (payload) => payload.action === "transition",
  async handler(payload) {
    await retireMootEffect.apply({} as never, {
      transition: payload.data,
    } as never);
  },
});
