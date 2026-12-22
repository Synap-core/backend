/**
 * ONE rule for "is this `hold_review_due` claim still the news of the pause
 * the subject is in?" (founder D3, 21 Dec 2026), shared by the watcher (which
 * must not raise it again) and `statusOf` (which must still show it open).
 * A pause is one RUN: a re-hold or a moved review date does not end it; only
 * a move to a non-paused status recorded after the claim does.
 */
import type { SubjectMove } from "@synap/database";

type Move = Pick<
  SubjectMove,
  "subjectType" | "subjectId" | "category" | "recordedAt"
>;

/** The subject left its pause (a move to a non-paused status) after the claim was raised. */
export function resumedSince(
  moves: readonly Move[],
  subject: { subjectType: string; subjectId: string },
  raisedAt: Date
): boolean {
  return moves.some(
    (m) =>
      m.subjectType === subject.subjectType &&
      m.subjectId === subject.subjectId &&
      m.category !== "paused" &&
      Date.parse(m.recordedAt) > raisedAt.getTime()
  );
}
