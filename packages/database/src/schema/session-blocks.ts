/**
 * What stopped a session (0572): THE blocked fact's state. An open row has no
 * `liftedAt`; at most one open row per (session, blockKey). Written by ONE
 * door, `services/focus-sessions/session-blocks.ts` in the API.
 */
import { sql } from "drizzle-orm";
import {
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export const sessionBlocks = pgTable(
  "session_blocks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sessionId: uuid("session_id").notNull(),
    /** `<what>:<code, or a hash of the reason>:<agent, or ->`. */
    blockKey: text("block_key").notNull(),
    /** A `BLOCKED_WHATS` word. */
    what: text("what").notNull(),
    why: jsonb("why").$type<{ code: string } | { reason: string }>().notNull(),
    fix: jsonb("fix").$type<{ door: string; label: string }>(),
    /** Who can lift it: a `BLOCK_LIFTERS` word. */
    liftedBy: text("lifted_by").notNull(),
    agentUserId: text("agent_user_id"),
    openedAt: timestamp("opened_at", { mode: "date", withTimezone: true })
      .defaultNow()
      .notNull(),
    openedFactId: uuid("opened_fact_id"),
    liftedAt: timestamp("lifted_at", { mode: "date", withTimezone: true }),
    liftedCause: text("lifted_cause"),
    liftedFactId: uuid("lifted_fact_id"),
  },
  (t) => ({
    openUq: uniqueIndex("uq_session_blocks_open")
      .on(t.sessionId, t.blockKey)
      .where(sql`${t.liftedAt} IS NULL`),
    sessionIdx: index("idx_session_blocks_session").on(t.sessionId),
  })
);

export type SessionBlockRow = typeof sessionBlocks.$inferSelect;
