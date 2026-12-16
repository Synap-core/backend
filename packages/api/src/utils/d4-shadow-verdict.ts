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
 *  - Only a write that reaches the gate inside a D4 turn with no acting agent
 *    and no body persona runs it; every other write pays one ALS read.
 *  - It runs the gate's own dry-run (`previewPermissionDecision`): reads only,
 *    no proposal, no event, no cap. NOT awaited: the write's latency and
 *    result never depend on it; a failure is logged as `shadow: "error"`.
 *  - It is bounded: at most ONE shadow in flight per request (the turn's scope
 *    object), and at most {@link MAX_SHADOWS_IN_FLIGHT} in the process. Over
 *    either bound the shadow is dropped, never queued, and counted on the next
 *    line (`dropped`). postgres.js does not expose its pool's queue, so the
 *    process cap stands in for "the pool is busy": shadows hold at most that
 *    many of the pool's connections (default pool: 50).
 *  - It replays the gate only. A door that adds its own agent checks before
 *    the gate (hand-off, stage gate, forced proposals for agents) is not
 *    replayed, so for those doors `shadow` can understate a proposal.
 */

import { getActingAgentUserId, getDelegatedTurnAgent } from "@synap/database";
import { createLogger } from "@synap-core/core";

const logger = createLogger({ module: "d4-shadow-verdict" });

export type GateVerdict = "execute" | "propose" | "deny";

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

/** Shadows the whole process may run at once (see the header). */
export const MAX_SHADOWS_IN_FLIGHT = 4;

/** In-process running total per (eventKey, actual, shadow). */
const counts = new Map<string, number>();
/** Shadows still running: awaited only by tests (`settleD4ShadowVerdicts`). */
const pending = new Set<Promise<void>>();
/** The requests (turn scope objects) that have a shadow running. */
const busyTurns = new WeakSet<object>();
/** Shadows dropped by a bound, since the process started. */
const dropped = { request: 0, process: 0 };

/**
 * Log the shadow verdict of a write the gate just decided with no agent, when
 * it ran inside a D4 turn. `preview` is the gate's dry-run door, passed in so
 * this module does not import the gate (no cycle).
 */
export function shadowD4Verdict<O extends ShadowOpts>(
  opts: O,
  actual: GateVerdict,
  preview: (opts: O) => Promise<{ decision: GateVerdict; reason?: string }>
): void {
  if (getActingAgentUserId() || opts.agentUserId) return;
  const turn = getDelegatedTurnAgent();
  if (!turn) return;

  const eventKey = `${opts.subjectType}/${opts.action}`;
  if (busyTurns.has(turn)) {
    dropped.request++;
    return;
  }
  if (pending.size >= MAX_SHADOWS_IN_FLIGHT) {
    dropped.process++;
    return;
  }
  busyTurns.add(turn);
  const run = preview({ ...opts, agentUserId: turn.agentUserId })
    .then((p) => ({
      shadow: p.decision as GateVerdict | "error",
      reason: p.decision === "deny" ? (p.reason ?? null) : null,
    }))
    .catch((err: unknown) => {
      logger.debug({ err, eventKey }, "d4-shadow-verdict preview failed");
      return { shadow: "error" as const, reason: null };
    })
    .then(({ shadow, reason }) => {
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
          shadowReason: reason,
          differs: shadow !== actual,
          sessionId: opts.sessionId ?? null,
          workspaceId: opts.workspaceId ?? null,
          agentUserId: turn.agentUserId,
          count,
          dropped: { ...dropped },
        },
        "d4-shadow-verdict"
      );
    })
    .finally(() => {
      pending.delete(run);
      busyTurns.delete(turn);
    });
  pending.add(run);
}

/** Tests only: wait for every shadow started so far. */
export async function settleD4ShadowVerdicts(): Promise<void> {
  await Promise.all([...pending]);
}

/** Tests only: the shadows dropped by each bound so far. */
export function d4ShadowDropped(): { request: number; process: number } {
  return { ...dropped };
}
