/**
 * Guarded write requests: a write that timed out answers `pending`, and its
 * retry never writes twice (reports 8bbb8f15, 4b96ded2, a6bce662; plan
 * "Writes that answer a timeout after they committed", pod document 7684aee5,
 * section A).
 *
 * WHY: the pod's request guard answered 503 after 30 s without cancelling the
 * work, so the write committed anyway, and the control plane cut its hop at
 * 20 s, before the pod had answered at all. The caller saw "timed out",
 * retried, and the write landed twice.
 *
 * THE RULE (decision A1 35237861): NO ANSWER DELIVERED MEANS NOT DONE YET.
 *  - A call with no key collapses into an earlier identical one ONLY while
 *    that one still runs (answered "in progress", decision A2 893fe259: 409 on
 *    Hub REST) or while its answer was never delivered (the retry gets it).
 *    A delivered write is never collapsed: two deliberate identical writes
 *    stay two.
 *  - An explicit key (the Hub `Idempotency-Key` header, or ONE undeclared
 *    `idempotencyKey` argument any MCP write tool takes, `define-tool.ts`)
 *    keeps Stripe's semantics: its first answer replays for 24 hours, and the
 *    same key with another request is refused, never run.
 *  - A write still running when its request's budget ends (the guard's
 *    timeout, or the caller's `X-Synap-Deadline-Ms`, `hub-request-guard.ts`)
 *    answers `pending` with an `operationId` (decision A2: 202 on Hub REST),
 *    keeps running, and stores its answer; `GET /operations/:id` and
 *    `synap_get_operation` read it, and the retry replays it.
 *  - A caller that hung up before the answer (the request's abort signal) did
 *    not get it either: the answer is kept for its retry the same way.
 *
 * COST SCALES WITH THE PROBLEM: the "running" marker lives in this process's
 * memory; a database row (`write_receipts`, 0531 + 0543) is written only for a
 * request that answered `pending`, whose caller hung up, or that carries an
 * explicit key. The normal path writes nothing and reads one row by its
 * unique index (`probeWriteReceipt`). One API process today: several would
 * need the marker in the database (named risk of the plan).
 *
 * A FAILED LOOKUP IS NOT "NO PRIOR WRITE": an external send (a capability run)
 * refuses and says nothing was sent; any other write runs and is counted
 * ({@link writeRequestDegradedCount}).
 *
 * GOVERNANCE IS UNCHANGED: the work is the door itself (`checkPermissionOrPropose`
 * inside it); a replay returns the first answer, `proposed` included.
 *
 * WHICH DOORS (scope of the first PR, decision 282d5fa5): capture and
 * capability runs, on both doors ({@link GUARDED_MCP_WRITE_TOOLS},
 * {@link GUARDED_HUB_WRITE_ROUTES}). Every other write door is allowlisted
 * with its reason in `__tripwires__/write-request-doors.allowlist.json`
 * and moves here in the next PR; its own dedup stays until then.
 */

import { randomUUID } from "node:crypto";
import { createLogger } from "@synap-core/core";
import { currentWriteBudget } from "../../middleware/hub-request-guard.js";
import {
  claimWriteReceipt,
  completeWriteReceipt,
  explicitKeyHeldByAnotherRequest,
  probeWriteReceipt,
  readWriteOperation,
  recordWriteOperation,
  releaseWriteReceipt,
  settleWriteOperation,
  WRITE_RECEIPT_EXPLICIT_WINDOW_SECONDS,
  type StoredWriteAnswer,
  type WriteAnswer,
  type WriteOperationRead,
  type WriteReceiptKey,
} from "./write-receipts.js";

const logger = createLogger({ module: "write-requests" });

/** The MCP write tools under the wrapper (`routers/mcp/write-receipt.ts`). */
export const GUARDED_MCP_WRITE_TOOLS: ReadonlySet<string> = new Set([
  "synap_capture",
  "synap_run_capability",
]);

/** The MCP tools whose effect leaves the pod: a failed lookup refuses them. */
const EXTERNAL_MCP_WRITE_TOOLS: ReadonlySet<string> = new Set([
  "synap_run_capability",
]);

/**
 * The Hub REST write routes under the wrapper (relative to `/api/hub`,
 * `hub-protocol/_middleware/idempotency.ts`): the twins of the MCP tools.
 */
export const GUARDED_HUB_WRITE_ROUTES: ReadonlyArray<{
  method: "POST";
  path: string;
  external: boolean;
}> = [
  { method: "POST", path: "/capture/graph", external: false },
  { method: "POST", path: "/capture/execute", external: false },
  { method: "POST", path: "/capabilities/execute", external: true },
];

/** True for an MCP write tool under the wrapper. */
export function isGuardedMcpWriteTool(toolName: string): boolean {
  return GUARDED_MCP_WRITE_TOOLS.has(toolName);
}

/** True for an MCP write tool whose effect leaves the pod. */
export function isExternalMcpWriteTool(toolName: string): boolean {
  return EXTERNAL_MCP_WRITE_TOOLS.has(toolName);
}

/**
 * The guarded Hub write route a request hits, or null. `relPath` is relative
 * to the Hub base, without the query.
 */
export function guardedHubWriteRoute(
  method: string,
  relPath: string
): { external: boolean } | null {
  const m = method.toUpperCase();
  const p = relPath.replace(/\/+$/, "") || "/";
  const hit = GUARDED_HUB_WRITE_ROUTES.find(
    (r) => r.method === m && r.path === p
  );
  return hit ? { external: hit.external } : null;
}

// ── The request and its answers ───────────────────────────────────────────

export interface WriteRequest {
  /** The person, `#agent:<id>` (MCP) or `#device:<id>` (Hub) appended. */
  principal: string;
  /** `mcp:<tool>` or `hub:<METHOD> <path>`. */
  door: string;
  /** sha256 of the canonical request (tool arguments, or the body). */
  requestHash: string;
  /** The caller's explicit key, trimmed; absent = keyed by content. */
  explicitKey?: string | null;
  /** The effect leaves the pod: a failed lookup refuses instead of running. */
  external?: boolean;
}

/** Why a guarded write was refused before it ran. */
export type WriteRefusal = "key_reused" | "lookup_failed";

/** How one door turns its answers into the store's and back. */
export interface WriteAnswerCodec<T> {
  /** The answer as kept; `ok` = it succeeded (a 2xx, a non-error reply). */
  store(answer: T): Promise<WriteAnswer & { ok: boolean }>;
  /** The first call's answer, for a call that did not run. */
  replay(stored: StoredWriteAnswer, operationId: string | null): T;
  /** Still running at the end of the budget: read it later by its id. */
  pending(operationId: string): T;
  /** An identical call still runs: ask again. */
  inProgress(operationId: string | null): T;
  /** Refused before it ran: nothing was written. */
  refused(reason: WriteRefusal): T;
}

export interface RunWriteOptions {
  /** When to answer `pending` (epoch ms); default: the request's budget. */
  pendingAt?: number | null;
  /** Aborted when the caller hung up; default: the request's signal. */
  signal?: AbortSignal;
}

// ── The running marker (this process) ─────────────────────────────────────

interface Running {
  operationId: string;
  requestHash: string;
  principal: string;
}

const runningByKey = new Map<string, Running>();
const runningByOperation = new Map<string, Running>();

let degraded = 0;
let lastDegradedWarnAt = 0;

/** How many guarded writes ran without their lookup (the store failed). */
export function writeRequestDegradedCount(): number {
  return degraded;
}

/** Test seam: forget every marker and the counter. */
export function resetWriteRequestsForTests(): void {
  runningByKey.clear();
  runningByOperation.clear();
  degraded = 0;
}

function countDegraded(err: unknown, door: string): void {
  degraded += 1;
  const now = Date.now();
  if (now - lastDegradedWarnAt < 60_000) return;
  lastDegradedWarnAt = now;
  logger.warn(
    { err, door, degraded },
    "guarded write ran without its lookup: the write store failed (a retry may duplicate it)"
  );
}

/** The store key of a request: its explicit key, else its content. */
function receiptKey(req: WriteRequest): WriteReceiptKey {
  const explicit = req.explicitKey?.trim();
  return {
    principal: req.principal,
    door: req.door,
    key: explicit ? explicit : `content:${req.requestHash}`,
    requestHash: req.requestHash,
    windowSeconds: WRITE_RECEIPT_EXPLICIT_WINDOW_SECONDS,
  };
}

const TIMED_OUT: unique symbol = Symbol("write-request-pending");

type Settled<T> = { ok: true; value: T } | { ok: false; error: unknown };

/** The answer of a work that threw, as an operation read reports it. */
function thrownAnswer(): WriteAnswer {
  return {
    status: 500,
    body: JSON.stringify({
      error: "The write failed after it was answered pending.",
      code: "WRITE_FAILED",
    }),
    contentType: "application/json",
  };
}

/**
 * Run one guarded write under the rule above. Answers what `work` answered,
 * or one of `codec`'s answers when the work did not run (replay, in progress,
 * refused) or did not end in time (pending).
 */
export async function runWriteRequest<T>(
  req: WriteRequest,
  work: () => Promise<T>,
  codec: WriteAnswerCodec<T>,
  opts: RunWriteOptions = {}
): Promise<T> {
  const k = receiptKey(req);
  const explicit = k.key !== `content:${req.requestHash}`;
  const memKey = `${k.principal}\u0000${k.door}\u0000${k.key}`;

  // 1. An identical call running in this process: never a second write.
  const live = runningByKey.get(memKey);
  if (live) {
    return live.requestHash === req.requestHash
      ? codec.inProgress(live.operationId)
      : codec.refused("key_reused");
  }

  // Marked BEFORE the first await, so a twin arriving during the lookup
  // below sees it (this is what makes two simultaneous calls one write).
  const operationId = randomUUID();
  const entry: Running = {
    operationId,
    requestHash: req.requestHash,
    principal: k.principal,
  };
  runningByKey.set(memKey, entry);
  runningByOperation.set(operationId, entry);
  const unmark = () => {
    if (runningByKey.get(memKey) === entry) runningByKey.delete(memKey);
    runningByOperation.delete(operationId);
  };

  // 2. What the store says about an earlier call.
  let receiptId: string | null = null;
  try {
    if (explicit) {
      if (await explicitKeyHeldByAnotherRequest(k)) {
        unmark();
        return codec.refused("key_reused");
      }
      const claim = await claimWriteReceipt(
        { ...k, operationId },
        { inFlightWaitMs: 0 }
      );
      if (claim.kind === "replay") {
        unmark();
        return codec.replay(claim.answer, null);
      }
      if (claim.kind === "in_progress") {
        unmark();
        return codec.inProgress(claim.operationId ?? null);
      }
      if (claim.kind === "unguarded") throw new Error("write store failed");
      receiptId = claim.id;
    } else {
      const prior = await probeWriteReceipt(k);
      if (prior.kind === "replay") {
        unmark();
        return codec.replay(prior.answer, prior.operationId);
      }
      if (prior.kind === "in_progress") {
        unmark();
        return codec.inProgress(prior.operationId);
      }
    }
  } catch (err) {
    if (req.external) {
      unmark();
      logger.warn(
        { err, door: k.door },
        "guarded external write refused: its lookup failed, nothing was sent"
      );
      return codec.refused("lookup_failed");
    }
    countDegraded(err, k.door);
  }

  // 3. Run it, racing the request's budget.
  const budget = currentWriteBudget();
  const pendingAt =
    opts.pendingAt !== undefined ? opts.pendingAt : (budget?.pendingAt ?? null);
  const signal = opts.signal ?? budget?.signal;

  let running: Promise<Settled<T>>;
  try {
    running = work().then(
      (value): Settled<T> => ({ ok: true, value }),
      (error: unknown): Settled<T> => ({ ok: false, error })
    );
  } catch (error) {
    running = Promise.resolve<Settled<T>>({ ok: false, error });
  }

  let first: Settled<T> | typeof TIMED_OUT;
  if (pendingAt === null) {
    first = await running;
  } else {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<typeof TIMED_OUT>((resolve) => {
      timer = setTimeout(
        () => resolve(TIMED_OUT),
        Math.max(0, pendingAt - Date.now())
      );
    });
    try {
      first = await Promise.race([running, deadline]);
    } finally {
      clearTimeout(timer);
    }
  }

  if (first !== TIMED_OUT) {
    const settled = first;
    try {
      await settleDelivered(k, receiptId, operationId, settled, codec, signal);
    } finally {
      unmark();
    }
    if (!settled.ok) throw settled.error;
    return settled.value;
  }

  // 4. Pending: the record holds the operation until the work ends.
  const recorded: Promise<string | null> = receiptId
    ? Promise.resolve(receiptId)
    : recordWriteOperation(k, { operationId, status: "writing" }).catch(
        (err: unknown) => {
          countDegraded(err, k.door);
          return null;
        }
      );
  void running
    .then(async (settled) => {
      const id = await recorded;
      const answer = settled.ok
        ? await codec.store(settled.value)
        : { ...thrownAnswer(), ok: false };
      const status = answer.ok ? "written" : "failed";
      const kept: WriteAnswer = {
        status: answer.status,
        body: answer.body,
        contentType: answer.contentType,
      };
      if (id) await settleWriteOperation(id, status, kept);
      else await recordWriteOperation(k, { operationId, status, answer: kept });
      if (!settled.ok) {
        logger.warn(
          { err: settled.error, door: k.door, operationId },
          "guarded write failed after it was answered pending"
        );
      }
    })
    .catch((err: unknown) => countDegraded(err, k.door))
    .finally(unmark);
  await recorded;
  return codec.pending(operationId);
}

/**
 * The work ended in time. Its answer reached the caller, unless the caller
 * hung up: then a content-keyed success is kept for the retry. An explicit
 * key keeps its receipt as before (stored on success, dropped on failure).
 */
async function settleDelivered<T>(
  k: WriteReceiptKey,
  receiptId: string | null,
  operationId: string,
  settled: Settled<T>,
  codec: WriteAnswerCodec<T>,
  signal: AbortSignal | undefined
): Promise<void> {
  try {
    if (receiptId) {
      const answer = settled.ok ? await codec.store(settled.value) : null;
      if (answer?.ok && answer.body !== null) {
        await completeWriteReceipt(receiptId, {
          status: answer.status,
          body: answer.body,
          contentType: answer.contentType,
        });
      } else if (answer?.ok) {
        // An answer the door would not keep (a secret): done, without a body.
        await settleWriteOperation(receiptId, "written", answer);
      } else {
        await releaseWriteReceipt(receiptId);
      }
      return;
    }
    if (!signal?.aborted || !settled.ok) return;
    const answer = await codec.store(settled.value);
    if (!answer.ok) return;
    await recordWriteOperation(k, {
      operationId,
      status: "written",
      answer: {
        status: answer.status,
        body: answer.body,
        contentType: answer.contentType,
      },
    });
  } catch (err) {
    countDegraded(err, k.door);
  }
}

// ── The operation read ────────────────────────────────────────────────────

export type WriteOperationState =
  | { status: "not_found" }
  | { status: "running" }
  | { status: "lost" }
  | { status: "done" | "failed"; answer: StoredWriteAnswer };

/**
 * One operation of this principal: running (in this process, or recorded and
 * not yet ended), done or failed with its answer, lost (its request died
 * before it ended), or not found (another principal's, or expired). A failed
 * read THROWS: never reported as not found.
 */
export async function getWriteOperation(
  principal: string,
  operationId: string
): Promise<WriteOperationState> {
  const live = runningByOperation.get(operationId);
  if (live && live.principal === principal) {
    // Still running here, unless its record already says it ended.
    const read = await readWriteOperation(principal, operationId);
    if (!read.found || read.status === "writing") return { status: "running" };
    return fromRead(read);
  }
  return fromRead(await readWriteOperation(principal, operationId));
}

function fromRead(read: WriteOperationRead): WriteOperationState {
  if (!read.found) return { status: "not_found" };
  if (read.status === "writing")
    return read.lost ? { status: "lost" } : { status: "running" };
  return {
    status: read.status === "written" ? "done" : "failed",
    answer: read.answer ?? { status: 200, body: null, contentType: null },
  };
}
