/**
 * ONE EDGE READ SHAPE (plan "Links keep their history" W2 L4; decision
 * 0180ee35: a link is never deleted to express a change of state).
 *
 * A link is stored with a STATE (`active` | `released` | `voided`), the
 * release facts, a settle snapshot (`settled`: the target's first verdict)
 * and its successor (`replaced_by_link_id`). What it MEANS to a reader is
 * derived here, once, from those facts and (when the reader has it) the
 * target's own status:
 *
 *   - `voided`   — it was never true (a link made by mistake): no reader
 *                  counts it;
 *   - `released` — it held and was let go, with who, when and why;
 *   - `replaced` — a newer link took its place (`replacedBy`);
 *   - `delivered` / `dropped` — the target settled: the snapshot when one was
 *                  saved (first verdict wins), else the target's status read
 *                  now (`classifyDependencyBlocker`);
 *   - `open`     — it holds, and its target has not settled.
 *
 * `live` is the one test every reader asks ("does this link still hold?"):
 * only an ACTIVE row with no successor is live. A released or voided link
 * NEVER reads as live, whatever its target did.
 *
 * Pure: no I/O. The reads that build it live in the backend
 * (`api/services/links/edge-view-read.ts`).
 */
import type { SessionClosedAs } from "../focus-sessions/statuses.js";
import type { LifecycleCategory } from "../lifecycle/option.js";
import {
  classifyDependencyBlocker,
  type DependencyOutcome,
} from "./dependency.js";

/** The stored states of a link (mirrors `LINK_STATES`, `@synap/database`). */
export const EDGE_STATES = ["active", "released", "voided"] as const;
export type EdgeState = (typeof EDGE_STATES)[number];

/** What a link means to a reader, derived on read. */
export const EDGE_OUTCOMES = [
  "open",
  "delivered",
  "dropped",
  "released",
  "voided",
  "replaced",
] as const;
export type EdgeOutcome = (typeof EDGE_OUTCOMES)[number];

/** The settle snapshot as stored (`links.settled`). */
export interface EdgeSettled {
  outcome: Exclude<DependencyOutcome, "open">;
  at: string;
  transitionEventId: string | null;
}

/** One end of an edge. */
export interface EdgeEnd {
  kind: string;
  id: string;
}

/** THE edge read shape. */
export interface EdgeView {
  id: string;
  /** The link type (`blocked_by`, `serves`, `assigned_to`, …). */
  type: string;
  from: EdgeEnd;
  to: EdgeEnd;
  /** When the pod recorded it (ISO). */
  created: string;
  outcome: EdgeOutcome;
  /** Does it still hold? Only an active link with no successor. */
  live: boolean;
  /** When its target settled (ISO), from the snapshot; null when not settled. */
  settledAt: string | null;
  /** When it was released or voided (ISO); null while active. */
  releasedAt: string | null;
  /** Who released or voided it (a person or agent id). */
  releasedBy: string | null;
  /** Why it was released or voided, in words. */
  reason: string | null;
  /** The link that replaces it. */
  replacedBy: string | null;
}

/** The stored facts of a link a reader passes in (a `links` row's columns). */
export interface EdgeRow {
  id: string;
  linkType: string;
  fromType: string;
  fromId: string;
  toType: string;
  toId: string;
  createdAt: Date | string;
  state?: string | null;
  releasedAt?: Date | string | null;
  releasedBy?: string | null;
  releaseReason?: string | null;
  settled?: unknown;
  replacedByLinkId?: string | null;
}

/** The target's status, when the reader read it (for an unsettled link). */
export interface EdgeTargetState {
  status: string | null | undefined;
  category?: LifecycleCategory | null;
  closedAs?: SessionClosedAs | null;
  skipped?: boolean | null;
}

const iso = (v: Date | string | null | undefined): string | null =>
  v == null ? null : v instanceof Date ? v.toISOString() : String(v);

/** A stored state this reader does not know reads as active (never hides a row). */
function stateOf(row: EdgeRow): EdgeState {
  const s = row.state ?? "active";
  return (EDGE_STATES as readonly string[]).includes(s)
    ? (s as EdgeState)
    : "active";
}

/** The snapshot, when it is one (a malformed value is "not settled"). */
export function edgeSettledOf(value: unknown): EdgeSettled | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (v.outcome !== "delivered" && v.outcome !== "dropped") return null;
  if (typeof v.at !== "string") return null;
  return {
    outcome: v.outcome,
    at: v.at,
    transitionEventId:
      typeof v.transitionEventId === "string" ? v.transitionEventId : null,
  };
}

/**
 * THE derivation. `target` is the target's status when the reader read it;
 * without it (and with no snapshot) an active link is `open`.
 */
export function edgeViewOf(row: EdgeRow, target?: EdgeTargetState): EdgeView {
  const state = stateOf(row);
  const settled = edgeSettledOf(row.settled);
  const replacedBy = row.replacedByLinkId ?? null;
  let outcome: EdgeOutcome;
  if (state === "voided") outcome = "voided";
  else if (state === "released") outcome = "released";
  else if (replacedBy) outcome = "replaced";
  else if (settled) outcome = settled.outcome;
  else if (target)
    outcome = classifyDependencyBlocker(
      row.toType,
      target.status,
      target.category,
      target.closedAs,
      target.skipped
    );
  else outcome = "open";
  return {
    id: row.id,
    type: row.linkType,
    from: { kind: row.fromType, id: row.fromId },
    to: { kind: row.toType, id: row.toId },
    created: iso(row.createdAt) ?? "",
    outcome,
    live: state === "active" && !replacedBy,
    settledAt: settled?.at ?? null,
    releasedAt: state === "active" ? null : iso(row.releasedAt),
    releasedBy: state === "active" ? null : (row.releasedBy ?? null),
    reason: state === "active" ? null : (row.releaseReason ?? null),
    replacedBy,
  };
}

/** Does this stored row still hold? The live test, without building a view. */
export function isLiveEdgeRow(
  row: Pick<EdgeRow, "state" | "replacedByLinkId">
): boolean {
  return stateOf(row as EdgeRow) === "active" && !row.replacedByLinkId;
}
