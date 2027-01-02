/**
 * Hub Protocol REST — host jobs, the host runner side (installations, 0409;
 * plan 64072312 U7; the ONE wire for both kinds, reconciliation f75fbb48
 * §3.2). The wire is `@synap-core/types/host-jobs`.
 *
 *   POST /host-jobs/lease            {capacity?, os?, arch?}  → {job | null}
 *   POST /host-jobs/:id/heartbeat    {leaseId, phase}         → {leaseExpiresAt, stopRequested, logsRequested}
 *   POST /host-jobs/:id/report       {leaseId, health?, verify?, toolState?, observedVersion?, os?, arch?, log?} → {installationId, status}
 *   POST /host-jobs/:id/uploads      {leaseId, filename, mimeType, size} → presigned PUT (a hosted verb's output)
 *   POST /host-jobs/:id/agent-key    {leaseId}                → the agent's key, ONCE (an `agent_add`, 0498)
 *   POST /host-jobs/:id/finish       {leaseId, status, files?, …} → {id, status, installationStatus, files?}
 *   GET  /host-jobs/:id/logs                                  → {id, status, log, logReceivedAt, logsRequestedAt}
 *
 * WHO MAY CALL the runner routes: a COMPUTER (`users.agent_type = 'machine'`,
 * the device-flow key) whose key holds `host.runner`, the scope the person
 * turns on for that computer ("Installs from the pod",
 * `machines.setHostsServices`). Any other caller is refused before a row is
 * read — an agent HOSTED on that computer (`users.host_user_id`, Claude Code
 * on the Mac) included: it reads the computer's installations, it never
 * writes what the computer observed, so it cannot forge the record dispatch
 * relies on. A computer acts only on jobs of its OWN
 * person, for installations ON ITSELF (or an `agent_add` queued for it); both
 * floors are read off the rows, never the request.
 *
 * `GET /:id/logs` is the OWNER's read (hub-protocol.read), through the access
 * layer: the owner floor and the key's grant (subject `installation`) apply,
 * so an agent key not granted installations reads nothing (404).
 *
 * START ORDER (as the box runner's): the runner starts containers only AFTER
 * a `phase:"running"` heartbeat answered 200; a 409 means the lease went
 * elsewhere, so it cleans up without finishing.
 *
 * Static `/host-jobs/lease` is registered BEFORE the `/:id` routes (Hono).
 * In the OpenAPI reference (the bodies are the wire's own schemas), so the
 * runner's contract is published with the pod's.
 */

import { z } from "zod";
import { z as zOpenapi } from "@hono/zod-openapi";
import type { Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { and, db, eq } from "@synap/database";
import { HOST_RUNNER_SCOPE, hostJobs, users } from "@synap/database/schema";
import { recordDeviceReport } from "../../../services/fleet/devices.js";
import { DeviceReportAckSchema } from "./computer-report.js";
import { MACHINE_AGENT_TYPE } from "@synap-core/types/agents";
import {
  HOST_BODY_MAX_BYTES,
  HostJobAgentKeyBodySchema,
  ScriptOnceSecretBodySchema,
  HostJobFinishBodySchema,
  HostJobUploadBodySchema,
  HostJobHeartbeatBodySchema,
  HostJobLeaseBodySchema,
  HostJobReportBodySchema,
  type HostJobLogsAnswer,
} from "@synap-core/types/host-jobs";
import {
  hasScope,
  httpStatusForTrpcError,
  logger,
  refuseStaleDeviceSession,
  requireUuidParam,
  type HubHono,
  type HubVariables,
} from "./_shared.js";
import { registerOpenApi } from "./_codecs/_register.js";
import { ErrorSchema } from "./_codecs/_openapi.js";
import { AccessContext, scopedDb } from "../../../access/index.js";
import {
  finishHostJob,
  heartbeatHostJob,
  leaseHostJobWaiting,
  loadLeasedHostJob,
  noteHostRunner,
  noteHostRunnerRefused,
  reportHostJob,
  runnerKeySeat,
  type HostLeaseRefusal,
  type HostObserved,
  type HostRunner,
} from "../../../services/host-jobs/host-jobs.js";
import { boxStatusForVerdict } from "../../../services/box-runs/box-runs.js";
import { collectAgentAddKey } from "../../../services/agent-add.js";
import { collectScriptOnceSecret } from "../../../services/script-once.js";
import { reconcileComputer } from "../../../services/installations/installations.js";

/** What the runner observed, only the fields it sent (a tool's verify, …). */
function observedFrom(b: {
  observedVersion?: string | null;
  os?: string;
  arch?: string;
  verify?: HostObserved["verify"];
  toolState?: HostObserved["toolState"];
}): HostObserved {
  return {
    ...(b.observedVersion !== undefined
      ? { observedVersion: b.observedVersion }
      : {}),
    ...(b.os !== undefined ? { os: b.os } : {}),
    ...(b.arch !== undefined ? { arch: b.arch } : {}),
    ...(b.verify !== undefined ? { verify: b.verify } : {}),
    ...(b.toolState !== undefined ? { toolState: b.toolState } : {}),
  };
}

/**
 * The computer behind this request, or the refusal. Scope first (decided
 * before any read), then the principal: the acting agent must be a computer,
 * and the request's person must be the computer's own person.
 *
 * A scope refusal is never silent: the computer of the request's own person
 * that sent it gets `hostRunner.refused = {at, apiKeyId}`
 * (`noteHostRunnerRefused`, throttled like `seenAt`), so its installs read
 * "refused, with key …" (`KEY_REFUSED`) instead of "quiet". That note never
 * changes the answer: a failed write is logged and the call is still 403.
 */
export async function resolveHostRunner(c: {
  get: (k: "scopes" | "agentUserId" | "userId" | "apiKeyId") => unknown;
}): Promise<
  | { ok: true; runner: HostRunner }
  | { ok: false; status: 401 | 403; code: string; error: string }
> {
  const scopes = (c.get("scopes") as string[] | undefined) ?? [];
  if (!hasScope(scopes, HOST_RUNNER_SCOPE)) {
    await noteRefusedKey(c);
    return {
      ok: false,
      status: 403,
      code: "SCOPE_REQUIRED",
      error: `Insufficient scope: ${HOST_RUNNER_SCOPE} required. This computer's key does not have the permission to install: in pod admin › Computers, turn on "Installs from the pod" for it, or press Repair there if it is already on.`,
    };
  }
  const agentUserId = c.get("agentUserId") as string | undefined;
  const userId = c.get("userId") as string | undefined;
  if (!userId) {
    return {
      ok: false,
      status: 401,
      code: "UNAUTHORIZED",
      error: "Unauthorized",
    };
  }
  const [machine] = agentUserId
    ? await db
        .select({ id: users.id, owner: users.createdByUserId })
        .from(users)
        .where(
          and(
            eq(users.id, agentUserId),
            eq(users.agentType, MACHINE_AGENT_TYPE)
          )
        )
        .limit(1)
    : [];
  if (!machine || !machine.owner || machine.owner !== userId) {
    return {
      ok: false,
      status: 403,
      code: "NOT_A_COMPUTER",
      error: "Only a connected computer's own key can run host jobs.",
    };
  }
  // The OS user this runner's key is for (one computer key per seat, 0395):
  // an `agent_add` is leased and collected only by its own seat's runner.
  const apiKeyId = c.get("apiKeyId") as string | undefined;
  return {
    ok: true,
    runner: {
      machineUserId: machine.id,
      ownerUserId: machine.owner,
      seat: apiKeyId ? await runnerKeySeat(apiKeyId, machine.id) : null,
    },
  };
}

/** The scope refusal, noted on the calling computer; never fails the call. */
async function noteRefusedKey(c: {
  get: (k: "agentUserId" | "userId" | "apiKeyId") => unknown;
}): Promise<void> {
  const agentUserId = c.get("agentUserId") as string | undefined;
  const userId = c.get("userId") as string | undefined;
  if (!agentUserId || !userId) return;
  try {
    await noteHostRunnerRefused({
      machineUserId: agentUserId,
      ownerUserId: userId,
      apiKeyId: (c.get("apiKeyId") as string | undefined) ?? null,
    });
  } catch (err) {
    logger.warn(
      { err, agentUserId },
      "host-jobs: could not note a key refused for host.runner (the call is still refused)"
    );
  }
}

const REFUSAL_HTTP = { NOT_FOUND: 404, LEASE_LOST: 409 } as const;
const REFUSAL_TEXT = {
  NOT_FOUND: "No such host job for an installation on this computer.",
  LEASE_LOST:
    "This lease is no longer held (expired and re-leased, stale lease id, or the job finished). Clean up what you started; do not finish.",
} as const;

/** Why a `script_once`'s key was not handed out (beyond the lease refusals). */
const SCRIPT_SECRET_REFUSAL = {
  NOT_A_SCRIPT_ONCE: {
    status: 400,
    error: "Only a script_once job hands out a script's key.",
  },
  NOT_STARTED: {
    status: 409,
    error:
      'Send the "running" heartbeat first: the key is handed out only while the job runs.',
  },
  ALREADY_COLLECTED: {
    status: 409,
    error:
      "This job's key was already collected. It is never handed out twice.",
  },
  APPROVAL_CHANGED: {
    status: 409,
    error:
      "What the person approved no longer matches this job. The key was erased; finish the job as failed.",
  },
  EXPIRED: {
    status: 409,
    error:
      "The approval is too old: the key is handed out only within 30 minutes of it. The job ended and its key was erased.",
  },
  NO_KEY: {
    status: 409,
    error: "This job has no key to hand out (it was erased or never approved).",
  },
} as const;

/** Why an `agent_add`'s key was not handed out (beyond the lease refusals). */
const AGENT_KEY_REFUSAL = {
  NOT_AN_AGENT_ADD: {
    status: 400,
    error: "Only an agent_add job hands out an agent's key.",
  },
  NOT_STARTED: {
    status: 409,
    error:
      'Send the "running" heartbeat first: the key is handed out only while the job runs.',
  },
  ALREADY_COLLECTED: {
    status: 409,
    error:
      "This job's key was already collected. Finish the job; the person adds the agent again if it was lost.",
  },
  AGENT_CHANGED: {
    status: 409,
    error:
      "The agent changed since it was added (moved or removed). Finish the job as failed; the person adds it again.",
  },
} as const;

export function registerHostJobsRoutes(app: HubHono): void {
  const refused = (
    c: Context<{ Variables: HubVariables }>,
    r: HostLeaseRefusal
  ) =>
    c.json({ code: r.code, error: REFUSAL_TEXT[r.code] }, REFUSAL_HTTP[r.code]);

  app.use(
    "/host-jobs/*",
    bodyLimit({
      maxSize: HOST_BODY_MAX_BYTES,
      onError: (c) =>
        c.json(
          {
            code: "PAYLOAD_TOO_LARGE",
            error: `The body is over ${HOST_BODY_MAX_BYTES} bytes. Send the log's head and tail only.`,
          },
          413
        ),
    })
  );

  registerHostJobsOpenApi(app);

  /** An absent body is `{}`; a body that is not JSON is refused, never `{}`. */
  async function body<T extends z.ZodTypeAny>(
    c: { req: { text: () => Promise<string> } },
    schema: T
  ): Promise<{ ok: true; data: z.output<T> } | { ok: false; error: string }> {
    const text = await c.req.text();
    let raw: unknown = {};
    if (text.trim() !== "") {
      try {
        raw = JSON.parse(text);
      } catch {
        return { ok: false, error: "body is not valid JSON" };
      }
    }
    const parsed = schema.safeParse(raw ?? {});
    if (!parsed.success) {
      const i = parsed.error.issues[0];
      return {
        ok: false,
        error: `${i?.path.join(".") || "body"}: ${i?.message ?? "invalid"}`,
      };
    }
    return { ok: true, data: parsed.data };
  }

  // ── POST /host-jobs/lease (static, BEFORE /:id) ─────────────────────────
  app.post("/host-jobs/lease", async (c) => {
    const who = await resolveHostRunner(c);
    if (!who.ok)
      return c.json({ code: who.code, error: who.error }, who.status);
    const parsed = await body(c, HostJobLeaseBodySchema);
    if (!parsed.ok)
      return c.json({ code: "BAD_REQUEST", error: parsed.error }, 400);
    try {
      // The pod-side reconciler first: each installation on this computer
      // gets the ONE job it is due (a verify past its cadence, a repair),
      // so a computer waking from sleep finds one job each, never a pile.
      // A runner that came back (a new process, or a long gap) has every
      // tool on the computer checked again (self-heal): `runner` is the
      // runner process's id, sent by synap-cli in the lease body (the
      // schema passes unknown fields through, so an older pod ignores it).
      const runnerId = (parsed.data as { runner?: unknown }).runner;
      const cameBack = await noteHostRunner(
        who.runner,
        typeof runnerId === "string" ? runnerId : null
      );
      await reconcileComputer(who.runner, { recheckTools: cameBack });
      // Every lease is the computer reporting: the device's report time moves
      // and, when the runner sends one, its manifest is stored. Never fails
      // the lease: an older CLI sends none, a manifest the pod cannot read is
      // answered `refused`.
      const device = await recordDeviceReport({
        machineUserId: who.runner.machineUserId,
        manifest: (parsed.data as { manifest?: unknown }).manifest,
        reporter: "host",
      });
      // `waitSeconds` (a long poll, Libraries P3): an empty lease is held
      // open until a job for this computer is queued, or that long, so a
      // read recipe's run starts in about a second instead of at the
      // runner's next idle pass. A runner that hangs up ends the wait.
      const job = await leaseHostJobWaiting(
        who.runner,
        parsed.data,
        parsed.data.waitSeconds ?? 0,
        c.req.raw.signal
      );
      return c.json({ job, device });
    } catch (err) {
      logger.error({ err }, "host-jobs lease failed");
      return c.json(
        { code: "INTERNAL", error: "Lease failed" },
        httpStatusForTrpcError(err)
      );
    }
  });

  // ── POST /host-jobs/:id/heartbeat ────────────────────────────────────────
  app.post("/host-jobs/:id/heartbeat", async (c) => {
    const who = await resolveHostRunner(c);
    if (!who.ok)
      return c.json({ code: who.code, error: who.error }, who.status);
    const jobId = requireUuidParam(c, "id");
    if (jobId instanceof Response) return jobId;
    const parsed = await body(c, HostJobHeartbeatBodySchema);
    if (!parsed.ok)
      return c.json({ code: "BAD_REQUEST", error: parsed.error }, 400);
    const out = await heartbeatHostJob({
      jobId,
      leaseId: parsed.data.leaseId,
      phase: parsed.data.phase,
      runner: who.runner,
    });
    if (!out.ok) return refused(c, out);
    return c.json({
      leaseExpiresAt: out.leaseExpiresAt,
      stopRequested: out.stopRequested,
      logsRequested: out.logsRequested,
    });
  });

  // ── POST /host-jobs/:id/report ───────────────────────────────────────────
  app.post("/host-jobs/:id/report", async (c) => {
    const who = await resolveHostRunner(c);
    if (!who.ok)
      return c.json({ code: who.code, error: who.error }, who.status);
    const jobId = requireUuidParam(c, "id");
    if (jobId instanceof Response) return jobId;
    const parsed = await body(c, HostJobReportBodySchema);
    if (!parsed.ok)
      return c.json({ code: "BAD_REQUEST", error: parsed.error }, 400);
    const out = await reportHostJob({
      jobId,
      leaseId: parsed.data.leaseId,
      runner: who.runner,
      ...(parsed.data.health ? { health: parsed.data.health } : {}),
      ...(parsed.data.log ? { log: parsed.data.log } : {}),
      ...observedFrom(parsed.data),
    });
    if (!out.ok) return refused(c, out);
    return c.json({ installationId: out.installationId, status: out.status });
  });

  // ── POST /host-jobs/:id/agent-key ────────────────────────────────────────
  // An `agent_add`'s key, ONCE, while the job runs: claimed before it is
  // minted (services/agent-add). The answer is the only place the key ever
  // appears: never stored in clear, never logged, never cached.
  app.post("/host-jobs/:id/agent-key", async (c) => {
    // It mints a credential: the step-up door every such Hub route calls (a
    // computer's key passes; only a stale app device session is refused).
    const stale = refuseStaleDeviceSession(c);
    if (stale) return stale;
    const who = await resolveHostRunner(c);
    if (!who.ok)
      return c.json({ code: who.code, error: who.error }, who.status);
    const jobId = requireUuidParam(c, "id");
    if (jobId instanceof Response) return jobId;
    const parsed = await body(c, HostJobAgentKeyBodySchema);
    if (!parsed.ok)
      return c.json({ code: "BAD_REQUEST", error: parsed.error }, 400);
    try {
      const out = await collectAgentAddKey({
        jobId,
        leaseId: parsed.data.leaseId,
        runner: who.runner,
      });
      if (!out.ok) {
        if (out.code === "NOT_FOUND" || out.code === "LEASE_LOST")
          return refused(c, { ok: false, code: out.code });
        const r = AGENT_KEY_REFUSAL[out.code];
        return c.json({ code: out.code, error: r.error }, r.status);
      }
      c.header("Cache-Control", "no-store");
      return c.json(out.body);
    } catch (err) {
      logger.error({ err, jobId }, "host-jobs agent key collection failed");
      return c.json(
        {
          code: "INTERNAL",
          error:
            "The agent's key could not be made. Finish the job as failed; the person adds the agent again.",
        },
        httpStatusForTrpcError(err)
      );
    }
  });

  // ── POST /host-jobs/:id/script-secret ────────────────────────────────────
  // A `script_once`'s key, ONCE, while the job runs, to the computer the job
  // names (the lease binds job, computer and seat). Never reachable by an
  // agent key: `resolveHostRunner` refuses anything but a computer's own key.
  // The answer is the only place the value ever appears; never cached.
  app.post("/host-jobs/:id/script-secret", async (c) => {
    const stale = refuseStaleDeviceSession(c);
    if (stale) return stale;
    const who = await resolveHostRunner(c);
    if (!who.ok)
      return c.json({ code: who.code, error: who.error }, who.status);
    const jobId = requireUuidParam(c, "id");
    if (jobId instanceof Response) return jobId;
    const parsed = await body(c, ScriptOnceSecretBodySchema);
    if (!parsed.ok)
      return c.json({ code: "BAD_REQUEST", error: parsed.error }, 400);
    try {
      const out = await collectScriptOnceSecret({
        jobId,
        leaseId: parsed.data.leaseId,
        runner: who.runner,
      });
      if (!out.ok) {
        if (out.code === "NOT_FOUND" || out.code === "LEASE_LOST")
          return refused(c, { ok: false, code: out.code });
        const r = SCRIPT_SECRET_REFUSAL[out.code];
        return c.json({ code: out.code, error: r.error }, r.status);
      }
      c.header("Cache-Control", "no-store");
      return c.json(out.body);
    } catch (err) {
      // The error is logged without the job's data: nothing here holds the key.
      logger.error({ err, jobId }, "host-jobs script key collection failed");
      return c.json(
        {
          code: "INTERNAL",
          error:
            "The key could not be read. Finish the job as failed; ask for the script again.",
        },
        httpStatusForTrpcError(err)
      );
    }
  });

  // ── POST /host-jobs/:id/uploads ──────────────────────────────────────────
  // One output file of a hosted verb (`verb`): the box runs' presigned upload
  // lane, minted for the run's REQUESTER (person, agent, session, space),
  // never for the computer, so the file lands as the work of whoever asked.
  app.post("/host-jobs/:id/uploads", async (c) => {
    const who = await resolveHostRunner(c);
    if (!who.ok)
      return c.json({ code: who.code, error: who.error }, who.status);
    const jobId = requireUuidParam(c, "id");
    if (jobId instanceof Response) return jobId;
    const parsed = await body(c, HostJobUploadBodySchema);
    if (!parsed.ok)
      return c.json({ code: "BAD_REQUEST", error: parsed.error }, 400);
    const held = await loadLeasedHostJob({
      jobId,
      leaseId: parsed.data.leaseId,
      runner: who.runner,
    });
    if (!held.ok) return refused(c, held);
    if (held.job.kind !== "verb") {
      return c.json(
        {
          code: "NOT_A_VERB_RUN",
          error: "Only a hosted verb run returns files.",
        },
        400
      );
    }
    const { requestAgentUpload } =
      await import("../../../services/files/agent-upload.js");
    const ticket = await requestAgentUpload({
      userId: held.job.userId,
      ...(held.job.agentUserId ? { agentUserId: held.job.agentUserId } : {}),
      workspaceId: held.job.workspaceId ?? undefined,
      filename: parsed.data.filename,
      mimeType: parsed.data.mimeType,
      size: parsed.data.size,
      ...(held.job.sessionId ? { sessionId: held.job.sessionId } : {}),
    });
    if (!ticket.ok) {
      return c.json({ code: ticket.code, error: ticket.error }, ticket.status);
    }
    const { ok: _ok, ...rest } = ticket;
    return c.json(rest);
  });

  // ── POST /host-jobs/:id/finish ───────────────────────────────────────────
  app.post("/host-jobs/:id/finish", async (c) => {
    const who = await resolveHostRunner(c);
    if (!who.ok)
      return c.json({ code: who.code, error: who.error }, who.status);
    const jobId = requireUuidParam(c, "id");
    if (jobId instanceof Response) return jobId;
    const parsed = await body(c, HostJobFinishBodySchema);
    if (!parsed.ok)
      return c.json({ code: "BAD_REQUEST", error: parsed.error }, 400);
    const b = parsed.data;
    const out = await finishHostJob({
      jobId,
      leaseId: b.leaseId,
      runner: who.runner,
      verdict: b.status,
      durationMs: b.durationMs ?? null,
      ...(b.infraReason ? { infraReason: b.infraReason.trim() } : {}),
      ...(b.steps ? { steps: b.steps } : {}),
      ...(b.log ? { log: b.log } : {}),
      ...(b.output ? { output: b.output } : {}),
      ...(b.cleanedUp ? { cleanedUp: b.cleanedUp } : {}),
      ...(b.files ? { files: b.files } : {}),
      observed: observedFrom(b),
    });
    if (!out.ok) return refused(c, out);
    return c.json({
      id: out.job.id,
      status: boxStatusForVerdict(b.status),
      installationStatus: out.installationStatus,
      ...(out.job.evidence?.files ? { files: out.job.evidence.files } : {}),
    });
  });

  // ── GET /host-jobs/:id/logs (the owner) ──────────────────────────────────
  app.get("/host-jobs/:id/logs", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.read required" },
        403
      );
    }
    const jobId = requireUuidParam(c, "id");
    if (jobId instanceof Response) return jobId;
    const userId = c.get("userId") as string;
    try {
      const job = await scopedDb(AccessContext.agent({ userId })).findFirst<
        typeof hostJobs.$inferSelect
      >(hostJobs, { where: eq(hostJobs.id, jobId) });
      if (!job) return c.json({ error: "Not found" }, 404);
      const answer: HostJobLogsAnswer = {
        id: job.id,
        status: job.status,
        log: job.log ?? null,
        logReceivedAt: job.logReceivedAt?.toISOString() ?? null,
        logsRequestedAt: job.logsRequestedAt?.toISOString() ?? null,
      };
      return c.json(answer);
    } catch (err) {
      logger.error({ err, jobId }, "host-jobs logs read failed");
      return c.json({ error: "Logs read failed" }, httpStatusForTrpcError(err));
    }
  });
}

/**
 * The host-job wire in the Hub OpenAPI reference. Bodies are the wire's own
 * schemas (`@synap-core/types/host-jobs`); answers are described as the
 * handlers above write them.
 */
function registerHostJobsOpenApi(app: HubHono): void {
  const runner =
    "Only a connected computer's own key holding `host.runner` " +
    '("Installs from the pod" on that computer); any other caller, an agent ' +
    "hosted on the computer included, is refused `NOT_A_COMPUTER` (403).";
  const IdParams = zOpenapi.object({ id: zOpenapi.string().uuid() });
  const refusals = {
    400: { description: "Bad request", schema: ErrorSchema },
    401: { description: "Unauthorized", schema: ErrorSchema },
    403: {
      description: "Not a computer, or no host.runner scope",
      schema: ErrorSchema,
    },
    404: {
      description: "No such job for an installation on this computer",
      schema: ErrorSchema,
    },
    409: { description: "The lease is no longer held", schema: ErrorSchema },
    413: { description: "The body is too large", schema: ErrorSchema },
  };
  registerOpenApi(app, {
    method: "post",
    path: "/host-jobs/lease",
    tags: ["HostJobs"],
    summary: "Lease the next host job of an installation on this computer",
    description:
      "Answers `{ job: null }` when nothing is due. The job names the " +
      "installation's kind (`service` | `tool`), its approved manifest and " +
      "version; an `agent_add` or `cli_update` job (leased only when " +
      "`jobKinds` names it) has no installation: an `agent_add`'s `spec` " +
      "says which agent to add, a `cli_update` updates the Synap CLI on the " +
      "computer (`synap update`; its `spec` is empty). Every lease " +
      "is also the computer reporting: `manifest` " +
      "(optional, the device manifest v1) is stored on its device, and " +
      "`device` says what was recorded (`manifest`: accepted, absent or " +
      `refused with \`error\`); it never fails the lease. ` +
      "`waitSeconds` (0 to 25) holds an empty lease open until a job for " +
      "this computer is queued, or that long (a long poll): the job starts " +
      `in about a second instead of at the runner's next pass. ${runner}`,
    request: { body: HostJobLeaseBodySchema },
    responses: {
      200: {
        description: "The leased job, or null, and the device report",
        schema: zOpenapi.object({
          job: zOpenapi
            .record(zOpenapi.string(), zOpenapi.unknown())
            .nullable(),
          device: DeviceReportAckSchema,
        }),
      },
      400: refusals[400],
      401: refusals[401],
      403: refusals[403],
      413: refusals[413],
    },
  });
  registerOpenApi(app, {
    method: "post",
    path: "/host-jobs/:id/heartbeat",
    tags: ["HostJobs"],
    summary: "Keep a host job's lease, and learn whether to stop or send logs",
    description: runner,
    request: { params: IdParams, body: HostJobHeartbeatBodySchema },
    responses: {
      200: {
        description: "The lease is extended",
        schema: zOpenapi.object({
          leaseExpiresAt: zOpenapi.string(),
          stopRequested: zOpenapi.boolean(),
          logsRequested: zOpenapi.boolean(),
        }),
      },
      ...refusals,
    },
  });
  registerOpenApi(app, {
    method: "post",
    path: "/host-jobs/:id/report",
    tags: ["HostJobs"],
    summary: "Report health, a verify or the requested log for a host job",
    description:
      "A report never moves the installation's lifecycle; health is read " +
      `from it. Logs are scrubbed of secrets before they are stored. ${runner}`,
    request: { params: IdParams, body: HostJobReportBodySchema },
    responses: {
      200: {
        description:
          "Stored (`installationId` null for an `agent_add` or a `cli_update`)",
        schema: zOpenapi.object({
          installationId: zOpenapi.string().nullable(),
          status: zOpenapi.string().nullable(),
        }),
      },
      ...refusals,
    },
  });
  registerOpenApi(app, {
    method: "post",
    path: "/host-jobs/:id/uploads",
    tags: ["HostJobs"],
    summary: "Get an upload ticket for one output file of a hosted verb run",
    description:
      "A presigned PUT minted for the run's requester (their session and " +
      "space), never for the computer. Pass the returned `uploadToken` in " +
      `the finish's \`files\`. Only a \`verb\` job returns files. ${runner}`,
    request: { params: IdParams, body: HostJobUploadBodySchema },
    responses: {
      200: {
        description: "The upload ticket",
        schema: zOpenapi.object({
          uploadUrl: zOpenapi.string(),
          method: zOpenapi.literal("PUT"),
          headers: zOpenapi.record(zOpenapi.string(), zOpenapi.string()),
          uploadToken: zOpenapi.string(),
        }),
      },
      ...refusals,
    },
  });
  registerOpenApi(app, {
    method: "post",
    path: "/host-jobs/:id/agent-key",
    tags: ["HostJobs"],
    summary: "Collect the key of the agent an agent_add job adds, once",
    description:
      "Only for a running `agent_add` job (after its `running` heartbeat), " +
      "and only once: a second call is 409 `ALREADY_COLLECTED`. The key is " +
      "minted at this call (never before), live at once, and replaces the " +
      "agent's earlier keys. Write it into the agent's MCP config; never log " +
      `it. ${runner}`,
    request: { params: IdParams, body: HostJobAgentKeyBodySchema },
    responses: {
      200: {
        description: "The agent and its key",
        schema: zOpenapi.object({
          agentUserId: zOpenapi.string(),
          agentType: zOpenapi.string(),
          templateSlug: zOpenapi.string(),
          role: zOpenapi.string().nullable(),
          seat: zOpenapi.string().nullable(),
          displayName: zOpenapi.string(),
          apiKey: zOpenapi.string(),
          keyId: zOpenapi.string(),
          expiresAt: zOpenapi.string().nullable(),
        }),
      },
      ...refusals,
      500: { description: "The key could not be made", schema: ErrorSchema },
    },
  });
  registerOpenApi(app, {
    method: "post",
    path: "/host-jobs/:id/finish",
    tags: ["HostJobs"],
    summary: "Finish a host job with its verdict",
    description:
      "Moves the installation's lifecycle (installed, failed, removed) by " +
      `compare-and-set; a second finish is 409. ${runner}`,
    request: { params: IdParams, body: HostJobFinishBodySchema },
    responses: {
      200: {
        description: "Finished",
        schema: zOpenapi.object({
          id: zOpenapi.string(),
          status: zOpenapi.enum(["done", "failed", "stopped"]),
          installationStatus: zOpenapi.string().nullable(),
          files: zOpenapi
            .array(zOpenapi.record(zOpenapi.string(), zOpenapi.unknown()))
            .optional(),
        }),
      },
      ...refusals,
    },
  });
  registerOpenApi(app, {
    method: "get",
    path: "/host-jobs/:id/logs",
    tags: ["HostJobs"],
    summary: "Read the log a computer sent for one of your host jobs",
    description:
      "The person's own job, read through the owner floor. `log` is null " +
      "until the computer sent it (ask for it first). Requires " +
      "hub-protocol.read scope; a scoped key needs `installation.read`.",
    request: { params: IdParams },
    responses: {
      200: {
        description: "The job's log",
        schema: zOpenapi.object({
          id: zOpenapi.string(),
          status: zOpenapi.string(),
          log: zOpenapi.unknown().nullable(),
          logReceivedAt: zOpenapi.string().nullable(),
          logsRequestedAt: zOpenapi.string().nullable(),
        }),
      },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "Not found", schema: ErrorSchema },
    },
  });
}
