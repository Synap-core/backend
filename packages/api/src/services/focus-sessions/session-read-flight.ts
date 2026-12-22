/**
 * ONE BUILD PER IDENTICAL SESSION READ IN FLIGHT. On the founder's pod (22 Dec
 * 2026, Postgres saturated: 478 s of database time per 120 s on 4 CPUs)
 * `synap_get_session` was the costliest agent tool: 595 calls in 30 min at
 * 2.06 s mean, 1,224 s in all. The bridge reads it on every feed event, often
 * several times at once for the same session, and each read builds the
 * continuation packet (about 30 reads). A read that starts while an identical
 * one is running joins it instead of building its own.
 *
 * Nothing is kept: the entry is gone the moment the build settles, so a later
 * read builds again and sees every change. A rejected build reaches only the
 * reads that joined it. Each caller gets its own copy of the answer, so one
 * caller's edits never reach another. No short keep after the build: the
 * answer reads a dozen tables (room, proposals, runners, PR states...), so no
 * cheap value (such as the session's `updatedAt`) says it is still current.
 *
 * Identical means the same answer for the same data: the key holds every
 * input the read depends on ({@link sessionReadFlightKey}), so two principals
 * never share one.
 */
import {
  getActingAgentUserId,
  getRequestApiKeyId,
  getRequestGrant,
  getTurnCallerAgentUserId,
  getTurnChannelId,
  isProbeWriteContext,
} from "@synap/database";

const running = new Map<string, Promise<unknown>>();

/** `build()`, or the identical build already running under `key`. */
export function shareSessionRead<T>(
  key: string,
  build: () => Promise<T>
): Promise<T> {
  let flight = running.get(key) as Promise<T> | undefined;
  if (!flight) {
    const started: Promise<T> = build().finally(() => {
      if (running.get(key) === started) running.delete(key);
    });
    running.set(key, started);
    flight = started;
  }
  return flight.then((answer) => structuredClone(answer));
}

/** How many builds are running now (tests: nothing is kept once settled). */
export function sessionReadsInFlight(): number {
  return running.size;
}

/**
 * The key of a session read: what the door was asked and who asks it.
 *
 * - `read`: the door's own inputs: the session id it resolved, the person
 *   (`userId`, the read floor of the row and of every section), the agent the
 *   key acts as, every argument (`detail` decides `ownerDeploys` and which
 *   sections are read; `commitSha` the deploys) and how the id was found (an
 *   inferred id is said in the answer).
 * - the request context the read floors consult beneath the door
 *   (`request-write-context.ts`): the calling key, its grant (the grant read
 *   clause bounds every repository read), the acting agent, an AI-service
 *   turn's channel and outside caller (both widen or narrow the grant read),
 *   and the probe flag (probe rows are hidden from normal reads).
 */
export function sessionReadFlightKey(read: {
  door: string;
  sessionId: string;
  userId: string;
  agentUserId: string | null;
  args: unknown;
  via: string | null;
}): string {
  return JSON.stringify({
    door: read.door,
    sessionId: read.sessionId,
    userId: read.userId,
    agentUserId: read.agentUserId,
    args: read.args ?? null,
    via: read.via,
    apiKeyId: getRequestApiKeyId() ?? null,
    grant: getRequestGrant() ?? null,
    actingAgentUserId: getActingAgentUserId() ?? null,
    turnChannelId: getTurnChannelId() ?? null,
    turnCallerAgentUserId: getTurnCallerAgentUserId() ?? null,
    probe: isProbeWriteContext(),
  });
}
