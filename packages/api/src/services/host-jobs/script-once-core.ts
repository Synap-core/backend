/**
 * `script_once` — the parts the host-job queue itself needs (binding, the
 * key's erasure, what a finish may keep). The flows (file, approve, collect)
 * are `services/script-once.ts`; types and the masking are
 * `@synap-core/types/host-jobs`.
 *
 * The key lives in ONE place: a dedicated vault row (`secrets`, category
 * {@link SCRIPT_ONCE_SECRET_CATEGORY}) made at the person's approval, that no
 * grant names and none can be written for (`applyVaultSecretGrant` refuses
 * it). The job holds its id, never the value.
 */

import { createHash } from "node:crypto";
import {
  and,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  or,
  sql,
} from "drizzle-orm";
import { db } from "@synap/database";
import {
  hostJobs,
  secrets,
  type HostJobEvidence,
  type HostJobRow,
} from "@synap/database/schema";
import {
  SCRIPT_ONCE_APPROVAL_MINUTES,
  SCRIPT_ONCE_MAX_AGE_MINUTES,
  SCRIPT_ONCE_QUEUED_MINUTES,
  SCRIPT_ONCE_SECRET_CATEGORY,
  maskScriptOnceSecret,
  scriptOnceBindingInput,
  type ScriptOnceJobOutput,
  type ScriptOnceJobSpec,
} from "@synap-core/types/host-jobs";
import { createLogger } from "@synap-core/core";

const logger = createLogger({ module: "script-once" });

export const sha256Hex = (text: string): string =>
  createHash("sha256").update(text, "utf8").digest("hex");

/** What the approval covers, hashed. Computed from the stored row, never a request. */
export function scriptOnceBinding(
  spec: Pick<
    ScriptOnceJobSpec,
    | "scriptSha256"
    | "interpreter"
    | "envName"
    | "timeoutSeconds"
    | "useMyLogins"
  >,
  machineUserId: string
): string {
  return sha256Hex(
    scriptOnceBindingInput({
      ...spec,
      useMyLogins: spec.useMyLogins === true,
      machineUserId,
    })
  );
}

/**
 * Does the stored job still say what the person approved? The script's own
 * fingerprint is recomputed from its text, so a spec edited in place (script
 * changed, hash left) is caught too.
 */
export function approvalStillHolds(
  job: Pick<HostJobRow, "spec" | "machineUserId" | "approvedBinding">
): boolean {
  const spec = job.spec as unknown as ScriptOnceJobSpec;
  if (!job.approvedBinding || typeof spec?.script !== "string") return false;
  if (sha256Hex(spec.script) !== spec.scriptSha256) return false;
  if (spec.machineUserId !== job.machineUserId) return false;
  return scriptOnceBinding(spec, job.machineUserId) === job.approvedBinding;
}

/** The dedicated rows that hold these jobs' keys: hard-deleted, the job's id nulled. */
export async function eraseScriptOnceSecrets(
  where: ReturnType<typeof and>
): Promise<number> {
  const held = await db
    .select({ id: hostJobs.id, secretId: hostJobs.secretId })
    .from(hostJobs)
    .where(
      and(eq(hostJobs.kind, "script_once"), isNotNull(hostJobs.secretId), where)
    );
  const ids = held.map((j) => j.secretId).filter((s): s is string => !!s);
  if (ids.length === 0) return 0;
  // Only ever a row made for a job (its category): this never touches the
  // person's own vault, whatever a job row says.
  await db
    .delete(secrets)
    .where(
      and(
        inArray(secrets.id, ids),
        eq(secrets.category, SCRIPT_ONCE_SECRET_CATEGORY)
      )
    );
  await db
    .update(hostJobs)
    .set({ secretId: null, updatedAt: sql`now()` })
    .where(
      inArray(
        hostJobs.id,
        held.map((j) => j.id)
      )
    );
  return ids.length;
}

/** Why a request nobody approved (or no computer took) ended: `expired` to the agent. */
export const SCRIPT_ONCE_EXPIRED_ERROR =
  "Nobody approved it in time, or the computer did not take it in time. Nothing ran and nothing was kept.";
/** Why a request the person turned down ended: `refused` to the agent. */
export const SCRIPT_ONCE_REFUSED_ERROR = "The person refused it. Nothing ran.";

const TERMINAL = ["done", "failed", "stopped"] as const;

/**
 * SQL: this job's approval is still inside its start window
 * ({@link SCRIPT_ONCE_QUEUED_MINUTES} after `approved_at`). A lease and the
 * key's collection both require it, so a lapsed lease can never bring a script
 * back to life days after the approval.
 */
export const approvalWindowOpen = () =>
  and(
    isNotNull(hostJobs.approvedAt),
    gt(
      hostJobs.approvedAt,
      sql.raw(`now() - interval '${SCRIPT_ONCE_QUEUED_MINUTES} minutes'`)
    )
  )!;

/** How long a running job may go without a heartbeat before it is settled. */
export const SCRIPT_ONCE_STALL_SECONDS = 120;

const endedEvidence = (
  verdict: "failed" | "infra",
  why?: string
): HostJobEvidence => ({
  verdict,
  durationMs: null,
  ...(why ? { infraReason: why } : {}),
  steps: [],
  log: { head: "", tail: "", totalBytes: null, truncated: false },
});

/**
 * The safety net behind the lazy paths (finish, refuse, collection erase the
 * key themselves), and the timer's whole job: end EVERY non-terminal script
 * that is out of time, then erase the key of every ended job.
 *
 *   - not approved within {@link SCRIPT_ONCE_APPROVAL_MINUTES} of being filed;
 *   - approved but still `queued` or `leased` (a lapsed lease included)
 *     {@link SCRIPT_ONCE_QUEUED_MINUTES} after the approval;
 *   - `running` with no heartbeat for a while, or older than
 *     {@link SCRIPT_ONCE_MAX_AGE_MINUTES} from its approval whatever its
 *     heartbeat says.
 *
 * It runs on every computer's lease, on every read of a card or a status, and
 * on the `script-once-sweeper` cron (@synap/jobs, every minute), so a computer
 * that stays off, or a pod where nobody looks, never leaves a key behind.
 */
export async function sweepScriptOnce(): Promise<{
  ended: number;
  erased: number;
}> {
  const ended = await db
    .update(hostJobs)
    .set({
      status: "failed",
      error: SCRIPT_ONCE_EXPIRED_ERROR,
      evidence: endedEvidence("failed"),
      finishedAt: sql`now()`,
      updatedAt: sql`now()`,
      leaseId: null,
    })
    .where(
      and(
        eq(hostJobs.kind, "script_once"),
        or(
          and(
            eq(hostJobs.status, "queued"),
            isNull(hostJobs.approvedAt),
            lt(
              hostJobs.queuedAt,
              sql.raw(
                `now() - interval '${SCRIPT_ONCE_APPROVAL_MINUTES} minutes'`
              )
            )
          ),
          and(
            inArray(hostJobs.status, ["queued", "leased"]),
            isNotNull(hostJobs.approvedAt),
            lt(
              hostJobs.approvedAt,
              sql.raw(
                `now() - interval '${SCRIPT_ONCE_QUEUED_MINUTES} minutes'`
              )
            )
          )
        )
      )
    )
    .returning({ id: hostJobs.id });
  // A run whose computer went silent, or that outlived every limit: settled
  // here, from any process, not only when one of the person's computers leases.
  const stalled = await db
    .update(hostJobs)
    .set({
      status: "failed",
      error: "The computer stopped answering while the script ran.",
      evidence: endedEvidence("infra", "heartbeat lost"),
      finishedAt: sql`now()`,
      updatedAt: sql`now()`,
      leaseId: null,
    })
    .where(
      and(
        eq(hostJobs.kind, "script_once"),
        eq(hostJobs.status, "running"),
        or(
          lt(
            hostJobs.leaseExpiresAt,
            sql.raw(`now() - interval '${SCRIPT_ONCE_STALL_SECONDS} seconds'`)
          ),
          lt(
            hostJobs.approvedAt,
            sql.raw(`now() - interval '${SCRIPT_ONCE_MAX_AGE_MINUTES} minutes'`)
          )
        )
      )
    )
    .returning({ id: hostJobs.id });
  const erased = await eraseScriptOnceSecrets(
    inArray(hostJobs.status, [...TERMINAL])
  );
  const total = ended.length + stalled.length;
  if (total > 0 || erased > 0)
    logger.info(
      { ended: ended.length, stalled: stalled.length, erased },
      "script-once sweep"
    );
  return { ended: total, erased };
}

/**
 * What a finish keeps of a `script_once`: the exit code, the duration and
 * whether it timed out, nothing the script printed (v1 returns no output: the
 * runner sends none and anything it sends is dropped). The runner's free text
 * (a step's name, an infra reason) is masked and cut, never trusted.
 */
export function sanitizeScriptOnceFinish<
  T extends {
    log?: unknown;
    output?: Record<string, unknown>;
    steps?: HostJobEvidence["steps"];
    infraReason?: string;
  },
>(
  input: T,
  secretValue: string | null
): {
  log: undefined;
  output: ScriptOnceJobOutput;
  steps: HostJobEvidence["steps"];
  infraReason?: string;
} {
  const mask = (s: string): string =>
    secretValue ? maskScriptOnceSecret(s, secretValue) : s;
  const raw = (input.output ?? {}) as Partial<ScriptOnceJobOutput>;
  const output: ScriptOnceJobOutput = {
    exitCode: typeof raw.exitCode === "number" ? raw.exitCode : null,
    durationMs: typeof raw.durationMs === "number" ? raw.durationMs : 0,
    ...(typeof raw.signal === "string"
      ? { signal: raw.signal.slice(0, 32) }
      : {}),
    ...(raw.timedOut === true ? { timedOut: true } : {}),
  };
  return {
    log: undefined,
    output,
    // A step keeps its name and verdict; its detail is free text.
    steps: (input.steps ?? []).map((s) => ({
      name: mask(s.name).slice(0, 80),
      ok: s.ok,
    })),
    ...(input.infraReason
      ? { infraReason: mask(input.infraReason).slice(0, 300) }
      : {}),
  };
}
