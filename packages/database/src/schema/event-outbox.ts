/**
 * The EVENT OUTBOX (0502, durable-events plan 0cd0e3bc, E2): one row per
 * fact a door owes, written by `oweEvent` (@synap/events) in the caller's
 * transaction, so a fact can never commit without its event owed. The
 * dispatcher (`dispatchOwed`, @synap/events) appends the ONE `events` row
 * (id = this row's id), runs the fan-out recording each delivered reactor,
 * and settles the row; what it misses the per-minute sweeper delivers. A
 * store of the one outbox engine (`services/outbox/engine.ts`).
 *
 * Order per subject (decision E4): a row is claimed only when no earlier row
 * (`seq`) of its `subject_key` is still owed. A row that fails its 12th try
 * is PARKED (`parked_at`): it stops holding its subject back, is never
 * retried by itself, and the health metric `reactions.parked_events` says
 * so. Delivered rows are pruned 7 days after delivery (decision E5); a
 * parked row never is.
 *
 * Read floor = its owner (`user_id`) within the workspace lens
 * (`workspaceOwned`, access/registry.ts); a grant on EVENTS reads it.
 */
import { sql } from "drizzle-orm";
import {
  bigserial,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { TransitionCause } from "@synap-core/types/lifecycle";

/**
 * What the row carries besides its columns: everything the `events` row and
 * the fan-out are built from, so a sweeper delivery sends what the inline
 * one would have.
 */
export interface OwedEventPayload {
  /** The fan-out's `subjectType` / `action` (`type` = `<subjectType>.<action>.completed`). */
  subjectType: string;
  subjectId: string;
  action: string;
  /** The fact's data, as the catalog's payload schema describes it. */
  data: Record<string, unknown>;
  /** The agent that acted, when one did (the person is `user_id`). */
  agentUserId?: string | null;
  /** The focus session the fact belongs to (the matcher's playbook lens). */
  sessionId?: string | null;
  /** The `events.source` (`api`, `intelligence`, `system`...). */
  source?: string | null;
  /**
   * The fan-out's top-level `origin` (`side-effects.ts`): `sync` = a bulk
   * mirror, which webhooks and most reactors skip and the matcher takes only
   * for a rule that opts in. Absent = an ordinary write.
   */
  origin?: "sync" | "merge";
  /**
   * `shadow` (plan E2): the door's older fire-and-forget emit still runs, so
   * the fan-out reaches the automation matcher alone (it dedupes on this
   * row's id) and every other reactor stays with the older emit. `full`:
   * this row is the only emit. Stored per row, so a row owed in shadow is
   * delivered in shadow whatever a later deploy says.
   *
   * `log` (W-b, lead decision 15 Dec): a fact the catalog keeps `reach:
   * "log"`. Its delivery appends the ONE `events` row, retried like any
   * other, and reaches NO reactor: no automation, webhook or fan-out. The
   * one exception, named in events `owed-events.ts`: a message fact
   * (`message.sent` / `message.received`) indexes its message for search.
   *
   * `signal` (plan decision E2): a `projection-signal` (sync progress, a
   * refresh hint). No `events` row; the fan-out only. Merged per subject per
   * minute: the minute's first signal is delivered inline, every later one
   * folds into ONE trailing row due at the minute's end that carries the
   * latest payload (`foldEventOutboxSignal`), so the final state is never
   * dropped and a subject sees at most two deliveries a minute.
   */
  delivery: "shadow" | "full" | "log" | "signal";
  /**
   * The request's write context at owe time that the reactors must act
   * under, recorded so the inline dispatch and a sweep retry act the SAME
   * (lead decision, 14 Dec 2026): the delivery never reads ambient request
   * state. `probe`: the write came through a probe key (its reactors' writes
   * are marked probe). `automationRun`: an automation run was executing (no
   * person present). Absent = false. The acting agent is `agentUserId`.
   */
  probe?: boolean;
  automationRun?: boolean;
  /**
   * The `events` row's first-class columns beyond the fact's own (an agent
   * run's telemetry, 0131, and its request chain): stored at owe time so the
   * ONE row the delivery appends carries them, inline or on a sweep. Absent
   * for every fact that carries none.
   */
  columns?: OwedEventColumns;
  /**
   * An OBSERVATION's producer context (`dev.*` / `ci.*`, plan c9b5b7ac D5a),
   * recorded at owe time for the same reason as the acting context above:
   * its follow-up reactors run after the request is gone. `grant`: the
   * posting key's grant, re-entered around the sweep it starts.
   * `triggerProducerUserId`: who the automation trigger names as the
   * causal-chain producer when it is not the acting agent (an automation
   * step names its owner). `waitRef`: the Wait key the fact answers, in the
   * one `until_ref` spelling. Absent on every other fact.
   */
  grant?: { scopes: unknown[]; clientId: string | null } | null;
  triggerProducerUserId?: string | null;
  /**
   * How far the pod trusts the observation (`system` > `keyed` > `asserted`,
   * 0555), derived by the observation writer: reactors may require a level.
   */
  trust?: string | null;
  /** The observation's fact key (0555): the trigger hop fingerprints on it. */
  factKey?: string | null;
  waitRef?: string | null;
  /**
   * An observation the pod itself acts on, marked by the observation writer:
   * a family (`dev.*`) holds many facts that only automations hear, and the
   * built-in rule that follows an outside fact must queue no job for those.
   */
  podActs?: true;
  /**
   * The space the FAN-OUT routes on (workspace-scoped automations) when it
   * is not the fact's own space (`workspace_id`, the read floor of its
   * `events` row): an owner-only record written from a space's lens names
   * no space, and its trigger hop still routes on the lens (#2196). Absent =
   * the row's `workspace_id`.
   */
  routeWorkspaceId?: string | null;
  /** The subject is pod-wide; the space is only the lens it was written from. */
  podWideSubject?: true;
  /**
   * A REFRESH: the reactors hear it and the log gets no row (a fact owed beside
   * it is the record), so whoever reads it again reads this row.
   */
  refresh?: true;
}

/** An agent run's telemetry columns on its `events` row (0131). */
export interface OwedEventColumns {
  isAgent?: boolean;
  agentType?: string;
  model?: string;
  provider?: string;
  costUsd?: number | null;
  tokensIn?: number;
  tokensOut?: number;
  tokensTotal?: number;
  latencyMs?: number;
  toolCount?: number;
  runStatus?: string;
  finishReason?: string;
  correlationId?: string;
  /** The app whose key made the request (its `public_id`). */
  appId?: string;
}

export const eventOutbox = pgTable(
  "event_outbox",
  {
    /** The fact's id: the `events` row's id once appended. */
    id: uuid("id").primaryKey(),
    /** The owe order: per subject, a row waits for every earlier one. */
    seq: bigserial("seq", { mode: "number" }).notNull(),
    /** The catalog type (`OperationalEventTypes`), e.g. `focus_session.closed.completed`. */
    type: text("type").notNull(),
    /** `<subjectType>:<subjectId>`: the order key. */
    subjectKey: text("subject_key").notNull(),
    payload: jsonb("payload").$type<OwedEventPayload>().notNull(),
    /** The person the fact is about or for: the events row's user, the read floor. */
    userId: text("user_id").notNull(),
    workspaceId: uuid("workspace_id"),
    /** The chain the fact belongs to (reactions plan R2), or null. */
    cause: jsonb("cause").$type<TransitionCause>(),
    /** A producer's own key for the fact: owed once whoever sends it twice. */
    dedupeKey: text("dedupe_key"),
    /** The `events` row once appended (= id). */
    eventId: uuid("event_id"),
    /** Reactors already delivered, so a retry never re-sends one. */
    delivered: text("delivered").array().notNull().default([]),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    /** A dispatcher's lease, then the retry backoff. NULL = due now. */
    claimedUntil: timestamp("claimed_until", {
      mode: "date",
      withTimezone: true,
    }),
    emittedAt: timestamp("emitted_at", { mode: "date", withTimezone: true }),
    parkedAt: timestamp("parked_at", { mode: "date", withTimezone: true }),
    /** When the fact was owed: the `events` row's timestamp. */
    createdAt: timestamp("created_at", { mode: "date", withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    dedupeUq: uniqueIndex("event_outbox_dedupe_uq")
      .on(table.dedupeKey)
      .where(sql`${table.dedupeKey} IS NOT NULL`),
    pendingIdx: index("event_outbox_pending_idx")
      .on(table.createdAt)
      .where(sql`${table.emittedAt} IS NULL AND ${table.parkedAt} IS NULL`),
    subjectIdx: index("event_outbox_subject_idx")
      .on(table.subjectKey, table.seq)
      .where(sql`${table.emittedAt} IS NULL AND ${table.parkedAt} IS NULL`),
    // The prune (delivered + 7 days) and the parked count read these.
    emittedIdx: index("event_outbox_emitted_idx")
      .on(table.emittedAt)
      .where(sql`${table.emittedAt} IS NOT NULL`),
    parkedIdx: index("event_outbox_parked_idx")
      .on(table.parkedAt)
      .where(sql`${table.parkedAt} IS NOT NULL`),
  })
);

export type EventOutboxRow = typeof eventOutbox.$inferSelect;
