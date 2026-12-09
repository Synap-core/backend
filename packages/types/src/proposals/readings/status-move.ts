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
  FORWARD_REFUSALS,
  LIFECYCLE_CATEGORIES,
  LIFECYCLE_CATEGORY_TONE,
  isTerminalLifecycleCategory,
  type ForwardRefusal,
  type LifecycleCategory,
} from "../../lifecycle/index.js";
import type { UnitTone } from "../../units/state.js";
import { resolveActionLabel } from "../../vocabulary/index.js";
import { proposalsT } from "../copy.js";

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
  /**
   * The steps on the way, in order, before `to` (Fixing → [Fixed] →
   * Verified): two moves asked one after the other, merged into one request.
   * Empty for a one-step move.
   */
  via: StatusSide[];
  /**
   * The thing moved after the move was asked (a pending request only), read
   * by the pod against its kind's steps (`decideForwardMove`). `applies`:
   * approving still moves it, from `now`; otherwise `refusal` says why not.
   * `line` is the card's sentence.
   */
  movedSince: {
    now: StatusSide;
    applies: boolean;
    refusal: ForwardRefusal | null;
    line: string;
  } | null;
  /**
   * The verbs of a move of several steps still to take: approve every step
   * ("Approve to Verified", the primary), or stop at one on the way ("Stop
   * at Fixed"). null when there is no step left to stop at.
   */
  pathChoice: {
    approve: { key: string; label: string };
    stops: Array<{ key: string; label: string }>;
  } | null;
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

function isRefusal(v: unknown): v is ForwardRefusal {
  return (
    typeof v === "string" && (FORWARD_REFUSALS as readonly string[]).includes(v)
  );
}

const sides = (raw: unknown): StatusSide[] =>
  Array.isArray(raw)
    ? raw.flatMap((r) => {
        const s = side(r);
        return s ? [s] : [];
      })
    : [];

/** The pod's `statusMove` (unknown shape on the wire), or null when absent. */
export function statusMoveView(raw: unknown): StatusMoveView | null {
  if (!raw || typeof raw !== "object") return null;
  const move = raw as {
    from?: unknown;
    to?: unknown;
    path?: unknown;
    movedSince?: unknown;
  };
  const to = side(move.to);
  if (!to) return null;
  const t = proposalsT();
  // The pod's path holds every step, the last one `to`.
  const path = sides(move.path);
  const via =
    path.length > 1 && path[path.length - 1]!.key === to.key
      ? path.slice(0, -1)
      : [];

  let movedSince: StatusMoveView["movedSince"] = null;
  // Steps of the path still ahead of where it stands: all of them, unless it
  // moved forward since (the pod names the ones left).
  let ahead = via.map((s) => s.key);
  const since =
    move.movedSince && typeof move.movedSince === "object"
      ? (move.movedSince as Record<string, unknown>)
      : null;
  const now = since ? side(since.now) : null;
  if (since && now) {
    const applies = since.applies === true;
    const refusal = !applies && isRefusal(since.refusal) ? since.refusal : null;
    movedSince = {
      now,
      applies,
      refusal: applies ? null : (refusal ?? "other_branch"),
      line: applies
        ? t("proposals.reading.move.movedSince", {
            now: now.label,
            to: to.label,
          })
        : t(`proposals.reading.move.stale.${refusal ?? "other_branch"}`, {
            now: now.label,
            to: to.label,
          }),
    };
    const remaining = Array.isArray(since.remaining)
      ? since.remaining.filter((k): k is string => typeof k === "string")
      : [];
    ahead = applies ? ahead.filter((k) => remaining.includes(k)) : [];
  }
  const stops = via.filter((s) => ahead.includes(s.key));
  return {
    from: side(move.from),
    to,
    final: to.category ? isTerminalLifecycleCategory(to.category) : false,
    via,
    movedSince,
    pathChoice:
      stops.length > 0
        ? {
            approve: {
              key: to.key,
              label: t("proposals.reading.move.approveTo", {
                verb: resolveActionLabel("approve", "imperative"),
                status: to.label,
              }),
            },
            stops: stops.map((s) => ({
              key: s.key,
              label: t("proposals.reading.move.stopAt", { status: s.label }),
            })),
          }
        : null,
  };
}
