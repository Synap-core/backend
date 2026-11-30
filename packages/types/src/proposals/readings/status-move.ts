/**
 * A lifecycle move, read as the move ON the object: from one status to
 * another, each as the kind's own option (its label, its category's tone).
 *
 * The pod already projects it on `proposals.get` (`statusMove`,
 * `routers/proposals/status-move.ts`: the SAME lifecycle resolution the move
 * door governs and applies with). Until 29 Nov 2026 the page drew the raw
 * payload instead: "To: merged · Property: changeStatus · Expected from:
 * ready", and a "Closes it" chip beside it (founder: "the text here doesn't
 * mean anything"). Now: (Ready) → (✓ Merged · Final).
 *
 * A move into a terminal category (done, lost) is FINAL: the pill carries it,
 * so the reason mark that only says so ("Closes it", `LIFECYCLE_TERMINAL`) is
 * not drawn a second time; its sentence sits behind the pill. Pure.
 *
 * Moved from pod admin (`status-move-model.ts`) on 30 Nov 2026: one reading
 * for every surface (plan 3.1).
 */

import {
  LIFECYCLE_CATEGORIES,
  LIFECYCLE_CATEGORY_TONE,
  isTerminalLifecycleCategory,
  type LifecycleCategory,
} from "../../lifecycle/index.js";
import type { UnitTone } from "../../units/state.js";

export interface StatusSide {
  key: string;
  /** The option's authored label, else the vocabulary's (the pod resolved it). */
  label: string;
  /** Absent when the key is not an option of the lifecycle (a stale belief). */
  category: LifecycleCategory | null;
  /** The category's tone; a key the lifecycle does not know stays muted. */
  tone: UnitTone;
}

export interface StatusMoveView {
  /** null = no status before (an initial status) or unknown (an older row). */
  from: StatusSide | null;
  to: StatusSide;
  /** The move ends the object's flow (a done or lost category). */
  final: boolean;
}

/** The reason codes a move's own pills already say (`governanceReasonMark`). */
export const MOVE_SAYS_REASON: ReadonlySet<string> = new Set([
  "LIFECYCLE_TERMINAL",
  "LIFECYCLE_REOPEN",
]);

function side(raw: unknown): StatusSide | null {
  if (!raw || typeof raw !== "object") return null;
  const { key, label, category } = raw as Record<string, unknown>;
  if (typeof key !== "string" || !key.trim()) return null;
  const known =
    typeof category === "string" &&
    (LIFECYCLE_CATEGORIES as readonly string[]).includes(category)
      ? (category as LifecycleCategory)
      : null;
  return {
    key,
    label: typeof label === "string" && label.trim() ? label : key,
    category: known,
    tone: known ? LIFECYCLE_CATEGORY_TONE[known] : "textMuted",
  };
}

/** The pod's `statusMove` (unknown shape on the wire), or null when absent. */
export function statusMoveView(raw: unknown): StatusMoveView | null {
  if (!raw || typeof raw !== "object") return null;
  const move = raw as { from?: unknown; to?: unknown };
  const to = side(move.to);
  if (!to) return null;
  return {
    from: side(move.from),
    to,
    final: to.category ? isTerminalLifecycleCategory(to.category) : false,
  };
}
