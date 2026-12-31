/**
 * WHAT A RUN LEFT OF ITS RECORD, for the next step of a goal that goes record
 * by record. "Closed" is not "done": an AI may close a run with required checks
 * open. Read as done, its record would never be offered again.
 *
 *   done      the run closed done, or what it left open passes since;
 *   again     an AI closed it as not done, once: offered once more, LAST;
 *   waits     the same, and the pod sees what it still waits for: no try spent;
 *   ask       a second run closed as not done too: the person is asked;
 *   left_open closed by anyone else with required checks open (a person's
 *             close, a run that ended by itself): never offered by itself.
 *
 * Only an AI's close writes why (`verification_report.closedNotDone`). Its
 * words are its own claim: quoted, never read for a cause.
 */
import {
  and,
  db,
  eq,
  focusSessions,
  inArray,
  proposals,
  ProposalStatus,
  personalRequestVisibleWhere,
} from "@synap/database";
import type { FocusSession } from "@synap/database/schema";
import { heldGradeKeys, readHeldGrade } from "@synap-core/types/focus-sessions";
import { isOwedByYouIn } from "@synap-core/types/units";
import { isCriterionRequired, readCriteria } from "@synap/playbooks";
import { sessionReadableWhere } from "../../access/session-visibility.js";
import { judgedAtAgentClose } from "../focus-sessions/agent-close-grade.js";
import {
  attachSessionVerdicts,
  listSessionEvaluations,
  loadSessionEvaluationSummary,
} from "../focus-sessions/evaluations/record.js";
import type { ClosedNotDoneRecord } from "../focus-sessions/close-not-done.js";

/** A second run that closes as not done is the last the pod asks for. */
const TRIES = 2;
/** The grading after a close is a job: older than this, it is not coming. */
const GRADING_MS = 60 * 60_000;

/** One closed run, judged on its own. */
export type ClosedRun =
  | { kind: "done" }
  | { kind: "left_open"; checks: number }
  | { kind: "waits"; for: string }
  /** `reason: null` = this caller may not read the session. */
  | { kind: "not_done"; reason: string | null };

export type RecordStand =
  | { state: "under_way" }
  | { state: "done" }
  | { state: "left_open"; checks: number }
  | { state: "waits"; for: string }
  | { state: "again"; reason: string }
  | { state: "ask"; reason: string | null };

/**
 * One record's stand over the runs on it, newest first (`null` = still open).
 * Pure. A run that was done settles it, whatever came after.
 */
export function standOfRecord(
  runs: ReadonlyArray<ClosedRun | null>
): RecordStand {
  if (runs.some((r) => r === null)) return { state: "under_way" };
  const closed = runs as readonly ClosedRun[];
  const last = closed[0];
  if (!last || closed.some((r) => r.kind === "done")) return { state: "done" };
  if (last.kind === "left_open")
    return { state: "left_open", checks: last.checks };
  if (last.kind === "waits") return { state: "waits", for: last.for };
  if (last.kind === "done") return { state: "done" };
  const tried = closed.filter((r) => r.kind === "not_done").length;
  return tried >= TRIES || last.reason === null
    ? { state: "ask", reason: last.reason }
    : { state: "again", reason: last.reason };
}

function notDoneRecord(report: unknown): ClosedNotDoneRecord | null {
  const r = (report as { closedNotDone?: unknown } | null)?.closedNotDone;
  return r && typeof r === "object" && !Array.isArray(r)
    ? (r as ClosedNotDoneRecord)
    : null;
}

/**
 * The required checks still open that are not the person's own: theirs never
 * holds a close (`close-not-done.ts`), so a run that waits only for it is done.
 */
async function openChecks(session: FocusSession): Promise<number> {
  const { criteria, evaluations } = await loadSessionEvaluationSummary(session);
  const passed = new Set(
    evaluations.filter((e) => e.verdict === "pass").map((e) => e.criterionKey)
  );
  return criteria.filter(
    (c) =>
      isCriterionRequired(c) && c.check.kind !== "human" && !passed.has(c.key)
  ).length;
}

/**
 * The closed runs `ids`, each judged on its own. `notDone`: the ones the light
 * read already saw closed as not done, so one the caller may not open is never
 * taken for done. THROWS when a read fails.
 */
export async function readClosedRuns(
  ids: readonly string[],
  notDone: ReadonlySet<string>,
  userId: string
): Promise<Map<string, ClosedRun>> {
  const out = new Map<string, ClosedRun>();
  if (ids.length === 0) return out;
  const rows = await attachSessionVerdicts(
    await db
      .select()
      .from(focusSessions)
      .where(
        and(
          inArray(focusSessions.id, [...ids]),
          sessionReadableWhere({ userId })
        )
      )
  );
  const pending = new Set(
    notDone.size === 0
      ? []
      : (
          await db
            .selectDistinct({ id: proposals.sessionId })
            .from(proposals)
            .where(
              and(
                inArray(proposals.sessionId, [...notDone]),
                eq(proposals.status, ProposalStatus.PENDING),
                personalRequestVisibleWhere(userId)
              )
            )
        ).map((p) => p.id)
  );
  /** What the pod itself sees this run still wait for, or `null`. */
  const waitsFor = async (s: (typeof rows)[number]): Promise<string | null> => {
    if (pending.has(s.id)) return "a yes to what it asked for";
    const slots = Array.isArray(s.expectedOutputs) ? s.expectedOutputs : [];
    if (slots.some((o) => !!o && isOwedByYouIn(o as never, slots)))
      return "the person's answer";
    const held = readHeldGrade(s.metadata);
    if (
      held &&
      !held.stopped &&
      heldGradeKeys(s.metadata, readCriteria(s.criteria)).size > 0
    )
      return "the AI that grades it";
    const closedAt = s.closedAt ? new Date(s.closedAt).getTime() : 0;
    if (Date.now() - closedAt > GRADING_MS) return null;
    const graded = await listSessionEvaluations({ sessionId: s.id, userId });
    const due = await judgedAtAgentClose(
      s,
      new Set(graded.map((g) => g.criterionKey))
    );
    return due.length > 0 ? "its checks, which are being graded" : null;
  };
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const id of ids) {
    const s = byId.get(id);
    if (!s) {
      out.set(
        id,
        notDone.has(id) ? { kind: "not_done", reason: null } : { kind: "done" }
      );
      continue;
    }
    const record = notDoneRecord(s.verificationReport);
    // One read for them all said which have a required check open at all.
    const checks = s.verdict?.requiredUnmet ? await openChecks(s) : 0;
    if (!record) {
      out.set(
        id,
        checks > 0 ? { kind: "left_open", checks } : { kind: "done" }
      );
      continue;
    }
    // What it left open passes since; an output it owed is not looked for.
    const owed = !!record.outcomes?.length || !!record.owedByPerson?.length;
    if (checks === 0 && !owed && !!record.criteria?.length) {
      out.set(id, { kind: "done" });
      continue;
    }
    const waits = await waitsFor(s);
    out.set(
      id,
      waits
        ? { kind: "waits", for: waits }
        : { kind: "not_done", reason: record.reason ?? "" }
    );
  }
  return out;
}
