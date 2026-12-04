/**
 * work.owed_to_person — what the pod owner owes now.
 *
 * Measures: THE needs-you number of the pod OWNER (`resolvePodOwnerUserId`,
 *   `services/capabilities/pod-owner.ts`: the owner/admin of the pod-admin
 *   space), read through THE needs-you door, `signals.needsYou`
 *   (`routers/signals.ts`): the same attention read and `countNeedsYou`
 *   (`services/signals/needs-you-union.ts`) the badge, the Inbox and
 *   `synap_needs_you` answer from. Never a second count (finding aa8cde47:
 *   screens that count apart disagree). Called as the owner, with a server
 *   context (the pattern `workspace-retire-into.ts` uses for its doors), and
 *   no request grant: the whole read, nothing withheld.
 * Value: `count.needsYou`; breakdown {count, oldestDays}: the age of the
 *   oldest needs-you row read (rows capped at {@link ROWS_LIMIT}: past it the
 *   count and the age are floors, `exact: false`).
 * Window: now (windowDays 0). A pod with no owner yet is not measured.
 * Mark: neutral, or attention when the oldest item waited
 *   {@link OWED_OLDEST_ATTENTION_DAYS} days or more.
 */

import type { Context } from "../../../../context.js";
import { resolvePodOwnerUserId } from "../../../capabilities/pod-owner.js";
import { db } from "@synap/database";
import type { MetricDefinition, MetricValue } from "../types.js";

/** Default (INFER): the oldest item waiting this many days reads attention. */
export const OWED_OLDEST_ATTENTION_DAYS = 7;
/** The most needs-you rows read (the door's own maximum). */
const ROWS_LIMIT = 200;
const DAY_MS = 86_400_000;

export interface OwnerNeedsYou {
  /** THE needs-you number. */
  count: number;
  /** When the oldest row read happened; null with no row. */
  oldestAt: Date | null;
  /** A half or the row list hit its cap. */
  truncated: boolean;
}

/** PURE: the reading of the owner's needs-you. */
export function shapeOwedToPerson(n: OwnerNeedsYou, now: Date): MetricValue {
  const oldestDays =
    n.oldestAt === null
      ? 0
      : Math.max(
          0,
          Math.floor((now.getTime() - n.oldestAt.getTime()) / DAY_MS)
        );
  const breakdown = { count: n.count, oldestDays };
  const floor = n.truncated ? "+" : "";
  if (n.count === 0) {
    return {
      value: 0,
      exact: !n.truncated,
      mark: "neutral",
      reason: "Nothing waits on the pod owner.",
      breakdown,
    };
  }
  const old = oldestDays > OWED_OLDEST_ATTENTION_DAYS;
  return {
    value: n.count,
    exact: !n.truncated,
    mark: old ? "attention" : "neutral",
    reason:
      `${n.count}${floor} things wait on the pod owner; the oldest has waited ${oldestDays} ${oldestDays === 1 ? "day" : "days"}` +
      (old ? `, ${OWED_OLDEST_ATTENTION_DAYS} days or more.` : "."),
    breakdown,
  };
}

/** Read the owner's needs-you through THE door (`signals.needsYou`). */
export async function readOwnerNeedsYou(
  ownerUserId: string
): Promise<OwnerNeedsYou> {
  const { signalsRouter } = await import("../../../../routers/signals.js");
  const ctx = {
    db,
    authenticated: true as const,
    userId: undefined as string | undefined,
    workspaceId: null,
  } as unknown as Context;
  const answer = await signalsRouter
    .createCaller(ctx)
    .needsYou({ limit: ROWS_LIMIT });
  let oldest: number | null = null;
  for (const row of answer.rows.needs_you) {
    const t = new Date(row.occurredAt).getTime();
    if (Number.isFinite(t) && (oldest === null || t < oldest)) oldest = t;
  }
  return {
    count: answer.count.needsYou,
    oldestAt: oldest === null ? null : new Date(oldest),
    truncated: answer.truncated,
  };
}

export const owedToPersonMetric: MetricDefinition = {
  key: "work.owed_to_person",
  section: "work",
  label: "Waiting on the owner",
  unit: "count",
  cadence: "live",
  windowDays: 0,
  subject: "session",
  async read(ctx) {
    const owner = await resolvePodOwnerUserId();
    if (!owner) {
      return {
        value: null,
        mark: "neutral",
        reason:
          "The pod has no owner yet, so what waits on them is not measured.",
      };
    }
    return shapeOwedToPerson(await readOwnerNeedsYou(owner), ctx.now);
  },
};
