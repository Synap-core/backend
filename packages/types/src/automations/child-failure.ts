/**
 * The sentence a parent automation run carries once a playbook run it started
 * failed, and its reading back: ONE rule for both sides.
 *
 * The writer is the parent settle in `@synap/jobs`
 * (`utils/automation-parent-settle.ts`): a `playbook_run` step starts a run
 * and returns at once, so the parent learns of a child's failure afterwards
 * and stores this sentence as its `error_message`. The reader is any surface
 * that shows the parent's failure: the sentence leads with a count ("1 of 1
 * playbook run this run started failed."), so a reader that shows it as is
 * says THAT a process failed, not WHY. `readChildFailure` gives back the
 * child's own error (`cause`), or null when the child left none.
 *
 * Moved here from `@synap/jobs` (wave c9674a99, 19 Dec 2026) so the writer and
 * the reader cannot drift: the reader's tests drive the writer's own output.
 *
 * Pure, platform-agnostic.
 */

const REASON_MAX = 600;

const FAILED_HEAD =
  /^(\d+) of (\d+) playbook runs? this run started failed\.(?: First failure: ([\s\S]*))?$/;
const BUDGET_HEAD =
  /^(\d+) of (\d+) playbook runs? this run started stopped at its budget before finishing \(not counted toward turning the rule off\)\.(?: ([\s\S]*))?$/;

/** The sentence the parent run row carries once a child failed. */
export function childFailureMessage(
  failed: number,
  total: number,
  firstError: string | null
): string {
  const cause = firstError?.trim()
    ? ` First failure: ${firstError.trim().slice(0, REASON_MAX)}`
    : "";
  return `${failed} of ${total} playbook run${total === 1 ? "" : "s"} this run started failed.${cause}`;
}

/** The parent's sentence when every failed child stopped at its budget. */
export function childBudgetStopMessage(
  stopped: number,
  total: number,
  firstError: string | null
): string {
  const cause = firstError?.trim()
    ? ` ${firstError.trim().slice(0, REASON_MAX)}`
    : "";
  return `${stopped} of ${total} playbook run${total === 1 ? "" : "s"} this run started stopped at its budget before finishing (not counted toward turning the rule off).${cause}`;
}

/** A parent run's error read back: how many of its processes failed, and why. */
export interface ChildFailure {
  /** `failed`: a child failed; `budget`: every failed child stopped at its budget. */
  kind: "failed" | "budget";
  failed: number;
  total: number;
  /** The first failed child's own error; null when it left none. */
  cause: string | null;
}

/**
 * A parent run's `error_message`, read back when it is one of the two
 * sentences above; null for any other error (the run's own).
 */
export function readChildFailure(
  message: string | null | undefined
): ChildFailure | null {
  const text = message?.trim();
  if (!text) return null;
  const failed = FAILED_HEAD.exec(text);
  const budget = failed ? null : BUDGET_HEAD.exec(text);
  const m = failed ?? budget;
  if (!m) return null;
  return {
    kind: failed ? "failed" : "budget",
    failed: Number(m[1]),
    total: Number(m[2]),
    cause: m[3]?.trim() || null,
  };
}
