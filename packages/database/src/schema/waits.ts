/**
 * WAITS (0499, Waits plan W1): one row per Wait — a subject waits until one
 * thing, then one effect runs; it lapses, and it ends ONCE. The model, the
 * one `until` grammar and the evaluator are `@synap-core/types/waits`; the
 * ONE write door is `services/waits/waits-service.ts` (tripwire
 * `wait-one-door`).
 *
 * One WAITING row per (subject, part, until ref, until to): the partial
 * unique index makes a second create a no-op (ON CONFLICT DO NOTHING), so two
 * racing doors make one Wait. An ended Wait never blocks the next one.
 *
 * Read floor = its owner (`user_id`) within the workspace lens
 * (`workspaceOwned`, access/registry.ts); a NULL workspace stays the owner's.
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
import type { TransitionCause } from "@synap-core/types/lifecycle";
import {
  WAIT_STATES,
  type WaitEffect,
  type WaitSubjectType,
} from "@synap-core/types/waits";

export const waits = pgTable(
  "waits",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** The owner: the person the Wait acts for (read floor, fact floor). */
    userId: text("user_id").notNull(),
    workspaceId: uuid("workspace_id"),
    /** `WaitSubjectType`: what waits (a transition subject, an automation, an observation). */
    subjectType: text("subject_type").$type<WaitSubjectType>().notNull(),
    subjectId: text("subject_id").notNull(),
    /** A part of the subject (a question's key, a stage); null = the subject itself. */
    subjectPart: text("subject_part"),
    /** The `until` ref in its one spelling (`waitUntilOf`). */
    untilRef: text("until_ref").notNull(),
    untilTo: text("until_to"),
    /**
     * When the minute tick sends it: a `date:` Wait's due time; for any Wait,
     * a claim's or a deferred re-check's time (`claimWait` / `deferWait`,
     * W-off-a); else null.
     */
    untilAt: timestamp("until_at", { mode: "date", withTimezone: true }),
    /** The one effect it runs when it fires. */
    then: jsonb("then").$type<WaitEffect>().notNull(),
    lapsesAt: timestamp("lapses_at", { mode: "date", withTimezone: true }),
    /** The effect it runs when it lapses; null = it only ends. */
    onLapse: jsonb("on_lapse").$type<WaitEffect>(),
    /** Since when it waits (the look-back table reads facts against it). */
    since: timestamp("since", { mode: "date", withTimezone: true })
      .defaultNow()
      .notNull(),
    state: text("state", { enum: WAIT_STATES }).notNull().default("waiting"),
    settledAt: timestamp("settled_at", { mode: "date", withTimezone: true }),
    /** The recorded fact (`events` id) that settled it, when one did. */
    settledEventId: uuid("settled_event_id"),
    /** Why it ended, a stable code. */
    outcomeCode: text("outcome_code"),
    /** The move or run that made it (`TransitionCause`), when one did. */
    cause: jsonb("cause").$type<TransitionCause>(),
    /** The door that made it (`hold`, `ask`, `link`...). */
    origin: text("origin").notNull(),
    createdAt: timestamp("created_at", { mode: "date", withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { mode: "date", withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => ({
    // NULLS NOT DISTINCT in the migration: a Wait on the subject itself (no
    // part) and one with no `to` are one key too. The effect kind is part of
    // the key (two different effects on one fact are two Waits).
    waitingUniq: uniqueIndex("uq_waits_waiting")
      .on(
        t.subjectType,
        t.subjectId,
        t.subjectPart,
        t.untilRef,
        t.untilTo,
        sql`((${t.then}->>'kind'))`
      )
      .where(sql`${t.state} = 'waiting'`),
    untilRefIdx: index("idx_waits_until_ref")
      .on(t.untilRef)
      .where(sql`${t.state} = 'waiting'`),
    untilAtIdx: index("idx_waits_until_at")
      .on(t.untilAt)
      .where(sql`${t.state} = 'waiting'`),
    lapsesAtIdx: index("idx_waits_lapses_at")
      .on(t.lapsesAt)
      .where(sql`${t.state} = 'waiting'`),
    subjectIdx: index("idx_waits_subject").on(t.subjectType, t.subjectId),
  })
);

export type WaitRow = typeof waits.$inferSelect;
export type NewWaitRow = typeof waits.$inferInsert;
