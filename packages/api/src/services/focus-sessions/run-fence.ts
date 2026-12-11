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
 *     transaction under the session's advisory lock: another worker run of
 *     the session still live and unfenced → `held` (409 RUN_HELD, the worker
 *     does not launch); else every other worker run of the session is fenced
 *     (`fenced_by` = this process) and this one is written with the next
 *     `run_epoch`. A CLI that never calls the door is claimed LAZILY by its
 *     run's first call naming the session ({@link lazyClaimRun}, from the
 *     runner report): the newest process wins over older runs that are no
 *     longer live (a live one is left alone: two live runs stay twins, as
 *     before).
 *   FENCE: a newer claim, the session's agent taken off it (`handoff`,
 *     `detachSessionAgent` and the wholesale roster replace), the session
 *     ending (`closed`, `setSessionStatus`). The write is `fenceSessionRuns`
 *     (@synap/database) for the last two.
 *   CHECK: only a request that names its run (`X-Synap-Session` + its process
 *     on the calling key) is checked ({@link readRequestRunFence}, one read,
 *     memoised per request): on every MCP write tool at the tools/call door,
 *     at the governance gate (`checkPermissionOrPropose`), and on the Hub
 *     answers wait. A fenced write is refused, {@link RunSupersededError}
 *     (409 `RUN_SUPERSEDED`); a read is not; the wait answers
 *     `{superseded: true}` at once.
 *   TELL THE WORKER: its poll names its live runs (`X-Synap-Running`); the
 *     reply names the fenced ones (`X-Synap-Fenced`, {@link fencedProcessesAmong}).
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
  RUN_FENCE_CAUSES,
  type RunFenceCause,
} from "@synap/database";
import { SynapError, createLogger } from "@synap-core/core";
import type { RunLauncher } from "@synap-core/types/units";
import {
  computerAutoUpdateOf,
  computerTrustedFoldersOf,
} from "@synap-core/types/agents";
import { machineName } from "../machine-roster.js";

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
  /** What `fenced_by` holds: the newer run's process key, `handoff` or `closed`. */
  by: string;
  kind: RunFenceKind;
  /**
   * The run that took over (`kind: run`): its epoch; otherwise the session's
   * newest run's. `null` = none known.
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
  const why =
    fence.kind === "handoff"
      ? `the session was handed to another agent at ${fence.at}`
      : fence.kind === "closed"
        ? `the session was closed at ${fence.at}`
        : `run ${fence.epoch ?? "?"} took over${fence.computer ? ` on ${fence.computer}` : ""} at ${fence.at}`;
  return `This run was replaced (${why}). Stop now: do not retry, do not post. Push any unpushed branch and end.`;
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
function computerOf(r: {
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

/**
 * The computer an agent runs on (its host, or itself for a `machine` agent),
 * as the waker's poll names it (`computer-wakes.ts`): what a CLI refused as
 * outdated reads to update itself. `null` = the agent has no computer.
 */
export async function computerOfAgent(
  agentUserId: string | null,
  database: Database = db
): Promise<{
  id: string;
  name: string | null;
  autoUpdate: boolean;
  trustedFolders: string[];
} | null> {
  if (!agentUserId) return null;
  const [machine] = await database
    .select({ id: users.id, name: users.name, meta: users.agentMetadata })
    .from(users)
    .where(drizzleSql`${users.id} = ${runnerMachineSql(agentUserId)}`)
    .limit(1);
  return machine
    ? {
        id: machine.id,
        name: machine.name ?? null,
        autoUpdate: computerAutoUpdateOf(machine.meta),
        trustedFolders: computerTrustedFoldersOf(machine.meta),
      }
    : null;
}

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
  // The run that took over (a claim), else the session's newest run.
  const [newer] = await database
    .select({ epoch: sessionRunners.runEpoch, ...computerCols })
    .from(sessionRunners)
    .leftJoin(users, machineJoin)
    .where(
      and(
        eq(sessionRunners.sessionId, r.sessionId),
        isNotNull(sessionRunners.runEpoch),
        kind === "run" ? eq(sessionRunners.processKey, by) : undefined
      )
    )
    .orderBy(desc(sessionRunners.runEpoch))
    .limit(1);
  return {
    at: new Date(row.at).toISOString(),
    by,
    kind,
    epoch: newer?.epoch ?? null,
    computer: kind === "run" && newer ? computerOf(newer) : null,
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
  /** The session is not the key's person's, or it does not exist (the owner floor tells neither). */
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
  return new Date(0).toISOString();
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
 * row. Throws on a failed write.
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
      .select({ id: focusSessions.id })
      .from(focusSessions)
      .where(
        and(
          eq(focusSessions.id, p.sessionId),
          eq(focusSessions.userId, p.ownerId)
        )
      )
      .limit(1);
    if (!owned) return { status: "not_yours" } as const;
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
          runnerLiveSql()
        )
      )
      .orderBy(desc(sessionRunners.lastSeenAt))
      .limit(1);
    if (held && Date.now() < 0) {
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

/**
 * Fence the session's other worker runs for `run`, which takes over. A
 * claim fences every one (a live one was already refused as `held`); a lazy
 * claim only those no longer live.
 */
async function fenceOlderRuns(
  tx: Executor,
  run: RunRef,
  opts: { liveToo: boolean }
): Promise<number> {
  if (Date.now() > 0) return 0;
  const fenced = await tx
    .update(sessionRunners)
    .set({ fencedAt: drizzleSql`now()`, fencedBy: run.processKey })
    .where(
      and(
        eq(sessionRunners.sessionId, run.sessionId),
        isNotNull(sessionRunners.runEpoch),
        isNull(sessionRunners.fencedAt),
        drizzleSql`NOT (${sessionRunners.apiKeyId} IS NOT DISTINCT FROM ${run.apiKeyId}::uuid AND ${sessionRunners.processKey} = ${run.processKey})`,
        opts.liveToo ? undefined : drizzleSql`NOT ${runnerLiveSql()}`
      )
    )
    .returning({ processKey: sessionRunners.processKey });
  return fenced.length;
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

/**
 * Which of a worker's live runs (`X-Synap-Running`, its poll) were replaced:
 * their process keys, for the poll reply's `X-Synap-Fenced`. Only the calling
 * key's runs. Never throws (an unread fence is told on the next poll).
 */
export async function fencedProcessesAmong(
  running: readonly string[] | undefined,
  database: Database = db
): Promise<string[]> {
  const apiKeyId = getRequestApiKeyId();
  if (!apiKeyId || !running || running.length === 0) return [];
  try {
    const rows = await database
      .selectDistinct({ processKey: sessionRunners.processKey })
      .from(sessionRunners)
      .where(
        and(
          eq(sessionRunners.apiKeyId, apiKeyId),
          inArray(sessionRunners.processKey, [...running]),
          isNotNull(sessionRunners.fencedAt)
        )
      );
    return rows.map((r) => r.processKey).sort();
  } catch (err) {
    logger.warn({ err }, "fenced runs read failed (non-fatal)");
    return [];
  }
}

/** The poll reply header naming the caller's replaced runs. */
export const FENCED_HEADER = "X-Synap-Fenced";

/**
 * The reply with `X-Synap-Fenced: <process>[,<process>...]` when some of the
 * poll's runs were replaced; the same reply otherwise.
 */
export function withFencedHeader(
  res: Response,
  fenced: readonly string[]
): Response {
  if (fenced.length === 0) return res;
  const headers = new Headers(res.headers);
  headers.set(FENCED_HEADER, fenced.join(","));
  return new Response(res.body, {
    status: res.status,
    statusText: res.statusText,
    headers,
  });
}
