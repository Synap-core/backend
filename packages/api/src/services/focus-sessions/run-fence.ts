/**
 * THE RUN FENCE (0510, plan d8d386c6 item 1, founder option B): a worker's run
 * that was REPLACED can no longer write to its session; it is told "replaced,
 * stop".
 *
 * The case: a laptop runs a worker run on a session, then sleeps. Its runner
 * row leaves the live window, the person hands the session to another agent
 * (or a newer run starts). The laptop wakes and its run keeps writing. Now:
 *
 *   CLAIM: the worker claims a run BEFORE it launches it ({@link claimRun},
 *     `POST /api/hub/focus-sessions/:id/run-claim {process}`). In one
 *     transaction under the session's advisory lock: a session that is not
 *     the key's person's, has ended, or does not have the calling agent on
 *     its roster → `not_yours` (403 SESSION_NOT_YOURS); another worker run of
 *     the session still live, unfenced and not ended → `held` (409 RUN_HELD,
 *     the worker does not launch); else every other worker run of the session
 *     that has not ended is fenced (`fenced_by` = this process) and this one
 *     is written with the next `run_epoch`. A CLI that never calls the door
 *     is claimed LAZILY by its run's first call naming the session
 *     ({@link lazyClaimRun}, from the runner report): the newest process wins
 *     over older runs that are no longer live, on any of their rows (a live
 *     one is left alone: two live runs stay twins, as before).
 *   END: a run's `ended` report ends every row of its process on its key
 *     (its claim's row included): an ended run holds nothing and is never
 *     replaced, it finished.
 *   FENCE: a newer claim, the session's agent taken off it
 *     (`detachSessionAgent` and the wholesale roster replace: `handoff`, or
 *     the child act that took it off, `stop`, `takeover`, `reassign`), the
 *     session ending (`closed`, `setSessionStatus`). The write is
 *     `fenceSessionRuns` (@synap/database) for all but a claim, with who
 *     did it (0538).
 *   CHECK: only a request that names its run (`X-Synap-Session` + its process
 *     on the calling key) is checked ({@link readRequestRunFence}, one read,
 *     memoised per request): on every MCP write tool at the tools/call door,
 *     at the governance gate (`checkPermissionOrPropose`), and on the Hub
 *     answers wait. A fenced write is refused, {@link RunSupersededError}
 *     (409 `RUN_SUPERSEDED`); a read is not; the wait answers
 *     `{superseded: true}` at once.
 *   TELL THE WORKER: its poll names its live runs (`X-Synap-Running`); the
 *     reply names the fenced ones (`X-Synap-Fenced`, {@link fencedProcessesAmong})
 *     and why, in the same order (`X-Synap-Fence-Cause`).
 *
 * A fenced run is never live (`runnerLiveSql`): the waker, "nobody is running
 * it" and the holder read it as ended. Its end report is still recorded
 * (telemetry), but it stamps no template tried and claims no playbook run.
 */

import {
  db,
  focusSessions,
  sessionRunners,
  users,
  and,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  drizzleSql,
  getRequestApiKeyId,
  getRequestProcess,
  getRequestRunReport,
  parseProcessIdentity,
  runnerLiveSql,
  runEndedSql,
  RUN_FENCE_CAUSES,
  type RunFenceCause,
} from "@synap/database";
import { isTerminalSessionStatus } from "@synap-core/types/focus-sessions";
import { SynapError, createLogger } from "@synap-core/core";
import type { RunLauncher } from "@synap-core/types/units";
import { machineName } from "../machine-name.js";

const logger = createLogger({ module: "run-fence" });

type Database = typeof db;
/** The handle a step of the claim reads and writes through: the pool, or the claim's transaction. */
type Executor =
  Database | Parameters<Parameters<Database["transaction"]>[0]>[0];

/** Why a run was replaced: a newer run's claim, else the cause the fence wrote. */
export type RunFenceKind = "run" | RunFenceCause;

/** A replaced run, as its refusal and the session's runners say it. */
export interface RunFence {
  /** When it was replaced (ISO). */
  at: string;
  /** What `fenced_by` holds: the newer run's process key, or a cause (`RUN_FENCE_CAUSES`). */
  by: string;
  kind: RunFenceKind;
  /**
   * The run that took over (`kind: run`): its epoch. `null` for a cause (no
   * run took over), or when the run that took over is not known.
   */
  epoch: number | null;
  /** Where the run that took over runs (`kind: run`): its computer's name, else its host. */
  computer: string | null;
}

function fenceKind(by: string): RunFenceKind {
  return (RUN_FENCE_CAUSES as readonly string[]).includes(by)
    ? (by as RunFenceCause)
    : "run";
}

/**
 * The words a replaced run reads on every refused write (MCP tool text, the
 * Hub 409's `message`). English only: tool text is never translated.
 */
export function runSupersededText(fence: RunFence): string {
  const why = ((): string => {
    switch (fence.kind) {
      case "handoff":
        return `you were taken off the session at ${fence.at}`;
      case "reassign":
        return `the session was handed to another agent at ${fence.at}`;
      case "stop":
        return `the person stopped this run at ${fence.at}`;
      case "takeover":
        return `the person took the session over at ${fence.at}`;
      case "closed":
        return `the session was closed at ${fence.at}`;
      case "run":
        return `run ${fence.epoch ?? "?"} took over${fence.computer ? ` on ${fence.computer}` : ""} at ${fence.at}`;
    }
  })();
  return `This run was replaced (${why}). Stop now: do not retry, do not post, do not push. End.`;
}

/**
 * THE body a replaced run is told, on every door that tells it (the Hub 409,
 * the claim's 409, the answers wait, the MCP wait): `{code, by, epoch,
 * message}`; a door adds only its own key (`error`, `superseded`).
 */
export function runSupersededBody(fence: RunFence): {
  code: "RUN_SUPERSEDED";
  by: string;
  epoch: number | null;
  message: string;
} {
  return {
    code: "RUN_SUPERSEDED",
    by: fence.by,
    epoch: fence.epoch,
    message: runSupersededText(fence),
  };
}

/** A replaced run's write: 409 `RUN_SUPERSEDED` with `{by, epoch}`. */
export class RunSupersededError extends SynapError {
  constructor(readonly fence: RunFence) {
    super(runSupersededText(fence), "RUN_SUPERSEDED", 409, {
      by: fence.by,
      epoch: fence.epoch,
    });
    this.name = "RunSupersededError";
  }
}

/**
 * The computer of an agent's runner row, as the runner stamp writes it: the
 * agent's host (`users.host_user_id`), or the agent itself when the key
 * belongs to a `machine` agent user.
 */
export function runnerMachineSql(agentUserId: string | null) {
  return agentUserId
    ? drizzleSql`(SELECT CASE WHEN ${users.agentType} = 'machine' THEN ${users.id} ELSE ${users.hostUserId} END FROM ${users} WHERE ${users.id} = ${agentUserId})`
    : drizzleSql`NULL`;
}

/**
 * The computer a runner row names, read in the SAME query (a left join on
 * its machine): its name (`machineName`), else the host its process named.
 * Never a second handle: the claim reads it inside its transaction.
 */
const computerCols = {
  machineName: users.name,
  machineMeta: users.agentMetadata,
  machineUserId: sessionRunners.machineUserId,
  processHost: sessionRunners.processHost,
};
export function computerOf(r: {
  machineName: string | null;
  machineMeta: unknown;
  machineUserId: string | null;
  processHost: string | null;
}): string | null {
  return r.machineUserId && (r.machineName || r.machineMeta)
    ? machineName({ name: r.machineName, agentMetadata: r.machineMeta })
    : r.processHost;
}
const machineJoin = eq(users.id, sessionRunners.machineUserId);

/** One run of a session: every row of one process on one key. */
interface RunRef {
  sessionId: string;
  apiKeyId: string;
  processKey: string;
}

function ofRun(r: RunRef) {
  return and(
    eq(sessionRunners.sessionId, r.sessionId),
    eq(sessionRunners.apiKeyId, r.apiKeyId),
    eq(sessionRunners.processKey, r.processKey)
  );
}

/** The fence on this run, or null when it still holds the session. */
async function readRunFence(
  r: RunRef,
  database: Executor
): Promise<RunFence | null> {
  const [row] = await database
    .select({ at: sessionRunners.fencedAt, by: sessionRunners.fencedBy })
    .from(sessionRunners)
    .where(and(ofRun(r), isNotNull(sessionRunners.fencedAt)))
    .limit(1);
  if (!row?.at) return null;
  const by = row.by ?? "closed";
  const kind = fenceKind(by);
  // The run that took over (a claim). A hand-off or a close: no run did.
  const [newer] =
    kind === "run"
      ? await database
          .select({ epoch: sessionRunners.runEpoch, ...computerCols })
          .from(sessionRunners)
          .leftJoin(users, machineJoin)
          .where(
            and(
              eq(sessionRunners.sessionId, r.sessionId),
              isNotNull(sessionRunners.runEpoch),
              eq(sessionRunners.processKey, by)
            )
          )
          .orderBy(desc(sessionRunners.runEpoch))
          .limit(1)
      : [];
  return {
    at: new Date(row.at).toISOString(),
    by,
    kind,
    epoch: newer?.epoch ?? null,
    computer: newer ? computerOf(newer) : null,
  };
}

/** THIS request's run, when it names one (`X-Synap-Session` + its process, on a key). */
function requestRun(): RunRef | null {
  const sessionId = getRequestRunReport()?.sessionId;
  const processKey = getRequestProcess()?.key;
  const apiKeyId = getRequestApiKeyId()?.toLowerCase();
  return sessionId && processKey && apiKeyId
    ? { sessionId, apiKeyId, processKey }
    : null;
}

/** One read per request: the run report is per request, so is its fence. */
const fenceOfRequest = new WeakMap<object, Promise<RunFence | null>>();

/**
 * The fence on THIS request's run, or null: the request names no run (every
 * person, the bridge, an interactive conversation), or its run still holds
 * its session. One read per request, whatever the number of writes it makes.
 * A failed read THROWS: a write is never let through on a read that failed.
 */
export function readRequestRunFence(
  database: Database = db
): Promise<RunFence | null> {
  const report = getRequestRunReport();
  const run = requestRun();
  if (!report || !run) return Promise.resolve(null);
  const memo = fenceOfRequest.get(report);
  if (memo) return memo;
  const read = readRunFence(run, database);
  fenceOfRequest.set(report, read);
  // A failed read is not remembered: the next write of the request reads again.
  read.catch(() => fenceOfRequest.delete(report));
  return read;
}

/** Refuse THIS request's write when its run was replaced (see {@link readRequestRunFence}). */
export async function assertRunNotFenced(database?: Database): Promise<void> {
  const fence = await readRequestRunFence(database);
  if (fence) throw new RunSupersededError(fence);
}

export type RunClaimResult =
  | {
      status: "claimed";
      epoch: number;
      /** When the pod wrote the claim (ISO, pod clock): the run's first row carrying its epoch. */
      claimedAt: string;
    }
  | {
      status: "held";
      heldBy: { process: string; computer: string | null; since: string };
    }
  | { status: "superseded"; fence: RunFence }
  /**
   * Not a session this run may take: not the key's person's (or none: the
   * owner floor tells neither), ended, or the calling agent is not on its
   * roster (taken off it, or never handed it).
   */
  | { status: "not_yours" };

function claimLock(sessionId: string) {
  return drizzleSql`select pg_advisory_xact_lock(hashtext(${`run-claim|${sessionId}`}))`;
}

/** When the run's claim was written: its first row that carries its epoch. */
async function claimedAtOf(tx: Executor, run: RunRef): Promise<string> {
  const [row] = await tx
    .select({
      at: drizzleSql<Date | string | null>`min(${sessionRunners.firstSeenAt})`,
    })
    .from(sessionRunners)
    .where(and(ofRun(run), isNotNull(sessionRunners.runEpoch)));
  return new Date(row?.at ?? Date.now()).toISOString();
}

/** The next run's epoch on the session: one more than any run it had. */
async function nextEpoch(tx: Executor, sessionId: string): Promise<number> {
  const [row] = await tx
    .select({
      max: drizzleSql<number | null>`max(${sessionRunners.runEpoch})`,
    })
    .from(sessionRunners)
    .where(eq(sessionRunners.sessionId, sessionId));
  return Number(row?.max ?? 0) + 1;
}

/**
 * THE claim (option B): the worker's key claims the session for the run it
 * is about to launch (`processKey`, the run's `X-Synap-Process`). See the
 * header. Idempotent for one process: a second claim answers the same epoch.
 * The session must be the key's person's (`ownerId`), as for every runner
 * row, not ended, and hold the calling agent on its roster (the agent that
 * started it is on it too), read under the claim's lock: a run is never launched on
 * work taken off its agent or finished. Throws on a failed write.
 */
export async function claimRun(p: {
  sessionId: string;
  ownerId: string;
  agentUserId: string | null;
  apiKeyId: string;
  processKey: string;
  /** The row's client key: the request's named conversation, else the key's. */
  clientKey: string;
  harness: string;
  conversationId: string;
  launchedBy?: RunLauncher;
  database?: Database;
}): Promise<RunClaimResult> {
  const database = p.database ?? db;
  const proc = parseProcessIdentity(p.processKey);
  if (!proc) return { status: "not_yours" };
  const run: RunRef = {
    sessionId: p.sessionId,
    apiKeyId: p.apiKeyId.toLowerCase(),
    processKey: proc.key,
  };
  return database.transaction(async (tx): Promise<RunClaimResult> => {
    await tx.execute(claimLock(p.sessionId));
    const [owned] = await tx
      .select({
        status: focusSessions.status,
        onRoster: p.agentUserId
          ? drizzleSql<boolean>`(${p.agentUserId}::text = ANY(coalesce(${focusSessions.agentIds}, '{}'::text[])))`
          : drizzleSql<boolean>`false`,
      })
      .from(focusSessions)
      .where(
        and(
          eq(focusSessions.id, p.sessionId),
          eq(focusSessions.userId, p.ownerId)
        )
      )
      .limit(1);
    if (
      !owned ||
      isTerminalSessionStatus(owned.status) ||
      owned.onRoster !== true
    )
      return { status: "not_yours" } as const;
    const fence = await readRunFence(run, tx);
    if (fence) return { status: "superseded", fence } as const;
    const [own] = await tx
      .select({ epoch: sessionRunners.runEpoch })
      .from(sessionRunners)
      .where(and(ofRun(run), isNotNull(sessionRunners.runEpoch)))
      .limit(1);
    if (own?.epoch != null)
      return {
        status: "claimed",
        epoch: own.epoch,
        claimedAt: await claimedAtOf(tx, run),
      };
    const [held] = await tx
      .select({
        process: sessionRunners.processKey,
        since: sessionRunners.firstSeenAt,
        ...computerCols,
      })
      .from(sessionRunners)
      .leftJoin(users, machineJoin)
      .where(
        and(
          eq(sessionRunners.sessionId, p.sessionId),
          isNotNull(sessionRunners.runEpoch),
          ne(sessionRunners.processKey, run.processKey),
          runnerLiveSql(),
          // A run that said it ended holds nothing, whatever row of it is
          // still in the live window (its claim's row names no conversation).
          drizzleSql`NOT ${runEndedSql()}`
        )
      )
      .orderBy(desc(sessionRunners.lastSeenAt))
      .limit(1);
    if (held) {
      return {
        status: "held",
        heldBy: {
          process: held.process,
          computer: computerOf(held),
          since: new Date(held.since).toISOString(),
        },
      };
    }
    const epoch = await nextEpoch(tx, p.sessionId);
    await fenceOlderRuns(tx, run, { liveToo: true });
    await tx
      .insert(sessionRunners)
      .values({
        sessionId: p.sessionId,
        clientKey: p.clientKey,
        userId: p.ownerId,
        agentUserId: p.agentUserId,
        apiKeyId: run.apiKeyId,
        harness: p.harness,
        conversationId: p.conversationId,
        machineUserId: runnerMachineSql(p.agentUserId),
        processKey: proc.key,
        processHost: proc.host,
        processStartedAt: proc.startedAt,
        launchedBy: p.launchedBy ?? null,
        runEpoch: epoch,
      })
      .onConflictDoUpdate({
        target: [
          sessionRunners.sessionId,
          sessionRunners.clientKey,
          sessionRunners.processKey,
        ],
        set: { runEpoch: epoch, lastSeenAt: drizzleSql`now()` },
      });
    // Rows of this run written before its claim carry its epoch too.
    await tx
      .update(sessionRunners)
      .set({ runEpoch: epoch })
      .where(and(ofRun(run), isNull(sessionRunners.runEpoch)));
    return { status: "claimed", epoch, claimedAt: await claimedAtOf(tx, run) };
  });
}

/** Whether a run, named by its process and epoch, holds its session NOW. */
export type LiveRunCheck =
  | { status: "live"; epoch: number }
  /** Replaced (a newer claim, a hand-off, a close), or a stale epoch. */
  | { status: "superseded"; fence: RunFence | null }
  /** Not the key's person's session, ended, or the agent is off its roster. */
  | { status: "not_yours" }
  /** No claim of this process on this key (it never called run-claim). */
  | { status: "not_claimed" }
  /** Claimed, but the run said it ended or left the live window. */
  | { status: "not_live" };

/**
 * THE check of a door that hands something to ONE run only (the GitHub pass,
 * design 2763e190 G2b): the session is the key's person's, open, with the
 * calling agent on its roster (the claim's own rule); this process on this
 * key claimed it with exactly `epoch`; the run is not fenced, has not ended,
 * and is live on one of its rows (`runnerLiveSql`). A stale epoch is
 * `superseded` (the run that holds the session now is another).
 */
export async function checkLiveClaimedRun(p: {
  sessionId: string;
  ownerId: string;
  agentUserId: string | null;
  apiKeyId: string;
  processKey: string;
  epoch: number;
  database?: Database;
}): Promise<LiveRunCheck> {
  const database = p.database ?? db;
  const proc = parseProcessIdentity(p.processKey);
  if (!proc || !p.agentUserId) return { status: "not_yours" };
  const run: RunRef = {
    sessionId: p.sessionId,
    apiKeyId: p.apiKeyId.toLowerCase(),
    processKey: proc.key,
  };
  const [owned] = await database
    .select({
      status: focusSessions.status,
      onRoster: drizzleSql<boolean>`(${p.agentUserId}::text = ANY(coalesce(${focusSessions.agentIds}, '{}'::text[])))`,
    })
    .from(focusSessions)
    .where(
      and(
        eq(focusSessions.id, p.sessionId),
        eq(focusSessions.userId, p.ownerId)
      )
    )
    .limit(1);
  if (
    !owned ||
    isTerminalSessionStatus(owned.status) ||
    owned.onRoster !== true
  )
    return { status: "not_yours" };
  const fence = await readRunFence(run, database);
  if (fence) return { status: "superseded", fence };
  const [own] = await database
    .select({
      epoch: sessionRunners.runEpoch,
      live: drizzleSql<boolean>`bool_or(${runnerLiveSql()})`,
      // A subagent's end is its own, never its lead's run's (`runEndedSql`).
      ended: drizzleSql<boolean>`bool_or(${sessionRunners.state} = 'ended' AND ${sessionRunners.harness} NOT LIKE '%-subagent')`,
    })
    .from(sessionRunners)
    .where(and(ofRun(run), isNotNull(sessionRunners.runEpoch)))
    .groupBy(sessionRunners.runEpoch)
    .orderBy(desc(sessionRunners.runEpoch))
    .limit(1);
  if (own?.epoch == null) return { status: "not_claimed" };
  if (own.epoch !== p.epoch) return { status: "superseded", fence: null };
  // Any newer claim on the session is a newer run, whatever fenced it.
  const [newer] = await database
    .select({ epoch: sessionRunners.runEpoch })
    .from(sessionRunners)
    .where(
      and(
        eq(sessionRunners.sessionId, p.sessionId),
        drizzleSql`${sessionRunners.runEpoch} > ${p.epoch}`
      )
    )
    .limit(1);
  if (newer) return { status: "superseded", fence: null };
  if (own.ended === true || own.live !== true) return { status: "not_live" };
  return { status: "live", epoch: own.epoch };
}

/**
 * SQL boolean: the run of the row in scope is LIVE on ANY of its rows (THE
 * runner rule, `runnerLiveSql`). Liveness is the run's, never one row's: a
 * run whose conversation row is live is not "quiet" because its claim's row
 * left the window.
 */
function runLiveSql() {
  return drizzleSql<boolean>`EXISTS (
    SELECT 1 FROM session_runners live_sr
    WHERE live_sr.session_id = session_runners.session_id
      AND live_sr.api_key_id IS NOT DISTINCT FROM session_runners.api_key_id
      AND live_sr.process_key = session_runners.process_key
      AND ${runnerLiveSql("live_sr")})`;
}

/**
 * Fence the session's other worker runs for `run`, which takes over. A
 * claim fences every one (a live one was already refused as `held`); a lazy
 * claim only the runs no longer live. A run that said it ended on any of
 * its rows is not replaced: it finished (the same per-run rule as the held
 * check, `runEndedSql`).
 */
async function fenceOlderRuns(
  tx: Executor,
  run: RunRef,
  opts: { liveToo: boolean }
): Promise<void> {
  await tx
    .update(sessionRunners)
    .set({ fencedAt: drizzleSql`now()`, fencedBy: run.processKey })
    .where(
      and(
        eq(sessionRunners.sessionId, run.sessionId),
        isNotNull(sessionRunners.runEpoch),
        isNull(sessionRunners.fencedAt),
        drizzleSql`NOT ${runEndedSql()}`,
        drizzleSql`NOT (${sessionRunners.apiKeyId} IS NOT DISTINCT FROM ${run.apiKeyId}::uuid AND ${sessionRunners.processKey} = ${run.processKey})`,
        opts.liveToo ? undefined : drizzleSql`NOT ${runLiveSql()}`
      )
    );
}

/** Runs this pod process already gave an epoch to (oldest dropped first). */
const lazyClaimed = new Set<string>();
const LAZY_CLAIMED_MAX = 5_000;

/** Test seam. */
export function resetLazyClaims(): void {
  lazyClaimed.clear();
}

/**
 * The LAZY claim (option A, for a CLI that never calls the claim door): the
 * run named its session (`X-Synap-Session`) and its process, and has a row
 * there. Its rows get an epoch: the one the run already holds (its claim, or
 * an earlier lazy claim), else the next one, fencing the session's older
 * worker runs that are no longer live. Once per run per pod process. Never
 * throws (called off the request path by the runner report).
 */
export async function lazyClaimRun(p: {
  sessionId: string;
  apiKeyId: string;
  processKey: string;
  database?: Database;
}): Promise<void> {
  const run: RunRef = {
    sessionId: p.sessionId,
    apiKeyId: p.apiKeyId.toLowerCase(),
    processKey: p.processKey,
  };
  const memo = `${run.sessionId}\u0000${run.apiKeyId}\u0000${run.processKey}`;
  if (lazyClaimed.has(memo)) return;
  const database = p.database ?? db;
  try {
    const [own] = await database
      .select({
        rows: drizzleSql<number>`count(*)::int`,
        unclaimed: drizzleSql<number>`count(*) FILTER (WHERE ${sessionRunners.runEpoch} IS NULL)::int`,
      })
      .from(sessionRunners)
      .where(ofRun(run));
    // No row yet (its stamp was refused or not written): try on its next call.
    if (!own || Number(own.rows) === 0) return;
    if (Number(own.unclaimed) > 0) {
      await database.transaction(async (tx) => {
        await tx.execute(claimLock(run.sessionId));
        const [held] = await tx
          .select({
            epoch: drizzleSql<number | null>`max(${sessionRunners.runEpoch})`,
          })
          .from(sessionRunners)
          .where(ofRun(run));
        let epoch = held?.epoch == null ? null : Number(held.epoch);
        if (epoch === null) {
          epoch = await nextEpoch(tx, run.sessionId);
          await fenceOlderRuns(tx, run, { liveToo: false });
        }
        await tx
          .update(sessionRunners)
          .set({ runEpoch: epoch })
          .where(and(ofRun(run), isNull(sessionRunners.runEpoch)));
      });
    }
    lazyClaimed.add(memo);
    if (lazyClaimed.size > LAZY_CLAIMED_MAX) {
      const oldest = lazyClaimed.values().next().value;
      if (oldest !== undefined) lazyClaimed.delete(oldest);
    }
  } catch (err) {
    logger.warn(
      { err, sessionId: run.sessionId },
      "lazy run claim failed (non-fatal)"
    );
  }
}

/** A worker's run that was replaced, as its poll's reply names it. */
export interface FencedProcess {
  /** Its process key, as the poll named it. */
  process: string;
  /**
   * Why ({@link RunFenceKind}): its first fence, when several rows were
   * fenced. Absent when that fence recorded no cause: never guessed.
   */
  cause?: RunFenceKind;
}

/**
 * Which of a worker's live runs (`X-Synap-Running`, its poll) were replaced,
 * and why: for the poll reply's `X-Synap-Fenced` and `X-Synap-Fence-Cause`.
 * Only the calling key's runs, sorted by process key. Never throws (an
 * unread fence is told on the next poll).
 */
export async function fencedProcessesAmong(
  running: readonly string[] | undefined,
  database: Database = db
): Promise<FencedProcess[]> {
  const apiKeyId = getRequestApiKeyId();
  if (!apiKeyId || !running || running.length === 0) return [];
  try {
    const rows = await database
      .select({
        processKey: sessionRunners.processKey,
        by: sessionRunners.fencedBy,
        at: sessionRunners.fencedAt,
      })
      .from(sessionRunners)
      .where(
        and(
          eq(sessionRunners.apiKeyId, apiKeyId),
          inArray(sessionRunners.processKey, [...running]),
          isNotNull(sessionRunners.fencedAt)
        )
      );
    // One per process: the fence written first is what replaced it.
    const first = new Map<string, { by: string | null; at: number }>();
    for (const r of rows) {
      const at = r.at ? new Date(r.at).getTime() : 0;
      const seen = first.get(r.processKey);
      if (!seen || at < seen.at) first.set(r.processKey, { by: r.by, at });
    }
    return [...first.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([process, f]) =>
        f.by ? { process, cause: fenceKind(f.by) } : { process }
      );
  } catch (err) {
    logger.warn({ err }, "fenced runs read failed (non-fatal)");
    return [];
  }
}

/** The poll reply header naming the caller's replaced runs. */
export const FENCED_HEADER = "X-Synap-Fenced";
/**
 * The poll reply header saying WHY each run {@link FENCED_HEADER} names was
 * replaced, in the same order: `run | handoff | closed | stop | takeover |
 * reassign`, or an empty item when that fence recorded no cause (never
 * guessed; the order still matches). A separate header, so `X-Synap-Fenced`'s format (the CLI parses
 * it) never changes.
 */
export const FENCE_CAUSE_HEADER = "X-Synap-Fence-Cause";

/**
 * The reply with `X-Synap-Fenced: <process>[,<process>...]` and
 * `X-Synap-Fence-Cause: <cause>[,<cause>...]` (same order) when some of the
 * poll's runs were replaced; the same reply otherwise.
 */
export function withFencedHeader(
  res: Response,
  fenced: readonly FencedProcess[]
): Response {
  if (fenced.length === 0) return res;
  const headers = new Headers(res.headers);
  headers.set(FENCED_HEADER, fenced.map((f) => f.process).join(","));
  headers.set(FENCE_CAUSE_HEADER, fenced.map((f) => f.cause ?? "").join(","));
  return new Response(res.body, {
    status: res.status,
    statusText: res.statusText,
    headers,
  });
}
