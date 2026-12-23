/**
 * THE STAKES the pod acts on for one slot: what the asker declared, raised by
 * the facts the pod holds (founder default: plan/deploy gates, human-only
 * status moves, provide-secret, spend). ONE rule for every door that decides
 * on stakes: the relay (a commitment waits for the person's tap), the
 * withdraw (a commitment is the person's step), and the question door's
 * checks before filing (a commitment is never answered from the pod, parked
 * or folded: review of #2014, F5).
 *
 * The pure half ({@link podForcesCommitment}, {@link slotStakes}) reads only
 * its arguments; {@link readPodStakesFacts} is the one read behind it.
 */

import {
  db,
  proposals,
  ProposalStatus,
  and,
  eq,
  inArray,
  or,
} from "@synap/database";
import type { ExpectedOutput, SlotAsk } from "@synap/playbooks";
import { AWAITED_GATE_PROPOSAL_TYPES } from "@synap/playbooks";
import type { PROPOSE_REASON } from "@synap/governance-policy";
import {
  effectiveAskStakes,
  effectiveSlotAsk,
  type Ask,
  type AskStakes,
} from "@synap-core/types/ask";

/**
 * What the pod knows about where a slot's answer leads: facts an agent cannot
 * author, read by {@link readPodStakesFacts}.
 */
export interface PodStakesFacts {
  /**
   * The session is stopped at its plan/deploy gate: a PENDING proposal of an
   * awaited gate type (`AWAITED_GATE_PROPOSAL_TYPES`) filed in it.
   */
  gatePending: boolean;
  /** Objects with a PENDING human-only status move (`HUMAN_ONLY_STATUS`). */
  humanOnlyMoveOn: ReadonlySet<string>;
}

export const NO_POD_STAKES_FACTS: PodStakesFacts = {
  gatePending: false,
  humanOnlyMoveOn: new Set(),
};

/** The governance rung's reason code on a human-only status move proposal. */
const HUMAN_ONLY_STATUS_REASON =
  "HUMAN_ONLY_STATUS" satisfies keyof typeof PROPOSE_REASON;

/** A slot's ask as `effectiveSlotAsk` reads it. */
export type StakesAsk = SlotAsk | Ask | null;

/** The in-pod entities a slot is ABOUT: its `ref` and what its ask looked at. Pure. */
export function slotEntityIds(slot: ExpectedOutput, ask: StakesAsk): string[] {
  const ids = new Set<string>();
  const ref = slot.ref;
  if (ref && "kind" in ref && ref.kind === "entity") ids.add(ref.id);
  for (const r of ask?.lookedAt ?? []) if (r.kind === "entity") ids.add(r.id);
  return [...ids];
}

/**
 * A COMMITMENT the pod forces from its own facts. Pure.
 *   - GATE: the session is stopped at its plan/deploy gate, or the gate raised
 *     the ask (`askCause.kind === 'gate'`): a "yes" while the gate is pending
 *     would read as the go-ahead the gate exists to take;
 *   - HUMAN-ONLY STATUS: the slot is about (its `ref`, or what its ask looked
 *     at) an object with a pending human-only status move;
 *   - a provide-SECRET is forced by `effectiveAskStakes` itself.
 * NOT computable, stated: SPEND. No pod fact marks a write as spending, so
 * the asker's declared `stakes` stays the only signal for it.
 */
export function podForcesCommitment(p: {
  slot: ExpectedOutput | null;
  ask: StakesAsk;
  facts: PodStakesFacts;
}): boolean {
  if (!p.slot) return false;
  if (p.facts.gatePending || p.slot.askCause?.kind === "gate") return true;
  return slotEntityIds(p.slot, p.ask).some((id) =>
    p.facts.humanOnlyMoveOn.has(id)
  );
}

/**
 * The stakes the pod acts on for one slot: its own ask's (declared, or a
 * provide-secret) raised by {@link podForcesCommitment}. Without facts, only
 * what the slot itself shows (its ask, a gate cause) counts. Pure.
 */
export function slotStakes(
  slot: ExpectedOutput,
  facts: PodStakesFacts = NO_POD_STAKES_FACTS
): AskStakes {
  const ask = effectiveSlotAsk(slot) as StakesAsk;
  return effectiveAskStakes({
    ask: ask as Ask | null,
    forced: podForcesCommitment({ slot, ask, facts }),
  });
}

/**
 * Is this slot's question a COMMITMENT (spend, a plan/deploy gate, a
 * human-only move, a provide-secret)? THE one reading every door that treats
 * a commitment apart decides by: the checks before filing (never answered
 * from the pod, parked or folded, `file-ask-list.ts`) and the escalation stop
 * (never stopped, `ask-escalation-stop.ts`). Pure.
 */
export function isCommitmentSlot(
  slot: ExpectedOutput,
  facts: PodStakesFacts = NO_POD_STAKES_FACTS
): boolean {
  return slotStakes(slot, facts) === "commitment";
}

/**
 * ONE read of the pending proposals {@link podForcesCommitment} looks for,
 * for every slot of a write at once: the session's awaited gate, and the
 * human-only moves on the entities the slots are about.
 */
export async function readPodStakesFacts(
  sessionId: string | null | undefined,
  slots: ReadonlyArray<ExpectedOutput | null | undefined>
): Promise<PodStakesFacts> {
  const entityIds = [
    ...new Set(
      slots.flatMap((s) => (s ? slotEntityIds(s, effectiveSlotAsk(s)) : []))
    ),
  ];
  if (!sessionId && entityIds.length === 0) return NO_POD_STAKES_FACTS;
  const rows = await db
    .select({
      proposalType: proposals.proposalType,
      targetId: proposals.targetId,
      governanceReason: proposals.governanceReason,
    })
    .from(proposals)
    .where(
      and(
        eq(proposals.status, ProposalStatus.PENDING),
        or(
          ...(sessionId
            ? [
                and(
                  eq(proposals.sessionId, sessionId),
                  inArray(proposals.proposalType, [
                    ...AWAITED_GATE_PROPOSAL_TYPES,
                  ])
                ),
              ]
            : []),
          ...(entityIds.length > 0
            ? [
                and(
                  eq(proposals.governanceReason, HUMAN_ONLY_STATUS_REASON),
                  inArray(proposals.targetId, entityIds)
                ),
              ]
            : [])
        )
      )
    );
  const gates = AWAITED_GATE_PROPOSAL_TYPES as readonly string[];
  return {
    gatePending: rows.some((r) => gates.includes(r.proposalType)),
    humanOnlyMoveOn: new Set(
      rows
        .filter((r) => r.governanceReason === HUMAN_ONLY_STATUS_REASON)
        .map((r) => r.targetId)
    ),
  };
}
