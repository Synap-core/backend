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
import { and, eq, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { db } from "@synap/database";
import {
  hostJobs,
  secrets,
  type HostJobEvidence,
  type HostJobRow,
} from "@synap/database/schema";
import {
  SCRIPT_ONCE_APPROVAL_MINUTES,
  SCRIPT_ONCE_OUTPUT_CAP,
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
    | "returnOutput"
  >,
  machineUserId: string
): string {
  return sha256Hex(scriptOnceBindingInput({ ...spec, machineUserId }));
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
    .where(and(eq(hostJobs.kind, "script_once"), isNotNull(hostJobs.secretId), where));
  const ids = held.map((j) => j.secretId).filter((s): s is string => !!s);
  if (ids.length === 0) return 0;
  // Only ever a row made for a job (its category): this never touches the
  // person's own vault, whatever a job row says.
  await db
    .delete(secrets)
    .where(and(inArray(secrets.id, ids), eq(secrets.category, SCRIPT_ONCE_SECRET_CATEGORY)));
  await db
    .update(hostJobs)
    .set({ secretId: null, updatedAt: sql`now()` })
    .where(inArray(hostJobs.id, held.map((j) => j.id)));
  return ids.length;
}

/** Why a request nobody approved (or no computer took) ended: `expired` to the agent. */
export const SCRIPT_ONCE_EXPIRED_ERROR =
  "Nobody approved it in time, or the computer did not take it in time. Nothing ran and nothing was kept.";
/** Why a request the person turned down ended: `refused` to the agent. */
export const SCRIPT_ONCE_REFUSED_ERROR = "The person refused it. Nothing ran.";

const TERMINAL = ["done", "failed", "stopped"] as const;

/**
 * The safety net behind the lazy paths (finish, refuse, collection erase the
 * key themselves): end every request nobody approved, and every approved job
 * no computer collected, within its window; then erase the key of EVERY
 * ended job. It runs on any computer's lease and on a timer, so a computer
 * that stays off never leaves a key behind.
 */
export async function sweepScriptOnce(): Promise<{ ended: number; erased: number }> {
  const evidence: HostJobEvidence = {
    verdict: "failed",
    durationMs: null,
    steps: [],
    log: { head: "", tail: "", totalBytes: null, truncated: false },
  };
  const ended = await db
    .update(hostJobs)
    .set({
      status: "failed",
      error: SCRIPT_ONCE_EXPIRED_ERROR,
      evidence,
      finishedAt: sql`now()`,
      updatedAt: sql`now()`,
      leaseId: null,
    })
    .where(
      and(
        eq(hostJobs.kind, "script_once"),
        eq(hostJobs.status, "queued"),
        or(
          and(
            isNull(hostJobs.approvedAt),
            lt(
              hostJobs.queuedAt,
              sql.raw(`now() - interval '${SCRIPT_ONCE_APPROVAL_MINUTES} minutes'`)
            )
          ),
          and(
            isNotNull(hostJobs.approvedAt),
            lt(
              hostJobs.approvedAt,
              sql.raw(`now() - interval '${SCRIPT_ONCE_QUEUED_MINUTES} minutes'`)
            )
          )
        )
      )
    )
    .returning({ id: hostJobs.id });
  const erased = await eraseScriptOnceSecrets(
    inArray(hostJobs.status, [...TERMINAL])
  );
  if (ended.length > 0 || erased > 0)
    logger.info({ ended: ended.length, erased }, "script-once sweep");
  return { ended: ended.length, erased };
}

/**
 * What a finish keeps of a `script_once`: by default the verdict, the
 * duration and the exit code, nothing the script printed. Output is kept only
 * when the job asked for it, capped, and with the key and its encoded forms
 * masked (`maskScriptOnceSecret`). Every string the runner sent that is kept
 * is masked, never trusted.
 */
export function sanitizeScriptOnceFinish<
  T extends {
    log?: { head?: string; tail?: string } & Record<string, unknown>;
    output?: Record<string, unknown>;
    steps?: HostJobEvidence["steps"];
    infraReason?: string;
  },
>(
  spec: Pick<ScriptOnceJobSpec, "returnOutput">,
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
  const cap = (s: unknown): string | undefined => {
    if (typeof s !== "string") return undefined;
    const masked = mask(s);
    const bytes = Buffer.from(masked, "utf8");
    return bytes.length > SCRIPT_ONCE_OUTPUT_CAP
      ? bytes.subarray(0, SCRIPT_ONCE_OUTPUT_CAP).toString("utf8")
      : masked;
  };
  const output: ScriptOnceJobOutput = {
    exitCode: typeof raw.exitCode === "number" ? raw.exitCode : null,
    durationMs: typeof raw.durationMs === "number" ? raw.durationMs : 0,
    ...(typeof raw.signal === "string" ? { signal: raw.signal.slice(0, 32) } : {}),
    ...(raw.timedOut === true ? { timedOut: true } : {}),
  };
  if (spec.returnOutput) {
    const stdout = cap(raw.stdout);
    const stderr = cap(raw.stderr);
    if (stdout !== undefined) output.stdout = stdout;
    if (stderr !== undefined) output.stderr = stderr;
  }
  return {
    log: undefined,
    output,
    // A step keeps its name and verdict; its detail is free text.
    steps: (input.steps ?? []).map((s) => ({ name: s.name.slice(0, 80), ok: s.ok })),
    ...(input.infraReason ? { infraReason: mask(input.infraReason).slice(0, 300) } : {}),
  };
}
