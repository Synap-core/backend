/**
 * Write receipts (0531): a guarded write's claim and its first answer.
 *
 * WHY (findings 6e63ad4a, 71358e8e, 3cbfd0fa, d2f8e2bf, 7c00a6d3, 26aa479c): a
 * write lands on the pod while the client sees a failure (its timeout is
 * shorter than a slow door, or the pod's request timeout answers 503 after the
 * handler wrote), and the retry writes a second time. The Hub
 * `Idempotency-Key` cache lived in process memory and stored an answer only
 * after the first request finished, so it was lost on restart and a retry sent
 * while the first still ran executed twice.
 *
 * One row per guarded write, claimed BEFORE the write runs
 * (`INSERT … ON CONFLICT DO NOTHING`): the winner runs and stores its answer,
 * a retry replays it, a twin sent while the first runs is told "in progress".
 * A failed write deletes its claim so a retry runs again. The store is
 * `packages/api/src/services/write-receipts/write-receipts.ts`; the 24-hour
 * purge is the `write-receipts-retention` job.
 */

import { sql } from "drizzle-orm";
import {
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export const writeReceipts = pgTable(
  "write_receipts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    /**
     * Who wrote: the person's id, with `#device:<id>` (a Synap app's device
     * token, Hub) or `#agent:<id>` (an agent acting, MCP) appended, so one
     * device or agent is never served another's answer.
     */
    principal: text("principal").notNull(),
    /** `hub:<METHOD> <path>` or `mcp:<tool name>`. */
    door: text("door").notNull(),
    /** The caller's idempotency key, or the derived content hash. */
    key: text("key").notNull(),
    /** sha256 of the canonical request body or tool arguments. */
    requestHash: text("request_hash").notNull(),
    /**
     * 'writing' (claimed, the write executes) → 'written' (answer stored), or
     * 'failed' (0543: it ended in an error after its caller was answered
     * `pending`; the answer is kept for the operation read, a retry runs
     * again). Its own words, never a run's ('running'/'done'): a receipt is
     * not a run.
     */
    status: text("status", { enum: ["writing", "written", "failed"] })
      .notNull()
      .default("writing"),
    responseStatus: integer("response_status"),
    /** The first answer; NULL on a done row whose answer was too large to keep. */
    responseBody: text("response_body"),
    contentType: text("content_type"),
    /** The claim time: the replay window and the purge read it. */
    createdAt: timestamp("created_at", { mode: "date", withTimezone: true })
      .defaultNow()
      .notNull(),
    completedAt: timestamp("completed_at", {
      mode: "date",
      withTimezone: true,
    }),
    /**
     * 0543: the operation a `pending` answer named (`GET /operations/:id`,
     * `synap_get_operation`). NULL on a row that never answered `pending`.
     */
    operationId: uuid("operation_id"),
    /**
     * 0543: when a content-keyed write's stored answer reached its caller (a
     * retry replayed it, or its operation was read). After that an identical
     * call is a new write. An explicit key's row ignores it (24 h replay).
     */
    deliveredAt: timestamp("delivered_at", {
      mode: "date",
      withTimezone: true,
    }),
  },
  (table) => ({
    claimUq: uniqueIndex("write_receipts_claim_uq").on(
      table.principal,
      table.door,
      table.key,
      table.requestHash
    ),
    createdAtIdx: index("write_receipts_created_at_idx").on(table.createdAt),
    operationUq: uniqueIndex("write_receipts_operation_uq")
      .on(table.operationId)
      .where(sql`${table.operationId} IS NOT NULL`),
  })
);

export type WriteReceiptRow = typeof writeReceipts.$inferSelect;
