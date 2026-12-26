/**
 * A CHECK THAT COULD NOT BE GRADED because the AI judge could not run: which
 * criteria, why, since when. ONE definition, here and not beside the service
 * that writes it, for `check-gate.ts`'s reason: the readers are UIs, and an
 * unsaid cause reads as "nobody checked". It is not a verdict: such a
 * criterion is never met by it, and never failed.
 */

/** Where it is recorded on `focus_sessions.metadata` (server-owned). */
export const HELD_GRADE_METADATA_KEY = "heldGrade";

export interface HeldGrade {
  /** The criteria still waiting for a grade. */
  keys: string[];
  /** Why the judge could not run, in words. */
  reason: string;
  /** This pod has no AI service: nothing was asked, and nothing is until one is. */
  noService?: true;
  /**
   * The only AI here did this work itself and may not grade it: asking again
   * changes nothing, so nobody is asked.
   */
  noOtherJudge?: true;
  /** It waits for a payment (credits, plan): nobody is asked meanwhile. */
  payment?: true;
  /** The pod tried long enough and stopped: a person or an agent may ask again, any time. */
  stopped?: true;
  /** First time it could not run, and the last (ISO). */
  since: string;
  at: string;
}

/**
 * The criteria of a session that wait for the AI judge, by the check they ask
 * NOW: one that was replaced by another kind of check waits for no judge.
 */
export function heldGradeKeys(
  metadata: unknown,
  criteria: ReadonlyArray<{ key: string; check?: { kind?: string } | null }>
): ReadonlySet<string> {
  const held = readHeldGrade(metadata);
  if (!held) return new Set();
  const judged = new Set(
    criteria.filter((c) => c.check?.kind === "judge").map((c) => c.key)
  );
  return new Set(held.keys.filter((k) => judged.has(k)));
}

/** The held grade of a session's metadata; `null` when none, or unreadable. */
export function readHeldGrade(metadata: unknown): HeldGrade | null {
  const raw = (metadata as Record<string, unknown> | null | undefined)?.[
    HELD_GRADE_METADATA_KEY
  ] as Partial<HeldGrade> | undefined;
  if (
    !raw ||
    typeof raw !== "object" ||
    !Array.isArray(raw.keys) ||
    typeof raw.reason !== "string" ||
    typeof raw.since !== "string" ||
    typeof raw.at !== "string"
  )
    return null;
  const keys = raw.keys.filter((k): k is string => typeof k === "string");
  return keys.length > 0
    ? {
        keys,
        reason: raw.reason,
        ...(raw.noService === true ? { noService: true as const } : {}),
        ...(raw.noOtherJudge === true ? { noOtherJudge: true as const } : {}),
        ...(raw.payment === true ? { payment: true as const } : {}),
        ...(raw.stopped === true ? { stopped: true as const } : {}),
        since: raw.since,
        at: raw.at,
      }
    : null;
}
