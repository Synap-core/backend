/**
 * Import Corpus Worker (large background import)
 *
 * Runs a large prose/CSV corpus import as a background pg-boss job instead of
 * synchronously inside the tRPC request. The actual structuring work lives in
 * `ImportOrchestrator.analyzeLarge` (in @synap/api), which produces ONE governed
 * `import.graph` PROPOSAL — never a direct write.
 *
 * Inversion of Control: the one-way `api → jobs` dependency means jobs MUST NOT
 * import @synap/api. So this module owns the QUEUE + a handler SLOT; the api
 * layer fills the slot at boot (see apps/api/src/index.ts → registerAllWorkers).
 * The worker just invokes whatever handler was registered.
 *
 * Queue: "import-corpus". A long, non-idempotent walk: created with
 * retryLimit 0 and its own expiry (LONG_WALK_QUEUES in ./index.ts), and every
 * send sets both too, so a run still executing is never redelivered. A manual
 * re-run of the same corpus lands on the first run's pending proposal through
 * the import.graph content key (`findPriorImportGraphProposal`) when it yields
 * the same graph: always on the deterministic default; on the AI path only if
 * the model returns the same entities.
 */

import type PgBoss from "pg-boss";
import type { KeyGrant } from "@synap/database";
import { createLogger } from "@synap-core/core";

const logger = createLogger({ module: "import-corpus-worker" });

export const IMPORT_CORPUS_QUEUE = "import-corpus";

/**
 * How long one run may hold the queue before pg-boss expires it (it is never
 * retried). pg-boss's 15-minute default expired a long analyze while it still
 * ran and redelivered it, so the same corpus was structured twice at once.
 * Four hours, like the store-first import, covers a corpus at the schema's
 * ceiling (4,000 items) on the chunked AI path.
 */
export const IMPORT_CORPUS_EXPIRE_SECONDS = 4 * 60 * 60;

/**
 * The send options every enqueue of this queue passes: no retry, its own
 * expiry. The queue policy says the same (index.ts), and pg-boss reads a
 * job's own options first, so a send that sets them holds even where the
 * queue policy has not been updated yet.
 */
export const IMPORT_CORPUS_SEND_OPTIONS = {
  retryLimit: 0,
  expireInSeconds: IMPORT_CORPUS_EXPIRE_SECONDS,
} as const;

export interface ImportCorpusPayload {
  userId: string;
  workspaceId: string;
  source: string;
  /** `workspaceId`: the space the caller named for this item, if any. */
  items: Array<{ path: string; content: string; workspaceId?: string }>;
  /**
   * The grant of the key that queued the corpus, when it was a key: the run
   * files the import under it, so a key limited to spaces is fenced in the
   * worker exactly as at `/import/analyze`. Absent for a signed-in person and
   * for jobs queued before the field existed (run with no key grant).
   */
  grant?: KeyGrant;
  /**
   * The key that queued the corpus (with `grant`): the run re-checks it is
   * still active before it files anything, and refuses otherwise.
   */
  apiKeyId?: string;
  /**
   * The run session the corpus belongs to, ensured BEFORE enqueue so a queued
   * job is findable by its session (the session cancel door stops queued jobs
   * whose data names it). Optional: jobs enqueued before this field existed
   * carry none, and the handler then resolves a session itself.
   */
  sessionId?: string | null;
  /**
   * Opt in to the AI read of the corpus (deep structuring). Absent or false ⇒
   * deterministic — the import default. A job queued before the field existed
   * carries none and runs deterministic too.
   */
  aiStructure?: boolean;
  /**
   * How the deep read draws records out of prose (`units`: segment first,
   * plan 4ad38d8f). Absent: the default engine, as on every older job.
   */
  engine?: "draw" | "units";
  /**
   * The acting AGENT when an agent key queued the corpus — attributes the
   * import.graph proposal the run files (`agentUserId`). Absent for a human
   * caller and for jobs queued before the field existed: unattributed, as before.
   */
  agentUserId?: string | null;
  /**
   * The source root the corpus comes from, the same on every run of it: the
   * analyze keys each file by it (`import-stable-identity.ts` in the api).
   * Absent on jobs queued before the field existed: no key, as before.
   */
  sourceRootId?: string;
}

/**
 * A single quality finding carried out of the run (severity + message), so the
 * poller can say WHY files were dropped instead of only that they were.
 */
export interface ImportCorpusFinding {
  id?: string;
  severity: string;
  message: string;
}

/**
 * What the corpus run reports back — a PROJECTION of
 * `ImportOrchestrator.analyzeLarge`'s return value, small enough to store as the
 * pg-boss job `output` (the full return carries every operation of a 300-file
 * graph; that belongs on the proposal, not in the job row).
 *
 * Owned HERE and not imported from @synap/api for the same reason
 * `ImportCorpusPayload` is: the api → jobs dependency is one-way. This type is
 * the queue's OUTPUT contract exactly as `ImportCorpusPayload` is its INPUT
 * contract; the api layer fills it at boot from the orchestrator's own
 * `quality.counts` — no numbers are recomputed here.
 *
 * WHY it exists: the handler's result used to be discarded, so
 * `GET /import/corpus-job/:jobId` could only report `state: "completed"`. A run
 * that structured 1 of 3 files and recorded `filesFailed: 2` on the proposal
 * reported success to the CLI. (Files fail mostly on the 8000-char `text` cap
 * enforced at both structure doors — routers/capture.ts and the IS
 * routes/structure.ts. Making that VISIBLE is this contract's whole job.)
 */
export interface ImportCorpusResult {
  /** The governed import.graph proposal this run produced, if any. */
  proposalId: string | null;
  workspaceId: string | null;
  /** From `quality.counts` — undefined when the report did not compute them. */
  filesProcessed?: number;
  filesFailed?: number;
  /** 0–100 composite from the quality report. */
  qualityScore?: number;
  /** warn/blocker findings only, capped — they name the cause. */
  findings?: ImportCorpusFinding[];
  /**
   * A re-run of a source root: what it updates, leaves unchanged, could not
   * apply, moved, and the files gone since the last run (the api's
   * `ReimportSummary`). Absent when the run named no source root.
   */
  reimport?: Record<string, unknown>;
  /**
   * True when this run filed nothing because the same read already waits
   * for review: `proposalId` is that earlier proposal, and no file was read
   * again (so no counts). Absent otherwise (finding 55b4b295: the CLI could
   * not tell this from a pod that reports no counts, and warned).
   */
  deduplicated?: true;
}

/** What the worker knows about the delivery besides its payload. */
export interface ImportCorpusJobMeta {
  /** The pg-boss job id: keys the run's room notices, one per job. */
  jobId: string;
}

type Handler = (
  p: ImportCorpusPayload,
  meta: ImportCorpusJobMeta
) => Promise<ImportCorpusResult | void>;

/**
 * Module-level handler slot. Filled by the api layer at boot via
 * `registerImportCorpusHandler` — jobs never imports the orchestrator itself.
 */
let handler: Handler | null = null;

export function registerImportCorpusHandler(fn: Handler): void {
  handler = fn;
}

/**
 * Runs the registered handler and RETURNS its result.
 *
 * The return value matters: pg-boss stores whatever the work callback resolves
 * to as the job's `output` column (manager.js → `complete(name, ids, result)`),
 * which is what `GET /import/corpus-job/:jobId` reads back. Discarding it — as
 * this function used to — made a partially-failed import indistinguishable from
 * a clean one at every downstream door.
 */
export async function handleImportCorpus(
  job: PgBoss.Job<ImportCorpusPayload>
): Promise<ImportCorpusResult | null> {
  const startedAt = Date.now();
  const { workspaceId, userId, source, items } = job.data;

  logger.info(
    { workspaceId, userId, source, total: items?.length ?? 0 },
    "Starting corpus import"
  );

  if (!handler) {
    throw new Error("import-corpus handler not registered");
  }

  try {
    const result = (await handler(job.data, { jobId: job.id })) ?? null;
    logger.info(
      {
        source,
        status: "completed",
        durationMs: Date.now() - startedAt,
        workspaceId,
        total: items?.length ?? 0,
        proposalId: result?.proposalId ?? null,
        filesProcessed: result?.filesProcessed ?? null,
        filesFailed: result?.filesFailed ?? null,
      },
      "Corpus import telemetry"
    );
    return result;
  } catch (err) {
    logger.error({ err, workspaceId, userId, source }, "Corpus import failed");
    throw err;
  }
}
