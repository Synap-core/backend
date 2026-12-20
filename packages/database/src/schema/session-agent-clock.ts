/**
 * The needs-you agent clock's events terms per session (0550; design "One
 * event log that scales", pod document 4bf699b6, P3): `write_at`, the newest
 * event an agent wrote on the session, and `work_at`, the newest of those that
 * is not the asking itself (`NEEDS_YOU_ASKING_EVENT_TYPES`), or NULL. Written
 * by triggers on `events` in the event's own transaction, never by
 * application code; read by `sessionAgentEventClocks`
 * (`utils/needs-you-predicate.ts`) for a page read with no time bound.
 */
import { pgTable, timestamp, uuid } from "drizzle-orm/pg-core";

export const sessionAgentClock = pgTable("session_agent_clock", {
  sessionId: uuid("session_id").primaryKey(),
  writeAt: timestamp("write_at", {
    mode: "date",
    withTimezone: true,
  }).notNull(),
  workAt: timestamp("work_at", { mode: "date", withTimezone: true }),
});
