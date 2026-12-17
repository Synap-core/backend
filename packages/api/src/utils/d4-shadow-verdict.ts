/**
 * D4 SHADOW VERDICT: measure, change nothing (finding 960ff25a).
 *
 * A turn of the AI service authenticates with a pod-signed delegation
 * (`authenticateIsDelegation`). Its `act.sub` is recorded only as the turn's
 * delegated agent (`runWithDelegatedTurnAgent`), never as the acting agent, so
 * a write whose door names no persona (`agentUserId`) is decided by the gate
 * with NO agent: the person's ladder, or the anonymous AI ladder for a door
 * that stamps `source: "intelligence"`.
 *
 * The planned fix makes `act.sub` the lowest-priority default (ambient acting
 * agent > body persona > delegated turn agent). Before it is enforced, this
 * logs, for every such write, what the gate WOULD decide with `act.sub` as the
 * agent, beside what it decided. One pino line, msg `d4-shadow-verdict`.
 *
 * What it costs and what it never does:
 *  - Only a write that reaches the gate inside a D4 turn, made for the turn's
 *    own operator, with no acting agent and no body persona, runs it; every
 *    other write pays one ALS read. A write the turn makes for another person
 *    is skipped: the (person, agent) pair would be wrong.
 *  - It runs the gate's own dry-run (`previewPermissionDecision`): no proposal,
 *    no event, no cap. Reads only, except the gate's existing grant-refusal
 *    notes (`recordGrantDenial`, `noteAccessRefusal`), which are no-ops for an
 *    IS delegation (no API key). NOT awaited: the write's latency and result
 *    never depend on it. A failed preview is logged as `shadow: "error"`, one
 *    slower than {@link SHADOW_TIMEOUT_MS} as `shadow: "timeout"` (its slot is
 *    freed). The chain ends in a catch: nothing it does can reject unhandled.
 *  - It is bounded: at most ONE shadow in flight per request (the turn's scope
 *    object), and at most {@link MAX_SHADOWS_IN_FLIGHT} in the process. Over
 *    either bound the write is not previewed: it logs one line with
 *    `shadow: "dropped"` and `droppedBy`, so the rate per door can be
 *    reweighted. postgres.js does not expose its pool's queue, so the process
 *    cap stands in for "the pool is busy": the ladder runs some reads in
 *    `Promise.all`, so shadows hold up to ~12 of the pool's connections
 *    (default pool: 50).
 *  - It replays the gate only. A door that adds its own agent checks before
 *    the gate (hand-off, stage gate, forced proposals for agents) is not
 *    replayed, so for those doors `shadow` can understate a proposal.
 */

import { getActingAgentUserId, getDelegatedTurnAgent } from "@synap/database";
import { createLogger } from "@synap-core/core";

const logger = createLogger({ module: "d4-shadow-verdict" });

export type GateVerdict = "execute" | "propose" | "deny";

type ShadowVerdict = GateVerdict | "error" | "timeout" | "dropped";

/** The gate's result, as the shadow line names it. */
export function verdictOf(
  result: { denied: true } | { granted: boolean }
): GateVerdict {
  if ("denied" in result) return "deny";
  return result.granted ? "execute" : "propose";
}

interface ShadowOpts {
  userId: string;
  agentUserId?: string | null;
  workspaceId?: string | null;
  subjectType: string;
  action: string;
  source?: string | null;
  sessionId?: string | null;
}

const isGateVerdict = (v: ShadowVerdict): v is GateVerdict =>
  v === "execute" || v === "propose" || v === "deny";

/** Shadows the whole process may run at once (see the header). */
export const MAX_SHADOWS_IN_FLIGHT = 4;
/** A preview slower than this is logged as `timeout` and frees its slot. */
export const SHADOW_TIMEOUT_MS = 5_000;

const TIMED_OUT = { shadow: "timeout", reason: null } as const;

/** In-process running total per (eventKey, actual, shadow). */
const counts = new Map<string, number>();
/** Shadows still running: awaited only by tests (`settleD4ShadowVerdicts`). */
const pending = new Set<Promise<void>>();
/** The requests (turn scope objects) that have a shadow running. */
const busyTurns = new WeakSet<object>();

function logShadow(
  opts: ShadowOpts,
  agentUserId: string,
  actual: GateVerdict,
  shadow: ShadowVerdict,
  extra: { shadowReason?: string | null; droppedBy?: "request" | "process" }
): void {
  const eventKey = `${opts.subjectType}/${opts.action}`;
  const key = `${eventKey}|${actual}|${shadow}`;
  const count = (counts.get(key) ?? 0) + 1;
  counts.set(key, count);
  logger.info(
    {
      eventKey,
      source: opts.source ?? null,
      actual,
      shadow,
      // Which rung refused, when the shadow is a deny.
      shadowReason: extra.shadowReason ?? null,
      ...(extra.droppedBy ? { droppedBy: extra.droppedBy } : {}),
      // Only a verdict can differ; dropped, error and timeout measured none.
      differs: isGateVerdict(shadow) ? shadow !== actual : null,
      sessionId: opts.sessionId ?? null,
      workspaceId: opts.workspaceId ?? null,
      agentUserId,
      count,
    },
    "d4-shadow-verdict"
  );
}

/**
 * Log the shadow verdict of a write the gate just decided with no agent, when
 * it ran inside a D4 turn. `preview` is the gate's dry-run door, passed in so
 * this module does not import the gate (no cycle). Never throws, never
 * rejects.
 */
export function shadowD4Verdict<O extends ShadowOpts>(
  opts: O,
  actual: GateVerdict,
  preview: (opts: O) => Promise<{ decision: GateVerdict; reason?: string }>
): void {
  try {
    if (getActingAgentUserId() || opts.agentUserId) return;
    const turn = getDelegatedTurnAgent();
    if (!turn) return;
    if (turn.operatorUserId !== opts.userId) return;
    const agentUserId = turn.agentUserId;

    const droppedBy = busyTurns.has(turn)
      ? ("request" as const)
      : pending.size >= MAX_SHADOWS_IN_FLIGHT
        ? ("process" as const)
        : undefined;
    if (droppedBy) {
      logShadow(opts, agentUserId, actual, "dropped", { droppedBy });
      return;
    }

    busyTurns.add(turn);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<typeof TIMED_OUT>((resolve) => {
      timer = setTimeout(() => resolve(TIMED_OUT), SHADOW_TIMEOUT_MS);
      timer.unref?.();
    });
    let started: Promise<{ decision: GateVerdict; reason?: string }>;
    try {
      started = preview({ ...opts, agentUserId });
    } catch (err) {
      started = Promise.reject(err);
    }
    const previewed = started
      .then((p) => ({
        shadow: p.decision as ShadowVerdict,
        reason: p.decision === "deny" ? (p.reason ?? null) : null,
      }))
      .catch((err: unknown) => {
        logger.debug(
          { err, eventKey: `${opts.subjectType}/${opts.action}` },
          "d4-shadow-verdict preview failed"
        );
        return { shadow: "error" as const, reason: null };
      });
    const run: Promise<void> = Promise.race([previewed, timedOut])
      .then(({ shadow, reason }) => {
        logShadow(opts, agentUserId, actual, shadow, { shadowReason: reason });
      })
      .finally(() => {
        clearTimeout(timer);
        pending.delete(run);
        busyTurns.delete(turn);
      })
      // Terminal: a throwing logger must never reach the process's
      // unhandled-rejection handler (it exits the API).
      .catch(() => {});
    pending.add(run);
  } catch {
    // Measuring never breaks the write it measures.
  }
}

/** Tests only: wait for every shadow started so far. */
export async function settleD4ShadowVerdicts(): Promise<void> {
  await Promise.all([...pending]);
}
