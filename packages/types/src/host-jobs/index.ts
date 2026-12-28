/**
 * The host-job wire: what a computer's host runner (`synap worker`) and
 * the pod say to each other over Hub REST (`/api/hub/host-jobs/*`). ONE
 * definition read by both sides: the pod's routes parse every body with these
 * schemas, and the runner (synap-cli, plan 64072312 U11) builds and checks its
 * calls with them.
 *
 *   POST /host-jobs/lease          LeaseBody      → { job: LeasedHostJob | null }
 *   POST /host-jobs/:id/heartbeat  HeartbeatBody  → HeartbeatAnswer
 *   POST /host-jobs/:id/report     ReportBody     → ReportAnswer
 *   POST /host-jobs/:id/uploads    UploadBody     → presigned PUT (a hosted verb's output)
 *   POST /host-jobs/:id/agent-key  AgentKeyBody   → AgentKeyAnswer (an `agent_add`'s key, once)
 *   POST /host-jobs/:id/finish     FinishBody     → FinishAnswer
 *   GET  /host-jobs/:id/logs                      → LogsAnswer (the owner)
 *
 * The lease protocol is the box runner's (`/box-runs/*`): a lease id minted
 * at each lease that every later call presents; a `phase: "running"`
 * heartbeat answered 200 is the moment the job starts and can never be
 * re-leased; a 409 means the lease went elsewhere, so the runner stops and
 * cleans up without finishing.
 *
 * ONE wire for both installation kinds (installer reconciliation f75fbb48
 * §3.2): a `service` reports its services' health, a `tool` its verify result
 * and the version, OS and arch it observed, and the state the tool reports
 * about itself (`toolState`, decision 8023c577: "stopped: only 2.8 GB free").
 * The pod derives health and drift from them; the runner never says
 * "healthy" or "drifted".
 *
 * Logs never leave the computer unasked: the heartbeat answers
 * `logsRequested`, and the runner sends the masked log in its next report.
 *
 * Pure (zod only): no database, no Node API.
 */

import { z } from "zod";
import type { LeasedScriptOnceJob } from "./script-once.js";

/**
 * What a host job does. Mirrors `host_jobs.kind` (0409, 0498, 0511).
 * `agent_add` (0498) adds an agent from a template to the computer;
 * `cli_update` (0511) updates the Synap CLI on it (`synap update`). Neither
 * has an installation, and a runner leases one only when its lease names it
 * in `jobKinds` (an older runner never gets a job it cannot run).
 */
export const HOST_JOB_WIRE_KINDS = [
  "install",
  "remove",
  "update",
  "verify",
  "provider_op",
  "verb",
  "agent_add",
  "cli_update",
  "script_once",
] as const;
export type HostJobWireKind = (typeof HOST_JOB_WIRE_KINDS)[number];

/**
 * The kinds with no installation, leased only by a runner that names them in
 * `jobKinds`: the computer's own jobs, not an installation's.
 */
export const HOST_JOB_OPT_IN_KINDS = [
  "agent_add",
  "cli_update",
  "script_once",
] as const;
type HostJobOptInKind = (typeof HOST_JOB_OPT_IN_KINDS)[number];

/** Each log end, in UTF-8 bytes, as the box runner's. */
export const HOST_LOG_CAP = 64 * 1024;

/** A body is refused past this size (413). */
export const HOST_BODY_MAX_BYTES = 2 * 1024 * 1024;

/**
 * The longest a lease may wait for a job (seconds): an empty lease asked with
 * `waitSeconds` is held open until a job for this computer is queued, or this
 * long (Libraries P3: a read recipe's run starts in about a second instead of
 * at the runner's next idle pass). Under the runner's 30 s request timeout.
 */
export const HOST_LEASE_WAIT_MAX_SECONDS = 25;

/**
 * A READ recipe's answer: what its last step printed, in UTF-8 bytes, carried
 * as the finish's `output.stdout` (`truncated: true` when the runner cut it).
 */
export const HOST_VERB_STDOUT_CAP = 64 * 1024;

const LeaseId = z.string().uuid();
const LogEnd = z.string().max(4 * HOST_LOG_CAP);

export const HostLogSchema = z.object({
  head: LogEnd.optional(),
  tail: LogEnd.optional(),
  totalBytes: z.number().int().nonnegative().nullable().optional(),
  truncated: z.boolean().optional(),
});

/**
 * The lease: the runner says what it can take and, on every lease, what the
 * computer is (`process.platform`, `process.arch`); the pod keeps them on the
 * computer so the placement check can read its processor before an install.
 */
export const HostJobLeaseBodySchema = z
  .object({
    os: z.string().min(1).max(32).optional(),
    arch: z.string().min(1).max(32).optional(),
    capacity: z
      .object({
        cpus: z.number().nonnegative().optional(),
        memoryMb: z.number().nonnegative().optional(),
        diskGb: z.number().nonnegative().optional(),
      })
      .passthrough()
      .optional(),
    /**
     * The computer's self-description (`@synap-core/types/device-manifest`,
     * v1), optional. Checked by the pod's device registry, never here: a
     * manifest the pod cannot read is answered `device.manifest: "refused"`
     * and never fails the lease.
     */
    manifest: z.unknown().optional(),
    /**
     * Hold an empty lease open up to this many seconds for a job to arrive (a
     * long poll). Absent or 0: answer at once, as before.
     */
    waitSeconds: z
      .number()
      .int()
      .min(0)
      .max(HOST_LEASE_WAIT_MAX_SECONDS)
      .optional(),
    /**
     * The kinds this runner can run beyond the installation kinds (install,
     * remove, update, verify, provider_op, verb), e.g. `["agent_add",
     * "cli_update"]` ({@link HOST_JOB_OPT_IN_KINDS}).
     * Absent: the installation kinds only, so an older runner never leases a
     * job it cannot run. A kind this pod does not know is ignored (a newer
     * runner on an older pod still leases).
     */
    jobKinds: z.array(z.string().min(1).max(32)).max(20).optional(),
  })
  .passthrough();

export const HostJobHeartbeatBodySchema = z.object({
  leaseId: LeaseId,
  phase: z.enum(["setup", "running"]),
});

/** Mirrors `installations.kind` (0409). */
export const INSTALLATION_WIRE_KINDS = ["service", "tool"] as const;
export type InstallationWireKind = (typeof INSTALLATION_WIRE_KINDS)[number];

/** A verify excerpt is capped at this many characters (secrets masked). */
export const HOST_VERIFY_EXCERPT_MAX = 2000;

const VerifyExcerpt = z.string().max(HOST_VERIFY_EXCERPT_MAX);

/**
 * A tool's verify, as the runner ran it: the check's exit code, what it
 * printed (excerpt, masked), the output's hash, and the optional smoke run.
 * `ok` is the runner's reading of the manifest's `expect`. `exitCode` is
 * null when the check's program never started (the tool is not installed:
 * the most common failed check) or was stopped on its timeout.
 */
export const HostVerifySchema = z.object({
  ok: z.boolean(),
  exitCode: z.number().int().nullable(),
  excerpt: VerifyExcerpt.optional(),
  outputSha256: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  smoke: z
    .object({
      ok: z.boolean(),
      exitCode: z.number().int().nullable().optional(),
      excerpt: VerifyExcerpt.optional(),
    })
    .optional(),
});
export type HostVerify = z.output<typeof HostVerifySchema>;

/**
 * What a running tool says about ITSELF (decision 8023c577), read by the
 * runner from the file the tool keeps, `{tools}/<capability>/state.json`,
 * and sent with a report or a lifecycle finish:
 *
 *   running   it is doing its job
 *   paused    the person paused it: nothing is wrong
 *   stopped   it stopped itself and needs the person (`reason` says why, in
 *             words a person reads: "only 2.8 GB free", "no destination")
 *
 * The pod keeps it on `installations.health.tool`; an installed tool whose
 * last state is `stopped` reads `degraded`, with its reason. A lifecycle
 * finish (install, update, remove) that carries no tool state clears it (the
 * tool was replaced or removed), and a state older than the tool's check
 * window (`verify.reverifyEvery`, default 7 days) is not read: the verdict
 * falls back to what the checks say.
 */
export const TOOL_STATES = ["running", "paused", "stopped"] as const;
export type ToolState = (typeof TOOL_STATES)[number];
export const TOOL_STATE_REASON_MAX = 300;

export const HostToolStateSchema = z
  .object({
    state: z.enum(TOOL_STATES),
    reason: z.string().trim().min(1).max(TOOL_STATE_REASON_MAX).optional(),
    /** When the tool entered this state, as it says: an ISO 8601 date-time. */
    since: z.string().max(64).datetime({ offset: true }).optional(),
  })
  .strict();
export type HostToolState = z.output<typeof HostToolStateSchema>;

/** What the runner observed on the computer (a tool; a service may send it). */
const ObservedFields = {
  observedVersion: z.string().max(128).nullable().optional(),
  os: z.string().min(1).max(32).optional(),
  arch: z.string().min(1).max(32).optional(),
  verify: HostVerifySchema.optional(),
  /** The tool's own state (`TOOL_STATES`), when it keeps one. */
  toolState: HostToolStateSchema.optional(),
};

/** One service's health as the runner checked it (127.0.0.1 only). */
const ServiceHealth = z.object({
  healthy: z.boolean(),
  detail: z.string().max(500).optional(),
  checkedAt: z.string().max(64).optional(),
});

export const HostJobReportBodySchema = z
  .object({
    leaseId: LeaseId,
    health: z
      .object({
        services: z.record(z.string().min(1).max(64), ServiceHealth),
        versions: z
          .record(
            z.string().min(1).max(64),
            z.object({
              digest: z.string().max(128).optional(),
              version: z.string().max(64).optional(),
            })
          )
          .optional(),
        ports: z
          .array(
            z.object({
              service: z.string().min(1).max(64),
              port: z.number().int().min(1).max(65535),
              host: z.literal("127.0.0.1"),
            })
          )
          .max(50)
          .optional(),
        disk: z
          .object({
            usedMb: z.number().nonnegative().optional(),
            freeMb: z.number().nonnegative().optional(),
          })
          .optional(),
      })
      .optional(),
    /** Sent only after a heartbeat answered `logsRequested`; masked. */
    log: HostLogSchema.optional(),
    ...ObservedFields,
  })
  .refine(
    (b) =>
      b.health !== undefined ||
      b.log !== undefined ||
      b.verify !== undefined ||
      b.toolState !== undefined,
    {
      message:
        "a report carries health, a verify result, a tool state, a log, or several",
      path: ["health"],
    }
  );

/** Files one hosted verb run may return (as a box run). */
export const HOST_VERB_MAX_FILES = 20;

/**
 * One file a hosted verb wrote: the recipe's `output` param it answers, the
 * name it was written under, and the upload token the uploads door minted
 * (absent when the runner could not upload it: `error` says why).
 */
export const HostJobFileSchema = z.object({
  param: z.string().min(1).max(64),
  name: z.string().min(1).max(255),
  size: z.number().int().nonnegative().optional(),
  uploadToken: z.string().min(1).max(4096).optional(),
  error: z.string().max(500).optional(),
});
export type HostJobFile = z.output<typeof HostJobFileSchema>;

/**
 * `POST /host-jobs/:id/uploads`: one output file of a hosted verb. The pod
 * answers a presigned PUT minted for the run's REQUESTER (their session, their
 * space), never for the computer: the file lands as the work of whoever asked.
 */
export const HostJobUploadBodySchema = z.object({
  leaseId: LeaseId,
  filename: z.string().min(1).max(255),
  mimeType: z.string().min(1).max(255),
  size: z.number().int().positive(),
});
export type HostJobUploadBody = z.input<typeof HostJobUploadBodySchema>;

export const HostJobFinishBodySchema = z
  .object({
    leaseId: LeaseId,
    status: z.enum(["done", "failed", "stopped", "timeout", "infra"]),
    durationMs: z.number().int().nonnegative().nullable().optional(),
    infraReason: z.string().max(1000).optional(),
    steps: z
      .array(
        z.object({
          name: z.string().min(1).max(100),
          ok: z.boolean(),
          detail: z.string().max(1000).optional(),
          durationMs: z.number().int().nonnegative().optional(),
        })
      )
      .max(100)
      .optional(),
    log: HostLogSchema.optional(),
    /**
     * A provider op's contract output (url, state, handle, …), or a READ
     * recipe's answer (kind `verb`): `{ stdout, truncated? }`, its last
     * step's stdout, at most {@link HOST_VERB_STDOUT_CAP} bytes.
     */
    output: z.record(z.string(), z.unknown()).optional(),
    /** What the runner removed on a failure path. */
    cleanedUp: z.array(z.string().max(300)).max(100).optional(),
    /**
     * A hosted verb's files (kind `verb`): one per `output` param the recipe
     * wrote, each uploaded first through `POST /host-jobs/:id/uploads`. The
     * pod stores each one as the requester's file (`finalizeAgentUpload`).
     */
    files: z.array(HostJobFileSchema).max(HOST_VERB_MAX_FILES).optional(),
    /** A tool's install, update or verify: what the check saw. */
    ...ObservedFields,
  })
  .refine((b) => b.status !== "infra" || !!b.infraReason?.trim(), {
    message: "infraReason is required when status is infra",
    path: ["infraReason"],
  });

export type HostJobLeaseBody = z.input<typeof HostJobLeaseBodySchema>;
export type HostJobHeartbeatBody = z.input<typeof HostJobHeartbeatBodySchema>;
export type HostJobReportBody = z.input<typeof HostJobReportBodySchema>;
export type HostJobFinishBody = z.input<typeof HostJobFinishBodySchema>;
export type HostLog = z.output<typeof HostLogSchema>;

/**
 * A leased job of an installation, as the lease route answers it. A job with
 * no installation is a {@link LeasedAgentAddJob} or a
 * {@link LeasedCliUpdateJob}: the lease answers {@link LeasedJob}, told apart
 * by `kind`.
 */
export interface LeasedHostJob {
  id: string;
  kind: Exclude<HostJobWireKind, HostJobOptInKind>;
  leaseId: string;
  leaseExpiresAt: string;
  heartbeatIntervalSeconds: number;
  attempt: number;
  queuedAt: string;
  installation: {
    id: string;
    /** `service` (compose services) or `tool` (per-OS install steps). */
    kind: InstallationWireKind;
    capabilityKey: string;
    capabilityVersion: string | null;
    upstreamVersion: string | null;
    /** The approved version: a repair installs this one again. */
    desiredVersion: string | null;
    /**
     * The manifest AS APPROVED: a service's compose comes from it only; a
     * tool's install/verify/uninstall steps are read from it only.
     */
    manifest: Record<string, unknown>;
    /** Service id → image digest. */
    digests: Record<string, string>;
    /**
     * The installation's settings AS APPROVED (`installations.settings`), read
     * at the lease with the manifest they were checked against, so the two
     * always match. `{}` when it declares none. The runner writes
     * `{ version: settingsVersion, values: settings }` to
     * `{tools}/<capability>/settings.json` on install, update and verify, and
     * fills `{setting:<key>}` from them.
     */
    settings: Record<string, unknown>;
    /** `manifest.settings.version` (1 when unstated); null when it declares no settings. */
    settingsVersion: number | null;
    /**
     * Each `location` setting with a value, as the pod resolved it at THIS
     * lease (wave d7da2a59): the storage computer's name, the folder, and
     * the library kept there (`libraryId`, null while it does not exist).
     * The runner writes it beside the settings, so the tool sends what it
     * makes to `library.add` with that library and a pod file
     * (`source: { fileId, temporary: true }`), never to the other computer.
     * Absent when the installation names no location.
     */
    locations?: Record<string, LeasedLocation>;
  };
  bindingId: string | null;
  skillId: string | null;
  /** The job as queued (the op, its input). */
  spec: Record<string, unknown>;
  parameters: Record<string, unknown>;
  /**
   * A hosted verb's input files (kind `verb`): each `file` / `files` param of
   * its recipe, as a signed GET minted at THIS lease for the job's owner (the
   * read floor is checked again, so a file deleted or no longer readable since
   * the ask fails the job instead). The runner downloads them into the job's
   * folder; `parameters` keeps the file entity ids.
   */
  inputs?: Record<string, HostJobInputFile[]>;
}

/** A location setting as a lease hands it to the runner. */
export interface LeasedLocation {
  computerId: string;
  computerName: string | null;
  path: string;
  /** `<computerName>:<path>`, the library's location; null when the computer is gone. */
  location: string | null;
  libraryId: string | null;
}

/** One input file of a hosted verb, as the lease hands it to the runner. */
export interface HostJobInputFile {
  fileEntityId: string;
  url: string;
  expiresAt: string;
  /** A safe file name to write it under (its title, cleaned), never a path. */
  name: string;
  mimeType: string | null;
  size: number | null;
}

export interface HostJobHeartbeatAnswer {
  leaseExpiresAt: string;
  stopRequested: boolean;
  /** A person asked for this job's logs: send them in the next report. */
  logsRequested: boolean;
}

export interface HostJobReportAnswer {
  /** null for a job with no installation (`agent_add`). */
  installationId: string | null;
  /** The installation's stored status after the report (null: none). */
  status: string | null;
}

export interface HostJobFinishAnswer {
  id: string;
  status: "done" | "failed" | "stopped";
  /** null for a job with no installation (`agent_add`). */
  installationStatus: string | null;
  /** A hosted verb's files as the pod stored them. */
  files?: HostJobStoredFile[];
}

/** A hosted verb's output file, as stored on the job's evidence. */
export interface HostJobStoredFile {
  param: string;
  name: string;
  /**
   * stored: a file entity of the requester; proposed: an agent's file waiting
   * for the person's review; refused / missing: not stored, `error` says why.
   */
  status: "stored" | "proposed" | "refused" | "missing";
  fileEntityId?: string;
  documentId?: string;
  proposalId?: string;
  error?: string;
}

export interface HostJobLogsAnswer {
  id: string;
  status: string;
  log: HostLog | null;
  logReceivedAt: string | null;
  logsRequestedAt: string | null;
}

// ── agent_add (0498): add an agent from a template to this computer ────────

/**
 * An `agent_add` job's `spec`, as queued by the person's click in pod admin
 * (`machines.addAgent`; the click IS the approval). It carries NO secret: the
 * agent's key is minted only when the computer collects it, once, through
 * `POST /host-jobs/:id/agent-key` (claim before mint, the device flow's
 * rule), and never lands in the spec, the parameters, the evidence or a log.
 */
export interface AgentAddJobSpec {
  op: "agent_add";
  /** The agent template (`GET /api/hub/agent-templates/:slug` reads it). */
  templateSlug: string;
  /** Its program (the template's harness), e.g. `claude-code`. */
  agentType: string;
  /** The agent the click made, on this computer (one per computer, seat, program, duty). */
  agentUserId: string;
  /** Its duty's slug, null for the program's plain agent. */
  role: string | null;
  /** The OS user on the computer it runs as (the computer key's seat), null when none. */
  seat: string | null;
}

/**
 * Why `machines.addAgent` refused a click, typed (`data.reasonCode`), so a
 * person's surface words it and names its fix, never the pod's sentence:
 *   not_signed_in   a key, not a signed-in person (an AI asks through `agent/connect`)
 *   installs_off    no live key of the computer may install from the pod
 *   several_users   the computer runs its installs as more than one user
 *   no_template     the template is not installed on this pod
 *   already_here    that agent already works on this computer
 *   other_template  that agent follows another template
 *   on_no_computer  the person's agent of this program is on no computer (move it)
 */
export const AGENT_ADD_REFUSALS = [
  "not_signed_in",
  "installs_off",
  "several_users",
  "no_template",
  "already_here",
  "other_template",
  "on_no_computer",
] as const;
export type AgentAddRefusal = (typeof AGENT_ADD_REFUSALS)[number];

/**
 * Why `machines.updateCli` ("Update now") refused a click, typed
 * (`data.reasonCode`); its words are `resolveCliUpdateRefusalLine`:
 *   installs_off  no live key of the computer may install from the pod
 * (A computer that is not the caller's own is not found: owner only.)
 */
export const CLI_UPDATE_REFUSALS = ["installs_off"] as const;
export type CliUpdateRefusal = (typeof CLI_UPDATE_REFUSALS)[number];

/** A leased `agent_add` job: no installation, its spec says what to add. */
export interface LeasedAgentAddJob {
  id: string;
  kind: "agent_add";
  leaseId: string;
  leaseExpiresAt: string;
  heartbeatIntervalSeconds: number;
  attempt: number;
  queuedAt: string;
  installation: null;
  spec: AgentAddJobSpec;
  parameters: Record<string, unknown>;
}

// ── cli_update (0511): update the Synap CLI on this computer ───────────────

/**
 * A leased `cli_update` job (plan d8d386c6 §2): queued by the person's
 * "Update now" on the computer page (`machines.updateCli`). Its spec is
 * empty: the runner installs the newest CLI and restarts what runs it, as
 * `synap update` does. It finishes `done` BEFORE the restart (the restart
 * ends the runner), its step's detail saying `installed <version>,
 * restarting`; the pod checks the update by the version the computer's next
 * poll says (`X-Synap-Runner`), never by the finish.
 */
interface LeasedCliUpdateJob {
  id: string;
  kind: "cli_update";
  leaseId: string;
  leaseExpiresAt: string;
  heartbeatIntervalSeconds: number;
  attempt: number;
  queuedAt: string;
  installation: null;
  spec: Record<string, never>;
  parameters: Record<string, unknown>;
}

/** What `POST /host-jobs/lease` answers in `job`. */
export type LeasedJob =
  | LeasedHostJob
  | LeasedAgentAddJob
  | LeasedCliUpdateJob
  | LeasedScriptOnceJob;

/** `POST /host-jobs/:id/agent-key`: the lease the runner holds. */
export const HostJobAgentKeyBodySchema = z.object({ leaseId: LeaseId });
export type HostJobAgentKeyBody = z.input<typeof HostJobAgentKeyBodySchema>;

/**
 * The agent's key, answered ONCE per job (a second call is 409
 * `ALREADY_COLLECTED`), only while the job runs (after a `phase: "running"`
 * heartbeat). The runner writes it into the agent's MCP config and never logs
 * it.
 */
export interface HostJobAgentKeyAnswer {
  agentUserId: string;
  agentType: string;
  templateSlug: string;
  role: string | null;
  seat: string | null;
  /** "Claude Code on devbox". */
  displayName: string;
  apiKey: string;
  keyId: string;
  expiresAt: string | null;
}

/**
 * What an `agent_add` finish sends in `output` (stored as is on the job's
 * evidence, read by pod admin): whether the template's program was found on
 * the computer (`detect`) and whether it is signed in (`login`, the template's
 * `requires.login` check; absent when the template declares none).
 */
export interface AgentAddJobOutput {
  detect: { found: boolean; version?: string | null; path?: string | null };
  login?: { ok: boolean; exitCode?: number | null; excerpt?: string };
  /** Where the runner wrote the agent's MCP config: a path, never its content. */
  mcpConfigPath?: string;
}
export * from "./script-once.js";
