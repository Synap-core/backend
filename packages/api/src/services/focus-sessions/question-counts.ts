/**
 * A session's questions, counted (plan b4e8769a §11.4 A5, friction:
 * "`evaluate_session` counts the questions"): what its agent asked the
 * person, and where each went. Read off the stored slots, pure.
 *
 *   asked     every slot that was put to the person, or would have been
 *             (owned by them, answered, or closed as a question);
 *   open      owed now, with a card;
 *   parked    owed, filed parked (A4 check 3): no card;
 *   folded    owed, folded under an open head (A5): no card yet;
 *   answered  answered by the person (a refusal included: it is an answer);
 *   notAsked  answered before filing (A4: the pod already knew);
 *   merged    folded under an open question on the same subject (A4 4);
 *   resolved  closed by their event (A7);
 *   lapsed    nobody answered in time (A6).
 */

import type { ExpectedOutput } from "@synap/playbooks";
import { isFoldedHidden, isParked } from "@synap-core/types/needs-you";
import { isOwedSlot } from "./owed-outputs.js";

export interface QuestionCounts {
  asked: number;
  open: number;
  parked: number;
  /** Folded under an open head (A5): owed, no card yet. */
  folded: number;
  answered: number;
  notAsked: number;
  merged: number;
  resolved: number;
  lapsed: number;
}

const QUESTION_RETIREMENTS = new Set([
  "answered_elsewhere",
  "merged",
  "resolved",
  "lapsed",
]);

/** Count a session's questions. Pure. */
export function questionCountsOf(
  outputs: readonly (ExpectedOutput | null | undefined)[]
): QuestionCounts {
  const all = outputs.filter((o): o is ExpectedOutput => !!o);
  const counts: QuestionCounts = {
    asked: 0,
    open: 0,
    parked: 0,
    folded: 0,
    answered: 0,
    notAsked: 0,
    merged: 0,
    resolved: 0,
    lapsed: 0,
  };
  for (const slot of all) {
    const reason = slot.retiredReason;
    const isQuestion =
      slot.owner === "human" ||
      slot.answer !== undefined ||
      (typeof reason === "string" && QUESTION_RETIREMENTS.has(reason));
    if (!isQuestion) continue;
    counts.asked += 1;
    if (slot.answer !== undefined) counts.answered += 1;
    else if (reason === "answered_elsewhere") counts.notAsked += 1;
    else if (reason === "merged") counts.merged += 1;
    else if (reason === "resolved") counts.resolved += 1;
    else if (reason === "lapsed") counts.lapsed += 1;
    else if (isOwedSlot(slot, all)) {
      if (isParked(slot)) counts.parked += 1;
      else if (isFoldedHidden(slot, all as never)) counts.folded += 1;
      else counts.open += 1;
    }
  }
  return counts;
}
