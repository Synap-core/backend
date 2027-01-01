/**
 * Host jobs — the queue, the lease and the evidence of the host runner's work
 * on a computer (0409, plan 64072312 U7; one model with two kinds, installer
 * reconciliation f75fbb48 §3.2). The ONE writer of `host_jobs`, and of the
 * installation status and observed state the runner's lease, reports and
 * finishes move.
 *
 *   lease     ← the computer (Hub `POST /host-jobs/lease`, scope
 *               `host.runner`), FIFO by `queued_at`, one winner per row
 *               (`FOR UPDATE SKIP LOCKED`). A computer leases only the jobs of
 *               installations ON ITSELF (`installations.machine_user_id`) that
 *               belong to its own person, and its person's `agent_add` and
 *               `cli_update` jobs queued for it (no installation, 0498,
 *               0511) when its runner says it runs them (`jobKinds`).
 *   heartbeat / report / finish ← the same computer, presenting the lease id.
 *   logs      ← the owner reads the last log the runner sent; a person asks
 *               for one (`requestHostJobLogs`), the next heartbeat says so.
 *
 * The lease rules are the box runner's (services/box-runs), copied on purpose:
 * a `leased` job whose lease expired goes back to the queue (the runner never
 * started it), at most {@link HOST_MAX_LEASE_ATTEMPTS} times; a `running` job
 * whose lease expired is read as STALLED and never re-leased (it may have
 * started containers); past {@link HOST_STALL_GRACE_SECONDS} the next lease
 * call fails it with an INFRA verdict.
 *
 * Installation status is the LIFECYCLE only and moves only from the state
 * the job expects (compare-and-set): an install lease turns `planned`,
 * `installed` or `failed` into `installing` (from `installed`/`failed` it is a
 * repair at the approved version), its finish turns `installing` into
 * `installed` or `failed`; an update goes `installed` → `updating` →
 * `installed` (a failed update keeps the previous version, so it is
 * `installed` again with the reason); a remove goes `removing` → `removed`; a
 * verify moves nothing, except that a verify that PASSES on a `failed`
 * installation makes it `installed` (the tool works: what failed was the job,
 * self-heal case 1). A failed lifecycle job whose failure is the cap of the
 * self-heal ladder files the person ONE "try again" card, an installation
 * request they approve in one tap (`installations/self-heal-notice`).
 * Reports and finishes store what the runner OBSERVED
 * (health, verify, version, os, arch, the tool's own state). Health (ok,
 * degraded, drifted, stale,
 * unknown, failed) is a READ verdict ({@link installationHealth}), never
 * stored.
 */

import { randomUUID } from "node:crypto";
import {
  and,
  asc,
  eq,
  exists,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { db, drizzleSql } from "@synap/database";
import { revokeApiKeys } from "@synap/database/api-key-revocation";
import {
  apiKeys,
  hostJobs,
  installations,
  users,
  type HostJobEvidence,
  type HostJobKind,
  type HostJobRow,
  type InstallationHealth,
  type InstallationRow,
  type InstallationStatus,
} from "@synap/database/schema";
import {
  HOST_JOB_OPT_IN_KINDS,
  type AgentAddJobSpec,
  type HostJobFile,
  type HostLog,
  type HostToolState,
  type HostVerify,
  type LeasedHostJob,
  type LeasedJob,
  type ScriptOnceJobSpec,
  SCRIPT_ONCE_QUEUED_MINUTES,
} from "@synap-core/types/host-jobs";
import {
  CLI_UPDATE_TAKES_MS,
  CLI_UPDATE_WAIT_MS,
  MACHINE_AGENT_TYPE,
} from "@synap-core/types/agents";
import { rawSettingsVersion } from "@synap-core/types/capability-manifest";
import { boxStatusForVerdict, capLog } from "../box-runs/box-runs.js";
import { redactSecrets } from "../../utils/redact-secrets.js";
import { askToTryAgainIfStopped } from "../installations/self-heal-notice.js";
import { LIFECYCLE_JOB_KINDS } from "../installations/self-heal.js";
import {
  approvalStillHolds,
  approvalWindowOpen,
  eraseScriptOnceSecrets,
  SCRIPT_ONCE_EXPIRED_ERROR,
  sanitizeScriptOnceFinish,
  sweepScriptOnce,
} from "./script-once-core.js";

/** A lease lives this long; each heartbeat extends it to now + TTL. */
export const HOST_LEASE_TTL_SECONDS = 120;
/** The cadence the lease response asks for. */
export const HOST_HEARTBEAT_INTERVAL_SECONDS = 30;
/** A running job silent this long past its lease is failed (INFRA). */
export const HOST_STALL_GRACE_SECONDS = 2 * HOST_LEASE_TTL_SECONDS;
/** A job whose runner never started it is leased at most this many times. */
export const HOST_MAX_LEASE_ATTEMPTS = 3;
/**
 * The heartbeat window: an installed SERVICE whose computer has not reported
 * for this long READS as unknown ("devbox not seen since 14:02").
 */
export const INSTALLATION_REPORT_WINDOW_SECONDS = 5 * 60;
/**
 * A TOOL's verify is due again after this long unless its manifest says
 * otherwise (`verify.reverifyEvery`); past it, the tool READS as stale.
 */
export const TOOL_REVERIFY_DEFAULT_SECONDS = 7 * 24 * 60 * 60;

const ttl = () =>
  sql.raw(`now() + interval '${HOST_LEASE_TTL_SECONDS} seconds'`);

export interface HostRunner {
  /** The computer (machine agent user id). */
  machineUserId: string;
  /** Its person: the only owner whose jobs it may lease. */
  ownerUserId: string;
  /**
   * The OS user the runner's key is for (the key's `instance_label` when it
   * names a seat, 0395); null or absent: a key with no seat. An `agent_add`
   * is leased and collected only by the runner of the seat it was queued
   * for (`spec.seat`).
   */
  seat?: string | null;
}

/**
 * A queued `agent_add` no runner took within this long fails (the person
 * clicks again): a day, so a laptop asleep overnight still picks the click up
 * in the morning, while a click nobody served never pins its agent's one
 * open add (`uq_host_jobs_one_open_agent_add`) for good. GitHub's runner
 * queue gives an unmatched job the same day. Leased and running adds keep the
 * lease rules ({@link HOST_LEASE_TTL_SECONDS}, {@link HOST_STALL_GRACE_SECONDS}).
 */
export const AGENT_ADD_QUEUED_MAX_SECONDS = 24 * 60 * 60;

export type HostLeaseRefusal = {
  ok: false;
  code: "NOT_FOUND" | "LEASE_LOST";
};

/**
 * The job is this computer's: its own person's, for an installation on it, an
 * `agent_add` queued for it (no installation: 0498) and for the runner's own
 * seat (the OS user the agent will run as), or a `cli_update` queued for it
 * (no installation: 0511; any seat's runner updates the computer's CLI).
 */
const onThisComputer = (runner: HostRunner) =>
  and(
    eq(hostJobs.userId, runner.ownerUserId),
    eq(hostJobs.machineUserId, runner.machineUserId),
    or(
      and(
        eq(hostJobs.kind, "agent_add"),
        isNull(hostJobs.installationId),
        sql`${hostJobs.spec} ->> 'seat' IS NOT DISTINCT FROM ${runner.seat ?? null}::text`
      ),
      and(eq(hostJobs.kind, "cli_update"), isNull(hostJobs.installationId)),
      // A script run once: only its own seat's runner, only once a person
      // approved it (`approved_at`), only the computer it names.
      and(
        eq(hostJobs.kind, "script_once"),
        isNull(hostJobs.installationId),
        isNotNull(hostJobs.approvedAt),
        sql`${hostJobs.spec} ->> 'seat' IS NOT DISTINCT FROM ${runner.seat ?? null}::text`
      ),
      exists(
        db
          .select({ one: sql`1` })
          .from(installations)
          .where(
            and(
              eq(installations.id, hostJobs.installationId),
              eq(installations.machineUserId, runner.machineUserId),
              eq(installations.userId, runner.ownerUserId)
            )
          )
      )
    )
  );

/**
 * The kinds a runner leases: the installation kinds, plus each kind with no
 * installation (`HOST_JOB_OPT_IN_KINDS`: `agent_add`, `cli_update`) only when
 * its lease names it (`jobKinds`): an older runner never gets a job it cannot
 * run.
 */
const kindsThisRunnerRuns = (jobKinds: readonly string[] | undefined) => {
  const unnamed = HOST_JOB_OPT_IN_KINDS.filter((k) => !jobKinds?.includes(k));
  return unnamed.length > 0
    ? and(...unnamed.map((k) => ne(hostJobs.kind, k)))
    : undefined;
};

const infraEvidence = (infraReason: string): HostJobEvidence => ({
  verdict: "infra",
  durationMs: null,
  infraReason,
  steps: [],
  log: { head: "", tail: "", totalBytes: null, truncated: false },
});

/** Settle what the clock decided before picking the head (box-runs' rules). */
async function settleExpired(runner: HostRunner): Promise<void> {
  const mine = and(
    eq(hostJobs.userId, runner.ownerUserId),
    eq(hostJobs.machineUserId, runner.machineUserId)
  );
  const closed = {
    installationId: hostJobs.installationId,
    kind: hostJobs.kind,
    collectedKeyId: hostJobs.collectedKeyId,
  };
  const stopped = await db
    .update(hostJobs)
    .set({
      status: "stopped",
      finishedAt: new Date(),
      updatedAt: new Date(),
      leaseId: null,
    })
    .where(
      and(
        mine,
        eq(hostJobs.status, "leased"),
        isNotNull(hostJobs.stopRequestedAt),
        lt(hostJobs.leaseExpiresAt, sql`now()`)
      )
    )
    .returning(closed);
  const neverStarted = `the runner never started it (${HOST_MAX_LEASE_ATTEMPTS} attempts)`;
  const unstarted = await db
    .update(hostJobs)
    .set({
      status: "failed",
      error: `The job did not complete on the computer: ${neverStarted}.`,
      evidence: infraEvidence(neverStarted),
      finishedAt: new Date(),
      updatedAt: new Date(),
      leaseId: null,
    })
    .where(
      and(
        mine,
        eq(hostJobs.status, "leased"),
        isNull(hostJobs.stopRequestedAt),
        lt(hostJobs.leaseExpiresAt, sql`now()`),
        gte(hostJobs.attempt, HOST_MAX_LEASE_ATTEMPTS)
      )
    )
    .returning(closed);
  const stalled = await db
    .update(hostJobs)
    .set({
      status: "failed",
      error: "The computer stopped answering while the job ran.",
      evidence: infraEvidence("heartbeat lost"),
      finishedAt: new Date(),
      updatedAt: new Date(),
      leaseId: null,
    })
    .where(
      and(
        mine,
        eq(hostJobs.status, "running"),
        lt(
          hostJobs.leaseExpiresAt,
          sql.raw(`now() - interval '${HOST_STALL_GRACE_SECONDS} seconds'`)
        )
      )
    )
    .returning(closed);
  // A lifecycle job the clock closed never sent its finish: the status its
  // lease set (installing, updating, removing) is released here, or nothing
  // would ever move it again (finding 36daa4e2).
  for (const job of stopped) await releaseHeldInstallation(job, "stopped");
  for (const job of unstarted)
    await releaseHeldInstallation(job, "never started");
  for (const job of stalled) await releaseHeldInstallation(job, "stalled");
  // An agent add that ended without succeeding takes back the key it
  // collected: the computer may never have saved it.
  await revokeCollectedAgentKeys(
    [...stopped, ...stalled].map((j) => j.collectedKeyId),
    "The agent's add did not finish on its computer"
  );
  // A click no runner took within a day ends (the person clicks again).
  await closeOpenAgentAdds(
    and(
      mine,
      eq(hostJobs.status, "queued"),
      lt(
        hostJobs.queuedAt,
        sql.raw(`now() - interval '${AGENT_ADD_QUEUED_MAX_SECONDS} seconds'`)
      )
    )!,
    AGENT_ADD_EXPIRED
  );
  // A script run once that nobody approved or took in time ends, and every
  // ended one's key is erased, whichever computer is asking.
  await sweepScriptOnce();
}

/** Why a queued add ended unserved. */
export const AGENT_ADD_EXPIRED =
  "The computer did not pick the agent up within a day. Add it again.";

/** The database, or a transaction of it (an agent delete door's). */
type AgentAddExecutor =
  typeof db | Parameters<Parameters<(typeof db)["transaction"]>[0]>[0];

/** Revoke the keys these ended agent adds collected (their ids; nulls skipped). */
async function revokeCollectedAgentKeys(
  keyIds: ReadonlyArray<string | null>,
  reason: string,
  executor: AgentAddExecutor = db
): Promise<void> {
  const ids = keyIds.filter((k): k is string => !!k);
  if (ids.length === 0) return;
  await revokeApiKeys(executor, {
    where: and(inArray(apiKeys.id, ids), isNull(apiKeys.revokedAt)),
    reason,
  });
}

/**
 * End every OPEN `agent_add` that `where` selects (queued, leased or
 * running): failed with `why`, its lease cleared (a runner still holding it
 * is refused `LEASE_LOST` and cleans up), and any key it collected revoked.
 * The one closer of an add that will never finish: its computer revoked
 * (`revokeMachine`), its agent deleted (the agent delete doors), a click no
 * runner took within {@link AGENT_ADD_QUEUED_MAX_SECONDS}. Returns how many.
 */
export async function closeOpenAgentAdds(
  where: SQL,
  why: string,
  executor: AgentAddExecutor = db
): Promise<number> {
  const ended = await executor
    .update(hostJobs)
    .set({
      status: "failed",
      error: why,
      evidence: {
        verdict: "failed",
        durationMs: null,
        steps: [],
        log: { head: "", tail: "", totalBytes: null, truncated: false },
      },
      finishedAt: new Date(),
      updatedAt: new Date(),
      leaseId: null,
    })
    .where(
      and(
        eq(hostJobs.kind, "agent_add"),
        inArray(hostJobs.status, ["queued", "leased", "running"]),
        where
      )
    )
    .returning({ collectedKeyId: hostJobs.collectedKeyId });
  await revokeCollectedAgentKeys(
    ended.map((j) => j.collectedKeyId),
    why,
    executor
  );
  return ended.length;
}

/** The open adds of these agents (for an agent delete door). */
export const agentAddsOf = (agentUserIds: readonly string[]): SQL =>
  inArray(sql<string>`${hostJobs.spec} ->> 'agentUserId'`, [...agentUserIds]);

/** The status a lifecycle job's lease holds its installation in until its finish. */
const HELD_BY_JOB: Partial<Record<HostJobKind, InstallationStatus>> = {
  install: "installing",
  update: "updating",
  remove: "removing",
};

/** The statuses only a lifecycle job's finish moves on. */
export const HELD_INSTALLATION_STATUSES = Object.values(
  HELD_BY_JOB
) as readonly InstallationStatus[];

const HELD_NOUN: Partial<Record<HostJobKind | InstallationStatus, string>> = {
  install: "install",
  installing: "install",
  update: "update",
  updating: "update",
  remove: "removal",
  removing: "removal",
};

/** Why a lifecycle job ended without its finish. */
export type HeldEnd = "stopped" | "never started" | "stalled" | "no finish";

/**
 * Why an installation's lifecycle job ended without its finish, in the words
 * the person reads on it (`statusDetail`). Pure.
 */
export function heldEndDetail(
  kindOrStatus: HostJobKind | InstallationStatus,
  why: HeldEnd
): string {
  const noun = HELD_NOUN[kindOrStatus] ?? "job";
  switch (why) {
    case "stopped":
      return `The ${noun} was stopped.`;
    case "never started":
      return `The ${noun} did not start: the computer never picked it up.`;
    case "stalled":
      return `The ${noun} did not finish: the computer stopped answering while it ran.`;
    case "no finish":
      return `The ${noun} ended without its result reaching the pod.`;
  }
}

/**
 * A lifecycle job that ended WITHOUT its finish (settled by the clock)
 * moves its installation out of the status its lease set, to `failed` with
 * the true reason, through the one status writer. From `failed` the
 * reconciler checks first, then repairs (self-heal ladder); a job a person
 * stopped runs nothing by itself. A failure that reaches the ladder's cap
 * files the one "try again" card, as a failed finish does.
 */
async function releaseHeldInstallation(
  job: { installationId: string | null; kind: HostJobKind },
  why: Exclude<HeldEnd, "no finish">
): Promise<void> {
  const held = HELD_BY_JOB[job.kind];
  if (!held || !job.installationId) return;
  await moveInstallation(job.installationId, [held], "failed", {
    statusDetail: heldEndDetail(job.kind, why),
  });
  if (why !== "stopped") await askToTryAgainIfStopped(job.installationId);
}

/**
 * Defence in depth for a status no job will ever move: an installation in
 * `installing`, `updating` or `removing` whose lifecycle jobs are all closed
 * (a job closed before this release existed, or by a path that forgot it)
 * becomes `failed`, so the reconciler checks it and then repairs. Only when
 * no lifecycle job of it is open, in the same statement: a running install
 * is never touched. Returns the row after the release, or null when it was
 * not released (a job is open, or it is not held).
 */
export async function releaseOrphanedInstallation(
  row: Pick<InstallationRow, "id" | "status">
): Promise<InstallationRow | null> {
  if (!HELD_INSTALLATION_STATUSES.includes(row.status)) return null;
  const [released] = await db
    .update(installations)
    .set({
      status: "failed",
      statusDetail: heldEndDetail(row.status, "no finish"),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(installations.id, row.id),
        eq(installations.status, row.status),
        drizzleSql`NOT EXISTS (SELECT 1 FROM ${hostJobs} WHERE ${hostJobs.installationId} = ${installations.id} AND ${hostJobs.kind} <> 'verb' AND ${hostJobs.status} IN ('queued', 'leased', 'running'))`
      )
    )
    .returning();
  return released ?? null;
}

const leasable = () =>
  and(
    // A `script_once` nobody approved is never leasable (0622), and neither is
    // one whose approval is older than its start window: a lease that lapsed
    // is not renewed days later (`approvalWindowOpen`).
    or(ne(hostJobs.kind, "script_once"), approvalWindowOpen()),
    or(
      eq(hostJobs.status, "queued"),
      and(
        eq(hostJobs.status, "leased"),
        lt(hostJobs.leaseExpiresAt, sql`now()`),
        isNull(hostJobs.stopRequestedAt)
      )
    )
  );

/**
 * A hosted verb run (`verb`) is taken only while its tool can run: its
 * installation is `installed` and none of its LIFECYCLE jobs is open (0415:
 * runs queue beside a check). A repair or an update runs first, and the run
 * waits for it; a removal leaves the run queued until its person stops it.
 * Every other kind is unaffected.
 */
const verbReady = () =>
  or(
    ne(hostJobs.kind, "verb"),
    sql`EXISTS (SELECT 1 FROM ${installations} i WHERE i.id = ${hostJobs.installationId} AND i.status = 'installed')
      AND NOT EXISTS (SELECT 1 FROM ${hostJobs} lj WHERE lj.installation_id = ${hostJobs.installationId} AND lj.kind <> 'verb' AND lj.status IN ('queued', 'leased', 'running'))`
  );

/**
 * Move an installation from `from` to `to`, only when it is still in one of
 * `from` (compare-and-set). Returns the stored status after the move.
 */
async function moveInstallation(
  installationId: string,
  from: readonly InstallationStatus[],
  to: InstallationStatus,
  extra: Partial<
    Pick<
      InstallationRow,
      | "statusDetail"
      | "installedAt"
      | "removedAt"
      | "health"
      | "lastReportAt"
      | "observedVersion"
      | "observedOs"
      | "observedArch"
      | "verifiedAt"
    >
  > = {}
): Promise<InstallationStatus | null> {
  const [moved] = await db
    .update(installations)
    .set({ status: to, updatedAt: new Date(), ...extra })
    .where(
      and(
        eq(installations.id, installationId),
        inArray(installations.status, [...from])
      )
    )
    .returning({
      status: installations.status,
      machineUserId: installations.machineUserId,
    });
  if (moved) {
    // An install a step waits on landed (or failed): the steps that wait on
    // tools on that computer are checked again (the stage runner, never
    // throws).
    if (to === "installed" || to === "failed") {
      const { recheckStagesOnComputer } =
        await import("../playbooks/stage-runner.js");
      await recheckStagesOnComputer(moved.machineUserId);
    }
    return moved.status;
  }
  const [row] = await db
    .select({ status: installations.status })
    .from(installations)
    .where(eq(installations.id, installationId))
    .limit(1);
  return row?.status ?? null;
}

// ── What the computer says about itself ─────────────────────────────────────

/** A `process.platform` / `process.arch` value as the runner sends it. */
const SYSTEM_TOKEN = /^[a-z0-9_]{1,32}$/;

/**
 * The system and processor the computer's runner reported (`process.platform`,
 * `process.arch`), kept on the computer (`users.agent_metadata.platform` /
 * `.arch`): the ONE place the roster (`listMachines`) and the placement check
 * read them, so a capability built for one processor is refused on another
 * before anyone approves it. Written only when it changed. Only the
 * computer's own key reaches here (`resolveHostRunner`): it speaks for itself.
 */
export async function recordComputerSystem(
  runner: HostRunner,
  seen: { os?: string; arch?: string }
): Promise<void> {
  const patch: { platform?: string; arch?: string } = {};
  if (seen.os && SYSTEM_TOKEN.test(seen.os)) patch.platform = seen.os;
  if (seen.arch && SYSTEM_TOKEN.test(seen.arch)) patch.arch = seen.arch;
  const keys = Object.keys(patch) as Array<keyof typeof patch>;
  if (keys.length === 0) return;
  const changed = or(
    ...keys.map(
      (k) =>
        drizzleSql`${users.agentMetadata}->>${drizzleSql.raw(`'${k}'`)} IS DISTINCT FROM ${patch[k]}`
    )
  );
  await db
    .update(users)
    .set({
      agentMetadata: drizzleSql`coalesce(${users.agentMetadata}, '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb`,
    })
    .where(
      and(
        eq(users.id, runner.machineUserId),
        eq(users.agentType, MACHINE_AGENT_TYPE),
        changed
      )
    );
}

/**
 * A runner that comes back (a new process: the worker restarted, the CLI was
 * updated, the computer rebooted) or that was not seen for this long (the
 * computer slept) is a moment to check every tool on the computer again
 * (self-heal: "the pod has it installed, but not the computer").
 */
export const HOST_RUNNER_GAP_SECONDS = 30 * 60;
/** How often a runner's last-seen time is written (at most). */
export const HOST_RUNNER_SEEN_WRITE_SECONDS = 5 * 60;

/** A runner process's id, as its lease body sends it (`runner`). */
const RUNNER_ID = /^[0-9a-f-]{8,64}$/i;

/**
 * Note the runner that is leasing, on the computer
 * (`users.agent_metadata.hostRunner = {id, seenAt}`), and answer whether it
 * came back: a new process id, a gap longer than
 * {@link HOST_RUNNER_GAP_SECONDS}, or the first lease ever. A runner that
 * sends no id (an older CLI) is judged by the gap alone. Written only when
 * the id changed, the last write is older than a few minutes, or a refused
 * call (`hostRunner.refused`, {@link noteHostRunnerRefused}) is newer than
 * the last one; never on every 30 s poll. The write replaces `hostRunner`,
 * so a lease that works clears the refusal before it.
 */
export async function noteHostRunner(
  runner: HostRunner,
  runnerId: string | null,
  now: Date = new Date()
): Promise<boolean> {
  const id = runnerId && RUNNER_ID.test(runnerId) ? runnerId : null;
  const [row] = await db
    .select({ agentMetadata: users.agentMetadata })
    .from(users)
    .where(
      and(
        eq(users.id, runner.machineUserId),
        eq(users.agentType, MACHINE_AGENT_TYPE)
      )
    )
    .limit(1);
  if (!row) return false;
  const prev = (row.agentMetadata as { hostRunner?: unknown } | null)
    ?.hostRunner as
    | { id?: unknown; seenAt?: unknown; refused?: { at?: unknown } | null }
    | undefined;
  const prevId = typeof prev?.id === "string" ? prev.id : null;
  const prevSeen =
    typeof prev?.seenAt === "string" ? new Date(prev.seenAt) : null;
  const ageSeconds =
    prevSeen && !Number.isNaN(prevSeen.getTime())
      ? (now.getTime() - prevSeen.getTime()) / 1000
      : null;
  const cameBack =
    ageSeconds === null ||
    ageSeconds > HOST_RUNNER_GAP_SECONDS ||
    (id !== null && id !== prevId);
  // A refusal newer than the last seen time would read "refused" until the
  // next timed write: this lease worked, so it is written now.
  const refusedAt =
    typeof prev?.refused?.at === "string" ? new Date(prev.refused.at) : null;
  const refusedSinceSeen =
    !!refusedAt &&
    !Number.isNaN(refusedAt.getTime()) &&
    (!prevSeen || refusedAt >= prevSeen);
  if (
    cameBack ||
    refusedSinceSeen ||
    ageSeconds! > HOST_RUNNER_SEEN_WRITE_SECONDS
  ) {
    const hostRunner = { id: id ?? prevId, seenAt: now.toISOString() };
    await db
      .update(users)
      .set({
        agentMetadata: drizzleSql`coalesce(${users.agentMetadata}, '{}'::jsonb) || ${JSON.stringify({ hostRunner })}::jsonb`,
      })
      .where(eq(users.id, runner.machineUserId));
  }
  return cameBack;
}

/**
 * Note a host-job call refused because its key lacks `host.runner`
 * (`resolveHostRunner`), on the computer that sent it:
 * `users.agent_metadata.hostRunner.refused = {at, apiKeyId}`. Without it the
 * pod only sees a runner that stopped asking and tells the person "quiet";
 * with it, why its installs wait names the refused key (`KEY_REFUSED`).
 * Only on a computer of the request's own person (`created_by_user_id`), and
 * written at most once every {@link HOST_RUNNER_SEEN_WRITE_SECONDS} per
 * computer, in ONE statement whose WHERE is the interval (the times are ISO
 * strings in UTC, which compare in time order), never on every 30 s poll.
 * Keeps the rest of `hostRunner` (`id`, `seenAt`). Answers whether it wrote.
 */
export async function noteHostRunnerRefused(
  input: {
    machineUserId: string;
    ownerUserId: string;
    apiKeyId: string | null;
  },
  now: Date = new Date()
): Promise<boolean> {
  const refused = { at: now.toISOString(), apiKeyId: input.apiKeyId };
  const cutoff = new Date(
    now.getTime() - HOST_RUNNER_SEEN_WRITE_SECONDS * 1000
  ).toISOString();
  const hostRunner = drizzleSql`CASE WHEN jsonb_typeof(${users.agentMetadata} -> 'hostRunner') = 'object' THEN ${users.agentMetadata} -> 'hostRunner' ELSE '{}'::jsonb END`;
  const lastRefused = drizzleSql`(${users.agentMetadata} #>> '{hostRunner,refused,at}')`;
  const written = await db
    .update(users)
    .set({
      agentMetadata: drizzleSql`coalesce(${users.agentMetadata}, '{}'::jsonb) || jsonb_build_object('hostRunner', ${hostRunner} || jsonb_build_object('refused', ${JSON.stringify(refused)}::jsonb))`,
    })
    .where(
      and(
        eq(users.id, input.machineUserId),
        eq(users.agentType, MACHINE_AGENT_TYPE),
        eq(users.createdByUserId, input.ownerUserId),
        or(
          drizzleSql`${lastRefused} IS NULL`,
          drizzleSql`${lastRefused} < ${cutoff}`
        )
      )
    )
    .returning({ id: users.id });
  return written.length > 0;
}

// ── CLI update (0511) ───────────────────────────────────────────────────────

/** Why an open update was ended before a new one was queued. */
const CLI_UPDATE_DID_NOT_TAKE = "The computer did not pick the update up.";
/** Why an open update its runner stopped answering on was ended. */
export const CLI_UPDATE_STOPPED_ANSWERING =
  "The computer stopped answering while the update ran.";

/**
 * Queue ONE `cli_update` for this computer (the person's "Update now",
 * `machines.updateCli`, plan d8d386c6 §2). A second click while one is open
 * returns it (`uq_host_jobs_one_open_cli_update`). A dead open one is ended
 * first (failed), so "Try again" always sends a new update and a job nobody
 * serves never pins the computer's one open update: a QUEUED one no runner
 * took within the update's wait cap plus the time to show
 * ({@link CLI_UPDATE_WAIT_MS} + {@link CLI_UPDATE_TAKES_MS}), or a LEASED or
 * RUNNING one whose lease ran out more than {@link HOST_STALL_GRACE_SECONDS}
 * ago (its runner stopped heartbeating; the lease's own settling only runs
 * when that runner leases again). The job is checked by the version the
 * computer's next poll says, never by its finish.
 */
export async function queueCliUpdate(p: {
  machineUserId: string;
  ownerUserId: string;
}): Promise<{ jobId: string; status: "queued" | "already_queued" }> {
  const open = and(
    eq(hostJobs.machineUserId, p.machineUserId),
    eq(hostJobs.kind, "cli_update"),
    inArray(hostJobs.status, ["queued", "leased", "running"])
  );
  await db
    .update(hostJobs)
    .set({
      status: "failed",
      error: sql`case when ${hostJobs.status} = 'queued' then ${CLI_UPDATE_DID_NOT_TAKE}::text else ${CLI_UPDATE_STOPPED_ANSWERING}::text end`,
      evidence: {
        verdict: "failed",
        durationMs: null,
        steps: [],
        log: { head: "", tail: "", totalBytes: null, truncated: false },
      },
      finishedAt: new Date(),
      updatedAt: new Date(),
      leaseId: null,
    })
    .where(
      and(
        open,
        or(
          and(
            eq(hostJobs.status, "queued"),
            lt(
              hostJobs.queuedAt,
              sql.raw(
                `now() - interval '${Math.round((CLI_UPDATE_WAIT_MS + CLI_UPDATE_TAKES_MS) / 1000)} seconds'`
              )
            )
          ),
          and(
            inArray(hostJobs.status, ["leased", "running"]),
            lt(
              hostJobs.leaseExpiresAt,
              sql.raw(`now() - interval '${HOST_STALL_GRACE_SECONDS} seconds'`)
            )
          )
        )
      )
    );
  const openOne = async () =>
    (
      await db
        .select({ id: hostJobs.id })
        .from(hostJobs)
        .where(open)
        .orderBy(asc(hostJobs.queuedAt))
        .limit(1)
    )[0] ?? null;
  const held = await openOne();
  if (held) return { jobId: held.id, status: "already_queued" };
  const [made] = await db
    .insert(hostJobs)
    .values({
      kind: "cli_update",
      installationId: null,
      userId: p.ownerUserId,
      machineUserId: p.machineUserId,
      spec: {},
    })
    // Two clicks at once: the one-open-update index lets one through.
    .onConflictDoNothing()
    .returning({ id: hostJobs.id });
  if (made) return { jobId: made.id, status: "queued" };
  const raced = await openOne();
  if (!raced) throw new Error("cli_update: no job queued and none open");
  return { jobId: raced.id, status: "already_queued" };
}

// ── Lease ───────────────────────────────────────────────────────────────────

/** What a runner says on every lease: the computer, and what it runs. */
export interface HostLeaseSeen {
  os?: string;
  arch?: string;
  /** Kinds beyond the installation kinds it runs (`agent_add`, `cli_update`). */
  jobKinds?: readonly string[];
}

/**
 * The next job for this computer, if any. `seen` is what its runner says
 * about the computer on every lease (system, processor), recorded first, and
 * the kinds it runs.
 */
export async function leaseHostJob(
  runner: HostRunner,
  seen: HostLeaseSeen = {}
): Promise<LeasedJob | null> {
  await recordComputerSystem(runner, seen);
  await settleExpired(runner);
  const head = db
    .select({ id: hostJobs.id })
    .from(hostJobs)
    .where(
      and(
        onThisComputer(runner),
        leasable(),
        verbReady(),
        kindsThisRunnerRuns(seen.jobKinds)
      )
    )
    .orderBy(asc(hostJobs.queuedAt), asc(hostJobs.id))
    .limit(1)
    .for("update", { skipLocked: true });
  const leaseId = randomUUID();
  const [job] = await db
    .update(hostJobs)
    .set({
      status: "leased",
      leaseId,
      leasedBy: runner.machineUserId,
      leaseExpiresAt: ttl(),
      lastHeartbeatAt: sql`now()`,
      leasedAt: sql`now()`,
      attempt: sql`${hostJobs.attempt} + 1`,
      updatedAt: sql`now()`,
    })
    // ONE row by a scalar subquery, never `IN (…)` (see box-runs: with SKIP
    // LOCKED an IN subquery re-run per row took the whole queue).
    .where(and(sql`${hostJobs.id} = (${head})`, leasable()))
    .returning();
  if (!job) return null;

  // An agent add has no installation: its spec says what to add, and the key
  // is collected once while it runs (`collectAgentAddKey`), never here.
  if (job.kind === "agent_add") {
    return {
      id: job.id,
      kind: "agent_add",
      leaseId,
      leaseExpiresAt: job.leaseExpiresAt!.toISOString(),
      heartbeatIntervalSeconds: HOST_HEARTBEAT_INTERVAL_SECONDS,
      attempt: job.attempt,
      queuedAt: job.queuedAt.toISOString(),
      installation: null,
      spec: job.spec as unknown as AgentAddJobSpec,
      parameters: job.parameters,
    };
  }
  // A script run once has no installation: its spec is what the person was
  // shown. The approval is checked AGAIN here, from the stored row: a job
  // whose script, computer, variable, limit or HOME choice no longer match
  // what was approved never reaches a computer (and its key is erased).
  if (job.kind === "script_once") {
    if (!approvalStillHolds(job)) {
      await db
        .update(hostJobs)
        .set({
          status: "failed",
          error:
            "The approval no longer matches the script, so it did not run. File it again.",
          evidence: infraEvidence("approval_changed"),
          finishedAt: sql`now()`,
          updatedAt: sql`now()`,
          leaseId: null,
        })
        .where(and(eq(hostJobs.id, job.id), eq(hostJobs.leaseId, leaseId)));
      await eraseScriptOnceSecrets(eq(hostJobs.id, job.id));
      return null;
    }
    return {
      id: job.id,
      kind: "script_once",
      leaseId,
      leaseExpiresAt: job.leaseExpiresAt!.toISOString(),
      heartbeatIntervalSeconds: HOST_HEARTBEAT_INTERVAL_SECONDS,
      attempt: job.attempt,
      queuedAt: job.queuedAt.toISOString(),
      installation: null,
      spec: job.spec as unknown as ScriptOnceJobSpec,
      approvedBinding: job.approvedBinding!,
      parameters: {},
    };
  }
  // An update of the CLI has no installation either: it updates the
  // computer's own Synap (`synap update`), its spec is empty.
  if (job.kind === "cli_update") {
    return {
      id: job.id,
      kind: "cli_update",
      leaseId,
      leaseExpiresAt: job.leaseExpiresAt!.toISOString(),
      heartbeatIntervalSeconds: HOST_HEARTBEAT_INTERVAL_SECONDS,
      attempt: job.attempt,
      queuedAt: job.queuedAt.toISOString(),
      installation: null,
      spec: {},
      parameters: job.parameters,
    };
  }
  // Every other kind works on an installation (CHECK
  // host_jobs_installation_required, 0498, 0511).
  const installationId = job.installationId;
  if (!installationId)
    throw new Error(`host job ${job.id} (${job.kind}) has no installation`);

  if (job.kind === "install") {
    // From installed or failed it is a repair at the approved version.
    await moveInstallation(
      installationId,
      ["planned", "installed", "failed"],
      "installing"
    );
  } else if (job.kind === "update") {
    await moveInstallation(installationId, ["installed"], "updating");
  } else if (job.kind === "remove") {
    await moveInstallation(
      installationId,
      ["planned", "installing", "installed", "updating", "failed"],
      "removing"
    );
  }

  const [inst] = await db
    .select()
    .from(installations)
    .where(eq(installations.id, installationId))
    .limit(1);

  // A hosted verb's input files: signed now, for the job's owner. A file
  // gone or no longer readable fails the run with the reason; the runner
  // never sees a job it cannot start.
  let inputs: LeasedHostJob["inputs"];
  if (job.kind === "verb") {
    const { leaseInputs, noticeVerbFinished } =
      await import("./hosted-verbs.js");
    const got = await leaseInputs(job, inst?.manifest ?? {});
    if (!got.ok) {
      const [failed] = await db
        .update(hostJobs)
        .set({
          status: "failed",
          error: got.error,
          evidence: {
            verdict: "failed",
            durationMs: null,
            steps: [{ name: "inputs", ok: false, detail: got.error }],
            log: { head: "", tail: "", totalBytes: null, truncated: false },
          },
          finishedAt: sql`now()`,
          updatedAt: sql`now()`,
          leaseId: null,
        })
        .where(and(eq(hostJobs.id, job.id), eq(hostJobs.leaseId, leaseId)))
        .returning();
      if (failed) await noticeVerbFinished(failed, null, []);
      return null;
    }
    inputs = got.inputs;
  }

  const locations = inst
    ? await (
        await import("../installations/locations.js")
      ).leasedLocationsOf(inst)
    : null;

  return {
    id: job.id,
    kind: job.kind,
    leaseId,
    leaseExpiresAt: job.leaseExpiresAt!.toISOString(),
    heartbeatIntervalSeconds: HOST_HEARTBEAT_INTERVAL_SECONDS,
    attempt: job.attempt,
    queuedAt: job.queuedAt.toISOString(),
    installation: {
      id: installationId,
      kind: inst?.kind ?? "service",
      capabilityKey: inst?.capabilityKey ?? "",
      capabilityVersion: inst?.capabilityVersion ?? null,
      upstreamVersion: inst?.upstreamVersion ?? null,
      desiredVersion: inst?.desiredVersion ?? null,
      manifest: inst?.manifest ?? {},
      digests: inst?.digests ?? {},
      // Read with the manifest they were checked against, so the two match
      // even when the settings changed after the job was queued.
      settings: inst?.settings ?? {},
      // Read without the schema: a lease never fails on a block (the runner
      // parses the manifest itself and refuses what it cannot run).
      settingsVersion: rawSettingsVersion(inst?.manifest ?? {}),
      // Where its data lives, resolved now (a `location` setting).
      ...(locations ? { locations } : {}),
    },
    bindingId: job.bindingId,
    skillId: job.skillId,
    spec: job.spec,
    parameters: job.parameters,
    ...(inputs ? { inputs } : {}),
  };
}

/** How often a held-open lease looks again without a wake-up (another process queued the job). */
export const HOST_LEASE_WAIT_TICK_MS = 1_000;

/** Is a job leasable by this computer now? One cheap read, no write. */
async function hasLeasableJob(
  runner: HostRunner,
  jobKinds: readonly string[] | undefined
): Promise<boolean> {
  const [row] = await db
    .select({ id: hostJobs.id })
    .from(hostJobs)
    .where(
      and(
        onThisComputer(runner),
        leasable(),
        verbReady(),
        kindsThisRunnerRuns(jobKinds)
      )
    )
    .limit(1);
  return !!row;
}

/**
 * A lease held open (a long poll, Libraries P3): the next job, or null after
 * `waitSeconds` with nothing queued. The first lease is the plain one
 * (`leaseHostJob`, with its records and its settling); while it waits, a job
 * queued for this computer in this process wakes it at once
 * (`signalHostJobQueued`), and a cheap read every
 * {@link HOST_LEASE_WAIT_TICK_MS} sees one queued anywhere else. Only a read
 * that finds a job leases again. Ends early, with null, when the caller goes
 * away (`signal`).
 */
export async function leaseHostJobWaiting(
  runner: HostRunner,
  seen: HostLeaseSeen = {},
  waitSeconds = 0,
  signal?: AbortSignal
): Promise<LeasedJob | null> {
  const first = await leaseHostJob(runner, seen);
  if (first || waitSeconds <= 0) return first;
  const { waitForHostJobQueued } = await import("./host-job-signals.js");
  const deadline = Date.now() + waitSeconds * 1000;
  while (!signal?.aborted) {
    const left = deadline - Date.now();
    if (left <= 0) return null;
    await waitForHostJobQueued(
      runner.machineUserId,
      Math.min(left, HOST_LEASE_WAIT_TICK_MS),
      signal
    );
    if (signal?.aborted) return null;
    if (!(await hasLeasableJob(runner, seen.jobKinds))) continue;
    // Another runner of the same computer may take it first: then wait on.
    const job = await leaseHostJob(runner, seen);
    if (job) return job;
  }
  return null;
}

// ── Leaser acts ─────────────────────────────────────────────────────────────

async function refusalFor(
  jobId: string,
  runner: HostRunner
): Promise<HostLeaseRefusal> {
  const [row] = await db
    .select({ id: hostJobs.id })
    .from(hostJobs)
    .where(and(eq(hostJobs.id, jobId), onThisComputer(runner)))
    .limit(1);
  return { ok: false, code: row ? "LEASE_LOST" : "NOT_FOUND" };
}

/** Every leaser act: this job, this computer, this lease, still live. */
const holdsLease = (jobId: string, leaseId: string, runner: HostRunner) =>
  and(
    eq(hostJobs.id, jobId),
    onThisComputer(runner),
    eq(hostJobs.leasedBy, runner.machineUserId),
    eq(hostJobs.leaseId, leaseId),
    inArray(hostJobs.status, ["leased", "running"])
  );

/** A log as stored: capped like a box run's, and scrubbed of secrets. */
function storedLog(log: HostLog | undefined): HostJobEvidence["log"] {
  const capped = capLog(log);
  return {
    ...capped,
    head: redactSecrets(capped.head),
    tail: redactSecrets(capped.tail),
  };
}

export async function heartbeatHostJob(input: {
  jobId: string;
  leaseId: string;
  phase: "setup" | "running";
  runner: HostRunner;
}): Promise<
  | {
      ok: true;
      leaseExpiresAt: string;
      stopRequested: boolean;
      logsRequested: boolean;
    }
  | HostLeaseRefusal
> {
  const starting = input.phase === "running";
  const [row] = await db
    .update(hostJobs)
    .set({
      leaseExpiresAt: ttl(),
      lastHeartbeatAt: sql`now()`,
      updatedAt: sql`now()`,
      ...(starting
        ? {
            status: "running" as const,
            startedAt: sql`coalesce(${hostJobs.startedAt}, now())`,
          }
        : {}),
    })
    .where(holdsLease(input.jobId, input.leaseId, input.runner))
    .returning({
      leaseExpiresAt: hostJobs.leaseExpiresAt,
      stopRequestedAt: hostJobs.stopRequestedAt,
      logsRequestedAt: hostJobs.logsRequestedAt,
      logReceivedAt: hostJobs.logReceivedAt,
    });
  if (!row) return refusalFor(input.jobId, input.runner);
  return {
    ok: true,
    leaseExpiresAt: row.leaseExpiresAt!.toISOString(),
    stopRequested: row.stopRequestedAt !== null,
    logsRequested: logsOwed(row),
  };
}

/** A request newer than the last log received is still owed. */
function logsOwed(row: {
  logsRequestedAt: Date | null;
  logReceivedAt: Date | null;
}): boolean {
  return (
    row.logsRequestedAt !== null &&
    (row.logReceivedAt === null || row.logReceivedAt < row.logsRequestedAt)
  );
}

/** What the runner observed, as the wire sends it (a tool's verify, …). */
export interface HostObserved {
  observedVersion?: string | null;
  os?: string;
  arch?: string;
  verify?: HostVerify;
  /** What the tool says about itself (`TOOL_STATES`). */
  toolState?: HostToolState;
}

/** The verify excerpt as stored: masked again, whatever the runner did. */
function storedVerify(
  verify: HostVerify
): NonNullable<InstallationHealth["verify"]> {
  return {
    ok: verify.ok,
    exitCode: verify.exitCode,
    ...(verify.excerpt !== undefined
      ? { excerpt: redactSecrets(verify.excerpt) }
      : {}),
    ...(verify.outputSha256 ? { outputSha256: verify.outputSha256 } : {}),
    ...(verify.smoke
      ? {
          smoke: {
            ok: verify.smoke.ok,
            ...(verify.smoke.exitCode !== undefined
              ? { exitCode: verify.smoke.exitCode }
              : {}),
            ...(verify.smoke.excerpt !== undefined
              ? { excerpt: redactSecrets(verify.smoke.excerpt) }
              : {}),
          },
        }
      : {}),
  };
}

/**
 * The installation columns a report or finish writes from what the runner
 * observed. Only the fields it sent: a report with no verify keeps the last.
 * `clearTool`: a lifecycle finish (install, update, remove) that sent no
 * tool state drops the last one: the tool it described was replaced or
 * removed, so a `stopped` never outlives it.
 */
function observedColumns(
  previous: InstallationHealth | null,
  input: HostObserved & { health?: InstallationHealth },
  clearTool = false
): Partial<InstallationRow> {
  const out: Partial<InstallationRow> = {};
  if (input.observedVersion !== undefined)
    out.observedVersion = input.observedVersion;
  if (input.os !== undefined) out.observedOs = input.os;
  if (input.arch !== undefined) out.observedArch = input.arch;
  const dropTool = clearTool && !input.toolState && !!previous?.tool;
  if (input.health || input.verify || input.toolState || dropTool) {
    const { tool: _lastTool, ...withoutTool } =
      previous ?? ({} as InstallationHealth);
    out.health = {
      ...(dropTool ? withoutTool : (previous ?? {})),
      ...(input.health ?? {}),
      ...(input.verify ? { verify: storedVerify(input.verify) } : {}),
      ...(input.toolState
        ? {
            tool: {
              state: input.toolState.state,
              ...(input.toolState.reason
                ? { reason: redactSecrets(input.toolState.reason) }
                : {}),
              ...(input.toolState.since
                ? { since: input.toolState.since }
                : {}),
              reportedAt: new Date().toISOString(),
            },
          }
        : {}),
    };
    if (input.health || input.verify || input.toolState)
      out.lastReportAt = new Date();
  }
  if (input.verify || input.health?.services) out.verifiedAt = new Date();
  return out;
}

async function writeObserved(
  installationId: string,
  input: HostObserved & { health?: InstallationHealth },
  clearTool = false
): Promise<void> {
  const [row] = await db
    .select({ health: installations.health })
    .from(installations)
    .where(eq(installations.id, installationId))
    .limit(1);
  const columns = observedColumns(row?.health ?? null, input, clearTool);
  if (Object.keys(columns).length === 0) return;
  await db
    .update(installations)
    .set({ ...columns, updatedAt: new Date() })
    .where(eq(installations.id, installationId));
}

/**
 * Health (services, versions, ports, disk), a tool's verify and what it
 * observed, and, when asked for, the masked log. A report never moves the
 * installation's lifecycle (finishes do); health is derived at read time.
 */
export async function reportHostJob(
  input: {
    jobId: string;
    leaseId: string;
    runner: HostRunner;
    health?: InstallationHealth;
    log?: HostLog;
  } & HostObserved
): Promise<
  | {
      ok: true;
      installationId: string | null;
      status: InstallationStatus | null;
    }
  | HostLeaseRefusal
> {
  const [job] = await db
    .update(hostJobs)
    .set({
      updatedAt: sql`now()`,
      // A script run once keeps NO log: what it printed may hold its key.
      ...(input.log
        ? {
            log: sql`CASE WHEN ${hostJobs.kind} = 'script_once' THEN ${hostJobs.log} ELSE ${JSON.stringify(storedLog(input.log))}::jsonb END`,
            logReceivedAt: sql`now()`,
          }
        : {}),
    })
    .where(holdsLease(input.jobId, input.leaseId, input.runner))
    .returning({ installationId: hostJobs.installationId });
  if (!job) return refusalFor(input.jobId, input.runner);
  await recordComputerSystem(input.runner, input);
  // An agent add has no installation: its report is its log, nothing else.
  if (!job.installationId)
    return { ok: true, installationId: null, status: null };
  await writeObserved(job.installationId, input);
  return {
    ok: true,
    installationId: job.installationId,
    status: await currentStatus(job.installationId),
  };
}

export interface FinishHostJobInput {
  jobId: string;
  leaseId: string;
  runner: HostRunner;
  verdict: HostJobEvidence["verdict"];
  durationMs: number | null;
  infraReason?: string;
  steps?: HostJobEvidence["steps"];
  log?: HostLog;
  output?: Record<string, unknown>;
  cleanedUp?: string[];
  observed?: HostObserved;
  /** A hosted verb's uploaded outputs (kind `verb` only). */
  files?: HostJobFile[];
}

/**
 * A `script_once` finish is rewritten before anything is stored: exit code,
 * duration and verdict only, never output (`sanitizeScriptOnceFinish`). A "done" with a non-zero (or no) exit code is
 * a failure. Any other kind passes through untouched.
 */
async function scriptOnceFinishInput(
  input: FinishHostJobInput
): Promise<FinishHostJobInput> {
  const [held] = await db
    .select()
    .from(hostJobs)
    .where(holdsLease(input.jobId, input.leaseId, input.runner))
    .limit(1);
  if (!held || held.kind !== "script_once") return input;
  let secretValue: string | null = null;
  if (held.secretId) {
    const { readScriptOnceSecret } = await import("../script-once.js");
    secretValue = await readScriptOnceSecret(held);
  }
  const clean = sanitizeScriptOnceFinish(input, secretValue);
  const ok = input.verdict === "done" && clean.output.exitCode === 0;
  const verdict =
    input.verdict === "done" && !ok ? ("failed" as const) : input.verdict;
  const { log: _log, cleanedUp: _cleaned, files: _files, ...rest } = input;
  return {
    ...rest,
    verdict,
    output: clean.output as unknown as Record<string, unknown>,
    steps: [
      {
        name: "script",
        ok,
        ...(clean.output.exitCode !== null
          ? { detail: `exit code ${clean.output.exitCode}` }
          : {}),
      },
    ],
    ...(clean.infraReason ? { infraReason: clean.infraReason } : {}),
  };
}

function failureSentence(input: FinishHostJobInput): string | null {
  switch (input.verdict) {
    case "done":
    case "stopped":
      return null;
    case "timeout":
      return "The job ran past its time limit and was stopped.";
    case "infra":
      return `The job did not complete on the computer: ${input.infraReason ?? "unknown reason"}.`;
    default: {
      const step = input.steps?.find((s) => !s.ok);
      return step
        ? `The step “${step.name}” failed${step.detail ? `: ${step.detail}` : "."}`
        : "The job failed.";
    }
  }
}

/**
 * Close the job (single-shot: a second finish finds no live lease, 409), then
 * move its installation by the job's kind.
 */
export async function finishHostJob(rawInput: FinishHostJobInput): Promise<
  | {
      ok: true;
      job: HostJobRow;
      installationStatus: InstallationStatus | null;
    }
  | HostLeaseRefusal
> {
  const input = await scriptOnceFinishInput(rawInput);
  const status = boxStatusForVerdict(input.verdict);
  const log = storedLog(input.log);
  const evidence: HostJobEvidence = {
    verdict: input.verdict,
    durationMs: input.durationMs,
    ...(input.infraReason ? { infraReason: input.infraReason } : {}),
    steps: input.steps ?? [],
    log,
    ...(input.output ? { output: input.output } : {}),
    ...(input.cleanedUp ? { cleanedUp: input.cleanedUp } : {}),
  };
  const error = failureSentence(input);
  const [job] = await db
    .update(hostJobs)
    .set({
      status,
      evidence,
      error,
      log,
      logReceivedAt: sql`now()`,
      finishedAt: sql`now()`,
      updatedAt: sql`now()`,
      leaseId: null,
    })
    .where(holdsLease(input.jobId, input.leaseId, input.runner))
    .returning();
  if (!job) return refusalFor(input.jobId, input.runner);
  // A caller waiting for this job's answer (a read recipe, `awaitHostVerbRun`)
  // reads it once the job is closed below. A hint only: the waiter re-reads
  // the row, and also looks on its own tick.
  const { signalHostJobFinished } = await import("./host-job-signals.js");

  // An agent add or a CLI update moves no installation: its evidence (what
  // the computer found: the program, its sign-in; the version installed) is
  // the whole answer.
  if (!job.installationId) {
    if (input.observed)
      await recordComputerSystem(input.runner, input.observed);
    // A script run once: the key is erased whatever the verdict, and the
    // room hears how it ended (never the key).
    if (job.kind === "script_once") {
      await eraseScriptOnceSecrets(eq(hostJobs.id, job.id));
      const { noticeScriptOnceFinished } = await import("../script-once.js");
      await noticeScriptOnceFinished(job);
    }
    // An add that did not succeed takes back the key it collected: the
    // computer may never have saved it.
    if (status !== "done")
      await revokeCollectedAgentKeys(
        [job.collectedKeyId],
        "The agent's add did not finish on its computer"
      );
    signalHostJobFinished(job.id);
    return { ok: true, job, installationStatus: null };
  }
  const installationId = job.installationId;

  // What the runner observed lands whatever the verdict: a failed verify is
  // what the reconciler repairs from.
  // A lifecycle finish with no tool state clears the last one (the tool was
  // replaced or removed): a `stopped` never outlives the tool it described.
  const lifecycle =
    job.kind === "install" || job.kind === "update" || job.kind === "remove";
  if (input.observed || lifecycle)
    await writeObserved(installationId, input.observed ?? {}, lifecycle);
  if (input.observed) await recordComputerSystem(input.runner, input.observed);

  const ok = status === "done";
  // A job that finished done is the truth even when the installation was
  // released to `failed` meanwhile (`releaseOrphanedInstallation` runs only
  // with no open job, so it can meet this job only between its close above
  // and the move below).
  const from = (held: InstallationStatus): InstallationStatus[] =>
    ok ? [held, "failed"] : [held];
  let installationStatus: InstallationStatus | null = null;
  switch (job.kind) {
    case "install":
      installationStatus = await moveInstallation(
        installationId,
        from("installing"),
        ok ? "installed" : "failed",
        ok
          ? { installedAt: new Date(), statusDetail: null }
          : { statusDetail: error ?? "The install was stopped." }
      );
      break;
    case "update":
      // A failed update keeps the previous version running (design §4).
      installationStatus = await moveInstallation(
        installationId,
        from("updating"),
        "installed",
        {
          statusDetail: ok
            ? null
            : `The update did not complete; the previous version kept running. ${error ?? ""}`.trim(),
        }
      );
      break;
    case "remove":
      installationStatus = await moveInstallation(
        installationId,
        from("removing"),
        ok ? "removed" : "failed",
        ok
          ? { removedAt: new Date(), statusDetail: null }
          : { statusDetail: error ?? "The removal was stopped." }
      );
      break;
    case "verify":
      // A check that passes on a failed installation: the tool is there and
      // works, so the record says so (with the version observed above).
      installationStatus = ok
        ? await moveInstallation(installationId, ["failed"], "installed", {
            statusDetail: null,
          })
        : await currentStatus(installationId);
      break;
    default:
      installationStatus = await currentStatus(installationId);
  }
  if (!ok && (LIFECYCLE_JOB_KINDS as readonly string[]).includes(job.kind)) {
    await askToTryAgainIfStopped(installationId);
  }
  if (job.kind === "verb") {
    // The run's files: stored as the requester's (the lease was checked by
    // the update above, so this runs once), then named on the evidence.
    const { storeVerbFiles, noticeVerbFinished } =
      await import("./hosted-verbs.js");
    const files = await storeVerbFiles(job, input.files ?? []);
    let closed = job;
    if (files.length > 0) {
      const [withFiles] = await db
        .update(hostJobs)
        .set({ evidence: { ...evidence, files }, updatedAt: sql`now()` })
        .where(eq(hostJobs.id, job.id))
        .returning();
      if (withFiles) closed = withFiles;
    }
    const [computer] = await db
      .select({ name: users.name })
      .from(users)
      .where(eq(users.id, job.machineUserId))
      .limit(1);
    // An add to a library (`library.add`) is counted on that library here,
    // once: this close holds the lease, so it runs once per job, and before
    // the waiting add wakes (it reads the new count). Awaited inline: the
    // runner's finish answers a few ms later (two small writes), and in
    // return the add's answer never shows a stale count. It never throws.
    if ((closed.spec as { libraryAdd?: unknown }).libraryAdd) {
      const { recordLibraryAdd } = await import("../libraries/add.js");
      await recordLibraryAdd(closed);
    }
    // A location's folder (built-in `computer-files`): one that is not
    // ready is said on the installation that needed it. Never throws.
    if ((closed.spec as { builtin?: unknown }).builtin) {
      const { noteFolderJobFinished } =
        await import("../installations/locations.js");
      await noteFolderJobFinished(closed);
    }
    // Closed and its files named: a waiting read has its answer now, before
    // the room hears it.
    signalHostJobFinished(job.id);
    await noticeVerbFinished(closed, computer?.name ?? null, files);
    return { ok: true, job: closed, installationStatus };
  }
  signalHostJobFinished(job.id);
  return { ok: true, job, installationStatus };
}

/**
 * A job this computer still holds (an upload of a hosted verb's output
 * presents its lease, as every leaser act does).
 */
export async function loadLeasedHostJob(input: {
  jobId: string;
  leaseId: string;
  runner: HostRunner;
}): Promise<{ ok: true; job: HostJobRow } | HostLeaseRefusal> {
  const [job] = await db
    .select()
    .from(hostJobs)
    .where(holdsLease(input.jobId, input.leaseId, input.runner))
    .limit(1);
  if (!job) return refusalFor(input.jobId, input.runner);
  return { ok: true, job };
}

/** Why an `agent_add`'s key cannot be collected now. */
export type AgentKeyClaimRefusal =
  | HostLeaseRefusal
  | {
      ok: false;
      code: "NOT_AN_AGENT_ADD" | "NOT_STARTED" | "ALREADY_COLLECTED";
    };

/**
 * CLAIM an `agent_add`'s key before it is minted (the device flow's rule: one
 * collection, never two keys): only the computer holding the lease, only
 * while the job runs (after its `phase: "running"` heartbeat, so it can never
 * be leased again), and only once (`key_collected_at`). A refusal says why.
 */
export async function claimAgentAddKey(input: {
  jobId: string;
  leaseId: string;
  runner: HostRunner;
}): Promise<{ ok: true; job: HostJobRow } | AgentKeyClaimRefusal> {
  const [claimed] = await db
    .update(hostJobs)
    .set({ keyCollectedAt: sql`now()`, updatedAt: sql`now()` })
    .where(
      and(
        holdsLease(input.jobId, input.leaseId, input.runner),
        eq(hostJobs.kind, "agent_add"),
        eq(hostJobs.status, "running"),
        isNull(hostJobs.keyCollectedAt)
      )
    )
    .returning();
  if (claimed) return { ok: true, job: claimed };
  const held = await loadLeasedHostJob(input);
  if (!held.ok) return held;
  if (held.job.kind !== "agent_add")
    return { ok: false, code: "NOT_AN_AGENT_ADD" };
  if (held.job.keyCollectedAt) return { ok: false, code: "ALREADY_COLLECTED" };
  return { ok: false, code: "NOT_STARTED" };
}

/** Why a script run once cannot hand its key over now. */
export type ScriptOnceSecretRefusal =
  | HostLeaseRefusal
  | {
      ok: false;
      code:
        | "NOT_A_SCRIPT_ONCE"
        | "NOT_STARTED"
        | "ALREADY_COLLECTED"
        | "APPROVAL_CHANGED"
        | "EXPIRED"
        | "NO_KEY";
    };

/**
 * CLAIM a `script_once`'s key before it is decrypted: only the computer the
 * job names (`holdsLease` binds the job to this computer and seat), only
 * while the job runs (after its `phase: "running"` heartbeat), only once
 * (`secret_collected_at`), only while what the person approved still holds.
 * An approval that no longer matches ends the job and erases the key.
 */
export async function claimScriptOnceSecret(input: {
  jobId: string;
  leaseId: string;
  runner: HostRunner;
}): Promise<{ ok: true; job: HostJobRow } | ScriptOnceSecretRefusal> {
  const [claimed] = await db
    .update(hostJobs)
    .set({ secretCollectedAt: sql`now()`, updatedAt: sql`now()` })
    .where(
      and(
        holdsLease(input.jobId, input.leaseId, input.runner),
        eq(hostJobs.kind, "script_once"),
        eq(hostJobs.status, "running"),
        // Late collection is refused too: the key is handed out only inside
        // the start window of the approval.
        approvalWindowOpen(),
        // A stop the person asked for: no key is handed out after it.
        isNull(hostJobs.stopRequestedAt),
        isNotNull(hostJobs.secretId),
        isNull(hostJobs.secretCollectedAt)
      )
    )
    .returning();
  if (claimed) {
    if (!approvalStillHolds(claimed)) {
      await db
        .update(hostJobs)
        .set({
          status: "failed",
          error:
            "The approval no longer matches the script, so the key was not handed over.",
          evidence: infraEvidence("approval_changed"),
          finishedAt: sql`now()`,
          updatedAt: sql`now()`,
          leaseId: null,
        })
        .where(eq(hostJobs.id, claimed.id));
      await eraseScriptOnceSecrets(eq(hostJobs.id, claimed.id));
      return { ok: false, code: "APPROVAL_CHANGED" };
    }
    return { ok: true, job: claimed };
  }
  const held = await loadLeasedHostJob(input);
  if (!held.ok) return held;
  if (held.job.kind !== "script_once")
    return { ok: false, code: "NOT_A_SCRIPT_ONCE" };
  if (held.job.secretCollectedAt)
    return { ok: false, code: "ALREADY_COLLECTED" };
  if (held.job.status !== "running") return { ok: false, code: "NOT_STARTED" };
  if (
    !held.job.approvedAt ||
    held.job.approvedAt.getTime() <
      Date.now() - SCRIPT_ONCE_QUEUED_MINUTES * 60_000
  ) {
    // Too late: the approval's window has passed. Nothing is handed over and
    // the job ends with its key erased.
    await db
      .update(hostJobs)
      .set({
        status: "failed",
        error: SCRIPT_ONCE_EXPIRED_ERROR,
        evidence: infraEvidence("approval_expired"),
        finishedAt: sql`now()`,
        updatedAt: sql`now()`,
        leaseId: null,
      })
      .where(eq(hostJobs.id, held.job.id));
    await eraseScriptOnceSecrets(eq(hostJobs.id, held.job.id));
    return { ok: false, code: "EXPIRED" };
  }
  return { ok: false, code: "NO_KEY" };
}

/**
 * The seat a computer's key is for: its `instance_label` when it names an
 * instance (one computer key per OS user, 0395), else null (a key from before
 * seats). Only that computer's own key is read.
 */
export async function runnerKeySeat(
  apiKeyId: string,
  machineUserId: string
): Promise<string | null> {
  const [key] = await db
    .select({ instanceId: apiKeys.instanceId, seat: apiKeys.instanceLabel })
    .from(apiKeys)
    .where(and(eq(apiKeys.id, apiKeyId), eq(apiKeys.userId, machineUserId)))
    .limit(1);
  return key?.instanceId ? (key.seat ?? null) : null;
}

/** Note the key an `agent_add` minted at its collection (its id, never the key). */
export async function noteCollectedAgentKey(
  jobId: string,
  keyId: string
): Promise<void> {
  await db
    .update(hostJobs)
    .set({ collectedKeyId: keyId, updatedAt: sql`now()` })
    .where(and(eq(hostJobs.id, jobId), eq(hostJobs.kind, "agent_add")));
}

async function currentStatus(
  installationId: string
): Promise<InstallationStatus | null> {
  const [row] = await db
    .select({ status: installations.status })
    .from(installations)
    .where(eq(installations.id, installationId))
    .limit(1);
  return row?.status ?? null;
}

// ── Logs (the owner) ────────────────────────────────────────────────────────

/**
 * A person asks for a live job's logs: the next heartbeat answers
 * `logsRequested`, and the runner sends them in its next report. Owner floor;
 * a finished job already holds its last log.
 */
export async function requestHostJobLogs(input: {
  jobId: string;
  ownerUserId: string;
}): Promise<
  { ok: true; requested: boolean } | { ok: false; code: "NOT_FOUND" }
> {
  const [row] = await db
    .update(hostJobs)
    .set({ logsRequestedAt: sql`now()`, updatedAt: sql`now()` })
    .where(
      and(
        eq(hostJobs.id, input.jobId),
        eq(hostJobs.userId, input.ownerUserId),
        inArray(hostJobs.status, ["leased", "running"])
      )
    )
    .returning({ id: hostJobs.id });
  if (row) return { ok: true, requested: true };
  const [exists_] = await db
    .select({ id: hostJobs.id })
    .from(hostJobs)
    .where(
      and(eq(hostJobs.id, input.jobId), eq(hostJobs.userId, input.ownerUserId))
    )
    .limit(1);
  return exists_
    ? { ok: true, requested: false }
    : { ok: false, code: "NOT_FOUND" };
}

// ── Read verdicts ───────────────────────────────────────────────────────────

/** An installation's health, as read. Never stored. */
export const INSTALLATION_HEALTH_VERDICTS = [
  "ok",
  "degraded",
  "drifted",
  "stale",
  "unknown",
  "failed",
] as const;
export type InstallationHealthVerdict =
  (typeof INSTALLATION_HEALTH_VERDICTS)[number];

/** A host job as read: `stalled` when a running job's lease ran out. */
export function hostJobReadStatus(
  row: Pick<HostJobRow, "status" | "leaseExpiresAt">,
  now: Date = new Date()
): HostJobRow["status"] | "stalled" {
  return row.status === "running" &&
    row.leaseExpiresAt !== null &&
    row.leaseExpiresAt < now
    ? "stalled"
    : row.status;
}

/** An ISO 8601 duration (`P7D`, `PT12H`) in seconds; null when unreadable. */
export function isoDurationSeconds(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const m =
    /^P(?!$)(?:(\d+)D)?(?:T(?=\d)(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(
      value
    );
  if (!m) return null;
  const [d, h, min, sec] = m.slice(1).map((n) => Number(n ?? 0));
  return d! * 86_400 + h! * 3_600 + min! * 60 + sec!;
}

/** How often a tool is verified again: its manifest's, else the default. */
function reverifySeconds(manifest: Record<string, unknown>): number {
  const verify = manifest.verify as Record<string, unknown> | undefined;
  return (
    isoDurationSeconds(verify?.reverifyEvery) ?? TOOL_REVERIFY_DEFAULT_SECONDS
  );
}

/**
 * Is a tool state recent enough to be read? Older than the tool's check
 * window (`verify.reverifyEvery`, default {@link TOOL_REVERIFY_DEFAULT_SECONDS})
 * it is unknown: the verdict falls back to what the checks say, so a
 * `stopped` the tool never took back does not read degraded forever.
 */
export function toolStateFresh(
  reportedAt: string | undefined,
  manifest: Record<string, unknown>,
  now: Date
): boolean {
  const at = reportedAt ? Date.parse(reportedAt) : NaN;
  if (Number.isNaN(at)) return false;
  return (now.getTime() - at) / 1000 <= reverifySeconds(manifest);
}

/**
 * An installation's health, derived at read time and never stored
 * (reconciliation f75fbb48 §3.1). Only a lifecycle that ran has a health:
 * `failed` reads failed; `installed` reads, first match wins:
 *   - unknown   a service's computer has not reported within
 *               {@link INSTALLATION_REPORT_WINDOW_SECONDS}, or a tool was
 *               never verified;
 *   - failed    a tool's last verify did not pass;
 *   - degraded  a service reported a service not healthy, or the tool said
 *               it stopped (`health.tool.state: "stopped"`, its reason),
 *               within its check window ({@link toolStateFresh});
 *   - drifted   the observed version is not the approved one;
 *   - stale     a tool's last verify is older than its `reverifyEvery`;
 *   - ok        otherwise.
 * Any other lifecycle (planned, installing, updating, removing, removed) has
 * no health yet: `null`.
 */
export function installationHealth(
  row: Pick<
    InstallationRow,
    | "kind"
    | "status"
    | "statusDetail"
    | "health"
    | "lastReportAt"
    | "installedAt"
    | "verifiedAt"
    | "observedVersion"
    | "desiredVersion"
    | "manifest"
  >,
  now: Date = new Date()
): {
  health: InstallationHealthVerdict | null;
  detail: string | null;
  notSeenSince: Date | null;
} {
  const verdict = (
    health: InstallationHealthVerdict,
    detail: string | null = null,
    notSeenSince: Date | null = null
  ) => ({ health, detail, notSeenSince });
  if (row.status === "failed") return verdict("failed", row.statusDetail);
  if (row.status !== "installed") {
    return { health: null, detail: null, notSeenSince: null };
  }
  const ageSeconds = (at: Date) => (now.getTime() - at.getTime()) / 1000;

  if (row.kind === "service") {
    const seen = row.lastReportAt ?? row.installedAt;
    if (
      seen === null ||
      ageSeconds(seen) > INSTALLATION_REPORT_WINDOW_SECONDS
    ) {
      return verdict(
        "unknown",
        seen
          ? `The computer has not reported since ${seen.toISOString()}.`
          : "The computer has never reported on this installation.",
        seen
      );
    }
    const sick = Object.entries(row.health?.services ?? {}).filter(
      ([, s]) => !s.healthy
    );
    if (sick.length > 0) {
      return verdict(
        "degraded",
        `Not healthy: ${sick
          .map(([id, s]) => (s.detail ? `${id} (${s.detail})` : id))
          .join(", ")}.`
      );
    }
  } else {
    if (row.verifiedAt === null) {
      return verdict("unknown", "This tool has not been checked yet.");
    }
    if (row.health?.verify && !row.health.verify.ok) {
      return verdict(
        "failed",
        row.health.verify.exitCode === null
          ? "The last check could not run: the program did not start, or it timed out."
          : `The last check failed (exit code ${row.health.verify.exitCode}).`
      );
    }
  }
  if (
    row.health?.tool?.state === "stopped" &&
    toolStateFresh(row.health.tool.reportedAt, row.manifest, now)
  ) {
    return verdict(
      "degraded",
      row.health.tool.reason
        ? `It stopped: ${row.health.tool.reason}`
        : "It stopped and gave no reason."
    );
  }
  if (
    row.desiredVersion &&
    row.observedVersion &&
    row.observedVersion !== row.desiredVersion
  ) {
    return verdict(
      "drifted",
      `Version ${row.observedVersion} is on the computer; ${row.desiredVersion} was approved.`
    );
  }
  if (
    row.kind === "tool" &&
    row.verifiedAt !== null &&
    ageSeconds(row.verifiedAt) > reverifySeconds(row.manifest)
  ) {
    return verdict(
      "stale",
      `Last checked ${row.verifiedAt.toISOString()}; a check is due.`
    );
  }
  return verdict("ok");
}
