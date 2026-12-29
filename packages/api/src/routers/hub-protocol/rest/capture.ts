/**
 * Hub Protocol REST — capture (AI-powered tab clustering, structure, execute)
 */

import { HUB_WRITE_SOURCES } from "@synap-core/types/proposals";
import {
  deriveWorkspacePlacementView,
  type CapturePlacement,
  type IsFailureAction,
} from "@synap-core/types";
import { pendingSwitchFromPlacement } from "../../../lib/workspace-decision.js";
import { z } from "zod";

import {
  readCaptureFollowUp,
  CAPTURE_FOLLOW_UP_FALLBACK,
} from "../../capture-follow-up.js";
import { captureRouter } from "../../capture.js";
import { getDefaultActiveService } from "../../../utils/intelligence-routing.js";
import { SOURCE_BLOB_MAX_BYTES } from "../../../utils/store-entity-source-blob.js";
import { storeImportUnit } from "../../../services/import/store-unit.js";
import { db, getRequestApiKeyId, getRequestGrant } from "@synap/database";
import { isFencedGrant } from "../../../access/grant-door-fence.js";
import { grantWriteDenial } from "../../../utils/grant-write-check.js";
import { createHubProtocolCallerContext } from "../utils.js";
import { resolveCaptureActorUserId } from "../../../services/capture-agent/resolve-capture-actor.js";
import { buildCaptureNarrativeSummary } from "../../../services/capture-agent/capture-narrative.js";
import { loadRouteSuggestions } from "../../../services/routing/load-route-suggestions.js";
import { captureStatusForReceiptState } from "../../../services/capture-agent/capture-receipt-state.js";
import {
  CAPTURE_PLAN_KEYS,
  captureInputKeyProblems,
  captureSkillStepProblems,
} from "../../../services/capture-agent/capture-plan.js";
import {
  buildDegradedNextStep,
  describeDegradedCapture,
} from "../../../services/capture-agent/capture-degraded-guidance.js";
import type { AiFailureClass } from "../../../utils/ai-failure.js";
import {
  captureDryRunRefusal,
  captureDryRunReply,
} from "../../../services/capture-agent/capture-dry-run-reply.js";
import {
  dryRunCaptureGraph,
  submitCaptureGraph,
  CaptureGraphValidationError,
} from "../../../services/capture-agent/submit-capture-graph.js";
import { CompositePlanApplyError } from "../../../utils/materialize-composite.js";
import {
  FencedPlanStepError,
  needsAHomeOf,
} from "../../../services/capture-agent/fenced-capture-graph.js";
import { validateCaptureGraphRefs } from "./_capture-graph-dedup.js";
import {
  shouldPersistCapturePlan,
  captureStructureToGraph,
  type CaptureStructureLike,
} from "../../../services/capture-agent/capture-structure-to-graph.js";
import { ErrorSchema } from "./_codecs/_openapi.js";
import {
  CaptureGraphRawSourceSchema,
  CaptureExecuteRequestSchema,
  CaptureStructureRequestSchema,
  CaptureStructureResponseSchema,
  ClusterTabsRequestSchema,
  ClusterTabsResponseSchema,
  ImportRequestSchema,
  ImportApplyRequestSchema,
} from "./_codecs/misc.js";
import { ImportOrchestrator } from "../../../services/import-orchestrator.js";
import {
  describeCorpusWait,
  readCorpusQueueCounts,
} from "../../../services/import/corpus-job-wait.js";
import {
  readCorpusJob,
  readCorpusRunProgress,
} from "../../../services/import/corpus-job-read.js";
import { RUN_PROGRESS_STATES } from "../../../services/intake/record-session-run-manifest.js";
import { refuseCorpusPlacementAtEnqueue } from "../../../services/import/item-homes.js";
import { AnalyzeLargeImportSchema } from "../../import.js";
import { getBoss } from "@synap/jobs";
import {
  IMPORT_CORPUS_QUEUE,
  IMPORT_CORPUS_SEND_OPTIONS,
} from "@synap/jobs/workers/import-corpus-worker.js";
import type { CompositeProposalOperation } from "@synap-core/types/proposals";
import { registerOpenApi } from "./_codecs/_register.js";
import {
  resolveActingContext,
  hasScope,
  getCaller,
  isUuid,
  uuidPathParam,
  logger,
  resolveActorId,
  type HubHono,
  httpStatusForTrpcError,
  rejectAgentReviewer,
} from "./_shared.js";
import { jsonGoverned } from "../proposal-response.js";
import { getConfinedWorkspace } from "../confine-workspace.js";
import { resolveVerifiedSessionId } from "../_middleware/session.js";
import { stageCaptureSources } from "../../../services/intake/record-structure-intake.js";
import {
  FORMAT_SNIFF_HEAD_BYTES,
  sniffImageFormat,
} from "../../../services/media-copy/image-sniff.js";

/**
 * Body for POST /import/enqueue-corpus.
 *
 * Reuses the large-corpus schema declared once in routers/import.ts (item caps
 * + the 48MB aggregate byte budget). Adds only
 * the Hub-REST convention of an optional acting `userId` (service keys act for
 * a user; `resolveActingContext` rejects a mismatch on a session key).
 */
const ImportEnqueueCorpusRequestSchema = AnalyzeLargeImportSchema.extend({
  userId: z.string().min(1).optional(),
});

const EnqueueCorpusResponseSchema = z.object({
  queued: z.literal(true),
  jobId: z.string().nullable(),
  itemCount: z.number(),
  workspaceId: z.string().nullable(),
});

/**
 * File-level outcome of a finished corpus run — the pg-boss job `output`, which
 * is the worker's `ImportCorpusResult` projection of
 * `ImportOrchestrator.analyzeLarge`.
 *
 * `null` for a job that has not completed, AND for one completed by a pod that
 * predates the worker returning its result. A consumer must treat absence as
 * UNKNOWN, never as success: the numbers below are the only place a partially
 * failed import (e.g. files over the 8000-char structure cap) is visible.
 */
const CorpusJobOutputSchema = z
  .object({
    proposalId: z.string().nullable().optional(),
    workspaceId: z.string().nullable().optional(),
    filesProcessed: z.number().optional(),
    filesFailed: z.number().optional(),
    qualityScore: z.number().optional(),
    findings: z
      .array(
        z.object({
          id: z.string().optional(),
          severity: z.string(),
          message: z.string(),
        })
      )
      .optional(),
    /**
     * A re-run of a source root (`sourceRootId`): counts (new, unchanged,
     * changed, updated, conflicts, moved, deletedInPod, missing) and the rows
     * of the changed, moved, deleted and missing files. Absent otherwise.
     */
    reimport: z.record(z.string(), z.unknown()).optional(),
    /**
     * True when the run filed nothing because the same read already waits
     * for review: `proposalId` is that proposal, and no file was read again
     * (no counts). Absent otherwise.
     */
    deduplicated: z.literal(true).optional(),
  })
  .nullable();

const CorpusJobStatusSchema = z.object({
  jobId: z.string(),
  state: z.string(),
  createdOn: z.union([z.string(), z.date()]).nullable(),
  /** ISO time the worker took the job; null while it waits. */
  startedOn: z.string().nullable(),
  completedOn: z.union([z.string(), z.date()]).nullable(),
  /**
   * Set only while the job waits to start (`created` / `retry`): how long, and
   * why, from what the queue shows (services/import/corpus-job-wait.ts).
   */
  waiting: z
    .object({ sinceSeconds: z.number(), reason: z.string() })
    .nullable(),
  output: CorpusJobOutputSchema,
  /**
   * The run session the job belongs to (its page is the run), and where the
   * run stands as that session records it. Null on a job queued without a
   * session, and on pods older than the field.
   */
  sessionId: z.string().nullable().optional(),
  /**
   * True when the run's progress could not be read: `progress` is then null
   * and UNMEASURED, never "no progress". Absent otherwise.
   */
  progressUnreadable: z.boolean().optional(),
  progress: z
    .object({
      state: z.enum(RUN_PROGRESS_STATES),
      jobId: z.string().nullable(),
      filesTotal: z.number(),
      filesProcessed: z.number().nullable(),
      filesFailed: z.number().nullable(),
      chunk: z.number().optional(),
      chunks: z.number().optional(),
      /** Why a failed run stopped, when it was a refusal a person can act on. */
      reason: z.string().optional(),
      updatedAt: z.string(),
    })
    .nullable()
    .optional(),
});

/**
 * The job output a poller may read: a COMPLETED job's ImportCorpusResult,
 * projected to its declared keys. A failed job's pg-boss output is the thrown
 * error serialized (message, stack): internal detail that never leaves the
 * pod (the run's progress says a refusal in words, `progress.reason`).
 */
export function corpusJobOutputForPoll(
  state: string,
  output: unknown
): Record<string, unknown> | null {
  if (state !== "completed" || !output || typeof output !== "object") {
    return null;
  }
  const o = output as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(CorpusJobOutputSchema.unwrap().shape)) {
    if (o[k] !== undefined) out[k] = o[k];
  }
  return out;
}

/** A pg-boss timestamp (a Date from node-postgres) as ISO, or null. */
function isoOrNull(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const d = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

const GRAPH_WRITE_SOURCES = new Set(HUB_WRITE_SOURCES);
type GraphWriteSource =
  typeof GRAPH_WRITE_SOURCES extends Set<infer T> ? T : never;

export function registerCaptureRoutes(app: HubHono): void {
  // ── OpenAPI metadata ─────────────────────────────────────────────────────
  registerOpenApi(app, {
    method: "post",
    path: "/capture/cluster-tabs",
    tags: ["Capture"],
    summary: "Cluster open browser tabs into topic groups",
    description:
      "Forwards tabs to the Intelligence Service for AI clustering and returns a list of named clusters with each cluster's tabs.",
    request: {
      body: ClusterTabsRequestSchema,
    },
    responses: {
      200: { description: "Tab clusters", schema: ClusterTabsResponseSchema },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      502: { description: "Upstream IS error", schema: ErrorSchema },
      503: {
        description: "Clustering service unavailable",
        schema: ErrorSchema,
      },
    },
  });

  registerOpenApi(app, {
    method: "post",
    path: "/capture/structure",
    tags: ["Capture"],
    summary: "AI-structure raw input into entity proposals",
    description:
      "Sends free-form text (and optional URL/HTML/context) to the AI capture pipeline. Returns proposed entities ready for /capture/execute. A human caller (no agent key) instead gets the result of filing the plan as a pending composite proposal: status, proposalId, reviewUrl, summary, entityCount, relationCount, bindingCount, applied, writeReceipt, plus (only when non-empty) duplicateCheck, relationsFailed, unmodeledProperties and project. Fields degraded, degradedReason and extraction report a degraded extraction. degradedReason is a pod reason (is_auth_error | is_invalid_response | is_empty_result), an Intelligence Service refusal code for an AI availability state (credits_empty, account_quota_exceeded, llm_budget_exceeded, …), or an Intelligence Service configuration state (vision_provider_not_configured, pdf_scanned_needs_ocr, transcription_provider_not_configured, unsupported_type). Refusals and configuration states are not outages; do not tell a user to retry.",
    request: {
      body: CaptureStructureRequestSchema,
    },
    responses: {
      200: {
        description: "Structured entity proposals",
        schema: CaptureStructureResponseSchema,
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "post",
    path: "/capture/execute",
    tags: ["Capture"],
    summary: "Materialize structured proposals into entities",
    description:
      "Creates the proposed entities and relations from a /capture/structure response.",
    request: {
      body: CaptureExecuteRequestSchema,
    },
    responses: {
      200: {
        description: "Created entities + relations",
        schema: z.record(z.string(), z.unknown()),
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "post",
    path: "/import/analyze",
    tags: ["Import"],
    summary: "Structure import items into a preview graph",
    description:
      "AI/deterministic structure of markdown/obsidian/csv/bookmark items into composite operations + a governed import.graph proposal. Pair with POST /import/apply (proposalId is SSOT for ops).",
    request: {
      body: ImportRequestSchema,
    },
    responses: {
      200: {
        description: "Operations + proposalId for preview-before-apply",
        schema: z.record(z.string(), z.unknown()),
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "post",
    path: "/import/apply",
    tags: ["Import"],
    summary: "Materialize a previewed import graph",
    description:
      "Creates entities + relations from /import/analyze. When proposalId is set the stored proposal ops are SSOT (HITL); otherwise client operations (min 1) are required.",
    request: {
      body: ImportApplyRequestSchema,
    },
    responses: {
      200: {
        description: "Created + linked counts",
        schema: z.record(z.string(), z.unknown()),
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "post",
    path: "/import/enqueue-corpus",
    tags: ["Import"],
    summary: "Enqueue a large corpus import as a background job",
    description:
      "Background door onto ImportOrchestrator.analyzeLarge: enqueues the corpus on the `import-corpus` pg-boss queue and returns immediately with a jobId. The worker chunks the items (cross-chunk dedup preserved) and produces ONE governed import.graph proposal — so a many-file corpus is a single background job instead of N synchronous /import/analyze calls racing the request timeout. Poll GET /import/corpus-job/{jobId}; on completion the result is the import.graph proposal in the review inbox.",
    request: {
      body: ImportEnqueueCorpusRequestSchema,
    },
    responses: {
      202: {
        description: "Corpus queued",
        schema: EnqueueCorpusResponseSchema,
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "get",
    path: "/import/corpus-job/{jobId}",
    tags: ["Import"],
    summary: "Poll a background corpus-import job",
    description:
      "Returns the pg-boss state of a job created by POST /import/enqueue-corpus. Only the job's own submitter may read it. `completed` means the governed import.graph proposal has been written — fetch it from the proposals inbox. `output` carries the run's file-level outcome (proposalId, filesProcessed/filesFailed, warn+blocker findings); it is null while the job is unfinished and on pods older than the worker that returns it — treat null as UNKNOWN, never as success. `startedOn` is when the worker took the job (null while it waits). `waiting` is set only in `created`/`retry`: `sinceSeconds` since the job was created and a `reason` read from the queue (another import running, or nothing running so the import worker may be down); absent on older pods. `sessionId` is the run session the job belongs to (the run's page); `progress` is where the run stands as that session records it (state, files structured of the total, chunk); both null when the job has no session or wrote no progress yet, absent on older pods.",
    request: {
      params: z.object({ jobId: uuidPathParam }),
    },
    responses: {
      200: { description: "Job state", schema: CorpusJobStatusSchema },
      400: { description: "Malformed jobId", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "No such job for this caller", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  /**
   * POST /import/enqueue-corpus
   *
   * Hub REST door onto the BACKGROUND large-import path: the one door onto
   * the `import-corpus` queue (the tRPC `enqueueLargeImport` door had no
   * client and was removed, intake waves 3+6). Nothing is reimplemented here: chunking, cross-chunk dedup and the single governed
   * `import.graph` proposal all live in `ImportOrchestrator.analyzeLarge`,
   * which the worker reaches through the handler slot filled at api boot (IoC,
   * apps/api/src/index.ts). This route only validates, authorizes, and enqueues.
   *
   * WHY it exists: Hub REST previously exposed only the PER-FILE synchronous
   * `/import/analyze`, so a Hub-REST-speaking client (the CLI) had no way to
   * reach the chunked path and ran N synchronous requests against the request
   * timeout instead of one background job.
   *
   * Additive: `/import/analyze` and `/import/apply` are unchanged.
   */
  app.post("/import/enqueue-corpus", async (c) => {
    // Enqueues work that writes a durable import.graph proposal — same
    // write-scope floor as /import/analyze. Read-only keys must not queue jobs.
    if (
      !hasScope(c.get("scopes") as string[], "hub-protocol.write") &&
      !hasScope(c.get("scopes") as string[], "mcp.write")
    ) {
      return c.json(
        { error: "Missing scope: hub-protocol.write or mcp.write" },
        403
      );
    }

    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON body" }, 400);
    }

    const parsed = ImportEnqueueCorpusRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { error: "Invalid request body", details: parsed.error.issues },
        400
      );
    }

    const body = parsed.data;

    // Confine a workspace-bound service key BEFORE the id reaches the acting
    // context or the job payload — same clamp as /import/store-unit.
    const workspaceId = getConfinedWorkspace(c, body.workspaceId);

    const acting = await resolveActingContext(c, {
      userId: body.userId,
      workspaceId: workspaceId ?? undefined,
    });
    if (!acting.ok) return c.json({ error: acting.error }, acting.status);
    const { userId } = acting;

    // Validated like /graph: an agent may act only as itself or its linked human.
    const corpusAgentUserId = c.get("agentUserId") as string | undefined;
    const corpusActor = await resolveActorId(corpusAgentUserId, userId);
    if ("error" in corpusActor)
      return c.json({ error: corpusActor.error }, 400);

    try {
      // Refused now (403), not in the worker where no caller hears it.
      // The run's session lands in a space of a fenced key's grant, never none.
      const sessionSpace = await refuseCorpusPlacementAtEnqueue(db, {
        userId,
        workspaceId: acting.workspaceId,
        aiStructure: body.aiStructure,
        items: body.items,
      });
      const corpusGrant = getRequestGrant();
      const corpusKeyId = getRequestApiKeyId();
      // The run room exists BEFORE the job is queued and the job names it, so a
      // session cancel can find a corpus that has not started. The verified
      // `X-Session-Id` when present, else a minted intake session.
      const { resolveImportSession } =
        await import("../../../services/import/session.js");
      const session = await resolveImportSession(
        {
          workspaceId: sessionSpace,
          userId,
          // Same origin derivation as /import/analyze — a bare `{}` here
          // always minted an `origin:"human"` room for an agent-key caller.
          trpcCtx: { agentUserId: corpusAgentUserId ?? null },
        },
        {
          source: body.source as never,
          items: body.items,
          // ONLY an explicit body handle (the CLI's `--session <id>`), never
          // the `X-Session-Id` header: the CLI tags EVERY call with the
          // conversation's session, so honouring it here parented every
          // corpus run under the calling agent's work session and gave it
          // that session's project (finding c56ef9c7). No explicit session:
          // a top-level run (founder, plan e4d69d6b decision 2). The body
          // handle is still verified (owner floor) in `resolveImportSession`.
          sessionId: body.sessionId ?? null,
        }
      );
      // The worker's ImportCorpusPayload, with the queue's send options:
      // never redelivered while it runs.
      const jobId = await getBoss().send(
        IMPORT_CORPUS_QUEUE,
        {
          userId,
          workspaceId: acting.workspaceId,
          source: body.source,
          items: body.items,
          aiStructure: body.aiStructure,
          ...(body.engine ? { engine: body.engine } : {}),
          ...(body.sourceRootId ? { sourceRootId: body.sourceRootId } : {}),
          ...(session.sessionId ? { sessionId: session.sessionId } : {}),
          // The worker files the proposal: it needs the acting agent to
          // attribute it, exactly as /import/analyze does.
          ...(corpusAgentUserId ? { agentUserId: corpusAgentUserId } : {}),
          // ...and the key's grant, so the key fence holds in the worker.
          ...(corpusGrant ? { grant: corpusGrant } : {}),
          ...(corpusGrant && corpusKeyId ? { apiKeyId: corpusKeyId } : {}),
        },
        IMPORT_CORPUS_SEND_OPTIONS
      );

      logger.info(
        {
          userId,
          workspaceId: acting.workspaceId,
          source: body.source,
          itemCount: body.items.length,
          jobId,
        },
        "POST /import/enqueue-corpus — corpus queued"
      );

      return c.json(
        {
          queued: true as const,
          jobId,
          itemCount: body.items.length,
          workspaceId: acting.workspaceId,
          sessionId: session.sessionId,
          sessionSource: session.sessionSource,
          requestedSessionIgnored: session.requestedSessionIgnored,
        },
        202
      );
    } catch (err) {
      logger.error({ err, userId }, "POST /import/enqueue-corpus failed");
      return c.json(
        {
          error: err instanceof Error ? err.message : "Unknown error",
          // A key's unplaced items, as a list (not only in the sentence).
          ...(needsAHomeOf(err) ?? {}),
        },
        httpStatusForTrpcError(err)
      );
    }
  });

  /**
   * GET /import/corpus-job/:jobId
   *
   * Poll handle for the job returned by /import/enqueue-corpus.
   *
   * `jobId` is shape-checked before it reaches pg-boss: the column is a `uuid`,
   * so a truncated or mistyped id would make Postgres throw and the catch-all
   * below would report a CLIENT mistake as a 500. A malformed id is a 400.
   */
  app.get("/import/corpus-job/:jobId", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json({ error: "Missing scope: hub-protocol.read" }, 403);
    }

    const jobId = c.req.param("jobId");
    if (!isUuid(jobId)) {
      return c.json(
        {
          error:
            "jobId must be a full 36-character UUID — use the jobId returned by POST /import/enqueue-corpus",
        },
        400
      );
    }

    // Accept the SAME optional acting user the sibling POST accepts.
    //
    // `POST /import/enqueue-corpus` takes `body.userId`, so a SERVICE key
    // enqueues a job owned by that user. Without the mirror here, the poll
    // resolved to the key's own `authUserId`, the ownership floor found
    // `job.data.userId !== userId`, and the caller got a 404 on a job it had
    // just created. A user-linked agent key (the CLI) was unaffected, which is
    // exactly why the tests missed it.
    //
    // This grants no new authority: `resolveActingContext` already rejects a
    // mismatched `userId` on a session key, and the 404-not-403 floor below is
    // deliberate (no existence oracle).
    const acting = await resolveActingContext(c, {
      userId: c.req.query("userId"),
    });
    if (!acting.ok) return c.json({ error: acting.error }, acting.status);
    const { userId } = acting;

    try {
      // The job row WITHOUT its payload (the corpus, up to 48 MB), live or
      // archived: a completed job moves to the archive table within minutes,
      // and "completed" is exactly the state a poller waits for.
      const job = await readCorpusJob(jobId);

      // Ownership floor: a jobId is guessable-adjacent and the payload carries
      // the corpus. Only the submitter may read it — an unrelated caller gets
      // the same 404 as a nonexistent job (no existence oracle).
      if (!job || job.userId !== userId) {
        return c.json({ error: "No such corpus-import job" }, 404);
      }
      // A scoped key reads only the job IT queued (the enqueue door stamps
      // its key on the job): the person's other runs stay out of its reach.
      // Without this door a scoped key (an agent's, the CLI's computer key)
      // could not follow its own import at all (dogfood 14 Dec 2026).
      if (
        isFencedGrant(getRequestGrant()) &&
        (!job.apiKeyId || job.apiKeyId !== getRequestApiKeyId())
      ) {
        return c.json({ error: "No such corpus-import job" }, 404);
      }

      // ADDITIVE: the job's own output — the worker's ImportCorpusResult
      // (proposalId + quality counts + warn/blocker findings). Without it
      // "completed" was the ONLY signal a poller got, so a run that structured
      // 1 of 3 files and recorded filesFailed: 2 on the proposal was reported
      // as a clean success. Absence (older pod, or job not finished) is
      // `null` = UNKNOWN, and consumers must not read it as "nothing failed".
      // Only a COMPLETED job's result, projected: a failed job's pg-boss
      // output is its serialized error (stack included).
      const output = corpusJobOutputForPoll(job.state, job.output);

      // ADDITIVE: why a job has not started (a run sat 49 minutes in
      // `created` and the poller could print nothing but that word), and the
      // run session's progress (one run = one session). Read together; a
      // failed progress read degrades that field (`progressUnreadable`),
      // never the whole answer.
      const waitingState = job.state === "created" || job.state === "retry";
      const [counts, progressRead] = await Promise.all([
        waitingState ? readCorpusQueueCounts(getBoss()) : null,
        job.sessionId
          ? readCorpusRunProgress(job.sessionId, userId).then(
              (progress) => ({ ok: true as const, progress }),
              (err: unknown) => {
                logger.warn(
                  { err, jobId, sessionId: job.sessionId },
                  "corpus job poll: run progress unreadable"
                );
                return { ok: false as const, progress: null };
              }
            )
          : { ok: true as const, progress: null },
      ]);
      const waiting = waitingState
        ? describeCorpusWait({
            state: job.state,
            createdOn: job.createdOn,
            now: Date.now(),
            counts,
          })
        : null;
      const progress = progressRead.progress;

      return c.json({
        jobId,
        state: job.state,
        createdOn: isoOrNull(job.createdOn),
        startedOn: isoOrNull(job.startedOn),
        completedOn: isoOrNull(job.completedOn),
        waiting,
        output,
        sessionId: job.sessionId ?? null,
        progress,
        ...(progressRead.ok ? {} : { progressUnreadable: true }),
      });
    } catch (err) {
      logger.error({ err, userId, jobId }, "GET /import/corpus-job failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  /**
   * POST /capture/cluster-tabs
   */
  app.post("/capture/cluster-tabs", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json({ error: "Missing scope: hub-protocol.read" }, 403);
    }

    const body = (await c.req.json().catch(() => null)) as {
      tabs?: Array<{
        url: string;
        title: string;
        favIconUrl?: string;
        tabId?: number;
        windowId?: number;
      }>;
    } | null;

    if (!body?.tabs?.length) {
      return c.json({ error: "tabs array required" }, 400);
    }

    // Canonical IS credential resolution (decrypted DB key), not stale env.
    const { endpoint: isUrl, apiKey: isApiKey } =
      await getDefaultActiveService();

    try {
      const simplifiedTabs = body.tabs.map(({ url, title }) => ({
        url,
        title,
      }));

      const res = await fetch(`${isUrl}/api/tools/cluster-tabs`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-API-Key": isApiKey,
        },
        body: JSON.stringify({ tabs: simplifiedTabs }),
        signal: AbortSignal.timeout(30_000),
      });

      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        logger.warn(
          { status: res.status, err },
          "IS cluster-tabs returned error"
        );
        return c.json({ error: err.error ?? "IS error" }, 502);
      }

      const { clusters } = (await res.json()) as {
        clusters: Array<{
          name: string;
          icon: string;
          tabs: Array<{ url: string; title: string }>;
        }>;
      };

      const urlToFullTab = new Map(body.tabs.map((t) => [t.url, t]));

      const fullClusters = clusters.map((cluster) => ({
        name: cluster.name,
        icon: cluster.icon,
        tabs: cluster.tabs
          .map((t) => urlToFullTab.get(t.url))
          .filter((t): t is NonNullable<typeof t> => t !== undefined),
      }));

      return c.json({ clusters: fullClusters });
    } catch (err) {
      logger.error({ err }, "POST /capture/cluster-tabs failed");
      return c.json({ error: "Clustering service unavailable" }, 503);
    }
  });

  /**
   * POST /capture/structure
   */
  app.post("/capture/structure", async (c) => {
    if (
      !hasScope(c.get("scopes") as string[], "hub-protocol.read") &&
      !hasScope(c.get("scopes") as string[], "mcp.read")
    ) {
      return c.json(
        { error: "Missing scope: hub-protocol.read or mcp.read" },
        403
      );
    }

    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON body" }, 400);
    }

    // Single source of truth: validate with the same codec the OpenAPI spec
    // publishes (avoids an inline shadow drifting from the published schema).
    const parsed = CaptureStructureRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { error: "Invalid request body", details: parsed.error.issues },
        400
      );
    }

    const body = parsed.data;
    const acting = await resolveActingContext(c, body);
    if (!acting.ok) return c.json({ error: acting.error }, acting.status);
    const { userId, workspaceId } = acting;

    try {
      const scopes = c.get("scopes") as string[];
      // The verified `X-Session-Id` (sessionMiddleware) is the room this
      // structure call files into; absent/unowned → `capture.structure` mints
      // one and returns its id as `sessionId`.
      // The agent credential rides into the caller context: `capture.structure`
      // records the run room from `ctx.agentUserId` (origin + attribution).
      // Omitting it labelled every agent-key capture room `origin:"human"`.
      const ctx = await createHubProtocolCallerContext(
        userId,
        scopes,
        workspaceId,
        null,
        (c.get("sessionId") as string | undefined) ?? null,
        (c.get("agentUserId") as string | undefined) ?? null
      );
      const caller = captureRouter.createCaller(
        ctx as Parameters<typeof captureRouter.createCaller>[0]
      );
      const result = await caller.structure({
        text: body.text,
        file: body.file,
        url: body.url,
        html: body.html,
        context: body.context,
        instructions: body.instructions,
        previousEntities: body.previousEntities,
      });

      // ── CONFIRM MODE (the server holds the plan) ──────────────────────────
      // A HUMAN interactive caller (no agentUserId) gets the produced plan
      // PERSISTED as a pending composite proposal the moment it is offered — so
      // an abandoned plan is a visible uncommitted proposal, not silence. This
      // closes the false-success incident by construction: the human's later
      // confirmation is the EXISTING `proposals.approve(proposalId)`. An AGENT
      // caller (agentUserId set) still gets the ephemeral plan to drive its own
      // /capture/graph write. Degraded / clarifying-followUp / empty plans are
      // returned unchanged — we only change what happens AFTER a plan exists.
      const structureAgentUserId = c.get("agentUserId") as string | undefined;
      const structurePlan = result as CaptureStructureLike;
      if (!structureAgentUserId && shouldPersistCapturePlan(structurePlan)) {
        const { entities, relations } = captureStructureToGraph(structurePlan);
        // Placement is the structure procedure's `placement` block, through
        // THE destination rule as a HEADLESS door: a deterministic placement
        // is honoured; an AI suggestion is NEVER applied here — the plan files
        // where it would have landed without the AI, and the suggestion is
        // returned (`pendingWorkspaceSwitch`) for the caller to confirm.
        // (`targetWorkspaceId` mixes the AI's pick with a deterministic
        // placement, so filing into it silently applied the AI's guess.)
        const structurePlacement = (result as { placement?: CapturePlacement })
          .placement;
        const targetWorkspaceId = deriveWorkspacePlacementView(
          structurePlacement,
          { kind: "default" },
          { interactive: false }
        ).destination.workspaceId;
        const structurePendingSwitch = pendingSwitchFromPlacement(
          structurePlacement,
          (result as { targetWorkspaceConfidence?: number | null })
            .targetWorkspaceConfidence
        );
        // Retain what the human actually typed/linked on the proposal.
        //
        // Structuring is lossy: `captureStructureToGraph` keeps the extracted
        // entities, not the sentence they came from. Rejected proposals are
        // never deleted, so carrying rawSource means a rejected capture still
        // leaves a durable record of the original input — otherwise rejecting
        // discards the only copy.
        //
        // The MCP capture handler already passes rawSource; this path was the
        // outlier. The three per-call-site caps (100_000 / 8_000 / none) are
        // now ONE — `submitCaptureGraph` enforces RAW_SOURCE_MAX_CHARS itself,
        // so this door no longer slices.
        const structureRawSource =
          body.text || body.url
            ? {
                ...(body.text ? { rawText: body.text } : {}),
                ...(body.url ? { sourceUrl: body.url } : {}),
              }
            : undefined;

        // WHAT was captured and FROM WHERE. This door filed EVERY structured
        // capture with no summary at all, so the proposal inbox showed the
        // core's count fallback ("Proposed graph: 4 entities, 2 links") for the
        // single highest-volume capture lane — while the user's own sentence,
        // the thing they actually typed, sat right here in `body.text`.
        const structureSummary = buildCaptureNarrativeSummary({
          sourceLabel: body.url ? "Web capture" : "Capture",
          instruction: body.text,
          sourceUrl: body.url,
        });

        // The run room structure ensured — the pending proposal files into it,
        // so the session IS the review pack (intake decision 1).
        const runSessionId = (result as { sessionId?: string | null })
          .sessionId;
        // The raw `structure` already staged for this capture (its intake echo).
        const structureSourceIds =
          (result as { intake?: { sourceDocumentIds?: string[] } }).intake
            ?.sourceDocumentIds ?? [];
        const graph = await submitCaptureGraph({
          ...(structureSourceIds.length
            ? { sourceDocumentIds: structureSourceIds }
            : {}),
          userId,
          workspaceId: targetWorkspaceId,
          ...(runSessionId ? { sessionId: runSessionId } : {}),
          entities,
          relations,
          ...(structureRawSource ? { rawSource: structureRawSource } : {}),
          ...(structureSummary ? { summary: structureSummary } : {}),
        });
        // Forward the WHOLE submit result, not a hand-picked subset. This door
        // previously re-typed the response by hand and dropped six fields the
        // service computes — including `duplicateCheck` (the
        // duplicate warning that exists precisely so a caller does
        // not file a second copy), `relationsFailed` (partial failure) and
        // `writeReceipt` (what actually landed, and where). `applied` is NOT
        // constant on this path: an idempotent replay of an already-applied
        // graph returns `applied: true` with the prior proposal's receipt, so
        // `status: "awaiting_confirmation"` alone is not the full answer.
        // Optional fields stay spread-if-present so an absent one keeps
        // meaning "nothing to report" rather than an explicit null.
        //
        // …and the literal was the remaining half of that same defect: this
        // door hardcoded `awaiting_confirmation` on a path whose OWN comment
        // says the outcome is not constant. Confirm mode PERSISTS the plan and
        // usually leaves it pending — but the same call can come back already
        // materialized (idempotent replay of a prior applied graph, or a
        // governance auto-approve), and it can materialize PARTIALLY: entities
        // land, edges are a non-atomic follow-up and an unresolvable relation
        // type fails alone. `awaiting_confirmation` in either of those cases
        // tells the caller to go confirm something that already happened, and
        // hides the failed edges entirely.
        //
        // So the word is DERIVED from the receipt, through the one door
        // (`captureStatusForReceiptState`) — never from `graph.applied`, which
        // is the routing flag ("did this terminal materialize?") and stays true
        // for a graph whose every edge failed. `pending` keeps THIS door's
        // existing word, `awaiting_confirmation` (confirm mode's contract: the
        // server holds the plan and the human's `proposals.approve` is the
        // confirmation); a materialized receipt reports `applied` / `partial`.
        const structureStatus =
          graph.writeReceipt.state === "pending"
            ? "awaiting_confirmation"
            : captureStatusForReceiptState(graph.writeReceipt.state);
        // Suggest-and-confirm routing for what this capture PROPOSES, ranked
        // against what the user typed. Suggestions only — nothing runs.
        const routeSuggestions = await loadRouteSuggestions({
          ctx: ctx as unknown as Record<string, unknown>,
          workspaceId: targetWorkspaceId ?? workspaceId,
          entities: entities.map((e) => ({ profileSlug: e.profileSlug })),
          intentText: body.text,
        });
        return c.json({
          routeSuggestions,
          // The AI's destination suggestion — NOT applied (headless door).
          ...(structurePendingSwitch
            ? { pendingWorkspaceSwitch: structurePendingSwitch }
            : {}),
          proposalId: graph.proposalId,
          reviewUrl: graph.reviewUrl,
          status: structureStatus,
          summary: graph.summary,
          entityCount: graph.entityCount,
          relationCount: graph.relationCount,
          bindingCount: graph.bindingCount,
          applied: graph.applied,
          writeReceipt: graph.writeReceipt,
          // Where the graph was STORED — the submit core reads it off the
          // proposal row (a re-submit returns the PRIOR row, which keeps the
          // session and project the first send filed it under). `sessionId` is
          // that row's session, not `runSessionId`: the run room this call used
          // is still reported, inside `intake`.
          scope: graph.scope,
          sessionId: graph.scope.sessionId,
          ...(graph.deduped ? { deduped: true } : {}),
          ...(graph.dedupedAs ? { dedupedAs: graph.dedupedAs } : {}),
          ...((result as { intake?: unknown }).intake
            ? { intake: (result as { intake?: unknown }).intake }
            : {}),
          ...(graph.project ? { project: graph.project } : {}),
          ...(graph.duplicateCheck
            ? { duplicateCheck: graph.duplicateCheck }
            : {}),
          ...(graph.requiredLinks
            ? { requiredLinks: graph.requiredLinks }
            : {}),
          // Near-twin refusals and missing required links, one sentence each.
          ...(graph.warnings ? { warnings: graph.warnings } : {}),
          ...(graph.relationsFailed
            ? { relationsFailed: graph.relationsFailed }
            : {}),
          // Part of an applied capture landed: what did, each member that
          // needs a fix, and what waits (the same answer synap_capture gives).
          ...(graph.partial ? { partial: graph.partial } : {}),
          ...(graph.unmodeledProperties
            ? { unmodeledProperties: graph.unmodeledProperties }
            : {}),
          ...(graph.modeledFields
            ? { modeledFields: graph.modeledFields }
            : {}),
        });
      }

      // ── W3: the structurer ASKED A QUESTION ─────────────────────────────
      //
      // `capture.structure` can return a clarifying `followUp` (a string, or a
      // `{ question, suggestions[] }` with typed answer chips) instead of a
      // confident plan. `shouldPersistCapturePlan` already refuses to persist
      // such a plan, so the door fell through to `c.json(result)` — the question
      // was in the payload but nothing TOLD the caller it was a question, or
      // what to do with it. `grep followUp` across `routers/hub-protocol/`
      // returned nothing. An agent that gets a question but does not know it can
      // answer is no better off than one that never got it.
      //
      // ADDITIVE by construction: the whole original result is spread first, so
      // every existing field (`followUp` included) still reads exactly as before
      // and no consumer breaks. The envelope mirrors the door's established
      // "I need something from the caller" shape — `workspaceRouting: 'ask'`
      // returning `pendingWorkspaceSwitch`: return a NEED, the caller asks the
      // user, the caller RE-CALLS. Nothing is written on this branch.
      // ONE reader, shared with the MCP door — see `routers/capture-follow-up.ts`.
      const followUpRead = readCaptureFollowUp(
        (result as { followUp?: unknown }).followUp
      );
      if (followUpRead) {
        const question = followUpRead.question;
        const suggestions = followUpRead.suggestions;
        return c.json({
          ...(result as unknown as Record<string, unknown>),
          status: "needs_input",
          pendingQuestion: {
            question: question ?? CAPTURE_FOLLOW_UP_FALLBACK,
            ...(suggestions ? { suggestions } : {}),
          },
          // The re-call protocol, spelled out — the same instruction the MCP
          // door returns, so both agent doors teach the identical loop.
          nextStep:
            "NOT captured — nothing was written and no plan was persisted. Ask the user " +
            "`pendingQuestion.question` (offer `pendingQuestion.suggestions` as options when present), " +
            "then RE-CALL POST /capture/structure with the same `text` plus the answer — either folded " +
            "into `text`, or passed as `context` (and the draft echoed in `proposals` as " +
            "`previousEntities`) so the structurer refines rather than restarts. " +
            "If the user cannot answer, POST the draft `proposals` to /capture/execute as `entities` " +
            "to write what is already known.",
        });
      }

      // ── THE STRUCTURER DEGRADED — the salvage exists, SAY SO ────────────
      //
      // Same shape, same reason, as the `followUp` branch three lines above.
      // `shouldPersistCapturePlan` refuses to persist a degraded plan (correct
      // — a transient failure must not become permanent queue debt), so this
      // door fell through to a bare `c.json(result)`: the salvaged note WAS in
      // `proposals`, and `degraded`/`degradedReason` WERE on the payload, but
      // nothing carried a `status` or told the caller what to do. A live agent
      // read the absence as "nothing was written" and stopped. It behaved
      // correctly given what it was told.
      //
      // ADDITIVE by construction: the whole original result is spread first, so
      // every existing field reads exactly as before and no consumer breaks.
      // Nothing is written on this branch — the write remains the caller
      // re-entering through the governed door with an explicit plan.
      if ((result as { degraded?: unknown }).degraded === true) {
        const degradedReason = (result as { degradedReason?: unknown })
          .degradedReason;
        const reason =
          typeof degradedReason === "string" ? degradedReason : undefined;
        const salvage = (result as { proposals?: unknown }).proposals;
        const words = describeDegradedCapture(
          reason,
          (
            result as {
              degradedDetail?: {
                failureClass?: AiFailureClass;
                action?: IsFailureAction;
              };
            }
          ).degradedDetail
        );
        return c.json({
          ...(result as unknown as Record<string, unknown>),
          // NOT a receipt status: no graph was submitted, so there is no
          // `writeReceipt.state` to derive from and forcing this through
          // `captureStatusForReceiptState` would be a claim about a write that
          // never happened. Mirrors the sibling `needs_input` literal, which is
          // a caller-state word for the same reason.
          status: "not_structured",
          degradedMessage: words.message,
          degradedRetryable: words.retryable,
          // Echoed under an explicit name so the agent does not have to know
          // that a degraded `proposals` is a fallback rather than a real plan.
          // Already `/capture/execute`-shaped (tempId/profileSlug/title/…) —
          // pass it straight back as `entities`.
          ...(Array.isArray(salvage) ? { salvagedEntities: salvage } : {}),
          nextStep: buildDegradedNextStep("salvagedEntities"),
        });
      }

      return c.json(result);
    } catch (err) {
      // A structurally un-materializable graph is a client-input fault (missing
      // a required property), rejected before anything is queued → 400, message
      // preserved so the caller can fix the entity and retry.
      if (err instanceof CaptureGraphValidationError) {
        return c.json({ error: err.message }, 400);
      }
      logger.error({ err, userId }, "POST /capture/structure failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  /**
   * POST /capture/draft-process — confirm a `draft_process` route suggestion:
   * file ONE governed capture graph carrying a `create_playbook` op (always a
   * DRAFT). Mirrors tRPC `capture.draftProcess`. A human caller gets a pending
   * proposal (202 with its review link); an agent follows its lane.
   */
  app.post("/capture/draft-process", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }
    const parsed = z
      .object({
        workspaceId: z.string().uuid(),
        profileSlug: z.string().min(1).max(200),
        statusProperty: z.string().min(1).max(200).optional(),
        name: z.string().min(1).max(200).optional(),
      })
      .safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json(
        { error: "Invalid request body", details: parsed.error.flatten() },
        400
      );
    }
    const userId = c.get("userId") as string;
    try {
      const { assertWorkspaceWrite } =
        await import("../../../utils/workspace-write-access.js");
      await assertWorkspaceWrite(db, userId, {
        workspaceId: parsed.data.workspaceId,
      });
      const { draftProcessForKind } =
        await import("../../../services/capture-agent/draft-process.js");
      const result = await draftProcessForKind({
        userId,
        agentUserId: (c.get("agentUserId") as string | undefined) ?? null,
        workspaceId: parsed.data.workspaceId,
        profileSlug: parsed.data.profileSlug,
        statusProperty: parsed.data.statusProperty ?? null,
        name: parsed.data.name ?? null,
      });
      return c.json(result, result.applied ? 200 : 202);
    } catch (err) {
      logger.error({ err, userId }, "POST /capture/draft-process failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  /**
   * POST /capture/execute
   */
  app.post("/capture/execute", async (c) => {
    if (
      !hasScope(c.get("scopes") as string[], "hub-protocol.write") &&
      !hasScope(c.get("scopes") as string[], "mcp.write")
    ) {
      return c.json(
        { error: "Missing scope: hub-protocol.write or mcp.write" },
        403
      );
    }

    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON body" }, 400);
    }

    // Single source of truth: validate with the same codec the OpenAPI spec
    // publishes (CaptureExecuteRequestSchema). An inline duplicate here once
    // silently dropped the entity `content` field (Zod strips unknown keys),
    // which broke long-form document materialization end-to-end.
    const parsed = CaptureExecuteRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { error: "Invalid request body", details: parsed.error.issues },
        400
      );
    }

    const body = parsed.data;
    const acting = await resolveActingContext(c, body);
    if (!acting.ok) return c.json({ error: acting.error }, acting.status);
    const { userId, workspaceId } = acting;

    try {
      const scopes = c.get("scopes") as string[];
      // Thread the seeded Capture agent as the acting agent for the capture
      // pipeline (always — this endpoint IS the capture flow). NOTE: /capture/
      // execute is a direct first-party write (captureRouter.execute uses
      // entityRepo.create directly and does NOT call checkPermissionOrPropose),
      // so auto-apply does not depend on this — the actor is carried for
      // provenance/consistency with the header-gated shared routes. Graceful
      // fallback to the caller's own id if the Capture agent isn't seeded yet.
      const captureActorUserId = await resolveCaptureActorUserId(c, undefined, {
        always: true,
      });
      const ctx = await createHubProtocolCallerContext(
        userId,
        scopes,
        workspaceId,
        null,
        null,
        captureActorUserId
      );
      const caller = captureRouter.createCaller(
        ctx as Parameters<typeof captureRouter.createCaller>[0]
      );
      // Event-mode scoping: forward the active focus session so captured
      // entities link to it via `session --produced--> entity`. The verified
      // X-Session-Id header wins; otherwise the body's handle (what
      // /capture/structure returned) — honoured only when the caller OWNS that
      // session. A body-only caller used to lose the session, so a degraded
      // salvage landed outside the run the rerun door replaces.
      const sessionId = await resolveVerifiedSessionId(
        userId,
        c.get("sessionId"),
        body.sessionId
      );

      const result = await caller.execute({
        entities: body.entities,
        relations: body.relations ?? [],
        projectId: body.projectId ?? undefined,
        targetWorkspaceId: body.targetWorkspaceId ?? undefined,
        keepRaw: body.keepRaw,
        file: body.file,
        idempotencyKey: body.idempotencyKey,
        // Forward workspace routing so this door auto-routes like MCP.
        workspaceRouting: body.workspaceRouting,
        aiWorkspaceId: body.aiWorkspaceId,
        aiWorkspaceConfidence: body.aiWorkspaceConfidence,
        aiWorkspaceReason: body.aiWorkspaceReason,
        aiWorkspaceDecision: body.aiWorkspaceDecision,
        workspaceChoice: body.workspaceChoice,
        aiProjectId: body.aiProjectId,
        aiProjectConfidence: body.aiProjectConfidence,
        aiProjectReason: body.aiProjectReason,
        sessionId,
        intentText: body.intentText,
      });
      return c.json(result);
    } catch (err) {
      logger.error({ err, userId }, "POST /capture/execute failed");
      // A domain REFUSAL must not egress as a 500. The same-name create gate
      // (`entities.create` → CONFLICT, "… already exists …"; since B2 only on
      // an approval the reviewer has not resolved) was the common one: capture anything whose
      // title matches an existing entity of that kind and this route used to
      // answer 500 "An unexpected server error occurred", with the 5xx egress
      // middleware REDACTING the body — so the caller lost the one sentence
      // that says what to do. Verified live on 2026-09-20 (errorId
      // fb9b602a-…): the pod logged the CONFLICT message, the CLI showed a
      // redacted 500. The shared `httpStatusForTrpcError` maps CONFLICT → 409.
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  /**
   * POST /import/analyze
   *
   * SSOT: delegates to ImportOrchestrator.analyze (same as tRPC import.analyze).
   * Returns operations + proposalId + sessionId for preview-before-apply.
   * Human apply is POST /import/apply with the SAME operations (no re-structure).
   */
  app.post("/import/analyze", async (c) => {
    // Analyze writes a durable import.graph proposal (+ may mint a focus session).
    // Require write scopes — read-only keys must not spam proposals.
    if (
      !hasScope(c.get("scopes") as string[], "hub-protocol.write") &&
      !hasScope(c.get("scopes") as string[], "mcp.write")
    ) {
      return c.json(
        { error: "Missing scope: hub-protocol.write or mcp.write" },
        403
      );
    }

    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON body" }, 400);
    }

    const parsed = ImportRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { error: "Invalid request body", details: parsed.error.issues },
        400
      );
    }

    const body = parsed.data;
    const acting = await resolveActingContext(c, body);
    if (!acting.ok) return c.json({ error: acting.error }, acting.status);
    const { userId, workspaceId } = acting;

    // Validated like /graph: an agent may act only as itself or its linked human.
    const analyzeAgentUserId = c.get("agentUserId") as string | undefined;
    const analyzeActor = await resolveActorId(analyzeAgentUserId, userId);
    if ("error" in analyzeActor) {
      return c.json({ error: analyzeActor.error }, 400);
    }

    try {
      const scopes = c.get("scopes") as string[];
      // The acting AGENT rides the context: `resolveImportSession` reads it
      // off `trpcCtx.agentUserId` to derive the minted room's `origin`.
      // Omitting it labelled every agent-key import room `origin:"human"`.
      const trpcCtx = await createHubProtocolCallerContext(
        userId,
        scopes,
        workspaceId,
        null,
        null,
        analyzeAgentUserId ?? null
      );
      const orchestrator = new ImportOrchestrator({
        workspaceId: workspaceId ?? null,
        userId,
        trpcCtx: trpcCtx as unknown as Record<string, unknown>,
        sessionId:
          (await resolveVerifiedSessionId(userId, null, body.sessionId)) ??
          null,
        projectId: body.projectId ?? null,
      });
      const result = await orchestrator.analyze({
        source: body.source,
        items: body.items,
        relationType: body.relationType,
        aiStructure: body.aiStructure,
        ...(body.engine ? { engine: body.engine } : {}),
        sessionId: body.sessionId ?? null,
        projectId: body.projectId ?? null,
        forceSession: body.forceSession,
        previewOnly: body.previewOnly,
        ...(body.sourceRootId ? { sourceRootId: body.sourceRootId } : {}),
      });

      logger.info(
        {
          userId,
          workspaceId: result.workspaceId,
          source: body.source,
          mode: result.mode,
          proposalId: result.proposalId,
          sessionId: result.sessionId,
          opCount: result.operations?.length ?? 0,
        },
        "POST /import/analyze (orchestrator)"
      );
      return c.json(result);
    } catch (err) {
      logger.error({ err, userId }, "POST /import/analyze failed");
      return c.json(
        {
          error: err instanceof Error ? err.message : "Unknown error",
          // A key's unplaced items, as a list (not only in the sentence).
          ...(needsAHomeOf(err) ?? {}),
        },
        httpStatusForTrpcError(err)
      );
    }
  });

  /**
   * POST /import/apply
   *
   * Materialize the import graph from /import/analyze (human-confirmed).
   * When proposalId is set, stored proposal ops are SSOT (HITL: preview =
   * commit); client operations optional then. Never re-structures from items.
   */
  app.post("/import/apply", async (c) => {
    if (
      !hasScope(c.get("scopes") as string[], "hub-protocol.write") &&
      !hasScope(c.get("scopes") as string[], "mcp.write")
    ) {
      return c.json(
        { error: "Missing scope: hub-protocol.write or mcp.write" },
        403
      );
    }

    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON body" }, 400);
    }

    const parsed = ImportApplyRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      // Help clients still sending legacy { items } without operations/proposalId.
      const legacy = ImportRequestSchema.safeParse(rawBody);
      if (legacy.success) {
        return c.json(
          {
            error:
              "POST /import/apply requires `proposalId` and/or `operations` from /import/analyze (preview-before-apply). Do not re-send items alone.",
          },
          400
        );
      }
      return c.json(
        { error: "Invalid request body", details: parsed.error.issues },
        400
      );
    }
    const body = parsed.data;

    // SECURITY — applying a NAMED import proposal IS approving it (the
    // orchestrator routes it through applyProposalApproval). Approval is the
    // human step: an agent caller (agent key or the IS internal key) is
    // refused here, before any read. A proposal-less apply is a direct write.
    if (body.proposalId) {
      const blocked = rejectAgentReviewer(c, "approve");
      if (blocked) return blocked;
    }

    const acting = await resolveActingContext(c, body);
    if (!acting.ok) return c.json({ error: acting.error }, acting.status);
    const { userId, workspaceId } = acting;

    try {
      const scopes = c.get("scopes") as string[];
      // The acting AGENT rides the context: applying an import proposal IS an
      // approval, and review authority refuses an agent principal (approval is
      // the human step). Without it an agent key approved its own import as
      // the human it is linked to.
      const trpcCtx = await createHubProtocolCallerContext(
        userId,
        scopes,
        workspaceId,
        null,
        null,
        (c.get("agentUserId") as string | undefined) ?? null
      );
      const orchestrator = new ImportOrchestrator({
        workspaceId: workspaceId ?? null,
        userId,
        trpcCtx: trpcCtx as unknown as Record<string, unknown>,
        sessionId:
          (await resolveVerifiedSessionId(userId, null, body.sessionId)) ??
          null,
        projectId: body.projectId ?? null,
      });
      const result = await orchestrator.apply({
        source: body.source,
        // Optional when proposalId is set — orchestrator loads SSOT ops from DB.
        operations: body.operations as CompositeProposalOperation[] | undefined,
        idempotencyKey: body.idempotencyKey,
        proposalId: body.proposalId,
      });

      logger.info(
        {
          userId,
          workspaceId: result.workspaceId,
          source: body.source,
          proposalId: body.proposalId,
          created: result.created,
          linked: result.linked,
        },
        "POST /import/apply (orchestrator)"
      );
      return c.json(result);
    } catch (err) {
      logger.error({ err, userId }, "POST /import/apply failed");
      // Surface BAD_REQUEST (missing/non-pending proposal, empty ops) as 400.
      const code =
        err &&
        typeof err === "object" &&
        "code" in err &&
        (err as { code?: string }).code === "BAD_REQUEST"
          ? 400
          : 500;
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        code
      );
    }
  });

  /**
   * POST /import/store-unit
   *
   * Bulk store-first door: create ONE entity (+ optional source-file blob) in a
   * single authenticated request. Superwhisper import was 2 Hub auth hits per
   * unit (POST /entities + POST /entities/:id/source-file), which burns the
   * per-key rate window twice as fast. This collapses to 1 hit.
   *
   * Multipart fields:
   *   title (required), content?, profileSlug? (default note), properties? (JSON),
   *   source? (cli|…), idempotencyKey? (stable unit id), file? (optional binary provenance)
   * Omit workspaceId for pod-wide kinds (note) — entityScope decides placement.
   */
  app.post("/import/store-unit", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }

    const contentType = c.req.header("content-type") ?? "";
    if (!contentType.includes("multipart/form-data")) {
      return c.json(
        {
          error:
            "Content-Type must be multipart/form-data (title + optional file)",
        },
        400
      );
    }

    let body: Record<string, unknown>;
    try {
      body = (await c.req.parseBody({ all: true })) as Record<string, unknown>;
    } catch {
      return c.json({ error: "Invalid multipart body" }, 400);
    }

    const title = typeof body.title === "string" ? body.title.trim() : "";
    if (!title) {
      return c.json({ error: "title is required" }, 400);
    }
    const profileSlug =
      typeof body.profileSlug === "string" && body.profileSlug
        ? body.profileSlug
        : "note";
    const content = typeof body.content === "string" ? body.content : undefined;
    const description =
      typeof body.description === "string" ? body.description : undefined;
    // The caller's stable id for this unit (e.g. `superwhisper:<recordingId>`):
    // the create door's idempotency key, so a re-sent unit lands on ONE entity.
    const idempotencyKey =
      typeof body.idempotencyKey === "string" && body.idempotencyKey.trim()
        ? body.idempotencyKey.trim()
        : undefined;
    // `source` arrives as a raw multipart field and is validated downstream by
    // `entities.createEntity`'s zod enum. Casting it through as "cli" turned a
    // CLIENT input fault into a 500 (the zod throw surfaces in the generic catch
    // below). Allowlist it here and answer 400, matching /capture/graph.
    const rawSource = typeof body.source === "string" ? body.source : "cli";
    if (!GRAPH_WRITE_SOURCES.has(rawSource as GraphWriteSource)) {
      return c.json(
        {
          error: `Unsupported source '${rawSource}'. Expected one of: ${[...GRAPH_WRITE_SOURCES].join(", ")}`,
        },
        400
      );
    }
    const source = rawSource as GraphWriteSource;
    let properties: Record<string, unknown> = {};
    if (typeof body.properties === "string" && body.properties) {
      try {
        properties = JSON.parse(body.properties) as Record<string, unknown>;
      } catch {
        return c.json({ error: "properties must be valid JSON" }, 400);
      }
    }
    const workspaceIdField =
      typeof body.workspaceId === "string" && body.workspaceId
        ? body.workspaceId
        : undefined;
    // Item 3 Part 3: confine a bound service key to its workspace — clamp the
    // resolved workspace before it flows to the acting ctx, the createEntity
    // input, and the source-file stage below.
    const workspaceId = getConfinedWorkspace(c, workspaceIdField);

    const acting = await resolveActingContext(c, {
      workspaceId: workspaceId ?? undefined,
    });
    if (!acting.ok) return c.json({ error: acting.error }, acting.status);
    const { userId } = acting;

    // Optional binary (WAV, etc.)
    let fileBuffer: Buffer | undefined;
    let fileMime: string | undefined;
    let fileName: string | undefined;
    const file = body.file;
    if (file instanceof File) {
      if (file.size > SOURCE_BLOB_MAX_BYTES) {
        return c.json(
          {
            error: `File too large. Maximum size is ${SOURCE_BLOB_MAX_BYTES / 1024 / 1024}MB`,
          },
          413
        );
      }
      fileName = file.name || "source.bin";
      fileBuffer = Buffer.from(await file.arrayBuffer());
      // An image's type is its bytes', never its name's (finding be596c79).
      fileMime =
        sniffImageFormat(fileBuffer.subarray(0, FORMAT_SNIFF_HEAD_BYTES)) ??
        (file.type || "application/octet-stream");
    }

    try {
      // Pod-wide: omit workspaceId pin so note entityScope lands null.
      const caller = await getCaller(c, {
        workspaceId: workspaceId ?? null,
        userId,
      });
      // The ONE unit implementation, shared with the background import job
      // (`POST /import/enqueue-units`): the governed create, then the file
      // through the attach gate. A parked create returns the proposal receipt
      // and stores no file (there is no entity to anchor it to).
      const result = await storeImportUnit({
        createEntity: (input) => caller.entities.createEntity(input),
        userId,
        agentUserId: (c.get("agentUserId") as string | undefined) ?? null,
        unit: {
          title,
          profileSlug,
          ...(content ? { content } : {}),
          ...(description ? { description } : {}),
          properties,
          source,
          workspaceId: workspaceId ?? null,
          ...(idempotencyKey ? { idempotencyKey } : {}),
        },
        ...(fileBuffer && fileMime
          ? {
              file: {
                kind: "bytes" as const,
                buffer: fileBuffer,
                mimeType: fileMime,
                filename: fileName ?? "source.bin",
              },
            }
          : {}),
      });

      if (result.status === "proposed") {
        const { status: _status, ...receipt } = result;
        return jsonGoverned(c, { status: "proposed", ...receipt });
      }

      return c.json({
        id: result.entityId,
        entityId: result.entityId,
        profileSlug: result.profileSlug,
        title: result.title,
        audio: result.audio,
        audioSkippedReason: result.audioSkippedReason,
      });
    } catch (err) {
      logger.error({ err, userId }, "POST /import/store-unit failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  /**
   * POST /capture/graph
   *
   * Propose a whole CRM graph in ONE reviewable composite proposal — the
   * keystone of the "understand the server → propose entities + relations"
   * flow. Takes the agent's DESIGNED graph ({ entities, relations }) and creates
   * a single `import.graph` proposal whose approval materializes everything
   * atomically via materializeCompositeGraph (the exact path /import/apply uses).
   * The operator reviews + accepts ONCE instead of approving N single proposals.
   *
   * Entities may CREATE (profileSlug + title/properties) or LINK an existing
   * entity (existingEntityId) so the graph mixes new + known without duplicates.
   * Relations reference entities by their `ref` (resolved to real ids on approve).
   *
   * `validate: true` is the dry run `synap_capture` runs: every validator, no
   * write. Whatever it finds is a 200 with `status: "valid" | "invalid"`. A 400
   * is only a body this route cannot read: no JSON or nothing to capture, a
   * step that is not an object, a `validate` that is not a boolean, a malformed
   * `projectId`, `source` or `rawSource`. Access refusals keep their status.
   */
  app.post("/capture/graph", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.write required" },
        403
      );
    }
    const body = (await c.req.json().catch(() => null)) as {
      workspaceId?: string;
      projectId?: string;
      source?: string;
      sourceMessageId?: string;
      sessionId?: string;
      rawSource?: unknown;
      entities?: Array<{
        ref: string;
        profileSlug: string;
        title?: string;
        description?: string;
        content?: string;
        properties?: Record<string, unknown>;
        existingEntityId?: string;
        /** Records this item is not the same as (near-twin refusal, `aiPosture.nearTwin`). */
        distinctFrom?: string[];
        facets?: Array<{
          profileSlug: string;
          status?: string;
          properties?: Record<string, unknown>;
          contextRef?: string;
        }>;
      }>;
      relations?: Array<{ sourceRef: string; targetRef: string; type: string }>;
      // Discord channel → entity bindings, applied on APPROVE (after the entities
      // materialize): each channel is bound to refToRealId[entityRef] with its
      // firewall role. Lets one accept land entities + relations + channel binds.
      bindings?: Array<{
        externalChannelId: string;
        entityRef: string;
        branchPurpose?: "client-comms" | "team";
        title?: string;
      }>;
      summary?: string;
      /** Dry run: every validator runs, NOTHING is written. */
      validate?: boolean;
    } | null;

    // Every plan step array (`CAPTURE_PLAN_KEYS`, the list `synap_capture`
    // reads too): a step one door can express and the other cannot is the
    // fork this codebase keeps re-discovering. Refs share the entity ref
    // namespace; validated in full by the core.
    const planArrays = Object.fromEntries(
      CAPTURE_PLAN_KEYS.map((key) => {
        const items = (body as Record<string, unknown> | null)?.[key];
        return [key, Array.isArray(items) ? items : []];
      })
    ) as Record<(typeof CAPTURE_PLAN_KEYS)[number], unknown[]>;
    const planStepCount = Object.values(planArrays).reduce(
      (n, items) => n + items.length,
      0
    );
    if (
      !body ||
      ((!Array.isArray(body.entities) || body.entities.length === 0) &&
        planStepCount === 0)
    ) {
      return c.json(
        {
          error: `entities[] is required (at least one), unless the call carries a plan step (${CAPTURE_PLAN_KEYS.map((k) => `${k}[]`).join(" / ")})`,
        },
        400
      );
    }
    // Refused, never read as "false": a caller that asked for a dry run must
    // not file a real proposal.
    if (body.validate !== undefined && typeof body.validate !== "boolean") {
      return c.json({ error: "validate must be true or false" }, 400);
    }
    if (!Array.isArray(body.entities)) body.entities = [];
    for (const [key, items] of Object.entries(planArrays)) {
      const bad = items.findIndex(
        (item) => !item || typeof item !== "object" || Array.isArray(item)
      );
      if (bad !== -1) {
        return c.json({ error: `${key}[${bad}] must be an object` }, 400);
      }
    }
    if (
      body.source &&
      !GRAPH_WRITE_SOURCES.has(body.source as GraphWriteSource)
    ) {
      return c.json({ error: "Unsupported graph write source" }, 400);
    }
    if (
      body.projectId &&
      !z.string().uuid().safeParse(body.projectId).success
    ) {
      return c.json({ error: "projectId must be a UUID" }, 400);
    }
    const rawSource =
      body.rawSource === undefined
        ? undefined
        : CaptureGraphRawSourceSchema.safeParse(body.rawSource);
    if (rawSource && !rawSource.success) {
      return c.json(
        {
          error: "Invalid rawSource proposal provenance",
          details: rawSource.error.issues,
        },
        400
      );
    }
    // This is a governed graph proposal, but its workspace still sets the
    // proposal's audience and approval surface. Bind it to the authenticated
    // principal and membership-check the requested workspace before accepting
    // any graph refs; otherwise an API key could queue work in a foreign lens.
    const acting = await resolveActingContext(c, body);
    if (!acting.ok) return c.json({ error: acting.error }, acting.status);
    const { userId, workspaceId } = acting;
    const entities = body.entities;
    const relations = Array.isArray(body.relations) ? body.relations : [];
    const graphSessionId = await resolveVerifiedSessionId(
      userId,
      null,
      body.sessionId
    );
    const dryRunScope = {
      workspaceId: workspaceId ?? null,
      projectId: body.projectId ?? null,
      sessionId: graphSessionId ?? null,
    };
    // A problem with the call itself: a 400 on a real send, the dry run's own
    // `invalid` answer when the caller asked for one.
    const refuseCall = (
      problems: string[],
      extra: Record<string, unknown> = {}
    ) =>
      body.validate
        ? c.json({
            ...captureDryRunRefusal({
              problems,
              entityCount: entities.length,
              relationCount: relations.length,
            }),
            scope: dryRunScope,
            ...extra,
          })
        : c.json({ error: problems.join("; "), ...extra }, 400);
    // A teaching skill needs its `slug` — the ONE authoring rule
    // `synap_create_skill` applies — and every key sent must be one the
    // operations builder reads (checked on the RAW items: it drops the rest).
    const inputProblems = [
      ...captureSkillStepProblems(planArrays.skills),
      ...captureInputKeyProblems({ entities, relations, plan: planArrays }),
    ];
    if (inputProblems.length > 0)
      return refuseCall(inputProblems, { problems: inputProblems });
    // Entity ref + profileSlug presence stays door-local (REST requires both
    // together); the ref set built here also feeds the binding check below.
    const refs = new Set<string>();
    for (const e of entities) {
      if (!e.ref || !e.profileSlug)
        return refuseCall(["each entity needs a `ref` and a `profileSlug`"]);
      refs.add(e.ref);
    }
    // SHARED: ref-uniqueness + dangling-relation (fail loud — a dangling ref
    // would silently drop the link at materialization time). Rendered with this
    // door's exact wording + 400 shape.
    const refReport = validateCaptureGraphRefs(body.entities, relations);
    if (refReport) {
      // Every problem at once; `issues` + `declaredRefs` are additive.
      return refuseCall(
        refReport.issues.map((issue) =>
          issue.kind === "duplicate-ref"
            ? `duplicate entity ref: ${issue.ref}`
            : `relation references an unknown ref: ${issue.sourceRef} -> ${issue.targetRef}`
        ),
        { issues: refReport.issues, declaredRefs: refReport.declaredRefs }
      );
    }
    const bindings = Array.isArray(body.bindings) ? body.bindings : [];
    for (const b of bindings) {
      if (!b.externalChannelId || !b.entityRef) {
        return refuseCall([
          "each binding needs `externalChannelId` and `entityRef`",
        ]);
      }
      if (!refs.has(b.entityRef)) {
        return refuseCall([
          `binding references an unknown entity ref: ${b.entityRef}`,
        ]);
      }
    }

    // The authenticated key's agent drives AGENT MODE in the core (scored
    // against the one agent policy; attributed on the pending proposal). This
    // door never forwarded it, so an agent-key graph ran as the human. Validated
    // through resolveActorId like every other write door (an agent may act only
    // as itself or its linked human). No body field: an agent is the KEY's.
    const graphAgentUserId = c.get("agentUserId") as string | undefined;
    const graphActor = await resolveActorId(graphAgentUserId, userId);
    if ("error" in graphActor) return c.json({ error: graphActor.error }, 400);

    // ── DRY RUN (`validate: true`) ─────────────────────────────────────────
    // Before the raw source is staged and before the submit, both writes: the
    // SAME dry run and the SAME answer as `synap_capture`.
    if (body.validate) {
      try {
        const checked = await dryRunCaptureGraph(db, {
          userId,
          workspaceId: workspaceId ?? null,
          entities,
          relations,
          bindingCount: bindings.length,
          ...(planStepCount > 0
            ? {
                plan: planArrays as unknown as NonNullable<
                  Parameters<typeof dryRunCaptureGraph>[1]["plan"]
                >,
              }
            : {}),
        });
        return c.json({
          ...captureDryRunReply(checked),
          scope: dryRunScope,
        });
      } catch (err) {
        logger.error({ err, userId }, "POST /capture/graph dry run failed");
        return c.json(
          { error: err instanceof Error ? err.message : "Unknown error" },
          httpStatusForTrpcError(err)
        );
      }
    }

    // The RAW door (Raycast and every hub-rest-client graph caller): the text /
    // url this graph was made from is staged as a capture source BEFORE the
    // submit, so the receipt names it (`data.sourceDocumentIds`). `rawSource`
    // stays as the reviewer's bounded copy. No room is minted by this door; a
    // session the caller OWNS files the source into it.
    const graphRawText = rawSource?.success
      ? rawSource.data.rawText?.trim()
        ? rawSource.data.rawText
        : undefined
      : undefined;
    const graphRawUrl = rawSource?.success
      ? rawSource.data.sourceUrl
      : undefined;
    // The staged source is a document written in the graph's space before the
    // graph is filed. A key's grant bounds it as `document.create` there, as
    // it bounds every other document write (issue 314a6554 sibling).
    if (graphRawText || graphRawUrl) {
      const denial = await grantWriteDenial({
        subjectType: "document",
        action: "create",
        workspaceId: workspaceId ?? null,
      });
      if (denial) return c.json({ error: denial }, 403);
    }
    const graphSources =
      graphRawText || graphRawUrl
        ? await stageCaptureSources({
            database: db,
            userId,
            workspaceId: workspaceId ?? null,
            sessionId:
              (c.get("sessionId") as string | undefined) ??
              graphSessionId ??
              null,
            door: "capture.graph",
            source: {
              ...(graphRawText ? { text: graphRawText } : {}),
              ...(graphRawUrl ? { url: graphRawUrl } : {}),
            },
          })
        : null;

    try {
      // The within-batch dedup, persisted-entity dedup, operations build, and
      // event-backed proposal all live in the shared core so in-process
      // producers (Cal.com webhook/backfill) go through the SAME door path.
      const result = await submitCaptureGraph({
        ...(graphSources?.sourceDocumentIds.length
          ? { sourceDocumentIds: graphSources.sourceDocumentIds }
          : {}),
        userId,
        ...(graphAgentUserId ? { agentUserId: graphAgentUserId } : {}),
        workspaceId,
        ...(body.projectId ? { projectId: body.projectId } : {}),
        ...(body.source ? { source: body.source as GraphWriteSource } : {}),
        ...(body.sourceMessageId
          ? { sourceMessageId: body.sourceMessageId }
          : {}),
        ...(graphSessionId ? { sessionId: graphSessionId } : {}),
        ...(rawSource?.success ? { rawSource: rawSource.data } : {}),
        entities: body.entities,
        relations,
        bindings,
        ...(planStepCount > 0
          ? {
              plan: planArrays as unknown as NonNullable<
                Parameters<typeof submitCaptureGraph>[0]["plan"]
              >,
            }
          : {}),
        // Caller-supplied summary wins (it is the precise one). When absent,
        // derive a narrative from the provenance the caller DID send rather
        // than dropping straight to the core's entity-count fallback.
        summary:
          body.summary ??
          buildCaptureNarrativeSummary({
            sourceLabel: "Capture",
            subject: rawSource?.success ? rawSource.data.label : undefined,
            instruction: rawSource?.success
              ? rawSource.data.rawText
              : undefined,
            sourceUrl: rawSource?.success
              ? rawSource.data.sourceUrl
              : undefined,
          }),
      });
      logger.info(
        {
          userId,
          workspaceId,
          entityCount: result.entityCount,
          relationCount: result.relationCount,
          proposalId: result.proposalId,
        },
        "POST /capture/graph"
      );
      return c.json({
        ...result,
        // What the raw door kept — a failure is named, never only logged.
        ...(graphSources
          ? {
              sourceIntake: {
                sourceDocumentIds: graphSources.sourceDocumentIds,
                ...(graphSources.errors.length
                  ? { errors: graphSources.errors }
                  : {}),
              },
            }
          : {}),
      });
    } catch (err) {
      // Missing-required-property preflight rejection → 400 (client input fault),
      // message preserved. Nothing was queued.
      if (err instanceof CaptureGraphValidationError) {
        return c.json(
          {
            error: err.message,
            ...(err.planProblems.length
              ? { planProblems: err.planProblems }
              : {}),
          },
          400
        );
      }
      // A key limited to spaces filed a plan step outside them: refused at
      // filing, naming the step and its failure class. Nothing was filed.
      if (err instanceof FencedPlanStepError) {
        return c.json(
          { error: err.message, errorClass: err.errorClass, step: err.step },
          403
        );
      }
      // An agent-mode plan that auto-applied and did NOT apply whole: every
      // step that landed was compensated; the receipt row is approval_failed.
      if (err instanceof CompositePlanApplyError) {
        return c.json(
          {
            error: err.message,
            steps: err.steps,
            compensation: err.compensation,
          },
          422
        );
      }
      logger.error({ err, userId }, "POST /capture/graph failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });
}
