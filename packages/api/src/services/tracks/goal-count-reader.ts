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
 * NOT covered: a number a person, an agent or the AI judge wrote in their own
 * words.
 */
import {
  getDb,
  getRequestApiKeyId,
  getRequestGrant,
  inArray,
  isFullAccessGrant,
  sessionEvaluations,
} from "@synap/database";
import { UNCLASSIFIED_STATUS } from "@synap-core/types/lifecycle";
import { MEASURE_CHECK_VERB } from "../capabilities/measure-check.js";
import { keyReadsAll } from "../focus-sessions/own-checks.js";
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

/** A measured grade, as the question below needs it. */
export interface CountedGrade {
  /** The check it graded: its own record, else the criterion as it is today. */
  check: unknown;
  /** `check` is the grade's own record. */
  recorded: boolean;
  evaluatorId?: string | null;
  /** The owner of the run: whose rights it counted with. */
  countedBy?: string | null;
}

/**
 * Of these grades, may `userId` read the number? One read for all of them,
 * none when no check counts for a goal. A failed read THROWS: never shown.
 *   · The person it was counted with reads it: it holds their own records
 *     only. Not through a key with a grant, which may read less than they do.
 *   · A count whose check is not known any more (an old grade that kept no
 *     record of it, for a goal's count or for a criterion that is no measure
 *     today) is withheld: nothing says whose records it holds.
 *   · Any other measure's number is for that person alone, and for a key that
 *     reads all they read (`keyReadsAll`); anyone else reads met or not met.
 */
export async function countReader(
  grades: readonly CountedGrade[],
  userId: string
): Promise<(grade: CountedGrade) => boolean> {
  const own = (g: CountedGrade) => g.countedBy === userId && !getRequestGrant();
  const counts = grades.flatMap((g) =>
    own(g) ? [] : (goalCountOf(g.check) ?? [])
  );
  const unread = await goalsHoldingUnread(counts, userId);
  const grant = getRequestGrant();
  const readsAll = !grant || (await keyReadsAll());
  return (g) => {
    if (own(g)) return true;
    if (checkIsLost(g)) return false;
    const count = goalCountOf(g.check);
    // Only a goal's count can be asked record by record, of a key's grant.
    if (g.evaluatorId === MEASURE_CHECK_VERB) {
      if (!count) return readsAll && g.countedBy === userId;
      // Nor for a call with no stored key, a turn of the pod's own AI.
      if (
        !readsAll &&
        (isFullAccessGrant(grant!) || getRequestApiKeyId() === undefined)
      )
        return false;
    }
    return !count || !unread.has(goalCountKey(count));
  };
}

/** Counted by `measure.check`, and what it counted cannot be told. */
function checkIsLost(g: CountedGrade): boolean {
  if (g.evaluatorId !== MEASURE_CHECK_VERB) return false;
  const verb = (g.check as { capability?: unknown } | null | undefined)
    ?.capability;
  return (
    verb !== MEASURE_CHECK_VERB ||
    (!g.recorded && goalCountOf(g.check) !== null)
  );
}

interface GradeRow {
  id: string;
  /** The run's owner. */
  userId: string;
  evaluatorId: string | null;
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
  const gradeOf = (r: T): CountedGrade => ({
    check: recorded.get(r.id) ?? now.get(r.criterionKey),
    recorded: Boolean(recorded.get(r.id)),
    evaluatorId: r.evaluatorId,
    countedBy: r.userId,
  });
  const reads = await countReader(measured.map(gradeOf), userId);
  return rows.map((r) =>
    r.evaluatorKind !== "capability" || reads(gradeOf(r))
      ? r
      : {
          ...r,
          rationale: COUNT_WITHHELD,
          evidence: { detail: COUNT_WITHHELD },
        }
  );
}

/** What a closing report says instead of any other measure's number. */
export const COUNT_ON_SESSION = "Counted; the session shows the number.";

/** A run's grades for a text with no reader to ask: no number. Pure. */
export function withoutCountedNumbers<
  T extends {
    criterionKey: string;
    evaluatorKind: string;
    evaluatorId?: string | null;
    rationale: unknown;
  },
>(
  rows: readonly T[],
  criteria: ReadonlyArray<{ key: string; check: unknown }>
): T[] {
  const now = new Map(criteria.map((c) => [c.key, c.check]));
  return rows.map((r) => {
    const check = now.get(r.criterionKey);
    return r.evaluatorKind === "capability" &&
      (goalCountOf(check) || checkIsLost({ ...r, check, recorded: false }))
      ? { ...r, rationale: COUNT_ON_GOAL }
      : r.evaluatorId === MEASURE_CHECK_VERB
        ? { ...r, rationale: COUNT_ON_SESSION }
        : r;
  });
}
