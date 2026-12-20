/**
 * THE WRITE DOOR of the pod setting `holdResumeEvaluation` (W-off, founder
 * decision F3): the owner's ask to switch hold-resume's evaluation off, now
 * that the Waits resume every paused thing bound to one.
 *
 * Before it, the only way to set it was a raw write to `pod_settings`. Now:
 *  - only a pod admin who is a signed-in PERSON writes it (the router checks
 *    both: an agent, a key or a Hub call never flips how holds resume);
 *  - the value is one of `on` | `off`, never free text (the reader,
 *    `holdResumeOffAsked`, takes any case; this door stores lower case);
 *  - who changed it, when and from what is stored IN THE SAME UPDATE as the
 *    value (`holdResumeEvaluationChange`), so the record cannot be lost
 *    while the change lands, and is logged. (No events row: an audit type
 *    for it is not in the fact catalog yet, lane E's file; follow-up.)
 *  - the answer is the switch as the worker will judge it
 *    (`holdResumeSwitch`): asking `off` is not being off. It takes only after
 *    7 days with no paused thing lacking a Wait, so the person sees why it
 *    is still on.
 * A process keeps the switch's answer up to 10 minutes (the worker's cache),
 * so a change reaches a running worker within that time.
 */
import { randomUUID } from "node:crypto";
import { db, drizzleSql, eq } from "@synap/database";
import { podSettings } from "@synap/database/schema";
import {
  HOLD_RESUME_EVALUATION_SETTING,
  holdResumeOffAsked,
  holdResumeSwitch,
} from "@synap/jobs/workers/hold-resume.js";
import { createLogger } from "@synap-core/core";

const logger = createLogger({ module: "hold-resume-evaluation" });

export type HoldResumeEvaluationChoice = "on" | "off";

/** Who last changed the setting, stored beside it in the same update. */
export const HOLD_RESUME_EVALUATION_CHANGE_SETTING =
  "holdResumeEvaluationChange";

export interface HoldResumeEvaluationChange {
  by: string;
  at: string;
  from: HoldResumeEvaluationChoice;
  to: HoldResumeEvaluationChoice;
}

/** Why the switch is where it is (the worker's `HoldResumeSwitch.code`). */
export type HoldResumeEvaluationCode =
  "clean" | "gap" | "not_asked" | "not_zero" | "too_young";

export interface HoldResumeEvaluationState {
  /** What the pod setting asks: `off` only when it reads `off`. */
  asked: HoldResumeEvaluationChoice;
  /** Whether the evaluation IS off: the ask AND the pod's 7 clean days. */
  off: boolean;
  /** Why, as a code pod admin words in the person's language. */
  code: HoldResumeEvaluationCode;
  /** Why, in words (the worker's own reason, English, for logs and agents). */
  reason: string;
  /** The last change through this door; null when never changed here. */
  lastChange: HoldResumeEvaluationChange | null;
}

async function readRow(): Promise<{
  id: string;
  settings: Record<string, unknown>;
} | null> {
  const [row] = await db
    .select({ id: podSettings.id, settings: podSettings.settings })
    .from(podSettings)
    .orderBy(podSettings.createdAt)
    .limit(1);
  return row
    ? { id: row.id, settings: (row.settings ?? {}) as Record<string, unknown> }
    : null;
}

function choiceOf(value: unknown): HoldResumeEvaluationChoice {
  return holdResumeOffAsked(typeof value === "string" ? value : null)
    ? "off"
    : "on";
}

function changeOf(value: unknown): HoldResumeEvaluationChange | null {
  if (!value || typeof value !== "object") return null;
  const c = value as Partial<HoldResumeEvaluationChange>;
  return typeof c.by === "string" &&
    typeof c.at === "string" &&
    (c.from === "on" || c.from === "off") &&
    (c.to === "on" || c.to === "off")
    ? (c as HoldResumeEvaluationChange)
    : null;
}

/** The setting as asked, the switch as the worker judges it, the last change. */
export async function readHoldResumeEvaluationState(
  now: Date = new Date()
): Promise<HoldResumeEvaluationState> {
  const row = await readRow();
  const raw = row?.settings[HOLD_RESUME_EVALUATION_SETTING];
  const asked = choiceOf(raw);
  const judged = await holdResumeSwitch(now, asked);
  return {
    asked,
    off: judged.off,
    code: judged.code,
    reason: judged.reason,
    lastChange: changeOf(row?.settings[HOLD_RESUME_EVALUATION_CHANGE_SETTING]),
  };
}

/**
 * Set the ask. The caller (`podHealth.setHoldResumeEvaluation`) has checked
 * the pod admin and the signed-in person. Asking what is already asked
 * writes nothing. The value and its change record land in ONE update.
 */
export async function setHoldResumeEvaluation(
  input: { userId: string; choice: HoldResumeEvaluationChoice },
  now: Date = new Date()
): Promise<HoldResumeEvaluationState & { changed: boolean }> {
  const row = await readRow();
  const from = choiceOf(row?.settings[HOLD_RESUME_EVALUATION_SETTING]);
  if (from === input.choice) {
    return { ...(await readHoldResumeEvaluationState(now)), changed: false };
  }
  const change: HoldResumeEvaluationChange = {
    by: input.userId,
    at: now.toISOString(),
    from,
    to: input.choice,
  };
  const patch = {
    [HOLD_RESUME_EVALUATION_SETTING]: input.choice,
    [HOLD_RESUME_EVALUATION_CHANGE_SETTING]: change,
  };
  if (row) {
    await db
      .update(podSettings)
      .set({
        settings: drizzleSql`coalesce(${podSettings.settings}, '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb`,
        updatedAt: now,
      })
      .where(eq(podSettings.id, row.id));
  } else {
    await db.insert(podSettings).values({ id: randomUUID(), settings: patch });
  }
  logger.info(
    { userId: input.userId, from, to: input.choice },
    "hold-resume evaluation: the pod setting was changed"
  );
  return { ...(await readHoldResumeEvaluationState(now)), changed: true };
}
