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
 *     never a dependency of the write. (The guarded write doors of
 *     `write-requests.ts` read the store through the throwing helpers below
 *     and decide themselves: an external send refuses on a failed lookup.)
 *   - OPERATIONS (0543): a write whose caller was answered `pending` carries
 *     an `operation_id`, read by `readWriteOperation`. A write that then
 *     fails is kept as `failed` (its answer is what the operation read says)
 *     and is taken over by the next identical call, as an expired row is.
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
  /** 0543: the operation this claim answers as, when it may answer `pending`. */
  operationId?: string;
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
  | { kind: "in_progress"; operationId?: string | null }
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
 * The row is past its use: a `done` answer older than the caller's window, a
 * `failed` write (0543: the next identical call runs again), or a `writing`
 * claim older than the stale bound. Computed in the database from
 * `created_at` (no Date bound).
 */
function expiredSql(windowSeconds: number) {
  const window = Math.max(1, Math.ceil(windowSeconds));
  return drizzleSql<boolean>`CASE WHEN ${writeReceipts.status} = 'written'
    THEN ${writeReceipts.createdAt} < now() - (${window}::int * interval '1 second')
    WHEN ${writeReceipts.status} = 'failed' THEN true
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
        ...(k.operationId ? { operationId: k.operationId } : {}),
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
        operationId: writeReceipts.operationId,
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
          operationId: k.operationId ?? null,
          deliveredAt: null,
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
    if (left <= 0)
      return { kind: "in_progress", operationId: prior.operationId };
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

// ── Operations (0543): the store of the guarded write doors ──────────────
//
// `write-requests.ts` reads and writes the same rows through these helpers.
// Unlike the claim above they THROW on a store failure: the caller decides
// (an external send refuses, any other write runs and is counted).

/** The answer a write gave, as the store keeps it. */
export interface WriteAnswer {
  status: number;
  body: string | null;
  contentType: string | null;
}

export type WriteReceiptProbe =
  /** No answer waits for this call: it runs. */
  | { kind: "none" }
  /** The first call's answer never reached its caller: this call gets it. */
  | { kind: "replay"; answer: StoredWriteAnswer; operationId: string | null }
  /** The first call still runs (in another process, or before a restart). */
  | { kind: "in_progress"; operationId: string | null };

function keyWhere(k: Omit<WriteReceiptKey, "windowSeconds">) {
  return and(
    eq(writeReceipts.principal, k.principal),
    eq(writeReceipts.door, k.door),
    eq(writeReceipts.key, k.key),
    eq(writeReceipts.requestHash, k.requestHash)
  );
}

/**
 * A content-keyed call's prior write, read through the claim index
 * (`write_receipts_claim_uq`: one index probe, never a scan). An answer that
 * was never delivered is handed to THIS call and marked delivered; a
 * delivered one, a failed one or an expired one is no prior write.
 */
export async function probeWriteReceipt(
  k: WriteReceiptKey
): Promise<WriteReceiptProbe> {
  const [prior] = await db
    .select({
      id: writeReceipts.id,
      status: writeReceipts.status,
      responseStatus: writeReceipts.responseStatus,
      responseBody: writeReceipts.responseBody,
      contentType: writeReceipts.contentType,
      operationId: writeReceipts.operationId,
      deliveredAt: writeReceipts.deliveredAt,
      expired: expiredSql(k.windowSeconds),
    })
    .from(writeReceipts)
    .where(keyWhere(k))
    .limit(1);
  if (!prior || prior.expired === true) return { kind: "none" };
  if (prior.status === "writing")
    return { kind: "in_progress", operationId: prior.operationId };
  if (prior.status !== "written" || prior.deliveredAt !== null)
    return { kind: "none" };
  await db
    .update(writeReceipts)
    .set({ deliveredAt: drizzleSql`now()` })
    .where(eq(writeReceipts.id, prior.id));
  return {
    kind: "replay",
    operationId: prior.operationId,
    answer: {
      status: prior.responseStatus ?? 200,
      body: prior.responseBody,
      contentType: prior.contentType,
    },
  };
}

/**
 * An explicit key already used for ANOTHER request (another body or other
 * arguments) inside its window: the same key with a different request is
 * refused, never run (Stripe's rule). Read through the claim index's leading
 * columns (principal, door, key).
 */
export async function explicitKeyHeldByAnotherRequest(
  k: WriteReceiptKey
): Promise<boolean> {
  const [other] = await db
    .select({ id: writeReceipts.id })
    .from(writeReceipts)
    .where(
      and(
        eq(writeReceipts.principal, k.principal),
        eq(writeReceipts.door, k.door),
        eq(writeReceipts.key, k.key),
        drizzleSql`${writeReceipts.requestHash} <> ${k.requestHash}`,
        drizzleSql`NOT (${expiredSql(k.windowSeconds)})`
      )
    )
    .limit(1);
  return other !== undefined;
}

/** What `recordWriteOperation` stores. */
export interface WriteOperationRecord {
  operationId: string;
  status: "writing" | "written" | "failed";
  answer?: WriteAnswer;
}

function capped(answer: WriteAnswer | undefined): WriteAnswer | undefined {
  if (!answer || answer.body === null) return answer;
  return Buffer.byteLength(answer.body, "utf8") <= WRITE_RECEIPT_MAX_BODY_BYTES
    ? answer
    : { ...answer, body: null };
}

/**
 * Write (or overwrite) the record of a content-keyed write whose answer was
 * not delivered: `writing` when its caller is answered `pending`, `written`
 * or `failed` with its answer once it ends. Returns the row id.
 */
export async function recordWriteOperation(
  k: WriteReceiptKey,
  rec: WriteOperationRecord
): Promise<string | null> {
  const answer = capped(rec.answer);
  const values = {
    status: rec.status,
    operationId: rec.operationId,
    responseStatus: answer?.status ?? null,
    responseBody: answer?.body ?? null,
    contentType: answer?.contentType ?? null,
    completedAt: rec.status === "writing" ? null : drizzleSql`now()`,
    deliveredAt: null,
  };
  const [row] = await db
    .insert(writeReceipts)
    .values({
      principal: k.principal,
      door: k.door,
      key: k.key,
      requestHash: k.requestHash,
      ...values,
    })
    .onConflictDoUpdate({
      target: [
        writeReceipts.principal,
        writeReceipts.door,
        writeReceipts.key,
        writeReceipts.requestHash,
      ],
      set: { ...values, createdAt: drizzleSql`now()` },
    })
    .returning({ id: writeReceipts.id });
  return row?.id ?? null;
}

/** End a recorded write: its answer, `written` or `failed`. By row id. */
export async function settleWriteOperation(
  id: string,
  status: "written" | "failed",
  answer: WriteAnswer
): Promise<void> {
  const kept = capped(answer)!;
  await db
    .update(writeReceipts)
    .set({
      status,
      responseStatus: kept.status,
      responseBody: kept.body,
      contentType: kept.contentType,
      completedAt: drizzleSql`now()`,
    })
    .where(eq(writeReceipts.id, id));
}

/** One operation as its caller reads it. */
export type WriteOperationRead =
  | { found: false }
  | {
      found: true;
      status: "writing" | "written" | "failed";
      /** A `writing` row past the stale bound: its request died. */
      lost: boolean;
      answer: StoredWriteAnswer | null;
    };

/**
 * Read one operation of THIS principal by its id (`write_receipts_operation_uq`).
 * Another principal's operation is not found. A `written` answer read here
 * counts as delivered.
 */
export async function readWriteOperation(
  principal: string,
  operationId: string
): Promise<WriteOperationRead> {
  const [row] = await db
    .select({
      id: writeReceipts.id,
      status: writeReceipts.status,
      responseStatus: writeReceipts.responseStatus,
      responseBody: writeReceipts.responseBody,
      contentType: writeReceipts.contentType,
      deliveredAt: writeReceipts.deliveredAt,
      lost: drizzleSql<boolean>`${writeReceipts.createdAt} < now() - (${WRITE_RECEIPT_STALE_SECONDS}::int * interval '1 second')`,
    })
    .from(writeReceipts)
    .where(
      and(
        eq(writeReceipts.operationId, operationId),
        eq(writeReceipts.principal, principal)
      )
    )
    .limit(1);
  if (!row) return { found: false };
  if (row.status === "written" && row.deliveredAt === null) {
    await db
      .update(writeReceipts)
      .set({ deliveredAt: drizzleSql`now()` })
      .where(eq(writeReceipts.id, row.id));
  }
  const status = row.status as "writing" | "written" | "failed";
  return {
    found: true,
    status,
    lost: status === "writing" && row.lost === true,
    answer:
      status === "writing"
        ? null
        : {
            status: row.responseStatus ?? 200,
            body: row.responseBody,
            contentType: row.contentType,
          },
  };
}
