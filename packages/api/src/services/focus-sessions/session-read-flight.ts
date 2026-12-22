/**
 * IDENTICAL SESSION READS COLLAPSE TO AT MOST TWO BUILDS. On the founder's pod
 * (22 Dec 2026, Postgres saturated: 478 s of database time per 120 s on 4
 * CPUs) `synap_get_session` was the costliest agent tool: 595 calls in 30 min
 * at 2.06 s mean, 1,224 s in all. The bridge reads it on every feed event,
 * often several times at once for the same session, and each read builds the
 * continuation packet (about 30 reads).
 *
 * Every answer is built AFTER its request: a read never joins a build that
 * started before it, because that build may predate the caller's own write
 * (an agent that just updated an output, a bridge read woken by the write's
 * feed event). So, per key, at most ONE running build and ONE queued build:
 * a read with nothing running starts a build; a read arriving while one runs
 * joins the queued build, which starts when the running one settles. A burst
 * costs two builds however many reads it holds.
 *
 * A HUNG build is not waited on: a read arriving when the running build is
 * older than {@link SESSION_READ_JOIN_MAX_MS} (the MCP request guard answers
 * a call still running after 30 s with a timeout) builds alone, unshared.
 * Reads already queued behind it wait for it, as they did before.
 *
 * Nothing is kept: a key's entry is gone once nothing runs or waits for it,
 * so a later read builds again and sees every change. A rejected build reaches
 * only the reads that shared it; the queued build still runs. Each caller gets
 * its own copy of the answer, so one caller's edits never reach another. No
 * short keep after the build: the answer reads a dozen tables (room,
 * proposals, runners, PR states...), so no cheap value (such as the session's
 * `updatedAt`) says it is still current.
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

/** How long a running build may hold later reads behind it: the MCP request guard's timeout. */
export const SESSION_READ_JOIN_MAX_MS = 30_000;

interface KeyBuilds {
  running: { answer: Promise<unknown>; startedAt: number } | null;
  /** The build the reads that arrived while `running` ran will share. */
  queued: Promise<unknown> | null;
}

const builds = new Map<string, KeyBuilds>();

function start<T>(
  key: string,
  slot: KeyBuilds,
  build: () => Promise<T>
): Promise<T> {
  const answer: Promise<T> = build().finally(() => {
    if (slot.running?.answer === answer) slot.running = null;
    if (!slot.running && !slot.queued && builds.get(key) === slot) {
      builds.delete(key);
    }
  });
  slot.running = { answer, startedAt: Date.now() };
  return answer;
}

/**
 * The answer of a build that starts after this call: a new one, or the one
 * queued behind the build running under `key`.
 */
export function shareSessionRead<T>(
  key: string,
  build: () => Promise<T>
): Promise<T> {
  let slot = builds.get(key);
  if (!slot) {
    slot = { running: null, queued: null };
    builds.set(key, slot);
  }
  let answer: Promise<T>;
  if (!slot.running) {
    answer = start(key, slot, build);
  } else if (Date.now() - slot.running.startedAt > SESSION_READ_JOIN_MAX_MS) {
    answer = build();
  } else {
    if (!slot.queued) {
      const s = slot;
      const settled = () => {
        s.queued = null;
        return start(key, s, build);
      };
      s.queued = s.running!.answer.then(settled, settled);
    }
    answer = slot.queued as Promise<T>;
  }
  return answer.then((value) => structuredClone(value));
}

/** How many keys have a build running or queued (tests: nothing is kept once settled). */
export function sessionReadsInFlight(): number {
  return builds.size;
}

/**
 * Tests only: forget every running and queued build, so a row that failed with a build left
 * pending cannot make the rows after it queue behind that build (a negative control showed one
 * red row turning seven others red, 22 Dec 2026).
 */
export function forgetSessionReadFlightsForTests(): void {
  builds.clear();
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
