/**
 * SILENCE OF A HOST, DETECTED ON THE POD (host connector, lane B).
 *
 * A host cannot report its own freeze, so the pod notices. No poller, no
 * cron: ONE date Wait per (owner, host), the backbone's one door for waiting.
 *
 *  - Every accepted `host.health` ({@link armHostSilence}, called in the
 *    observation's own transaction) moves it: the same Wait is re-dated to
 *    now + periodS + graceS (`redateWait`). Never two live Waits for one host.
 *  - If its date passes with no newer beat, its effect (`host_silent`,
 *    {@link hostSilentWaitEffect}) owes ONE `host.silent.completed` and the Wait
 *    ends `fired` with the code {@link HOST_SILENT_OUTCOME}: once per incident
 *    (a Wait ends once).
 *  - The next beat finds that ended Wait as the host's latest: it owes ONE
 *    `host.recovered.completed` and arms a fresh Wait.
 *
 * A beat with `healthy: false` is still a beat: the host is alive, failing.
 */
import { createLogger } from "@synap-core/core";
import {
  and,
  createWait,
  desc,
  drizzleSql,
  eq,
  redateWait,
  waitRecordOf,
  waits,
  type WaitsExecutor,
} from "@synap/database";
import {
  dispatchOwed,
  oweEvent,
  type OweExecutor,
  type OwedEvent,
} from "@synap/events";
import type { WaitEffectInTransaction } from "@synap/jobs/workers/waits.js";

const logger = createLogger({ module: "host-silence" });

/** The `origin` of every silence Wait (the door that makes it). */
export const HOST_SILENCE_ORIGIN = "host_silence";
/** The code a silence Wait ends with when it noticed silence. */
export const HOST_SILENT_OUTCOME = "host_silent";

/** What one `host.health` beat tells the silence door. */
export interface HostBeat {
  userId: string;
  workspaceId: string | null;
  host: string;
  /** The host's stable uuid as a fact subject (`events.subject_id` is a uuid). */
  subjectId: string;
  periodS: number;
  graceS: number;
  /** When the pod heard it. */
  at: Date;
}

/** The facts a beat owes besides the health itself: after commit, dispatch them. */
export interface HostBeatResult {
  recovered: OwedEvent | null;
}

/** One owner's one host: the lock every door of its silence takes first. */
async function lockHost(tx: OweExecutor, userId: string, host: string) {
  const key = `${HOST_SILENCE_ORIGIN}:${userId}:${host}`;
  await (tx as WaitsExecutor).execute(
    drizzleSql`select pg_advisory_xact_lock(hashtext(${key}))`
  );
}

/**
 * The owner rides in the Wait's part: `uq_waits_waiting` has no owner column,
 * so two owners with a host of the same name never share a key.
 */
const partOf = (userId: string) => `owner:${userId}`;

/**
 * Host names are the owner's own (v1): any of one user's keys may post any
 * host name, because every key of a user is that user's. No binding of a name
 * to a key is built.
 */
function silenceWhere(userId: string, host: string) {
  return and(
    eq(waits.userId, userId),
    eq(waits.subjectType, "host"),
    eq(waits.subjectId, host),
    eq(waits.subjectPart, partOf(userId)),
    eq(waits.origin, HOST_SILENCE_ORIGIN)
  );
}

/**
 * Feed the host's silence Wait on a beat, in the caller's transaction (the
 * observation's), and owe the recovery when the host had gone silent.
 *
 * ONE Wait per host, moved in place (`redateWait`): a beat costs one UPDATE,
 * no history row. A new Wait is made only when none is live (the first beat,
 * or the first one after an incident ended the last), so the rows of a host
 * grow with its incidents, not its beats.
 */
export async function armHostSilence(
  tx: OweExecutor,
  beat: HostBeat
): Promise<HostBeatResult> {
  const { userId, host } = beat;
  await lockHost(tx, userId, host);
  const exec = tx as WaitsExecutor;
  const effect = {
    kind: "host_silent" as const,
    params: {
      host,
      subjectId: beat.subjectId,
      lastSeenAt: beat.at.toISOString(),
      periodS: beat.periodS,
      graceS: beat.graceS,
    },
  };
  const deadline = new Date(
    beat.at.getTime() + (beat.periodS + beat.graceS) * 1000
  );

  const [live] = await exec
    .select()
    .from(waits)
    .where(and(silenceWhere(userId, host), eq(waits.state, "waiting")))
    .limit(1);
  if (live) {
    const moved = await redateWait(
      exec,
      { id: live.id, at: deadline, then: effect },
      beat.at
    );
    if (moved.status === "redated") return { recovered: null };
    // Ended since the read: cannot happen under the host's lock (the effect
    // takes it); fall through and treat the host as having no live Wait.
  }

  // No live Wait: the host's latest ended one says whether it went silent.
  const [row] = await exec
    .select()
    .from(waits)
    .where(silenceWhere(userId, host))
    .orderBy(desc(waits.createdAt))
    .limit(1);
  const last = row ? waitRecordOf(row) : null;
  let recovered: OwedEvent | null = null;
  if (last?.state === "fired" && last.outcomeCode === HOST_SILENT_OUTCOME) {
    const lastSeenAt = lastSeenOf(last.then.params) ?? last.since;
    recovered = await oweEvent(tx, {
      subjectType: "host",
      subjectId: beat.subjectId,
      action: "recovered",
      userId,
      workspaceId: beat.workspaceId,
      data: {
        host,
        silentSince: lastSeenAt.toISOString(),
        downForS: Math.max(
          0,
          Math.round((beat.at.getTime() - lastSeenAt.getTime()) / 1000)
        ),
      },
      source: "api",
      at: beat.at,
      delivery: "full",
    });
  }

  const made = await createWait(
    exec,
    {
      userId,
      workspaceId: beat.workspaceId,
      subjectType: "host",
      subjectId: host,
      subjectPart: partOf(userId),
      until: { date: deadline.toISOString() },
      then: effect,
      since: beat.at,
      origin: HOST_SILENCE_ORIGIN,
    },
    beat.at
  );
  if (made.status !== "created") {
    throw new Error(
      `host silence: no Wait was made (${made.status === "invalid" ? made.message : made.status})`
    );
  }
  return { recovered };
}

function lastSeenOf(params: Record<string, unknown> | null | undefined) {
  const v = params?.lastSeenAt;
  const at = typeof v === "string" ? new Date(v) : null;
  return at && !Number.isNaN(at.getTime()) ? at : null;
}

/** Deliver what a beat owed, after its transaction committed (never throws). */
export async function dispatchHostBeat(result: HostBeatResult): Promise<void> {
  if (result.recovered) await dispatchOwed(result.recovered);
}

/**
 * POD DOWNTIME IS NOT HOST SILENCE: after an outage, Waits stored while it
 * lasted come due at boot, before any host could report again. A process
 * that has not been up for a host's whole period + grace answers `not_yet`
 * (the Wait stays; the sweeper judges it again). `process.uptime()` is the
 * process start: no clock is stored.
 */
const processUptimeS = () => process.uptime();

/**
 * THE `host_silent` EFFECT: the date passed with no newer beat. Owes ONE
 * `host.silent.completed` in the Wait's own transaction; the Wait then ends
 * `fired` with {@link HOST_SILENT_OUTCOME}, which is what the next beat reads.
 * Moves nothing (a notice: the chain guard does not apply).
 *
 * It takes the host's lock FIRST, as every beat does, then re-reads the Wait:
 * a beat that landed while this run waited has moved the date (`not_yet`) or
 * ended nothing yet. A beat that arrives after waits for this commit, finds
 * the Wait `fired` and owes the recovery, instead of conflicting and rolling
 * its health fact back.
 */
export function makeHostSilentWaitEffect(
  opts: { uptimeS?: () => number } = {}
): WaitEffectInTransaction {
  const uptimeS = opts.uptimeS ?? processUptimeS;
  return {
    moves: false,
    origins: [HOST_SILENCE_ORIGIN],
    async apply(tx, { wait, now }) {
      if (wait.subjectType !== "host") {
        return { status: "lost", outcomeCode: "not_a_host" };
      }
      await lockHost(tx as OweExecutor, wait.userId, wait.subjectId);
      const [row] = await (tx as WaitsExecutor)
        .select()
        .from(waits)
        .where(eq(waits.id, wait.id))
        .limit(1);
      const current = row ? waitRecordOf(row) : null;
      if (!current || current.state !== "waiting") {
        return { status: "lost", outcomeCode: "ended_first" };
      }
      if (current.untilAt && current.untilAt.getTime() > now.getTime()) {
        return { status: "not_yet", outcomeCode: "rearmed" };
      }
      const p = current.then.params ?? {};
      const num = (v: unknown) => (typeof v === "number" ? v : 0);
      if (uptimeS() < num(p.periodS) + num(p.graceS)) {
        return { status: "not_yet", outcomeCode: "pod_just_started" };
      }
      const host = typeof p.host === "string" ? p.host : current.subjectId;
      const owed = await oweEvent(tx as OweExecutor, {
        subjectType: "host",
        subjectId:
          typeof p.subjectId === "string" ? p.subjectId : current.subjectId,
        action: "silent",
        userId: current.userId,
        workspaceId: current.workspaceId,
        data: {
          host,
          lastSeenAt: typeof p.lastSeenAt === "string" ? p.lastSeenAt : null,
          periodS: num(p.periodS),
          graceS: num(p.graceS),
        },
        source: "api",
        delivery: "full",
      });
      return {
        status: "applied",
        outcomeCode: HOST_SILENT_OUTCOME,
        afterCommit: async () => {
          await dispatchOwed(owed);
          logger.info({ host }, "host silent: fact owed and dispatched");
        },
      };
    },
  };
}

export const hostSilentWaitEffect = makeHostSilentWaitEffect();
