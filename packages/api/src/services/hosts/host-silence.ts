/**
 * SILENCE OF A HOST, DETECTED ON THE POD (host connector, lane B).
 *
 * A host cannot report its own freeze, so the pod notices. No poller, no
 * cron: ONE date Wait per (owner, host), the backbone's one door for waiting.
 *
 *  - Every accepted `host.health` ({@link armHostSilence}, called in the
 *    observation's own transaction) re-arms it: the previous Wait is
 *    superseded and a new one waits until now + periodS + graceS. Never two
 *    live Waits for one host (`uq_waits_waiting`, and the host's lock).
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
  supersedeWait,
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

/** One owner's one host: the lock and the Wait's subject. */
async function lockHost(tx: OweExecutor, userId: string, host: string) {
  const key = `${HOST_SILENCE_ORIGIN}:${userId}:${host}`;
  await (tx as WaitsExecutor).execute(
    drizzleSql`select pg_advisory_xact_lock(hashtext(${key}))`
  );
}

/**
 * Re-arm the host's silence Wait on a beat, in the caller's transaction (the
 * observation's), and owe the recovery when the host had gone silent.
 */
export async function armHostSilence(
  tx: OweExecutor,
  beat: HostBeat
): Promise<HostBeatResult> {
  const { userId, host } = beat;
  await lockHost(tx, userId, host);
  const [row] = await (tx as WaitsExecutor)
    .select()
    .from(waits)
    .where(
      and(
        eq(waits.userId, userId),
        eq(waits.subjectType, "host"),
        eq(waits.subjectId, host),
        eq(waits.origin, HOST_SILENCE_ORIGIN)
      )
    )
    // The live Wait first (two beats in one millisecond share a `created_at`).
    .orderBy(
      drizzleSql`(${waits.state} = 'waiting') desc`,
      desc(waits.createdAt)
    )
    .limit(1);
  const last = row ? waitRecordOf(row) : null;

  let recovered: OwedEvent | null = null;
  if (last?.state === "waiting") {
    const r = await supersedeWait(
      tx as WaitsExecutor,
      { id: last.id, outcomeCode: "rearmed" },
      beat.at
    );
    if (r.status !== "settled") {
      throw new Error(`host silence: the Wait ended meanwhile (${r.status})`);
    }
  } else if (
    last?.state === "fired" &&
    last.outcomeCode === HOST_SILENT_OUTCOME
  ) {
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

  const deadline = new Date(
    beat.at.getTime() + (beat.periodS + beat.graceS) * 1000
  );
  const made = await createWait(
    tx as WaitsExecutor,
    {
      userId,
      workspaceId: beat.workspaceId,
      subjectType: "host",
      subjectId: host,
      until: { date: deadline.toISOString() },
      then: {
        kind: "host_silent",
        params: {
          host,
          subjectId: beat.subjectId,
          lastSeenAt: beat.at.toISOString(),
          periodS: beat.periodS,
          graceS: beat.graceS,
        },
      },
      since: beat.at,
      origin: HOST_SILENCE_ORIGIN,
    },
    beat.at
  );
  if (made.status === "invalid") {
    throw new Error(`host silence: ${made.message}`);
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
 * THE `host_silent` EFFECT: the date passed with no newer beat. Owes ONE
 * `host.silent.completed` in the Wait's own transaction; the Wait then ends
 * `fired` with {@link HOST_SILENT_OUTCOME}, which is what the next beat reads.
 * Moves nothing (a notice: the chain guard does not apply).
 */
export const hostSilentWaitEffect: WaitEffectInTransaction = {
  moves: false,
  origins: [HOST_SILENCE_ORIGIN],
  async apply(tx, { wait, effect }) {
    if (wait.subjectType !== "host") {
      return { status: "lost", outcomeCode: "not_a_host" };
    }
    const p = effect.params ?? {};
    const host = typeof p.host === "string" ? p.host : wait.subjectId;
    const owed = await oweEvent(tx as OweExecutor, {
      subjectType: "host",
      subjectId: typeof p.subjectId === "string" ? p.subjectId : wait.subjectId,
      action: "silent",
      userId: wait.userId,
      workspaceId: wait.workspaceId,
      data: {
        host,
        lastSeenAt: typeof p.lastSeenAt === "string" ? p.lastSeenAt : null,
        periodS: typeof p.periodS === "number" ? p.periodS : 0,
        graceS: typeof p.graceS === "number" ? p.graceS : 0,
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
