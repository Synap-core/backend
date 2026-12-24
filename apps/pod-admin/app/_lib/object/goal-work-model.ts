/**
 * What a goal's sessions say, in the order of the promise (design note
 * 94361622 §6): the ones that NEED YOU (this goal's asks only), then the
 * open ones that are MOVING, grouped by what they wait on, a few per group.
 *
 * Every decision is a shared door's: who needs the person is
 * `needsYouReason` (`@synap-core/types/units`), what a session waits on is
 * its `holder.waitKind` (the session read's own derivation), the words are
 * `resolveWaitKindLabel`, the order is `WAIT_KINDS`. This file only sorts
 * rows into those places. PURE: no React, no tRPC.
 */

import { OPEN_SESSION_STATUSES } from "@synap-core/types/focus-sessions";
import {
  needsYouReason,
  WAIT_KINDS,
  type NeedsYouReason,
} from "@synap-core/types/units";
import {
  resolveStatusLabel,
  resolveWaitKindLabel,
} from "@synap-core/types/vocabulary";
import { goalSessionRows, type GoalSessionRow } from "./goal-page-model";

/** Rows shown per group before "Show all". */
export const GOAL_WORK_GROUP_CAP = 5;

/** The group of an open session that names no wait. */
export const NO_WAIT = "none";

/** One session of `focusSessions.list({ nextMove: true })`, as read here. */
export interface GoalWorkInput {
  id: string;
  status: string;
  title?: string | null;
  goal?: string | null;
  triage?: { pending?: boolean | null } | null;
  verificationReport?: unknown;
  unitFacts?: {
    owedFromYou: number | null;
    pendingDecisions?: number | null;
    awaitingReview?: boolean;
    draft?: boolean;
  } | null;
  holder?:
    | { status: "ok"; holder: { waitKind: string | null } }
    | { status: string }
    | null;
}

export interface GoalWorkGroup {
  /** A wait kind, or {@link NO_WAIT}. */
  key: string;
  label: string;
  /** Every row of the group; the page shows the first {@link GOAL_WORK_GROUP_CAP}. */
  rows: GoalSessionRow[];
}

export interface GoalWork {
  needsYou: GoalSessionRow[];
  moving: GoalWorkGroup[];
  /** The asks, in read order, with why each needs the person (the primary's verb). */
  asks: Array<{ sessionId: string; reason: NeedsYouReason }>;
  /** Every Moving session in read order (most recently moved first), with its wait. */
  movingRows: Array<GoalSessionRow & { wait: string }>;
  /** The open sessions in all: what the page says it left out when truncated. */
  open: number;
}

const isOpen = (status: string): boolean =>
  (OPEN_SESSION_STATUSES as readonly string[]).includes(status);

function waitKindOf(row: GoalWorkInput): string {
  const h = row.holder;
  if (h && h.status === "ok" && "holder" in h && h.holder.waitKind) {
    return h.holder.waitKind;
  }
  return NO_WAIT;
}

/**
 * Sort a goal's sessions. A session that needs the person appears under
 * Needs you ONLY (never twice); every other open one is Moving, under its
 * wait kind in the vocabulary's order, "no wait named" last. A closed
 * session is neither (what it produced is the page's last part).
 */
export function goalWork(
  sessions: ReadonlyArray<GoalWorkInput>,
  noWaitLabel: string
): GoalWork {
  const open = sessions.filter((s) => isOpen(s.status));
  const reasonOf = (s: GoalWorkInput): NeedsYouReason | null =>
    s.unitFacts
      ? needsYouReason({
          owedFromYou: s.unitFacts.owedFromYou,
          pendingDecisions: s.unitFacts.pendingDecisions,
          awaitingReview: s.unitFacts.awaitingReview,
          draft: s.unitFacts.draft,
        })
      : null;
  const needs = (s: GoalWorkInput): boolean => reasonOf(s) !== null;
  const asking = open.filter(needs);
  const rest = open.filter((s) => !needs(s));
  const byKind = new Map<string, GoalWorkInput[]>();
  for (const s of rest) {
    const k = waitKindOf(s);
    byKind.set(k, [...(byKind.get(k) ?? []), s]);
  }
  const order = [...WAIT_KINDS, NO_WAIT] as readonly string[];
  const moving = [...byKind.entries()]
    .sort(
      ([a], [b]) =>
        (order.indexOf(a) === -1 ? order.length : order.indexOf(a)) -
        (order.indexOf(b) === -1 ? order.length : order.indexOf(b))
    )
    .map(([key, rows]) => ({
      key,
      label: key === NO_WAIT ? noWaitLabel : resolveWaitKindLabel(key),
      rows: goalSessionRows(rows),
    }));
  const restRows = goalSessionRows(rest);
  return {
    // What the reader needs of these is whose turn it is: theirs. The stored
    // status ("Active") is the session's own page's.
    needsYou: goalSessionRows(asking).map((r) => ({
      ...r,
      status: { kind: "stale", label: resolveStatusLabel("waiting_on_you") },
    })),
    asks: asking.map((s) => ({
      sessionId: s.id,
      reason: reasonOf(s) as NeedsYouReason,
    })),
    movingRows: restRows.map((r, i) => ({ ...r, wait: waitKindOf(rest[i]!) })),
    moving,
    open: open.length,
  };
}
