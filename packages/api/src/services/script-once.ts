/**
 * `script_once` — the flows. An agent files a short script; a person sees it
 * in clear with the computer it will run on, pastes the key into a masked
 * field and approves; the computer's runner collects the key ONCE and hands
 * it to the script; the key is erased. The agent never reads the key:
 *
 *   - it files with NO key, and the answer it gets back names none;
 *   - the key is stored in a DEDICATED vault row made at approval, in the
 *     person's name, that no grant names and none can be written for
 *     (`applyVaultSecretGrant` refuses its category), so `/vault/redeem`
 *     answers an agent 403 whatever grants it holds elsewhere;
 *   - the only door that decrypts it is `collectScriptOnceSecret`, which a
 *     COMPUTER's key reaches (`resolveHostRunner`) while the job runs, on the
 *     computer the job names, once;
 *   - what the agent reads back is a state, an exit code and a duration.
 *
 * The approval is a person's, signed in (`scriptOnce.approve`): never a key,
 * never a governance rule, so no auto-approval rule can stand in for it.
 *
 * HONEST LIMIT (`SCRIPT_ONCE_HONEST_LIMIT`): the pod never shows the agent the
 * key, but an agent on the same computer and account is not walled off from it
 * (it can use the computer's own key to collect the job's key, read the
 * script's environment, read what it wrote). Only a separate account closes
 * that; nothing here claims otherwise.
 */

import { randomUUID } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { createLogger } from "@synap-core/core";
import {
  and,
  db,
  decryptServerSide,
  desc,
  encryptServerSide,
  eq,
  inArray,
  isNotNull,
  isNull,
  isServerVaultAvailable,
  drizzleSql,
} from "@synap/database";
import {
  focusSessions,
  hostJobs,
  secrets,
  users,
  type HostJobEvidence,
  type HostJobRow,
} from "@synap/database/schema";
import {
  SCRIPT_ONCE_APPROVAL_MINUTES,
  SCRIPT_ONCE_DEFAULT_TIMEOUT_SECONDS,
  SCRIPT_ONCE_HONEST_LIMIT,
  SCRIPT_ONCE_RUNNER_SEEN_SECONDS,
  SCRIPT_ONCE_SECRET_CATEGORY,
  SCRIPT_ONCE_SECRET_MAX_CHARS,
  ScriptOnceRequestBodySchema,
  type ScriptOnceJobSpec,
  type ScriptOnceJobOutput,
  type ScriptOnceRequestBody,
  type ScriptOnceSecretAnswer,
  type ScriptOnceState,
  type ScriptOnceStatusAnswer,
} from "@synap-core/types/host-jobs";
import { auditLog } from "../utils/audit-log.js";
import {
  agentDisplayName,
  postSessionNotice,
} from "./agent-dispatch/binding-call.js";
import { scriptOnceReviewUrl } from "../utils/pod-admin-origin.js";
import { hostRunnerSeat } from "./agent-add.js";
import { loadManageableMachine } from "./machine-roster.js";
import { signalHostJobQueued } from "./host-jobs/host-job-signals.js";
import {
  claimScriptOnceSecret,
  type HostRunner,
  type ScriptOnceSecretRefusal,
} from "./host-jobs/host-jobs.js";
import {
  SCRIPT_ONCE_EXPIRED_ERROR,
  SCRIPT_ONCE_REFUSED_ERROR,
  approvalStillHolds,
  eraseScriptOnceSecrets,
  scriptOnceBinding,
  sha256Hex,
  sweepScriptOnce,
} from "./host-jobs/script-once-core.js";

const logger = createLogger({ module: "script-once-flows" });

/** How many requests a person may have open at once: a loop is not a queue. */
export const SCRIPT_ONCE_MAX_OPEN = 10;

/** Why a request or an approval was refused, typed (`data.reasonCode`). */
export const SCRIPT_ONCE_REFUSALS = [
  "computer_not_found",
  "computer_off",
  "installs_off",
  "several_users",
  "too_many_open",
  "session_not_yours",
  "not_found",
  "changed_since_shown",
  "no_vault",
  "bad_key",
] as const;
export type ScriptOnceRefusal = (typeof SCRIPT_ONCE_REFUSALS)[number];

const refused = (
  code: "PRECONDITION_FAILED" | "NOT_FOUND" | "CONFLICT" | "BAD_REQUEST",
  reasonCode: ScriptOnceRefusal,
  message: string
) => new TRPCError({ code, message, cause: { reasonCode } });

const OPEN = ["queued", "leased", "running"] as const;

// ── The computer ────────────────────────────────────────────────────────────

/**
 * The computer the job names, checked NOW: the person's own, a runner that
 * can take it (a live key holding `host.runner`, one seat) and that was heard
 * from recently. Refused with the reason, never replaced by another.
 */
async function checkComputer(
  machineId: string,
  personId: string
): Promise<{ id: string; name: string | null; seat: string | null }> {
  let machine;
  try {
    machine = await loadManageableMachine(machineId, personId, false);
  } catch {
    throw refused(
      "NOT_FOUND",
      "computer_not_found",
      "That computer is not one of yours, or no longer exists. Nothing was filed."
    );
  }
  let seat: string | null;
  try {
    seat = await hostRunnerSeat(machine);
  } catch (err) {
    const reason = (err as { cause?: { reasonCode?: string } }).cause
      ?.reasonCode;
    throw refused(
      "PRECONDITION_FAILED",
      reason === "several_users" ? "several_users" : "installs_off",
      reason === "several_users"
        ? `${machine.name ?? "That computer"} runs its jobs as more than one user: a script is not sent to a guessed one.`
        : `${machine.name ?? "That computer"} cannot take jobs from the pod: turn on "Installs from the pod" for it first.`
    );
  }
  const [row] = await db
    .select({ meta: users.agentMetadata })
    .from(users)
    .where(eq(users.id, machine.id))
    .limit(1);
  const seenAt = (row?.meta as { hostRunner?: { seenAt?: unknown } } | null)
    ?.hostRunner?.seenAt;
  const seen = typeof seenAt === "string" ? Date.parse(seenAt) : NaN;
  if (
    Number.isNaN(seen) ||
    Date.now() - seen > SCRIPT_ONCE_RUNNER_SEEN_SECONDS * 1000
  )
    throw refused(
      "PRECONDITION_FAILED",
      "computer_off",
      `${machine.name ?? "That computer"} is off or not connected (not heard from in the last ${SCRIPT_ONCE_RUNNER_SEEN_SECONDS / 60} minutes). Nothing was filed, and no other computer was chosen.`
    );
  return { id: machine.id, name: machine.name, seat };
}

// ── 1. The agent files it ───────────────────────────────────────────────────

export interface ScriptOnceFiled {
  id: string;
  state: "awaiting_approval";
  expiresInMinutes: number;
  /** The card in pod admin, where the person reads, pastes the key and answers. */
  reviewUrl: string | null;
}

export async function fileScriptOnce(args: {
  personId: string;
  agentUserId: string | null;
  workspaceId: string | null;
  body: unknown;
}): Promise<ScriptOnceFiled> {
  const parsed = ScriptOnceRequestBodySchema.safeParse(args.body);
  if (!parsed.success)
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: parsed.error.issues
        .map((i) => `${i.path.join(".")}: ${i.message}`)
        .join("; "),
    });
  const body = parsed.data;
  if (body.sessionId) {
    const [session] = await db
      .select({ id: focusSessions.id })
      .from(focusSessions)
      .where(
        and(
          eq(focusSessions.id, body.sessionId),
          eq(focusSessions.userId, args.personId)
        )
      )
      .limit(1);
    if (!session)
      throw refused(
        "NOT_FOUND",
        "session_not_yours",
        "That session is not one of this person's."
      );
  }
  const open = await db
    .select({ id: hostJobs.id })
    .from(hostJobs)
    .where(
      and(
        eq(hostJobs.userId, args.personId),
        eq(hostJobs.kind, "script_once"),
        inArray(hostJobs.status, [...OPEN])
      )
    )
    .limit(SCRIPT_ONCE_MAX_OPEN);
  if (open.length >= SCRIPT_ONCE_MAX_OPEN)
    throw refused(
      "CONFLICT",
      "too_many_open",
      "Too many scripts are already waiting. Wait for the person to answer them."
    );
  const computer = await checkComputer(body.machineId, args.personId);
  const spec: ScriptOnceJobSpec = {
    op: "script_once",
    interpreter: body.interpreter,
    script: body.script,
    scriptSha256: sha256Hex(body.script),
    envName: body.envName,
    timeoutSeconds: body.timeoutSeconds ?? SCRIPT_ONCE_DEFAULT_TIMEOUT_SECONDS,
    useMyLogins: body.useMyLogins === true,
    purpose: body.purpose,
    whereToFind: body.whereToFind ?? null,
    touches: body.touches ?? [],
    machineUserId: computer.id,
    machineName: computer.name,
    seat: computer.seat,
  };
  const [job] = await db
    .insert(hostJobs)
    .values({
      kind: "script_once",
      installationId: null,
      userId: args.personId,
      machineUserId: computer.id,
      agentUserId: args.agentUserId,
      sessionId: body.sessionId ?? null,
      workspaceId: args.workspaceId,
      spec: { ...spec },
    })
    .returning({ id: hostJobs.id });
  const id = job!.id;
  void auditLog({
    subjectType: "user",
    action: "create",
    phase: "completed",
    subjectId: computer.id,
    userId: args.personId,
    agentUserId: args.agentUserId,
    workspaceId: args.workspaceId,
    data: {
      kind: "script_once_filed",
      hostJobId: id,
      scriptSha256: spec.scriptSha256,
      interpreter: spec.interpreter,
      envName: spec.envName,
      useMyLogins: spec.useMyLogins,
    },
  });
  const reviewUrl = scriptOnceReviewUrl(id);
  if (body.sessionId) {
    const who = args.agentUserId
      ? await agentDisplayName(args.agentUserId)
      : "An agent";
    await postSessionNotice(
      body.sessionId,
      // Pod words only: nothing the agent wrote (its purpose, where to find
      // the key, what it touches) is in the room's notice; the card shows
      // those, quoted as the agent's own words.
      `${who} asks to run a short script once on ${computer.name ?? "your computer"} with a key you paste. Read the script on the card, then approve or refuse.${reviewUrl ? `\nOpen the card: ${reviewUrl}` : ""}`,
      `script-once:${id}:asked`
    ).catch((err: unknown) =>
      logger.warn({ err, id }, "script-once: the room was not told")
    );
  }
  return {
    id,
    state: "awaiting_approval",
    expiresInMinutes: SCRIPT_ONCE_APPROVAL_MINUTES,
    reviewUrl,
  };
}

// ── 2. The person reads it, pastes the key, approves ───────────────────────

/** What the person is shown: everything the approval will cover, in clear. */
export interface ScriptOnceCard {
  id: string;
  purpose: string;
  whereToFind: string | null;
  interpreter: string;
  script: string;
  scriptSha256: string;
  envName: string;
  timeoutSeconds: number;
  /** true: runs with the person's real HOME (logins, files); false: a private empty one. */
  useMyLogins: boolean;
  touches: string[];
  /**
   * The computer: its id and the OS user its runner runs as, so two computers
   * with one name are told apart on the card.
   */
  computer: { id: string; name: string | null; seat: string | null };
  /** Send back as `binding` on approve: the approval is for exactly this. */
  binding: string;
  /** `id` null: filed with the person's own API key, by no named agent. */
  askedBy: { id: string | null; name: string };
  sessionId: string | null;
  askedAt: string;
  expiresAt: string;
  /** What the card says about the limit, in plain words. */
  honestLimit: string;
  /** `touches` is the agent's own claim: nothing checks it against the script. */
  touchesNote: string;
}

export async function listScriptOnceAwaiting(
  personId: string,
  sessionId?: string
): Promise<ScriptOnceCard[]> {
  await sweepScriptOnce();
  const rows = await db
    .select()
    .from(hostJobs)
    .where(
      and(
        eq(hostJobs.userId, personId),
        eq(hostJobs.kind, "script_once"),
        eq(hostJobs.status, "queued"),
        isNull(hostJobs.approvedAt),
        ...(sessionId ? [eq(hostJobs.sessionId, sessionId)] : [])
      )
    )
    .orderBy(desc(hostJobs.queuedAt));
  const cards: ScriptOnceCard[] = [];
  for (const row of rows) {
    const spec = row.spec as unknown as ScriptOnceJobSpec;
    cards.push({
      id: row.id,
      purpose: spec.purpose,
      whereToFind: spec.whereToFind,
      interpreter: spec.interpreter,
      script: spec.script,
      scriptSha256: sha256Hex(spec.script),
      envName: spec.envName,
      timeoutSeconds: spec.timeoutSeconds,
      useMyLogins: spec.useMyLogins === true,
      touches: spec.touches,
      computer: {
        id: row.machineUserId,
        name: spec.machineName,
        seat: spec.seat,
      },
      binding: scriptOnceBinding(
        { ...spec, scriptSha256: sha256Hex(spec.script) },
        row.machineUserId
      ),
      askedBy: {
        id: row.agentUserId,
        name: row.agentUserId
          ? await agentDisplayName(row.agentUserId)
          : "Your API key",
      },
      sessionId: row.sessionId,
      askedAt: row.queuedAt.toISOString(),
      expiresAt: new Date(
        row.queuedAt.getTime() + SCRIPT_ONCE_APPROVAL_MINUTES * 60_000
      ).toISOString(),
      honestLimit: SCRIPT_ONCE_HONEST_LIMIT,
      touchesNote:
        "The agent's own claim of what the script touches. Nothing checks it: read the script.",
    });
  }
  return cards;
}

/**
 * The person's approval, with the key. Bound to what they were shown
 * (`binding`); the key is encrypted into its own dedicated row in the same
 * transaction that records the approval, so there is never an approved job
 * without its key nor a key without its job.
 */
export async function approveScriptOnce(args: {
  personId: string;
  jobId: string;
  binding: string;
  value: string;
}): Promise<{ id: string; state: "queued" }> {
  const value = args.value.trim();
  if (!value || value.length > SCRIPT_ONCE_SECRET_MAX_CHARS)
    throw refused(
      "BAD_REQUEST",
      "bad_key",
      "Paste the key in the field: it is empty or too long."
    );
  // A NUL cannot travel in an environment variable (the process would see the
  // key cut at it): refused now, never approved and then failing at the computer.
  if (value.includes("\u0000"))
    throw refused(
      "BAD_REQUEST",
      "bad_key",
      "The key holds a NUL character, which an environment variable cannot carry. Paste it again."
    );
  if (!isServerVaultAvailable())
    throw refused(
      "PRECONDITION_FAILED",
      "no_vault",
      "This pod cannot store a key right now (no vault key). Nothing was approved."
    );
  await sweepScriptOnce();
  const [job] = await db
    .select()
    .from(hostJobs)
    .where(
      and(
        eq(hostJobs.id, args.jobId),
        eq(hostJobs.userId, args.personId),
        eq(hostJobs.kind, "script_once"),
        eq(hostJobs.status, "queued"),
        isNull(hostJobs.approvedAt)
      )
    )
    .limit(1);
  if (!job)
    throw refused(
      "NOT_FOUND",
      "not_found",
      "This request is gone: it was answered, refused or expired. Nothing was approved."
    );
  const spec = job.spec as unknown as ScriptOnceJobSpec;
  // What was approved is recomputed from the stored job, never from the
  // request: it must be what the person was shown, and the script must still
  // match its own fingerprint.
  const binding = scriptOnceBinding(
    { ...spec, scriptSha256: sha256Hex(spec.script) },
    job.machineUserId
  );
  if (
    sha256Hex(spec.script) !== spec.scriptSha256 ||
    spec.machineUserId !== job.machineUserId ||
    binding !== args.binding
  )
    throw refused(
      "CONFLICT",
      "changed_since_shown",
      "This request changed after you opened it. Nothing was approved: read it again."
    );
  // The computer again: off or changed since it was filed means no approval,
  // and no other computer takes its place.
  const computer = await checkComputer(job.machineUserId, args.personId);
  if (computer.seat !== spec.seat)
    throw refused(
      "CONFLICT",
      "changed_since_shown",
      "The computer's user changed since this was filed. Nothing was approved: ask again."
    );
  const secretId = randomUUID();
  const blob = encryptServerSide(value, {
    column: "secrets.encrypted_data",
    rowId: secretId,
  });
  // The row that moves the job and the row that holds its key are one unit:
  // when the job was answered meanwhile (refused, expired, approved by another
  // tab) the update matches nothing, the transaction ends by a sentinel and the
  // key row goes with it. The caller gets the intended conflict, never a 500.
  const ANSWERED = Symbol("answered meanwhile");
  try {
    await db.transaction(async (tx) => {
      await tx.insert(secrets).values({
        id: secretId,
        userId: args.personId,
        name: `Key for one script (${job.id.slice(0, 8)})`,
        type: "api_key",
        category: SCRIPT_ONCE_SECRET_CATEGORY,
        description:
          "Made for one script run; erased when it ends. No agent can read it.",
        encryptedData: blob.encryptedData,
        iv: blob.iv,
        authTag: blob.authTag,
        encryptionVersion: 1,
        encryptionMode: "server",
      });
      const [row] = await tx
        .update(hostJobs)
        .set({
          approvedAt: new Date(),
          approvedBy: args.personId,
          approvedBinding: binding,
          secretId,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(hostJobs.id, job.id),
            eq(hostJobs.status, "queued"),
            isNull(hostJobs.approvedAt)
          )
        )
        .returning({ id: hostJobs.id });
      if (!row) throw { [ANSWERED]: true };
    });
  } catch (err) {
    if (typeof err === "object" && err !== null && ANSWERED in err)
      throw refused(
        "CONFLICT",
        "not_found",
        "This request was answered meanwhile. Nothing was approved."
      );
    throw err;
  }
  signalHostJobQueued(job.machineUserId);
  void auditLog({
    subjectType: "user",
    action: "update",
    phase: "completed",
    subjectId: job.machineUserId,
    userId: args.personId,
    agentUserId: job.agentUserId,
    workspaceId: job.workspaceId,
    data: {
      kind: "script_once_approved",
      hostJobId: job.id,
      scriptSha256: spec.scriptSha256,
      useMyLogins: spec.useMyLogins === true,
      binding,
    },
  });
  return { id: job.id, state: "queued" };
}

/** The person turns it down (or takes it back before the computer runs it). */
export async function refuseScriptOnce(args: {
  personId: string;
  jobId: string;
}): Promise<{ id: string; state: "refused" }> {
  const evidence: HostJobEvidence = {
    verdict: "stopped",
    durationMs: null,
    steps: [],
    log: { head: "", tail: "", totalBytes: null, truncated: false },
  };
  const [row] = await db
    .update(hostJobs)
    .set({
      status: "stopped",
      error: SCRIPT_ONCE_REFUSED_ERROR,
      evidence,
      finishedAt: new Date(),
      updatedAt: new Date(),
      leaseId: null,
    })
    .where(
      and(
        eq(hostJobs.id, args.jobId),
        eq(hostJobs.userId, args.personId),
        eq(hostJobs.kind, "script_once"),
        eq(hostJobs.status, "queued")
      )
    )
    .returning();
  if (!row)
    throw refused(
      "NOT_FOUND",
      "not_found",
      "This request is gone or already running (stop a running one from its computer)."
    );
  await eraseScriptOnceSecrets(eq(hostJobs.id, row.id));
  await noticeScriptOnceFinished(row);
  return { id: row.id, state: "refused" };
}

/**
 * The person stops a script they approved. Still waiting for its computer
 * (`queued`): taken back at once, as a refusal. Leased or running: the pod
 * asks its runner to stop (`stop_requested_at`, which the runner's next
 * heartbeat reads, and which no lease or key is given after) and erases the
 * key from the pod. A script already running has the key in its own
 * environment: stopping ends the process, it cannot take the key back from it.
 */
export async function stopScriptOnce(args: {
  personId: string;
  jobId: string;
}): Promise<{ id: string; state: "stopped" | "stopping" }> {
  try {
    const r = await refuseScriptOnce(args);
    return { id: r.id, state: "stopped" };
  } catch (err) {
    if (!(err instanceof TRPCError) || err.code !== "NOT_FOUND") throw err;
  }
  const [row] = await db
    .update(hostJobs)
    .set({
      stopRequestedAt: drizzleSql`coalesce(${hostJobs.stopRequestedAt}, now())`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(hostJobs.id, args.jobId),
        eq(hostJobs.userId, args.personId),
        eq(hostJobs.kind, "script_once"),
        isNotNull(hostJobs.approvedAt),
        inArray(hostJobs.status, ["leased", "running"])
      )
    )
    .returning({
      id: hostJobs.id,
      machineUserId: hostJobs.machineUserId,
      agentUserId: hostJobs.agentUserId,
      workspaceId: hostJobs.workspaceId,
    });
  if (!row)
    throw refused(
      "NOT_FOUND",
      "not_found",
      "This script is not waiting or running (it may already have ended)."
    );
  await eraseScriptOnceSecrets(eq(hostJobs.id, row.id));
  void auditLog({
    subjectType: "user",
    action: "update",
    phase: "completed",
    subjectId: row.machineUserId,
    userId: args.personId,
    agentUserId: row.agentUserId,
    workspaceId: row.workspaceId,
    data: { kind: "script_once_stop_requested", hostJobId: row.id },
  });
  return { id: row.id, state: "stopping" };
}

// ── 3. The computer collects the key, once ──────────────────────────────────

/** The key of a job, decrypted: the runner's door and the masking at finish only. */
export async function readScriptOnceSecret(
  job: Pick<HostJobRow, "secretId" | "userId">
): Promise<string | null> {
  if (!job.secretId) return null;
  const [row] = await db
    .select({
      id: secrets.id,
      encryptedData: secrets.encryptedData,
      iv: secrets.iv,
      authTag: secrets.authTag,
    })
    .from(secrets)
    .where(
      and(
        eq(secrets.id, job.secretId),
        eq(secrets.userId, job.userId),
        eq(secrets.category, SCRIPT_ONCE_SECRET_CATEGORY)
      )
    )
    .limit(1);
  if (!row) return null;
  return decryptServerSide(
    { encryptedData: row.encryptedData, iv: row.iv, authTag: row.authTag },
    { column: "secrets.encrypted_data", rowId: row.id }
  );
}

export async function collectScriptOnceSecret(input: {
  jobId: string;
  leaseId: string;
  runner: HostRunner;
}): Promise<
  { ok: true; body: ScriptOnceSecretAnswer } | ScriptOnceSecretRefusal
> {
  const claim = await claimScriptOnceSecret(input);
  if (!claim.ok) return claim;
  const value = await readScriptOnceSecret(claim.job);
  if (value === null) return { ok: false, code: "NO_KEY" };
  void auditLog({
    subjectType: "user",
    action: "read",
    phase: "completed",
    subjectId: claim.job.machineUserId,
    userId: claim.job.userId,
    agentUserId: claim.job.machineUserId,
    workspaceId: claim.job.workspaceId,
    data: { kind: "script_once_key_collected", hostJobId: claim.job.id },
  });
  return { ok: true, body: { value } };
}

// ── 4. What the agent may read, and what the room hears ────────────────────

export function scriptOnceStateOf(
  row: Pick<
    HostJobRow,
    "status" | "approvedAt" | "error" | "leasedAt" | "evidence"
  >
): ScriptOnceState {
  switch (row.status) {
    case "queued":
      return row.approvedAt ? "queued" : "awaiting_approval";
    case "leased":
      return "queued";
    case "running":
      return "running";
    case "done":
      return "succeeded";
    case "stopped":
      return row.error === SCRIPT_ONCE_REFUSED_ERROR ? "refused" : "failed";
    default:
      return row.error === SCRIPT_ONCE_EXPIRED_ERROR ? "expired" : "failed";
  }
}

/** The state, code and duration the filing agent (or its person) may read. */
export async function scriptOnceStatus(args: {
  jobId: string;
  personId: string;
  agentUserId: string | null;
}): Promise<ScriptOnceStatusAnswer | null> {
  await sweepScriptOnce();
  const [row] = await db
    .select()
    .from(hostJobs)
    .where(
      and(
        eq(hostJobs.id, args.jobId),
        eq(hostJobs.userId, args.personId),
        eq(hostJobs.kind, "script_once")
      )
    )
    .limit(1);
  // An agent reads only its own filing.
  if (!row || (args.agentUserId && row.agentUserId !== args.agentUserId))
    return null;
  const out = (row.evidence?.output ?? null) as ScriptOnceJobOutput | null;
  const state = scriptOnceStateOf(row);
  return {
    id: row.id,
    state,
    exitCode: out?.exitCode ?? null,
    durationMs: out ? out.durationMs : null,
    reason:
      state === "failed" || state === "expired" || state === "refused"
        ? (row.error ?? null)
        : null,
    useMyLogins:
      (row.spec as unknown as ScriptOnceJobSpec).useMyLogins === true,
  };
}

/** The room hears how it ended: never the key, never the output. */
export async function noticeScriptOnceFinished(job: HostJobRow): Promise<void> {
  if (!job.sessionId) return;
  const spec = job.spec as unknown as ScriptOnceJobSpec;
  const where = spec.machineName ?? "the computer";
  const state = scriptOnceStateOf(job);
  const out = job.evidence?.output as ScriptOnceJobOutput | undefined;
  const seconds = out ? ` in ${(out.durationMs / 1000).toFixed(1)} s` : "";
  const content =
    state === "succeeded"
      ? `The script ran on ${where} and succeeded${seconds}. The key was erased.`
      : state === "refused"
        ? `The script for ${where} was refused. Nothing ran.`
        : state === "expired"
          ? `The script for ${where} expired before it ran. Nothing ran.`
          : `The script failed on ${where}${out?.exitCode != null ? ` (exit code ${out.exitCode})` : ""}${seconds}. The key was erased.`;
  await postSessionNotice(
    job.sessionId,
    content,
    `script-once:${job.id}:finished`
  ).catch((err: unknown) =>
    logger.warn({ err, id: job.id }, "script-once: the room was not told")
  );
}

export type { ScriptOnceRequestBody };
export { approvalStillHolds };
