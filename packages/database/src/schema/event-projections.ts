/**
 * Projections of the `events` log (0548, 0549, 0556; design "One event log that
 * scales", pod document 4bf699b6, option L1). Each row POINTS at the newest
 * event of its key (`event_id`, `event_at`); it is written by triggers on
 * `events` (AFTER INSERT, and for `session_activity` also AFTER UPDATE OF
 * `session_id`: a back-stamp) in the event's own transaction, never by
 * application code.
 *
 * A reader reads the pointers of its keys, then their events by key
 * (`id`, `timestamp`) inside its own time window, through the read door
 * (`@synap/database/read-events`), under the visibility floor it applies to
 * the log: a projection never shows an event the log would not. Internal: no
 * door reads a projection alone, except `subject_entered_status`, whose
 * reader (`lastTransitionAt`) read the log under no floor either: it answers
 * only for subjects its caller already sees.
 */
import {
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

/** The newest `dev.repo_snapshot` per repo, writer, space and session. */
export const repoState = pgTable(
  "repo_state",
  {
    /** `lower(data->>'repo')`. */
    repo: text("repo").notNull(),
    userId: text("user_id").notNull(),
    /** `COALESCE(workspace_id, '') || '|' || COALESCE(data->>'workspaceId', '')`. */
    workspaceKey: text("workspace_key").notNull().default(""),
    /** `COALESCE(session_id::text, '')`. */
    sessionKey: text("session_key").notNull().default(""),
    eventId: uuid("event_id").notNull(),
    eventAt: timestamp("event_at", {
      mode: "date",
      withTimezone: true,
    }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.repo, t.userId, t.workspaceKey, t.sessionKey] }),
  ]
);

/**
 * The newest ACTIVITY event per session, writer and space: a `.completed`
 * event recorded in the session, its own bookkeeping excluded except the
 * lifecycle bookends (`SESSION_ACTIVITY_RULE`, `session-liveness.ts`).
 */
export const sessionActivity = pgTable(
  "session_activity",
  {
    sessionId: uuid("session_id").notNull(),
    userId: text("user_id").notNull(),
    /** As `repo_state.workspace_key`. */
    workspaceKey: text("workspace_key").notNull().default(""),
    /** The subject id of a `focus_session` subject, else `''`. */
    subjectKey: text("subject_key").notNull().default(""),
    eventId: uuid("event_id").notNull(),
    eventAt: timestamp("event_at", {
      mode: "date",
      withTimezone: true,
    }).notNull(),
  },
  (t) => [
    primaryKey({
      columns: [t.sessionId, t.userId, t.workspaceKey, t.subjectKey],
    }),
  ]
);

/**
 * When each subject last ENTERED its status (0556): a pointer to its newest
 * transition event (`<subject>.transition.completed`), an entity's own
 * lifecycle only (a role's move is the facet's), a re-hold (`from` = `to`)
 * never. Read by `lastTransitionAt` (`services/status/status-facts.ts`)
 * instead of the log, which it read with no time bound.
 */
export const subjectEnteredStatus = pgTable(
  "subject_entered_status",
  {
    subjectType: text("subject_type").notNull(),
    subjectId: text("subject_id").notNull(),
    eventId: uuid("event_id").notNull(),
    enteredAt: timestamp("entered_at", {
      mode: "date",
      withTimezone: true,
    }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.subjectType, t.subjectId] })]
);
