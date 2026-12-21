/**
 * THE WAKE AS A WAIT'S EFFECT (`wake_session`, plan "One wake door" D1a): a
 * Wait whose `then` is `wake_session` wakes whatever agent holds its target
 * session through THE door (`wakeSessionHolder`). Registered at boot by
 * apps/api (`registerWaitEffect`), beside the other effects.
 *
 * OUTSIDE a transaction (`WaitEffectOutside`): the door posts a note and may
 * call out (a dispatch agent's binding). The evaluator claims the Wait first,
 * so two runners never both run it, and a runner that dies leaves the Wait
 * waiting: the sweeper's tick sends it again once the claim runs out. Never
 * `afterCommit`, which is at most once (a crash lost the wake).
 *
 * AT MOST ONCE per Wait: the door posts its note under `idempotencyKey`
 * (`params.idempotencyKey`, else `wait:<id>`), and a replay answers `already`.
 *
 * Its producers: a hold that asked to wake (`bindHoldWaits`), and news the
 * agent must act on (`session-wake-waits.ts`: a blocker delivered, a lane's
 * run ended or the lane ended, the answer to a run that ended blocked).
 *
 * What the agent is told comes from the Wait's params: `reason` (the pod's
 * line), `context` and `evidence` (fenced as data by the door). A hold's wake
 * (`params.hold`, bound with the pause, `bindHoldWaits`) says it instead from
 * the resume it fires on: why the pause ended (the resume move's own reason)
 * and, for a dev hold, which fact ended it (`holdWakeInput`). Only a resume
 * the POD made wakes (a hold's `until` met, a gate it approved): a person or
 * an agent resuming the session by hand is already at it, and waking the
 * agent on its own move would make its own activity a restart signal.
 *
 * A Wait on an answer whose question ended unanswered wakes nobody: it ends
 * `no_answer`.
 *
 * How the door's answer ends the Wait (`wakeAnswerOf`): woken, already or
 * proposed fire it; nobody to wake (gone, ended, no agent, no live task) is
 * `lost`; a session paused or planned again before the wake may resume, so it
 * is judged again; the wake cap (`held`) is judged again in 10 minutes, never
 * lost; a failed wake is judged again with a doubling delay, never thrown (a
 * throw retries every minute, forever).
 */
import {
  db,
  eq,
  focusSessions,
  lifecycleTransitionOutbox,
} from "@synap/database";
import { createLogger } from "@synap-core/core";
import { holdSettled, type HoldEnded } from "@synap-core/types";
import type { HoldUntil, RecordedHold } from "@synap-core/types/lifecycle";
import { parseWaitUntil, type WaitRecord } from "@synap-core/types/waits";
import { readFactRows } from "@synap/jobs/workers/hold-resume.js";
import type {
  WaitEffectInput,
  WaitEffectOutside,
  WaitRunResult,
} from "@synap/jobs/workers/waits.js";
import { holdWakeInput } from "../lifecycle/hold-resume-follow-up.js";
import {
  wakeSessionHolder,
  type WakeSessionHolderInput,
  type WakeSessionHolderResult,
} from "./wake-session-holder.js";

const logger = createLogger({ module: "wake-session-wait" });

/** How long a claim holds the Wait: a note, then at most one binding call. */
export const WAKE_SESSION_LEASE_S = 120;
/** Past the wake cap: judged again after the cap's window (10 minutes). */
export const WAKE_HELD_AGAIN_S = 600;
/** A failed wake's first retry, then doubled up to the last. */
export const WAKE_FAILED_AGAIN_MIN_S = 60;
export const WAKE_FAILED_AGAIN_MAX_S = 3600;

/** What the door's answer makes of the Wait (see the header). */
export function wakeAnswerOf(
  woke: WakeSessionHolderResult,
  p: {
    /** The session's status, read when the door found it not active. */
    sessionStatus: string | null;
    /** The delay before this run (its last deferral or claim), in seconds. */
    lastDelaySeconds: number;
    /** The Wait's own lapse has come: a failed or paused wake is not judged again. */
    lapsed: boolean;
  }
): WaitRunResult {
  switch (woke.status) {
    case "woken":
    case "already":
    case "proposed":
      return { status: "applied" };
    case "held":
      // The cap's window passes: never lost, even past the Wait's lapse.
      return { status: "again", afterSeconds: WAKE_HELD_AGAIN_S };
    case "failed":
      return p.lapsed
        ? { status: "lost", outcomeCode: "wake_failed" }
        : {
            status: "again",
            afterSeconds: Math.min(
              WAKE_FAILED_AGAIN_MAX_S,
              Math.max(WAKE_FAILED_AGAIN_MIN_S, p.lastDelaySeconds * 2)
            ),
          };
    case "nobody":
      return woke.why === "session_not_active" &&
        (p.sessionStatus === "paused" || p.sessionStatus === "forming") &&
        !p.lapsed
        ? { status: "again", afterSeconds: WAKE_HELD_AGAIN_S }
        : { status: "lost", outcomeCode: woke.why };
  }
}

/** The delay that led to this run: its deferral or its claim (0 the first time). */
function lastDelaySeconds(
  wait: Pick<WaitRecord, "untilAt" | "updatedAt">
): number {
  if (!wait.untilAt) return 0;
  return Math.max(
    0,
    Math.round((wait.untilAt.getTime() - wait.updatedAt.getTime()) / 1000)
  );
}

const text = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v : null;

/** The hold a hold's wake carries in its params (`bindHoldWaits`). */
type WakeHold = Pick<RecordedHold, "on" | "ref" | "reason" | "until"> & {
  since: string;
};

function holdOf(v: unknown): WakeHold | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const h = v as Record<string, unknown>;
  if (typeof h.on !== "string" || typeof h.since !== "string") return null;
  return {
    on: h.on as WakeHold["on"],
    ref: text(h.ref),
    reason: text(h.reason),
    until: (h.until as HoldUntil | null | undefined) ?? null,
    since: h.since,
  };
}

/** The move that met the Wait (the session's resume), as recorded. */
async function resumeMoveOf(
  met: WaitEffectInput["met"]
): Promise<{ actorKind: string | null; reason: string | null } | null> {
  const transitionId =
    met && (met.by === "moved" || met.by === "stands")
      ? met.move.transitionId
      : null;
  if (!transitionId) return null;
  const [row] = await db
    .select({ transition: lifecycleTransitionOutbox.transition })
    .from(lifecycleTransitionOutbox)
    .where(eq(lifecycleTransitionOutbox.transitionId, transitionId))
    .limit(1);
  if (!row) return null;
  const t = row.transition as Record<string, unknown>;
  return { actorKind: text(t.actorKind), reason: text(t.reason) };
}

/**
 * The dev fact that ended a dev hold, read as the resume read it (THE rule,
 * `holdSettled`, on the owner's own facts since the pause began); null for
 * any other hold.
 */
async function holdEndedOf(
  userId: string,
  hold: WakeHold
): Promise<HoldEnded | null> {
  if (!hold.until || !("moves" in hold.until)) return null;
  const target = parseWaitUntil(hold.until);
  if (target?.kind !== "fact") return null;
  const ref = target.ref;
  if (ref.kind === "ai") return null;
  const [rows] = await readFactRows([
    { ref, userId, since: hold.since, to: hold.until.to },
  ]);
  const settled = holdSettled(ref, hold.until, hold.since, rows ?? []);
  return settled ? { ref, settled } : null;
}

function evidenceOf(v: unknown): WakeSessionHolderInput["evidence"] {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const e = v as Record<string, unknown>;
  const said = text(e.text);
  const source = text(e.source);
  return said && source ? { text: said, source } : null;
}

export const wakeSessionWaitEffect: WaitEffectOutside = {
  leaseSeconds: WAKE_SESSION_LEASE_S,
  async run({ wait, effect, target, met, now }) {
    if (target.subjectType !== "focus_session") {
      return { status: "lost", outcomeCode: "not_a_session" };
    }
    // A Wait on an answer met because the question ENDED without one (its
    // slot retired: lapsed, closed on its own, withdrawn; or its session
    // ended): nothing was answered, so nobody is woken to read an answer.
    if (met?.by === "ended") {
      return { status: "lost", outcomeCode: "no_answer" };
    }
    const params = effect.params ?? {};
    const idempotencyKey = text(params.idempotencyKey) ?? `wait:${wait.id}`;
    const hold = holdOf(params.hold);
    let input: WakeSessionHolderInput;
    if (hold) {
      const resumed = await resumeMoveOf(met);
      if (!resumed || resumed.actorKind !== "system") {
        return { status: "lost", outcomeCode: "resumed_by_hand" };
      }
      input = holdWakeInput({
        sessionId: target.subjectId,
        hold,
        idempotencyKey,
        reason: resumed.reason,
        ended: await holdEndedOf(wait.userId, hold),
      });
    } else {
      input = {
        sessionId: target.subjectId,
        reason: text(params.reason) ?? "What this session waited on happened.",
        context: text(params.context),
        evidence: evidenceOf(params.evidence),
        idempotencyKey,
      };
    }

    let woke: WakeSessionHolderResult;
    try {
      woke = await wakeSessionHolder(input);
    } catch (err) {
      woke = {
        status: "failed",
        message: err instanceof Error ? err.message : String(err),
      };
    }
    let sessionStatus: string | null = null;
    if (woke.status === "nobody" && woke.why === "session_not_active") {
      const [row] = await db
        .select({ status: focusSessions.status })
        .from(focusSessions)
        .where(eq(focusSessions.id, target.subjectId))
        .limit(1);
      sessionStatus = row?.status ?? null;
    }
    const answer = wakeAnswerOf(woke, {
      sessionStatus,
      lastDelaySeconds: lastDelaySeconds(wait),
      lapsed: wait.lapsesAt != null && wait.lapsesAt.getTime() <= now.getTime(),
    });
    const log = {
      waitId: wait.id,
      sessionId: target.subjectId,
      idempotencyKey,
      woke,
      answer,
    };
    if (woke.status === "failed") {
      logger.error(log, "wake_session: the session's agent was NOT woken");
    } else {
      logger.info(log, "wake_session: the session's agent wake");
    }
    return answer;
  },
};
