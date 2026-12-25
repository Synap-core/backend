/**
 * Hands-off windows (0582): for a limited time, the pod answers a
 * `dev.deploy_approval` on the person's behalf (founder, 25 Dec 2026; pod
 * document 8152600d "Hands-off window: design").
 *
 * NOT a governance rule: it lives in its own table on purpose, so no rule
 * door, posture, seed or resolver can create one or read one as an `auto`
 * verdict, and `HUMAN_GATE_EVENT_KEYS` stays exactly as strict.
 *
 * One row per window. `ended_at` is set when the person ends it (or opens
 * another); a window past `expires_at` is over whatever `ended_at` says. The
 * database holds the two hard limits itself: at most 7 days from opening, and
 * at most one window not ended per person.
 *
 * Written only by `services/proposals/hands-off-window.ts` (@synap/api), from
 * the person's own signed-in session (`handsOffWindows` router).
 */
import { sql } from "drizzle-orm";
import {
  check,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

/** What a window may cover. `merge` is an approval whose step is `push`. */
export const HANDS_OFF_ACTIONS = ["merge", "publish", "deploy"] as const;
export type HandsOffAction = (typeof HANDS_OFF_ACTIONS)[number];

/** The longest a window may last, counted from when it was opened. */
export const HANDS_OFF_MAX_DAYS = 7;

export const handsOffWindows = pgTable(
  "hands_off_windows",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** The person who opened it, and the only one it answers for. */
    userId: text("user_id").notNull(),
    actions: text("actions").array().$type<HandsOffAction[]>().notNull(),
    /** `owner/name`, lower case. */
    repos: text("repos").array().notNull(),
    openedAt: timestamp("opened_at", { mode: "date", withTimezone: true })
      .defaultNow()
      .notNull(),
    expiresAt: timestamp("expires_at", {
      mode: "date",
      withTimezone: true,
    }).notNull(),
    endedAt: timestamp("ended_at", { mode: "date", withTimezone: true }),
  },
  (t) => ({
    openUq: uniqueIndex("uq_hands_off_windows_open")
      .on(t.userId)
      .where(sql`${t.endedAt} IS NULL`),
    lengthCheck: check(
      "hands_off_windows_length_check",
      sql`${t.expiresAt} > ${t.openedAt} AND ${t.expiresAt} <= ${t.openedAt} + interval '168 hours'`
    ),
    scopeCheck: check(
      "hands_off_windows_scope_check",
      sql`cardinality(${t.actions}) > 0 AND ${t.actions} <@ ARRAY['merge','publish','deploy']::text[] AND cardinality(${t.repos}) > 0`
    ),
  })
);

export type HandsOffWindow = typeof handsOffWindows.$inferSelect;
