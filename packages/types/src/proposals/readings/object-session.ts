/**
 * A pending session update drawn ON the session (wave 7 slice 3, design
 * fe9803a4 §2.6, §6.5): the session's own shape, its step, what counts as
 * done and what it owes, as its own page reads them, with each part the
 * request changes marked in place. PURE: a surface only draws what this
 * returns.
 *
 * SOURCES. The change is the shared reading ({@link SessionUpdateView}),
 * matched to the session by KEY (founder decision D1, 29 Nov 2026: the way
 * the pod applies the patch, never by label). The session is the viewer's own
 * read of it (`focusSessions.get`, the read its page makes), so a viewer who
 * may not read the session never gets here (F7: the page then shows only
 * what the request sets). Its rows are read by the session page's own
 * readers (`criterionRows`, `deliverableRows`, `@synap-core/types/units`),
 * never a second parser.
 *
 * FOLDS. Unchanged rows stay where they are, folded in runs ("3 unchanged"),
 * never dropped ({@link foldUnchangedRows}).
 *
 * Moved from pod admin (`session-layer-model.ts`) on 4 Dec 2026 (slice 6a).
 */

import { humanizeToken } from "../../vocabulary/index.js";
import { isUuid } from "../../property-render/index.js";
import {
  criterionRows,
  deliverableRows,
  type CriterionVerdict,
  type DeliverableRow,
} from "../../units/session-rows.js";
import type { SessionUpdateView } from "./session-update.js";

/** How one row of the session reads against the request. */
export type SessionRowMark = "same" | "add" | "change" | "remove";

export interface SessionCriterionLayerRow {
  key: string;
  statement: string;
  /** The statement it replaces, for a rewrite. */
  was?: string;
  mark: SessionRowMark;
  /** Its verdict now (the session page's mark); null for a new one. */
  verdict: CriterionVerdict;
  required: boolean;
}

export interface SessionOutputLayerRow {
  key: string;
  label: string;
  /** The label it replaces, for a renamed output. */
  was?: string;
  mark: SessionRowMark;
  /** Delivered now (the pod's own stamp, `isDeliverableDelivered`). */
  done: boolean;
  /** What the request does to it besides its fields: marks it done, withdraws it. */
  act: "complete" | "withdraw" | null;
  /** Where it lives, when it names an address (a new or changed output). */
  href: string | null;
  door: DeliverableRow["door"];
}

export interface SessionLayerView {
  /** The step it moves the session to; `from` is the step it is on now. */
  step: { from: string | null; to: string } | null;
  criteria: SessionCriterionLayerRow[];
  outputs: SessionOutputLayerRow[];
  /** The goal it files the session into, by name. */
  goal: string | null;
  progress: number | null;
  /** The agent it hands the session to, or takes off it. */
  roster: SessionUpdateView["roster"];
  /** How many changes the corner mark counts. */
  changes: number;
}

/** The slice of `focusSessions.get` this reads. */
export interface SessionLike {
  currentStage?: string | null;
  stages?: unknown;
  criteria?: ReadonlyArray<{
    key: string;
    statement: string;
    required?: boolean;
  }> | null;
  evaluations?: ReadonlyArray<{
    criterionKey: string;
    verdict: "pass" | "fail" | "unmeasured";
  }> | null;
  expectedOutputs?: unknown;
}

const str = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v.trim() : null;

/** A step's name on THIS session, else its key's words. */
function stepName(stages: unknown, key: string): string {
  if (Array.isArray(stages)) {
    for (const raw of stages) {
      if (!raw || typeof raw !== "object") continue;
      const s = raw as { key?: unknown; name?: unknown };
      if (str(s.key) === key) return str(s.name) ?? humanizeToken(key);
    }
  }
  return humanizeToken(key);
}

/** The session the update rewrites: the payload's `id`, else the row's target. */
export function updatedSessionId(input: {
  targetType: string | null;
  targetId: string | null;
  payload: unknown;
}): string | null {
  if (input.targetType !== "focus_session") return null;
  const id = str((input.payload as { id?: unknown } | null)?.id);
  if (id && isUuid(id)) return id;
  return input.targetId && isUuid(input.targetId) ? input.targetId : null;
}

/** How many changes the reading alone says (the corner mark with no session read). */
export function sessionUpdateChanges(view: SessionUpdateView): number {
  return (
    (view.stage ? 1 : 0) +
    view.completes.length +
    view.withdraws.length +
    view.outputs.length +
    view.criteria.length +
    (view.goal ? 1 : 0) +
    (view.progress !== null ? 1 : 0) +
    (view.roster ? 1 : 0)
  );
}

export function sessionLayer(
  view: SessionUpdateView,
  session: SessionLike
): SessionLayerView {
  // ── Step ────────────────────────────────────────────────────────────────
  const nowKey = str(session.currentStage);
  const moves = !!view.stageKey && view.stageKey !== nowKey;
  const step =
    view.stage && moves
      ? {
          from: nowKey ? stepName(session.stages, nowKey) : null,
          to: view.stage,
        }
      : null;

  // ── What counts as done ─────────────────────────────────────────────────
  const changedCriteria = new Map(view.criteria.map((c) => [c.key, c]));
  const criteria: SessionCriterionLayerRow[] = criterionRows(
    session.criteria ?? [],
    session.evaluations ?? []
  ).map((row): SessionCriterionLayerRow => {
    const change = changedCriteria.get(row.key);
    changedCriteria.delete(row.key);
    if (!change) return { ...row, mark: "same" };
    return {
      key: row.key,
      statement: change.change === "removed" ? row.statement : change.statement,
      ...(change.change === "changed"
        ? { was: change.was ?? row.statement }
        : {}),
      // Read as new against an older snapshot but on the session now: a change.
      mark: change.change === "removed" ? "remove" : "change",
      verdict: row.verdict,
      required: row.required,
    };
  });
  // Added ones (and any the session no longer holds) follow, in the patch's order.
  for (const c of changedCriteria.values()) {
    criteria.push({
      key: c.key,
      statement: c.statement,
      ...(c.was ? { was: c.was } : {}),
      mark:
        c.change === "added"
          ? "add"
          : c.change === "removed"
            ? "remove"
            : "change",
      verdict: null,
      required: true,
    });
  }

  // ── What it owes ────────────────────────────────────────────────────────
  const changedOutputs = new Map(view.outputs.map((o) => [o.key, o]));
  const completes = new Map(
    view.completeKeys.map((k, i) => [k, view.completes[i] ?? humanizeToken(k)])
  );
  const withdraws = new Map(
    view.withdrawKeys.map((k, i) => [k, view.withdraws[i] ?? humanizeToken(k)])
  );
  const actOf = (key: string): SessionOutputLayerRow["act"] =>
    completes.has(key) ? "complete" : withdraws.has(key) ? "withdraw" : null;
  const outputs: SessionOutputLayerRow[] = deliverableRows(
    session.expectedOutputs
  ).map((row): SessionOutputLayerRow => {
    const change = changedOutputs.get(row.key);
    changedOutputs.delete(row.key);
    const act = actOf(row.key);
    completes.delete(row.key);
    withdraws.delete(row.key);
    return {
      key: row.key,
      label: change?.label ?? row.label,
      ...(change && change.label !== row.label ? { was: row.label } : {}),
      mark: change ? "change" : "same",
      done: row.done,
      act,
      href: change?.href ?? null,
      door: row.door,
    };
  });
  for (const o of changedOutputs.values()) {
    const act = actOf(o.key);
    completes.delete(o.key);
    withdraws.delete(o.key);
    outputs.push({
      key: o.key,
      label: o.label,
      mark: "add",
      done: false,
      act,
      href: o.href,
      door: null,
    });
  }
  // A key the session does not list: still said, by the name the pod gave it.
  for (const [key, label] of completes) {
    outputs.push({
      key,
      label,
      mark: "same",
      done: false,
      act: "complete",
      href: null,
      door: null,
    });
  }
  for (const [key, label] of withdraws) {
    outputs.push({
      key,
      label,
      mark: "same",
      done: false,
      act: "withdraw",
      href: null,
      door: null,
    });
  }

  const changes =
    (step ? 1 : 0) +
    criteria.filter((c) => c.mark !== "same").length +
    outputs.filter((o) => o.mark !== "same" || o.act).length +
    (view.goal ? 1 : 0) +
    (view.progress !== null ? 1 : 0) +
    (view.roster ? 1 : 0);
  return {
    step,
    criteria,
    outputs,
    goal: view.goal,
    progress: view.progress,
    roster: view.roster,
    changes,
  };
}

/** A row the request leaves as it is. */
export function isUnchanged(row: {
  mark: SessionRowMark;
  act?: SessionOutputLayerRow["act"];
}): boolean {
  return row.mark === "same" && !row.act;
}

export type RowFold<T> = { kind: "row"; row: T } | { kind: "fold"; rows: T[] };

/**
 * The rows in place, each run of unchanged ones folded into one ("3
 * unchanged"), never dropped. A lone unchanged row between two changes
 * folds too: the eye goes to what changes.
 */
export function foldUnchangedRows<T>(
  rows: readonly T[],
  unchanged: (row: T) => boolean
): RowFold<T>[] {
  const out: RowFold<T>[] = [];
  for (const row of rows) {
    if (!unchanged(row)) {
      out.push({ kind: "row", row });
      continue;
    }
    const last = out[out.length - 1];
    if (last?.kind === "fold") last.rows.push(row);
    else out.push({ kind: "fold", rows: [row] });
  }
  return out;
}
