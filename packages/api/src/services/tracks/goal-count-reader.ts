/**
 * WHO MAY READ A COUNTED NUMBER (team lead, 2026-12-25).
 *
 * A goal's counted check (`measure.check` naming the goal) counts with the
 * rights of the run's owner, over the project's records in every space they
 * read. Its NUMBER is then a fact about records another reader may not read.
 * So it is shown only to a reader who may read every record in what it counted
 * (`goalsHoldingUnread`: the person's own rights and the calling key's grant);
 * anyone else reads met or not met, and {@link COUNT_WITHHELD}. A hidden draft
 * says nothing about "2 paid", so it hides nothing there; a hidden paid one
 * does, or the number would give it away beside the one the reader sees. Asked
 * of the records as they are NOW: a hidden one that left the counted status
 * since no longer holds the number back.
 *
 * ONE rule, applied where a grade's words and evidence leave the pod: the
 * goal's facts (`loadTrackGoalFacts`), a run's evaluations (tRPC, Hub REST,
 * the continuation packet) and the recount's notice. The grade itself is
 * never changed. A closing report is a stored document with no reader to ask,
 * so it never holds the number ({@link withoutCountedNumbers}).
 *
 * NOT covered: a number a person or an agent wrote in their own words.
 */
import { getDb, inArray, sessionEvaluations } from "@synap/database";
import { UNCLASSIFIED_STATUS } from "@synap-core/types/lifecycle";
import { MEASURE_CHECK_VERB } from "../capabilities/measure-check.js";
import { thingsUnreadInGoals } from "../lifecycle/status-groups.js";

/** What stands in the number's place. */
export const COUNT_WITHHELD = "Counted over records you cannot all see.";

/** What a closing report says instead of the number. */
export const COUNT_ON_GOAL =
  "Counted across the whole project; the goal shows the number.";

/** What a goal's check counts: things of one kind or role, in one goal. */
export interface GoalCount {
  trackId: string;
  profileSlug: string;
  /** The one status it counts. Absent: any (all live ones, what reached done). */
  status?: string;
}

export const goalCountKey = (c: GoalCount): string =>
  `${c.trackId}:${c.profileSlug}:${c.status ?? ""}`;

/**
 * Of these counts, which would take in things `userId` may NOT read
 * ({@link goalCountKey})? The count is then only a part
 * of it for them: "none left" cannot be told from it, and a number counted
 * with wider rights is not theirs to read. A yes or no, never how many.
 */
export async function goalsHoldingUnread(
  counts: readonly GoalCount[],
  userId: string
): Promise<Set<string>> {
  if (counts.length === 0) return new Set();
  const found = await thingsUnreadInGoals(
    [...new Set(counts.map((c) => c.trackId))],
    [...new Set(counts.map((c) => c.profileSlug))],
    userId
  );
  return new Set(
    counts
      .filter((c) =>
        found.some(
          (f) =>
            f.trackId === c.trackId &&
            f.profileSlug === c.profileSlug &&
            (c.status === undefined || f.status === c.status)
        )
      )
      .map(goalCountKey)
  );
}

/** What a check counts for a goal, or `null` when it is no goal's count. */
export function goalCountOf(check: unknown): GoalCount | null {
  const c = check as
    | {
        capability?: unknown;
        params?: { op?: unknown; params?: Record<string, unknown> };
      }
    | null
    | undefined;
  // What waits on the person is theirs alone: it counts nobody's records.
  if (
    c?.capability !== MEASURE_CHECK_VERB ||
    c.params?.op === "attention.count"
  )
    return null;
  const { trackId, profileSlug, column } = c.params?.params ?? {};
  if (typeof trackId !== "string" || typeof profileSlug !== "string")
    return null;
  return {
    trackId,
    profileSlug,
    // The unclassified column is many statuses: it asks about any.
    ...(typeof column === "string" && column !== UNCLASSIFIED_STATUS
      ? { status: column }
      : {}),
  };
}

/**
 * Of these checks, may `userId` read the number? One read for all of them,
 * none when no check counts for a goal. A failed read THROWS: never shown.
 */
export async function countReader(
  checks: readonly unknown[],
  userId: string
): Promise<(check: unknown) => boolean> {
  const counts = checks.flatMap((c) => goalCountOf(c) ?? []);
  const unread = await goalsHoldingUnread(counts, userId);
  return (check) => {
    const count = goalCountOf(check);
    return !count || !unread.has(goalCountKey(count));
  };
}

interface GradeRow {
  id: string;
  criterionKey: string;
  evaluatorKind: string;
  rationale: string | null;
  evidence: unknown;
}

/**
 * A run's grades as `userId` may read them: where a goal's count is not theirs
 * to read, the row keeps its verdict and loses its number. What a row checked
 * is its own record (`session_evaluations.criterion`), else the criterion the
 * run carries now.
 */
export async function gradesForReader<T extends GradeRow>(
  rows: readonly T[],
  criteria: ReadonlyArray<{ key: string; check: unknown }>,
  userId: string
): Promise<T[]> {
  const measured = rows.filter((r) => r.evaluatorKind === "capability");
  if (measured.length === 0) return [...rows];
  const db = await getDb();
  const graded = await db
    .select({
      id: sessionEvaluations.id,
      criterion: sessionEvaluations.criterion,
    })
    .from(sessionEvaluations)
    .where(
      inArray(
        sessionEvaluations.id,
        measured.map((r) => r.id)
      )
    );
  const now = new Map(criteria.map((c) => [c.key, c.check]));
  const recorded = new Map(
    graded.map((g) => [
      g.id,
      (g.criterion as { check?: unknown } | null)?.check,
    ])
  );
  const checkOf = (r: T) => recorded.get(r.id) ?? now.get(r.criterionKey);
  const reads = await countReader(measured.map(checkOf), userId);
  return rows.map((r) =>
    r.evaluatorKind !== "capability" || reads(checkOf(r))
      ? r
      : {
          ...r,
          rationale: COUNT_WITHHELD,
          evidence: { detail: COUNT_WITHHELD },
        }
  );
}

/** A run's grades for a text with no reader to ask: no goal's number. Pure. */
export function withoutCountedNumbers<
  T extends { criterionKey: string; evaluatorKind: string; rationale: unknown },
>(
  rows: readonly T[],
  criteria: ReadonlyArray<{ key: string; check: unknown }>
): T[] {
  const counted = new Set(
    criteria.filter((c) => goalCountOf(c.check)).map((c) => c.key)
  );
  return rows.map((r) =>
    r.evaluatorKind === "capability" && counted.has(r.criterionKey)
      ? { ...r, rationale: COUNT_ON_GOAL }
      : r
  );
}
