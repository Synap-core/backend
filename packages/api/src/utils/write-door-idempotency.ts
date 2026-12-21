/**
 * Acknowledgment integrity for the write doors: the shared pieces.
 *
 * A retried write is held by the ONE write wrapper (`routers/mcp/write-receipt.ts`,
 * `routers/hub-protocol/_middleware/guarded-write.ts`,
 * `services/write-receipts/write-requests.ts`; plan 7684aee5 A): the per-door
 * lookups (remember_fact, create_document, create_entity, post_message's content
 * window, the capture text key, `entities.updateMany`) are retired (PR 4).
 * What stays here: (1) a canonical, order-independent content-hash derivation
 * (the key stamped on a document or proposal, `computeWriteContentHash`),
 * (2) the `WriteAckState` contract a door stamps on its receipt, and (3) the
 * deterministic id an explicit key derives. The key is NEVER derived from a
 * random id or a timestamp (a retry would mint a new one).
 *
 * NEVER bind a JS Date into a DB predicate on the pod: postgres.js 3.4.8 crashes
 * on it on the pod image; compute a cutoff in-DB (`now() - interval`).
 */

import { createHash } from "crypto";
import { stableStringify } from "./stable-stringify.js";

/**
 * The client-vs-server truth of a write, stamped on every single-write door's
 * receipt so a caller can distinguish a fresh write from an idempotent replay
 * WITHOUT diffing ids:
 *   - `applied`          — the write executed and materialized now.
 *   - `proposed`         — a governed write was queued for review (NOT a failure).
 *   - `duplicate-ignored`— an idempotent replay of a prior write; no second row.
 *                          The receipt still carries the prior id (same shape as a
 *                          first write) so the caller lands on the real record.
 *   - `pending`          — still running when its request's budget ended
 *                          (`services/write-receipts/write-requests.ts`): NOT a
 *                          failure and not written yet; its `operationId` reads
 *                          the answer, and a retry replays it. (Not the
 *                          `writeReceipt.state: "pending"` of a create/capture
 *                          receipt, which means proposed: that wire word is read
 *                          by every client and stays.)
 */
export type WriteAckState =
  "applied" | "proposed" | "duplicate-ignored" | "pending";

/**
 * Content-hash idempotency key for a single-write door. Deterministic over the
 * STABLE content of the write: the `door` discriminator (so two doors can never
 * share a key) plus every content-bearing field, canonically key-sorted so field
 * order never changes the digest. Undefined/empty fields are dropped so an absent
 * optional and an explicit empty string don't diverge.
 *
 * This is the generalized form of `computeCaptureGraphIdempotencyKey`'s idiom —
 * same recursive canonicalize, same "fold every content field" guarantee — so a
 * caller that omits an explicit key still gets a stable key that survives retries
 * and can't collide with a genuinely different payload.
 */
export function computeWriteContentHash(
  door: string,
  fields: Record<string, unknown>
): string {
  const stable: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined || v === null) continue;
    if (typeof v === "string" && v.length === 0) continue;
    stable[k] = v;
  }
  // `stableStringify` recursively key-sorts, so field order never changes the
  // digest. Top-level `door` sorts before `fields`, matching the prior inline
  // canonicalize byte-for-byte — the deployed key is unchanged by this dedup.
  const payload = stableStringify({ door, fields: stable });
  return createHash("sha256").update(payload).digest("hex");
}

/**
 * Resolve the effective idempotency key for a write: the caller's explicit key
 * when supplied (trimmed), else the derived content hash. Centralized so every
 * door resolves it identically.
 */
export function resolveWriteIdempotencyKey(
  explicit: string | undefined,
  door: string,
  fields: Record<string, unknown>
): string {
  const trimmed = typeof explicit === "string" ? explicit.trim() : "";
  return trimmed.length > 0 ? trimmed : computeWriteContentHash(door, fields);
}

/**
 * A stable UUID derived from an idempotency key. Used when a door keys idempotency
 * on the ROW PRIMARY KEY (no spare column to store the key): a retry with the same
 * key reproduces the same id, so an `INSERT … ON CONFLICT (id) DO NOTHING` collapses
 * to the prior row. Formats the first 16 bytes of `sha256(key)` as a UUID (version
 * nibble 8 = custom, RFC-4122 variant) — Postgres's `uuid` type accepts any valid
 * uuid string regardless of version, and the mapping is deterministic + collision-
 * resistant (full sha256 preimage). NEVER call this on a random/timestamp input.
 */
export function deterministicUuidFromKey(key: string): string {
  const h = createHash("sha256").update(key).digest();
  const b = Buffer.from(h.subarray(0, 16));
  b[6] = (b[6] & 0x0f) | 0x80; // version 8 (custom)
  b[8] = (b[8] & 0x3f) | 0x80; // RFC-4122 variant
  const hex = b.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(
    16,
    20
  )}-${hex.slice(20, 32)}`;
}
