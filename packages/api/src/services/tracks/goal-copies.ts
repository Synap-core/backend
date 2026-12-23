/**
 * What a close says about the goal's criteria the session was started for.
 * Apart from `goal-run-criteria.ts` so the close door and the closing report
 * read it without loading the goal reader. Pure.
 */
import type { SessionCriterion } from "@synap/playbooks";

/**
 * The copies of its goal's criteria that did not pass, in one plain sentence.
 * A copy never holds the close (unless the goal's loop asked for it), so the
 * verdict's "required criteria not met" does not count it. `null` when each
 * passed, or the session carries none of THIS goal's.
 */
export function goalCriteriaNotPassedLine(
  session: { trackId: string | null; criteria: readonly SessionCriterion[] },
  evaluations: ReadonlyArray<{ criterionKey: string; verdict: string }>
): string | null {
  if (!session.trackId) return null;
  const verdictOf = new Map(
    evaluations.map((e) => [e.criterionKey, e.verdict])
  );
  const open = session.criteria.filter(
    (c) => c.fromGoal === session.trackId && verdictOf.get(c.key) !== "pass"
  );
  if (open.length === 0) return null;
  const list = open
    .map(
      (c) =>
        `"${c.statement}" (${verdictOf.get(c.key) === "fail" ? "failed" : "not checked"})`
    )
    .join("; ");
  return open.length === 1
    ? `The goal's criterion this session was started for did not pass: ${list}.`
    : `The goal's criteria this session was started for did not pass: ${list}.`;
}
