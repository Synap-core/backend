/**
 * The `import-corpus` job's handler (filled into the @synap/jobs slot at boot,
 * apps/api/src/process-role/background-starters.ts): runs
 * `ImportOrchestrator.analyzeLarge` on the queued corpus, which files ONE
 * governed import.graph proposal on the run session, and projects its result
 * into the queue's OUTPUT contract (`ImportCorpusResult`).
 *
 * The run session is the import's room, ensured before enqueue. The job says
 * in it when the run starts, when it finishes and when it fails, through the
 * pod's one room-notice door (`postSessionNotice`, as box runs and hosted verbs
 * do), keyed by the job id so a line is never posted twice. A failure posts a
 * plain line naming the job; the error itself goes to the log. A notice is
 * best-effort: one that cannot post never fails the import. The proposal
 * itself carries the session id (`createEventBackedProposal`), which is how a
 * session lists the proposals it filed.
 *
 * The run is READABLE ON ITS SESSION (intake waves 3+6): the job writes where
 * it stands into the run manifest (`metadata.run.progress`: running, files
 * structured of the total, the chunk it is on → finished or failed) and
 * what it produced (`metadata.run.result`: the same projection pg-boss keeps
 * as the job output), through the manifest's one writer. It moves the run's
 * stage to `structure` when it starts (`run-stage.ts`); filing the proposal
 * moves it to `review`. Each write is best-effort: one that fails is logged
 * and never fails the import; the job output stays the poll's answer.
 */

import { createLogger } from "@synap-core/core";
import {
  describeReimport,
  type ReimportSummary,
} from "../../import/import-stable-identity.js";
import type {
  RunProgress,
  RunResult,
} from "../intake/record-session-run-manifest.js";
import type { ImportStageKey } from "./import-playbook.js";
import type { markRunReplaced } from "./run-replaced.js";
import type {
  ImportCorpusJobMeta,
  ImportCorpusPayload,
  ImportCorpusResult,
} from "@synap/jobs/workers/import-corpus-worker.js";

const logger = createLogger({ module: "import-corpus-job" });

/** The part of analyzeLarge's return this job reads. */
export interface ImportCorpusAnalyzeResult {
  proposalId?: string | null;
  workspaceId?: string | null;
  sessionId?: string | null;
  deduplicated?: boolean;
  quality?: {
    score?: number;
    counts?: { filesProcessed?: number; filesFailed?: number };
    findings?: Array<{ id?: string; severity: string; message: string }>;
  };
  /** A re-run of a source root (`import-stable-identity.ts`). */
  reimport?: ReimportSummary;
  /** The earlier pending proposals of the same root this run replaced. */
  superseded?: string[];
}

/** What the job learns while the analyze runs (the deep path's chunks). */
export interface ImportCorpusAnalyzeHooks {
  onChunk?: (c: {
    chunk: number;
    chunks: number;
    itemsProcessed: number;
    itemsFailed: number;
  }) => Promise<void>;
}

export interface ImportCorpusJobDeps {
  analyze?: (
    p: ImportCorpusPayload,
    hooks?: ImportCorpusAnalyzeHooks
  ) => Promise<ImportCorpusAnalyzeResult>;
  /** Write the run's progress / result onto its session (test seam). */
  recordRun?: (
    sessionId: string | null,
    userId: string,
    patch: { progress?: RunProgress; result?: RunResult }
  ) => Promise<void>;
  /** Move the run's stage (test seam). */
  moveStage?: (
    sessionId: string | null,
    userId: string,
    toStage: ImportStageKey
  ) => Promise<void>;
  /** Is the queuing key still active (not revoked, not expired)? */
  keyActive?: (apiKeyId: string) => Promise<boolean>;
  /** The run session a proposal was filed in (test seam). */
  proposalSession?: (proposalId: string) => Promise<string | null>;
  /** Records where a run's work went (`metadata.run.replacedBy`). */
  markReplaced?: typeof markRunReplaced;
  /** Close the run session through the one close door (test seam). */
  closeRun?: (
    sessionId: string,
    userId: string,
    summary: string
  ) => Promise<void>;
  notice?: (
    sessionId: string | null,
    content: string,
    key: string
  ) => Promise<void>;
}

async function analyzeWithOrchestrator(
  p: ImportCorpusPayload,
  hooks: ImportCorpusAnalyzeHooks = {}
): Promise<ImportCorpusAnalyzeResult> {
  const { ImportOrchestrator } = await import("../import-orchestrator.js");
  const { runForPerson } = await import("../../access/person-grant.js");
  // `p.sessionId` — the run room ensured before enqueue. Absent on a job
  // queued before the field existed: analyzeLarge then resolves (mints) a
  // session itself, as it always did. `p.grant` — the queuing key's grant:
  // the run reads and files under it, so the key fence holds in the worker.
  return (await runForPerson(p.userId, p.grant, () =>
    new ImportOrchestrator({
      workspaceId: p.workspaceId,
      userId: p.userId,
      // Only the acting agent rides: analyzeLarge reads it to attribute the
      // proposal it files (null for a human caller).
      trpcCtx: { agentUserId: p.agentUserId ?? null },
      sessionId: p.sessionId ?? null,
    }).analyzeLarge(
      {
        source: p.source as never,
        items: p.items,
        sessionId: p.sessionId ?? null,
        // The caller's opt-in, carried by the job (deterministic when absent).
        ...(p.aiStructure === true ? { aiStructure: true } : {}),
        // ...and the engine it asked for (the default when absent).
        ...(p.engine ? { engine: p.engine } : {}),
        // The source root's stable identity (wave 2); absent on older jobs.
        ...(p.sourceRootId ? { sourceRootId: p.sourceRootId } : {}),
      },
      hooks.onChunk ? { onChunk: hooks.onChunk } : undefined
    )
  )) as ImportCorpusAnalyzeResult;
}

/** The run's progress / result, through the manifest's one writer. */
async function recordRunOnSession(
  sessionId: string | null,
  userId: string,
  patch: { progress?: RunProgress; result?: RunResult }
): Promise<void> {
  if (!sessionId) return;
  try {
    const { recordSessionRunManifest } =
      await import("../intake/record-session-run-manifest.js");
    await recordSessionRunManifest({ sessionId, userId, patch });
  } catch (err) {
    logger.warn({ err, sessionId }, "import corpus: run progress not recorded");
  }
}

async function moveRunStage(
  sessionId: string | null,
  userId: string,
  toStage: ImportStageKey
): Promise<void> {
  if (!sessionId) return;
  const { moveImportRunStage } = await import("./run-stage.js");
  await moveImportRunStage({ sessionId, userId, toStage });
}

/** The key row's own state: active, not revoked, not expired. */
async function keyIsActive(apiKeyId: string): Promise<boolean> {
  const { db, apiKeys, eq } = await import("@synap/database");
  const [row] = await db
    .select({
      isActive: apiKeys.isActive,
      revokedAt: apiKeys.revokedAt,
      expiresAt: apiKeys.expiresAt,
    })
    .from(apiKeys)
    .where(eq(apiKeys.id, apiKeyId))
    .limit(1);
  return Boolean(
    row &&
    row.isActive &&
    !row.revokedAt &&
    (!row.expiresAt || row.expiresAt.getTime() > Date.now())
  );
}

/**
 * Why this job must not run, or null. A job an AGENT queued carries its
 * key's grant (every door sends it since wave 1): one without is from before,
 * and would file unfenced, so it is refused. A job whose key has since been
 * revoked or has expired is refused too. A person's own job (no agent) runs
 * as before: with the grant of the key that queued it, or none for a
 * signed-in person.
 */
async function refusalOf(
  p: ImportCorpusPayload,
  keyActive: (apiKeyId: string) => Promise<boolean>
): Promise<string | null> {
  if (p.agentUserId && !p.grant)
    return "it was queued by an agent before imports carried the key's grant, so its limits cannot be checked: queue it again";
  if (p.grant && p.apiKeyId && !(await keyActive(p.apiKeyId)))
    return "the key that queued it is no longer active";
  return null;
}

/** One room line in the run session; never fails the run. */
async function roomNotice(
  sessionId: string | null,
  content: string,
  key: string
): Promise<void> {
  if (!sessionId) return;
  try {
    const { postSessionNotice } =
      await import("../agent-dispatch/binding-call.js");
    await postSessionNotice(sessionId, content, key);
  } catch (err) {
    logger.warn({ err, sessionId }, "import corpus: room notice not posted");
  }
}

/** The run session a proposal was filed in; null when unreadable. */
async function proposalSessionOf(proposalId: string): Promise<string | null> {
  try {
    const { db, proposals, eq } = await import("@synap/database");
    const [row] = await db
      .select({ sessionId: proposals.sessionId })
      .from(proposals)
      .where(eq(proposals.id, proposalId))
      .limit(1);
    return row?.sessionId ?? null;
  } catch (err) {
    logger.warn({ err, proposalId }, "import corpus: proposal session unread");
    return null;
  }
}

/** The one close door; a close that fails is logged, never fails the run. */
async function closeRunSession(
  sessionId: string,
  userId: string,
  summary: string
): Promise<void> {
  try {
    const { completeFocusSession } =
      await import("../focus-sessions/complete-session.js");
    await completeFocusSession({ sessionId, userId, summary });
  } catch (err) {
    logger.warn({ err, sessionId }, "import corpus: run session not closed");
  }
}

function files(n: number): string {
  return `${n} file${n === 1 ? "" : "s"}`;
}

function finishedLine(res: ImportCorpusAnalyzeResult, total: number): string {
  if (!res.proposalId && res.reimport) {
    const rest = describeReimport(res.reimport);
    return `Import finished: nothing changed since the last import that can be applied (${files(res.reimport.files)} read${rest ? `: ${rest}` : ""}).`;
  }
  if (!res.proposalId) return "Import finished: nothing to propose.";
  if (res.deduplicated) {
    return "Import finished: this same import was already proposed, so no second proposal was filed.";
  }
  const processed = res.quality?.counts?.filesProcessed;
  const failed = res.quality?.counts?.filesFailed;
  const read =
    typeof processed === "number"
      ? `${processed} of ${files(total)} structured`
      : `${files(total)} read`;
  const lost =
    typeof failed === "number" && failed > 0
      ? `; ${files(failed)} could not be structured`
      : "";
  const replaced = res.superseded?.length
    ? ` It replaces the earlier import of these files that was still waiting (${res.superseded.length === 1 ? `proposal ${res.superseded[0]}` : `proposals ${res.superseded.join(", ")}`}).`
    : "";
  return `Import finished: ${read}${lost}. The result is waiting for your review.${replaced}`;
}

/**
 * The words of a REFUSAL a person can act on (the run's items need a home, a
 * workspace outside the key's grant): a `FORBIDDEN` or `BAD_REQUEST` the
 * import doors throw with a message written for them. `null` for any other
 * failure, whose text can carry database or internal detail and stays in the
 * pod's log. Pure.
 */
export function actionableRefusalOf(err: unknown): string | null {
  const e = err as { name?: unknown; code?: unknown; message?: unknown } | null;
  if (!e || e.name !== "TRPCError") return null;
  if (e.code !== "FORBIDDEN" && e.code !== "BAD_REQUEST") return null;
  return typeof e.message === "string" && e.message.trim()
    ? e.message.trim().slice(0, 1000)
    : null;
}

export async function runImportCorpusJob(
  p: ImportCorpusPayload,
  meta: ImportCorpusJobMeta,
  deps: ImportCorpusJobDeps = {}
): Promise<ImportCorpusResult> {
  const analyze = deps.analyze ?? analyzeWithOrchestrator;
  const notice = deps.notice ?? roomNotice;
  const recordRun = deps.recordRun ?? recordRunOnSession;
  const moveStage = deps.moveStage ?? moveRunStage;
  const closeRun = deps.closeRun ?? closeRunSession;
  const total = p.items?.length ?? 0;
  const key = `import-corpus:${meta.jobId}`;
  const progress = (
    state: RunProgress["state"],
    counts: Partial<
      Pick<
        RunProgress,
        "filesProcessed" | "filesFailed" | "chunk" | "chunks" | "reason"
      >
    > = {}
  ): RunProgress => ({
    state,
    jobId: meta.jobId,
    filesTotal: total,
    filesProcessed: counts.filesProcessed ?? null,
    filesFailed: counts.filesFailed ?? null,
    ...(counts.chunk !== undefined && counts.chunks !== undefined
      ? { chunk: counts.chunk, chunks: counts.chunks }
      : {}),
    ...(counts.reason ? { reason: counts.reason } : {}),
    updatedAt: new Date().toISOString(),
  });

  const refusal = await refusalOf(p, deps.keyActive ?? keyIsActive);
  if (refusal) {
    await notice(
      p.sessionId ?? null,
      `Import refused (job ${meta.jobId}): ${refusal}.`,
      `${key}:refused`
    );
    await recordRun(p.sessionId ?? null, p.userId, {
      progress: progress("failed"),
    });
    // pg-boss fails the job with this reason; nothing was filed.
    throw new Error(`Import corpus job refused: ${refusal}.`);
  }

  await notice(
    p.sessionId ?? null,
    `Import started: ${files(total)} from ${p.source}.`,
    `${key}:started`
  );
  await recordRun(p.sessionId ?? null, p.userId, {
    progress: progress("running"),
  });
  await moveStage(p.sessionId ?? null, p.userId, "structure");

  let res: ImportCorpusAnalyzeResult;
  try {
    res = await analyze(p, {
      onChunk: (c) =>
        recordRun(p.sessionId ?? null, p.userId, {
          progress: progress("running", {
            filesProcessed: c.itemsProcessed,
            filesFailed: c.itemsFailed,
            chunk: c.chunk,
            chunks: c.chunks,
          }),
        }),
    });
  } catch (err) {
    // The error itself stays in the log: its text can carry database or
    // internal detail that does not belong in the room.
    logger.error(
      { err, jobId: meta.jobId, sessionId: p.sessionId ?? null },
      "import corpus: run failed"
    );
    // A refusal the person can act on is said where they look (the room and
    // the poll's progress); any other cause stays in the pod's log.
    const refused = actionableRefusalOf(err);
    await notice(
      p.sessionId ?? null,
      refused
        ? `Import refused (job ${meta.jobId}): ${refused}`
        : `Import did not finish (job ${meta.jobId}); the reason is in the pod's log.`,
      `${key}:failed`
    );
    await recordRun(p.sessionId ?? null, p.userId, {
      progress: progress("failed", refused ? { reason: refused } : {}),
    });
    // Rethrown: pg-boss fails the job, and the poller reads `failed`.
    throw err;
  }

  const runSessionId = res.sessionId ?? p.sessionId ?? null;
  await notice(runSessionId, finishedLine(res, total), `${key}:finished`);

  // Project the orchestrator's own numbers into the queue's OUTPUT contract
  // (ImportCorpusResult). pg-boss persists whatever the worker resolves to as
  // the job `output`, which is what GET /import/corpus-job/:jobId reads.
  // Only a PROJECTION travels: the full return carries every operation of
  // the graph, which belongs on the proposal, not in the job row. No count is
  // recomputed here.
  const output: ImportCorpusResult = {
    proposalId: res.proposalId ?? null,
    workspaceId: res.workspaceId ?? null,
    ...(typeof res.quality?.counts?.filesProcessed === "number"
      ? { filesProcessed: res.quality.counts.filesProcessed }
      : {}),
    ...(typeof res.quality?.counts?.filesFailed === "number"
      ? { filesFailed: res.quality.counts.filesFailed }
      : {}),
    ...(typeof res.quality?.score === "number"
      ? { qualityScore: res.quality.score }
      : {}),
    findings: (res.quality?.findings ?? [])
      .filter((f) => f.severity === "warn" || f.severity === "blocker")
      .slice(0, 8)
      .map((f) => ({
        id: f.id,
        severity: f.severity,
        message: f.message,
      })),
    ...(res.reimport
      ? { reimport: res.reimport as unknown as Record<string, unknown> }
      : {}),
    ...(res.deduplicated ? { deduplicated: true as const } : {}),
  };
  // The same projection on the run session, where the run page reads it.
  await recordRun(res.sessionId ?? p.sessionId ?? null, p.userId, {
    progress: progress("finished", {
      ...(output.filesProcessed !== undefined
        ? { filesProcessed: output.filesProcessed }
        : {}),
      ...(output.filesFailed !== undefined
        ? { filesFailed: output.filesFailed }
        : {}),
    }),
    result: { ...output },
  });
  // A re-run with nothing to file: its run is done (its result, `reimport`
  // included, is on the run), not left hanging with a room that says nothing
  // happened.
  if (!res.proposalId && res.reimport && runSessionId) {
    await closeRun(runSessionId, p.userId, finishedLine(res, total));
  }
  // The same import already waits for review in ANOTHER run: this run filed
  // nothing and has nothing left to do. It closes, naming that run, instead
  // of staying at "Structure" forever (finding 69ba4898).
  if (res.deduplicated && res.proposalId && runSessionId) {
    const owner = await (deps.proposalSession ?? proposalSessionOf)(
      res.proposalId
    );
    if (owner && owner !== runSessionId) {
      // Where the work is, for the run's next move (finding 9ac8772b).
      const markReplaced =
        deps.markReplaced ??
        (await import("./run-replaced.js")).markRunReplaced;
      await markReplaced({
        sessionId: runSessionId,
        userId: p.userId,
        replacedBy: { sessionId: owner, reason: "deduplicated" },
      });
      await closeRun(
        runSessionId,
        p.userId,
        `Import finished: this same import already waits for review in run ${owner}; nothing new was filed here.`
      );
    }
  }
  return output;
}
