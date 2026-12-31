/**
 * When the pod last SERVED its standing rules to an agent that connects (0564,
 * K2 W1): one row per (agent, channel), upserted each time the words go out.
 * A record of sending, never of a model following them. Written only by
 * `stampStandingServed` (`packages/api/src/services/knowhow/standing-delivery.ts`).
 */
import { pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";

/**
 * How the words went out: the start_session reply, the orient reply, the
 * `synap_standing` tool, or that tool as the bridge calls it beside each
 * prompt (`prompt`) or a worker run calls it (`run`). The SQL check (0583)
 * holds the same five.
 */
export const AGENT_STANDING_CHANNELS = [
  "session-start",
  "orient",
  "on-request",
  "prompt",
  "run",
] as const;
export type AgentStandingChannel = (typeof AGENT_STANDING_CHANNELS)[number];

export const agentStandingServed = pgTable(
  "agent_standing_served",
  {
    /** The agent served (`users.id`); FK ON DELETE CASCADE in SQL. */
    agentUserId: text("agent_user_id").notNull(),
    channel: text("channel", { enum: AGENT_STANDING_CHANNELS }).notNull(),
    /** The standing read's version: the words that were sent. */
    version: text("version").notNull(),
    servedAt: timestamp("served_at", { mode: "date", withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.agentUserId, t.channel] }),
  })
);
