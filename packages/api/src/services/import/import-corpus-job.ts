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
 * do), keyed by the job id so a line is never posted twice. A notice is
 * best-effort: one that cannot post never fails the import. The proposal
 * itself carries the session id (`createEventBackedProposal`), which is how a
 * session lists the proposals it filed.
 */

import { createLogger } from "@synap-core/core";
import type {
  ImportCorpusJobMeta,
  ImportCorpusPayload,
  ImportCorpusResult,
} from "@synap/jobs/workers/import-corpus-worker.js";

const logger = createLogger({ module: "import-corpus-job" });

/** Characters of an error message carried into the room. */
const ERROR_TEXT_CAP = 300;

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
}

export interface ImportCorpusJobDeps {
  analyze?: (p: ImportCorpusPayload) => Promise<ImportCorpusAnalyzeResult>;
  notice?: (
    sessionId: string | null,
    content: string,
    key: string
  ) => Promise<void>;
}

async function analyzeWithOrchestrator(
  p: ImportCorpusPayload
): Promise<ImportCorpusAnalyzeResult> {
  const { ImportOrchestrator } = await import("../import-orchestrator.js");
  // `p.sessionId` — the run room ensured before enqueue. Absent on a job
  // queued before the field existed: analyzeLarge then resolves (mints) a
  // session itself, as it always did.
  return (await new ImportOrchestrator({
    workspaceId: p.workspaceId,
    userId: p.userId,
    // Only the acting agent rides: analyzeLarge reads it to attribute the
    // proposal it files (null for a human caller).
    trpcCtx: { agentUserId: p.agentUserId ?? null },
    sessionId: p.sessionId ?? null,
  }).analyzeLarge({
    source: p.source as never,
    items: p.items,
    sessionId: p.sessionId ?? null,
    // The caller's opt-in, carried by the job (deterministic when absent).
    ...(p.aiStructure === true ? { aiStructure: true } : {}),
  })) as ImportCorpusAnalyzeResult;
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

function files(n: number): string {
  return `${n} file${n === 1 ? "" : "s"}`;
}

function finishedLine(res: ImportCorpusAnalyzeResult, total: number): string {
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
  return `Import finished: ${read}${lost}. The result is waiting for your review.`;
}

export async function runImportCorpusJob(
  p: ImportCorpusPayload,
  meta: ImportCorpusJobMeta,
  deps: ImportCorpusJobDeps = {}
): Promise<ImportCorpusResult> {
  const analyze = deps.analyze ?? analyzeWithOrchestrator;
  const notice = deps.notice ?? roomNotice;
  const total = p.items?.length ?? 0;
  const key = `import-corpus:${meta.jobId}`;

  await notice(
    p.sessionId ?? null,
    `Import started: ${files(total)} from ${p.source}.`,
    `${key}:started`
  );

  let res: ImportCorpusAnalyzeResult;
  try {
    res = await analyze(p);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await notice(
      p.sessionId ?? null,
      `Import did not finish: ${message.slice(0, ERROR_TEXT_CAP)}`,
      `${key}:failed`
    );
    // Rethrown: pg-boss fails the job, and the poller reads `failed`.
    throw err;
  }

  await notice(
    res.sessionId ?? p.sessionId ?? null,
    finishedLine(res, total),
    `${key}:finished`
  );

  // Project the orchestrator's own numbers into the queue's OUTPUT contract
  // (ImportCorpusResult). pg-boss persists whatever the worker resolves to as
  // the job `output`, which is what GET /import/corpus-job/:jobId reads.
  // Only a PROJECTION travels: the full return carries every operation of
  // the graph, which belongs on the proposal, not in the job row. No count is
  // recomputed here.
  return {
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
  };
}
