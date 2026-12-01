/**
 * An object's history line, as data (design proposal 7b2f98db, founder 1 Dec
 * 2026). Pure: `history-line.tsx` only draws it.
 *
 * The rows are `activity.list({ subject })`: the proposals about the object
 * and the decisions on them, newest first (`@synap-core/types/activity`).
 *
 *   - ONE ACT, ONE ROW: a proposal and the decision on it are one act, said
 *     by who filed it, with who decided it beside it ("Approved by you").
 *     A rule that applied it, or a person editing directly, has no decision.
 *   - A change still waiting is NOT a past act: the line's top draws it from
 *     the waiting read. So are the acts that read lists as waiting.
 *   - Rejected and undone acts stay, muted (`off`), so nobody re-proposes them
 *     blindly (founder answer 3).
 *   - Repeats group: consecutive acts of the same verb, by the same actor, on
 *     the same day, with the same decision, read as one row with a count.
 *   - The 5 newest acts show; the rest fold into one row whose door is the
 *     full History. The act that CREATED the object is pulled out and always
 *     drawn last, when the read reached it.
 */

import {
  activityObjectTitle,
  calendarDayIn,
  type ActivityActor,
  type ActivityRow,
} from "@synap-core/types/activity";

/** Acts drawn before the rest fold (design: 5, plus Now and Created). */
export const HISTORY_LINE_SHOWN = 5;
/** One read: enough for the 5 shown acts, their decisions and a count. */
export const HISTORY_LINE_READ = 50;

export type HistoryDecision =
  | { kind: "approved"; by: ActivityActor }
  | { kind: "rejected"; by: ActivityActor }
  | { kind: "reverted"; by: ActivityActor }
  | { kind: "failed"; by: null }
  | { kind: "stopped"; by: null }
  | null;

export interface HistoryAct {
  /** The proposal behind it (or the row's own id). */
  key: string;
  /** When it was filed (ISO), else when it was decided. */
  at: string;
  /** The vocabulary action token. */
  action: string;
  /** Past verb ("Changed"). */
  verb: string;
  /** What it acted on, without a repeat of the verb. */
  object: string;
  /** Who filed it. */
  actor: ActivityActor;
  decision: HistoryDecision;
  /** No decision and filed by a person: they edited it directly. */
  direct: boolean;
  /** Rejected, undone or never applied: drawn muted. */
  off: boolean;
  proposalId: string | null;
  session: { id: string; title: string } | null;
  /** The Undo door, on the newest act that still has one only. */
  undoProposalId: string | null;
  /** Repeats folded into this row (1 = itself). */
  count: number;
}

export interface HistoryLineModel {
  /** The newest act, for the closed line; null when none was recorded. */
  latest: HistoryAct | null;
  /** The acts drawn when open, newest first, at most `HISTORY_LINE_SHOWN`. */
  shown: HistoryAct[];
  /** How many acts are folded behind "Show all"; null when unknown. */
  earlier: number | null;
  /** Every act on the object; null when the read did not reach the end. */
  total: number | null;
  /** The act that created it, drawn last; null when not read. */
  created: HistoryAct | null;
  /** Only its creation is recorded: the line says it all, nothing opens. */
  justCreated: boolean;
}

const sameActor = (a: ActivityActor, b: ActivityActor) =>
  a.kind === b.kind && a.id === b.id;

/** How it was decided: the decision row, else what its outcome already says. */
function decisionOf(
  head: ActivityRow,
  decided: ActivityRow | undefined
): HistoryDecision {
  if (decided) {
    if (decided.action === "reject")
      return { kind: "rejected", by: decided.actor };
    if (decided.action === "revert")
      return { kind: "reverted", by: decided.actor };
    if (decided.outcome === "failed") return { kind: "failed", by: null };
    return { kind: "approved", by: decided.actor };
  }
  if (head.outcome === "failed") return { kind: "failed", by: null };
  if (head.outcome === "stopped") return { kind: "stopped", by: null };
  return null;
}

/** Outcomes drawn muted: it did not apply, or no longer does. */
const OFF = new Set(["rejected", "reverted", "failed", "stopped"]);

/**
 * Fold one page of rows into acts, newest first. `waiting` = the ids of the
 * changes the waiting read holds (drawn at the top, never twice).
 */
export function historyActs(
  rows: readonly ActivityRow[],
  waiting: ReadonlySet<string> = new Set()
): HistoryAct[] {
  const byKey = new Map<
    string,
    { filed?: ActivityRow; decided?: ActivityRow; order: number }
  >();
  rows.forEach((row, i) => {
    const key = row.proposalId ?? row.id;
    const slot = byKey.get(key) ?? { order: i };
    if (row.source === "decision") slot.decided ??= row;
    else {
      slot.filed ??= row;
      // An act sits at its filing: the decision came after it.
      slot.order = i;
    }
    byKey.set(key, slot);
  });
  const acts: Array<HistoryAct & { order: number }> = [];
  for (const [key, { filed, decided, order }] of byKey) {
    const head = (filed ?? decided)!;
    if (head.outcome === "proposed") continue;
    if (head.proposalId && waiting.has(head.proposalId)) continue;
    const action = filed?.action ?? "update";
    const decision = decisionOf(head, decided);
    acts.push({
      key,
      at: head.occurredAt,
      action,
      verb: filed?.verb ?? head.verb,
      object: activityObjectTitle(action, head.title),
      actor: head.actor,
      decision,
      direct: !decision && head.actor.kind === "human",
      off: OFF.has(head.outcome),
      proposalId: head.proposalId,
      session: filed?.session ?? decided?.session ?? null,
      undoProposalId: (decided?.undo ?? filed?.undo)?.proposalId ?? null,
      count: 1,
      order,
    });
  }
  acts.sort((a, b) => a.order - b.order);
  // Undo lives on the newest applied act only: undoing an older one under a
  // newer change is a decision for its request page.
  const undoAt = acts.findIndex((a) => a.undoProposalId && !a.off);
  return acts.map(({ order: _order, ...a }, i) => ({
    ...a,
    undoProposalId: i === undoAt ? a.undoProposalId : null,
  }));
}

/** Consecutive repeats (same verb, actor, day, decision; no Undo) → one row. */
export function groupRepeats(
  acts: readonly HistoryAct[],
  timeZone: string
): HistoryAct[] {
  const out: HistoryAct[] = [];
  for (const act of acts) {
    const last = out.at(-1);
    if (
      last &&
      !last.undoProposalId &&
      !act.undoProposalId &&
      last.action === act.action &&
      sameActor(last.actor, act.actor) &&
      last.off === act.off &&
      last.direct === act.direct &&
      last.decision?.kind === act.decision?.kind &&
      dayOf(last.at, timeZone) === dayOf(act.at, timeZone)
    ) {
      out[out.length - 1] = { ...last, count: last.count + act.count };
      continue;
    }
    out.push({ ...act });
  }
  return out;
}

function dayOf(at: string, tz: string): string {
  const t = Date.parse(at);
  return Number.isFinite(t) ? calendarDayIn(t, tz) : at;
}

/**
 * The line's model from one read. `complete` = the read reached the oldest
 * act (no next page), so the count and the creating act are known.
 */
export function historyLineModel(input: {
  rows: readonly ActivityRow[];
  complete: boolean;
  waiting?: ReadonlySet<string>;
  timeZone: string;
}): HistoryLineModel {
  const acts = historyActs(input.rows, input.waiting);
  const oldest = acts.at(-1);
  const created =
    input.complete && oldest && oldest.action === "create" ? oldest : null;
  const past = groupRepeats(created ? acts.slice(0, -1) : acts, input.timeZone);
  const shown = past.slice(0, HISTORY_LINE_SHOWN);
  const folded = past.slice(HISTORY_LINE_SHOWN);
  return {
    latest: acts[0] ?? null,
    shown,
    earlier: input.complete ? folded.reduce((n, a) => n + a.count, 0) : null,
    total: input.complete ? acts.length : null,
    created,
    justCreated: created !== null && acts.length === 1,
  };
}
