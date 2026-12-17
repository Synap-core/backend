/**
 * Durable write receipts: a retried write returns the first.
 *
 * WHY (findings 6e63ad4a, 71358e8e, 3cbfd0fa, d2f8e2bf, 7c00a6d3, 26aa479c): a
 * write lands on the pod while the client sees a failure. The client's timeout
 * is 15-30 s shorter than a slow door, or the pod's request timeout answers 503
 * AFTER the handler wrote; the client retries and the write runs twice. The Hub
 * `Idempotency-Key` cache lived in process memory (lost on every restart) and
 * stored an answer only once the first request finished, so a retry sent while
 * the first still ran executed twice; most MCP write tools had no receipt.
 *
 * ONE store for both doors (Hub middleware `_middleware/idempotency.ts`, MCP
 * dispatcher `routers/mcp/write-receipt.ts`), on the claim-before-run pattern
 * of `capability_run_receipts` (execute-capability.ts):
 *   1. CLAIM: `INSERT … ON CONFLICT DO NOTHING RETURNING id` on the unique
 *      (principal, door, key, request_hash). Won → the write runs.
 *   2. Lost → read THAT one row by its unique key (an index probe, never a
 *      scan). `written` → replay its stored answer. `writing` → poll it (short
 *      sleeps) up to `inFlightWaitMs` (10 s), then answer "in progress".
 *   3. COMPLETE on success (the answer is stored), RELEASE (delete) on a
 *      failure, so a client can retry after a real failure: a 4xx/5xx or an
 *      error reply is never replayed.
 *
 * DECISIONS (named so they can be overridden):
 *   - EXPIRY is computed in the database from the row's `created_at` (the claim
 *     time) and the caller's window: an explicit key 24 h, a derived content
 *     hash 10 min (`WRITE_IDEMPOTENCY_WINDOW_MS`). An expired `done` row is
 *     TAKEN OVER (`UPDATE … WHERE` still expired), so a genuinely repeated
 *     identical write after the window runs again. No JS Date is ever bound
 *     into a predicate (postgres.js crashes on it on the pod image:
 *     `write-door-idempotency.ts`).
 *   - A `writing` row older than 15 min is a request that died (a redeploy, an
 *     OOM): it is taken over the same way, so a key is never stuck forever.
 *   - BODY CAP 256 KB: a larger answer is not stored; the row still goes
 *     `done`, so a retry is told "already done" (with no body) instead of
 *     running the write a second time.
 *   - FAIL OPEN: any store error (a missing table, a DB hiccup) runs the write
 *     unguarded and logs (at most once a minute). The receipt is a safety net,
 *     never a dependency of the write.
 */

import { createHash } from "node:crypto";
import { and, db, drizzleSql, eq, writeReceipts } from "@synap/database";
import { createLogger } from "@synap-core/core";

const logger = createLogger({ module: "write-receipts" });

/** An explicit key is honoured for a day (the purge horizon). */
export const WRITE_RECEIPT_EXPLICIT_WINDOW_SECONDS = 24 * 60 * 60;
/** A `writing` claim older than this is a request that died: taken over. */
export const WRITE_RECEIPT_STALE_SECONDS = 15 * 60;
/** How long a twin waits for the first request before "in progress". */
export const WRITE_RECEIPT_IN_FLIGHT_WAIT_MS = 10_000;
/** A larger answer is not stored (the row is kept `done` without a body). */
export const WRITE_RECEIPT_MAX_BODY_BYTES = 256 * 1024;

const POLL_MS = 250;

export interface WriteReceiptKey {
  /** The person, plus `#device:<id>` (Hub) or `#agent:<id>` (MCP). */
  principal: string;
  /** `hub:<METHOD> <path>` or `mcp:<tool name>`. */
  door: string;
  /** The caller's idempotency key or the derived content hash. */
  key: string;
  /** sha256 of the canonical request (body or arguments). */
  requestHash: string;
  /** How long a `done` receipt answers a retry (seconds). */
  windowSeconds: number;
}

export interface StoredWriteAnswer {
  status: number;
  /** NULL when the first answer was larger than the cap. */
  body: string | null;
  contentType: string | null;
}

export type WriteReceiptClaim =
  /** This request runs the write; complete or release `id` after. */
  | { kind: "won"; id: string }
  /** The write already ran: answer with its stored first answer. */
  | { kind: "replay"; answer: StoredWriteAnswer }
  /** The first request is still running after the wait. */
  | { kind: "in_progress" }
  /** The store failed: run the write unguarded. */
  | { kind: "unguarded" };

/** sha256 hex of a canonical request text. */
export function hashWriteRequest(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

let lastWarnAt = 0;
function warnStoreDown(err: unknown, step: string): void {
  const now = Date.now();
  if (now - lastWarnAt < 60_000) return;
  lastWarnAt = now;
  logger.warn(
    { err, step },
    "write receipt store failed: the write runs unguarded (a retry may duplicate it)"
  );
}

/**
 * The row is past its use: a `done` answer older than the caller's window, or
 * a `writing` claim older than the stale bound. Computed in the database from
 * `created_at` (no Date bound).
 */
function expiredSql(windowSeconds: number) {
  const window = Math.max(1, Math.ceil(windowSeconds));
  return drizzleSql<boolean>`CASE WHEN ${writeReceipts.status} = 'written'
    THEN ${writeReceipts.createdAt} < now() - (${window}::int * interval '1 second')
    ELSE ${writeReceipts.createdAt} < now() - (${WRITE_RECEIPT_STALE_SECONDS}::int * interval '1 second')
  END`;
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

async function claimOrRead(
  k: WriteReceiptKey,
  waitMs: number
): Promise<WriteReceiptClaim> {
  const deadline = Date.now() + Math.max(0, waitMs);
  const maxRounds = Math.ceil(Math.max(0, waitMs) / POLL_MS) + 5;
  for (let round = 0; round < maxRounds; round++) {
    const [won] = await db
      .insert(writeReceipts)
      .values({
        principal: k.principal,
        door: k.door,
        key: k.key,
        requestHash: k.requestHash,
      })
      .onConflictDoNothing()
      .returning({ id: writeReceipts.id });
    if (won?.id) return { kind: "won", id: won.id };

    // Lost: read the ONE conflicting row by its unique key.
    const [prior] = await db
      .select({
        id: writeReceipts.id,
        status: writeReceipts.status,
        responseStatus: writeReceipts.responseStatus,
        responseBody: writeReceipts.responseBody,
        contentType: writeReceipts.contentType,
        expired: expiredSql(k.windowSeconds),
      })
      .from(writeReceipts)
      .where(
        and(
          eq(writeReceipts.principal, k.principal),
          eq(writeReceipts.door, k.door),
          eq(writeReceipts.key, k.key),
          eq(writeReceipts.requestHash, k.requestHash)
        )
      )
      .limit(1);

    // Released between our insert and this read: claim again.
    if (!prior) continue;

    if (prior.expired === true) {
      const [taken] = await db
        .update(writeReceipts)
        .set({
          status: "writing",
          createdAt: drizzleSql`now()`,
          completedAt: null,
          responseStatus: null,
          responseBody: null,
          contentType: null,
        })
        .where(and(eq(writeReceipts.id, prior.id), expiredSql(k.windowSeconds)))
        .returning({ id: writeReceipts.id });
      if (taken) return { kind: "won", id: taken.id };
      // Another request took it over first: read it again.
      continue;
    }

    if (prior.status === "written") {
      return {
        kind: "replay",
        answer: {
          status: prior.responseStatus ?? 200,
          body: prior.responseBody,
          contentType: prior.contentType,
        },
      };
    }

    // A row this store did not write: never trust it, run unguarded.
    if (prior.status !== "writing") {
      warnStoreDown(new Error("unknown receipt status"), "read");
      return { kind: "unguarded" };
    }

    const left = deadline - Date.now();
    if (left <= 0) return { kind: "in_progress" };
    await sleep(Math.min(POLL_MS, left));
  }
  return { kind: "in_progress" };
}

/**
 * Claim the write before it runs. Never throws: a store failure answers
 * `unguarded` (fail open).
 */
export async function claimWriteReceipt(
  k: WriteReceiptKey,
  opts: { inFlightWaitMs?: number } = {}
): Promise<WriteReceiptClaim> {
  try {
    return await claimOrRead(
      k,
      opts.inFlightWaitMs ?? WRITE_RECEIPT_IN_FLIGHT_WAIT_MS
    );
  } catch (err) {
    warnStoreDown(err, "claim");
    return { kind: "unguarded" };
  }
}

/**
 * Store the first answer of a write that succeeded. A body over the cap is
 * not stored; the row still goes `done` so a retry never runs the write again.
 */
export async function completeWriteReceipt(
  id: string,
  answer: { status: number; body: string; contentType: string | null }
): Promise<void> {
  const keep =
    Buffer.byteLength(answer.body, "utf8") <= WRITE_RECEIPT_MAX_BODY_BYTES;
  try {
    await db
      .update(writeReceipts)
      .set({
        status: "written",
        responseStatus: answer.status,
        responseBody: keep ? answer.body : null,
        contentType: answer.contentType,
        completedAt: drizzleSql`now()`,
      })
      .where(eq(writeReceipts.id, id));
  } catch (err) {
    warnStoreDown(err, "complete");
  }
}

/** Drop the claim of a write that failed, so a retry runs it again. */
export async function releaseWriteReceipt(id: string): Promise<void> {
  try {
    await db.delete(writeReceipts).where(eq(writeReceipts.id, id));
  } catch (err) {
    warnStoreDown(err, "release");
  }
}
