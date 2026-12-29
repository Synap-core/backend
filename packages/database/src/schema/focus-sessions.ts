/**
 * Focus Sessions Schema
 *
 * A focus session is a goal-bound user work session — a discrete "working
 * mode" where the user (and optionally IS agents) collaborate toward a
 * stated objective.
 *
 * This is WORKFLOW-SIDE infrastructure, not data-side. It has no relationship
 * to the `sessions` table, which is IS memory/compaction machinery.
 *
 * ── LIFECYCLE ───────────────────────────────────────────────────────────────
 * This block must account for EVERY member of `FocusSessionStatus`. It did not:
 * it described `active → paused ↔ active → closed (or → stale)` while the enum
 * also carried `forming` and `scheduled`, two pre-start states the prose had
 * never heard of. A guard now derives both sets and fails when they diverge
 * (`__tests__/focus-session-lifecycle-doc.test.ts`), so a new status cannot be
 * added without this paragraph being updated in the same commit — prose alone
 * decays exactly the way the first version of this note did.
 *
 * PRE-START (a row exists; the work has not begun):
 *   - scheduled — waits for a CLOCK. The session was materialized ahead of time
 *     for a moment it is FOR; a person opens it when that moment arrives.
 *     Produced by `materializeScheduledSession`
 *     (api services/focus-sessions/schedule-session.ts) from a playbook whose
 *     `schedule.mode` is `"appointment"`. This is its ONLY producer.
 *   - forming — PLANNED (founder decision P1, 21 Nov 2026): a step of a plan
 *     that has not started. Born by the session door (`start_session`, a
 *     capture plan's `sessions[]`, their approvals) when the step waits — a
 *     blocker or a later `plannedFor` — unless `startNow` (P4). It owes
 *     nothing (the owed-slot predicate), is not where a write is filed
 *     (`IN_FLIGHT_SESSION_STATUSES`), never reads as running, and WAKES to
 *     `active` when its last blocker delivers and its date comes (api
 *     `planned-wake.ts`: the unblock reactor + the hourly sweep), or when
 *     someone starts it. It stays in the one-live-run index: a planned run IS
 *     the run for its subject. Triage is still orthogonal: acceptance is a
 *     RECEIPT (`metadata.triage.acceptedAt`), not a status.
 *
 * RUNNING:  active → paused ↔ active
 *
 * EXITS (terminal — every one MUST go through `completeFocusSession`):
 *   closed · failed · cancelled
 *
 * NON-TERMINAL DECAY:
 *   - stale — auto-set by the focus-session reaper (C8 lifecycle hygiene) when
 *     an `active`/`paused` row has had no `updatedAt` activity for
 *     REAPER_STALE_HOURS. Non-destructive: the row can still be
 *     completed/reopened like any other session; it only stops counting as a
 *     live "in progress" session. The reaper is scoped to `('active','paused')`
 *     ONLY — a `scheduled` row is never aged out, which is why the appointment
 *     producer owns its own non-accumulation policy (roll-forward) rather than
 *     relying on the reaper.
 */

import { sql, type SQLWrapper } from "drizzle-orm";
import {
  pgTable,
  uuid,
  text,
  varchar,
  jsonb,
  integer,
  boolean,
  timestamp,
  index,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { createInsertSchema, createSelectSchema } from "drizzle-zod";

/**
 * The partial unique index that IS "one live run per object" (0427): at most
 * one live (active, paused, forming, stale) session per (playbook, subject,
 * owner) among the runs that hold the slot (`one_live_per_subject`). The run
 * door recognises its conflict by this name (`uniqueViolationConstraint`).
 */
export const ONE_LIVE_RUN_INDEX = "uniq_focus_sessions_one_live_run";

/**
 * The index on the conversation a session's client key names (0504).
 */
export const CLIENT_KEY_CONVERSATION_INDEX =
  "idx_focus_sessions_client_key_conversation";

/**
 * The conversation a session's client key names (`key:<uuid>|conv:<conversation>`,
 * `parseRunnerClientKey` in api `session-runners.ts`): everything after the
 * FIRST `|conv:`, NULL when the key names none. ONE expression for the index
 * (0504) and the conversation change feed's read (`conversationSessionsWhere`):
 * Postgres uses an expression index only when the query carries the same
 * expression, so neither side may write its own. Literals only, never a bind
 * parameter (a generic plan cannot match a parameterised expression).
 */
export function clientKeyConversationSql(metadata: SQLWrapper) {
  return sql`substr(${metadata} ->> 'clientKey', nullif(strpos(${metadata} ->> 'clientKey', '|conv:'), 0) + 6)`;
}

/**
 * One stage a session ENTERED (0382), oldest first — the shape of a goal's
 * `ProjectTrackStageHistoryEntry` (0274) plus where the move came from.
 * Appended by `appendSessionStageHistory` in the write that sets
 * `current_stage`. A re-entered stage is a NEW entry.
 */
export interface SessionStageHistoryEntry {
  stageKey: string;
  /** The stage it came from; `null` when the session had none. */
  fromStage: string | null;
  /** ISO-8601. */
  enteredAt: string;
  /** Who moved it: the agent's user id when an agent drove it, else the human. */
  actor: string;
  /** The human the move is attributed to (the reviewer, on an approval). */
  userId: string;
  /**
   * Which writer recorded it: the stage door, a re-applied approval, or a
   * deploy approval answered by the person's hands-off window (0582), which
   * nobody clicked.
   */
  via: "advance" | "approval" | "hands_off_window";
  /**
   * The step advanced by itself (W6), nobody moved it: `transitionId` is the
   * fact that did, null for a grade. Absent on every other move.
   */
  bySystem?: { transitionId: string | null };
}

export enum FocusSessionStatus {
  ACTIVE = "active",
  PAUSED = "paused",
  CLOSED = "closed",
  FORMING = "forming",
  SCHEDULED = "scheduled",
  FAILED = "failed",
  CANCELLED = "cancelled",
  /** Auto-set by the focus-session reaper (C8): active/paused with no
   *  `updatedAt` activity for REAPER_STALE_HOURS. Not terminal — see the
   *  lifecycle note above. */
  STALE = "stale",
}

export const focusSessions = pgTable(
  "focus_sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /**
     * Which workspace this session is scoped to.
     * Nullable since Phase 4: a project-scoped session spans workspaces and
     * is anchored by projectId instead. Workspace-scoped sessions keep this
     * non-null (enforced at the application layer, not DB).
     */
    workspaceId: text("workspace_id"),
    /**
     * Project this session is scoped to (project-centric-scope Phase 4).
     * When set, the session belongs to a project and may span multiple
     * workspaces. Mutually exclusive with a workspace-only scope: at least one
     * of workspaceId / projectId should be non-null (enforced by the caller).
     *
     * Points at the `projects` TABLE. (This comment previously said "FK to
     * entities.id — projects are entities with profileSlug='project'"; that was
     * written before migration 0151, which consolidated entity-based projects
     * into the table and deactivated the `project` profile. The table is the
     * canonical project.)
     */
    projectId: uuid("project_id"),
    /**
     * The TRACK this session was born inside (`project_tracks`, 0272) — the
     * method, within the project, that this piece of work advances. NULL for
     * almost every session. FK ON DELETE SET NULL (declared in 0272, not here:
     * `project-tracks.ts` imports `projects`, and a reference from this file
     * would make every session read depend on that module's load order).
     * When set, `projectId` is the track's project — validated at the doors
     * (`services/tracks`).
     */
    trackId: uuid("track_id"),
    /**
     * The STAGE of its track this session was FILED at (0274) — a key of the
     * track's pinned `definition_snapshot.stages`. Stamped at birth (default:
     * the track's current stage) and never re-derived. NOT the session's own
     * playbook phase (`currentStage` below — a different axis). NULL when the
     * session has no track, or predates 0274.
     */
    trackStage: text("track_stage"),
    /**
     * How this session came to exist — the TYPED replacement for sniffing
     * `metadata.automationId` / `metadata.source` (migration 0240).
     *
     * `"automation"` sessions are an automation run wearing a session's shape;
     * they belong on the automation ledger, not in a list of work sessions.
     * Deriving that from untyped JSONB in the UI meant every list and filter
     * re-computed the distinction, and none could group by it. Values mirror the
     * app-level `FocusSessionOrigin` union — deliberately not a DB enum so the
     * vocabulary can extend without a migration.
     *
     * `"human"` is a session a PERSON started at a door with no agent identity.
     * It is the value the triage lens keys on by absence: agent/automation/
     * inbound sessions need a look, a session the operator opened themselves
     * does not. Before it existed every human-started session read back as
     * `"agent"`, so the lens could not tell the two apart at all.
     *
     * NULL means "not yet classified": readers fall back to the legacy metadata
     * sniff, so a row written by an un-migrated writer still resolves correctly.
     */
    origin: text("origin").$type<
      "playbook" | "automation" | "agent" | "human"
    >(),
    /**
     * The entity this session is "about" — the subject spine anchor.
     * Process North Star Wave 0: links a session to a specific subject entity
     * (e.g. a person, company, or deal) so playbook flows can act on it.
     * FK enforced at the application layer (no hard DB constraint to avoid
     * ordering issues). Added by 0139_process_subject_spine.sql.
     */
    subjectEntityId: uuid("subject_entity_id"),
    /** Owner — the human who started it. */
    userId: text("user_id").notNull(),
    /**
     * IS correlation ID — set when IS takes over the session.
     * UNIQUE nullable: one session per IS correlation context.
     */
    correlationId: text("correlation_id"),
    /**
     * Short optional NAME (one line), separate from `goal` — the outcome, which
     * may be a paragraph. NULL means untitled: surfaces display the goal's first
     * line through `resolveSessionTitle` (@synap-core/types/focus-sessions).
     * Added by 0262_focus_sessions_title.sql.
     */
    title: varchar("title", { length: 200 }),
    /** "What are you trying to accomplish?" */
    goal: text("goal").notNull(),
    /** Current lifecycle state. */
    status: text("status", {
      enum: [
        "active",
        "paused",
        "closed",
        "forming",
        "scheduled",
        "failed",
        "cancelled",
        "stale",
      ],
    })
      .notNull()
      .default("active"),
    /** Which session template was used to bootstrap this session (optional). */
    templateId: text("template_id"),
    /**
     * The Playbook this session was instantiated from (config → runtime link).
     * FK enforced at the DB level (migration 0126, ON DELETE SET NULL).
     * Supersedes the loose `templateId` text stub.
     */
    playbookId: uuid("playbook_id"),
    /**
     * This run HOLDS its object's one live slot (0427, "one live run per
     * object"): a person's run started through the run door (`playbooks.run`,
     * and so Hub REST, MCP and the approved replay) without "start another".
     * The partial unique index {@link ONE_LIVE_RUN_INDEX} lets one such row be
     * live per (playbook, subject, owner); the door catches the conflict and
     * answers `already_running` with the live run. Written ONCE, at birth, by
     * the row writer (`insertFocusSessionRow`); never cleared, so ending the
     * run (any terminal status) is what frees the object. FALSE for every
     * other session: fan-out and hand-off children, automation runs, "start
     * another" runs and every row from before 0427.
     */
    oneLivePerSubject: boolean("one_live_per_subject").notNull().default(false),
    /**
     * Expected deliverables declared at session start.
     *
     * Shape: `ExpectedOutput[]` (@synap/playbooks) — that interface is the SSOT
     * and this comment is a mirror, so read it there rather than trusting the
     * list below to be current (it has already been stale once, omitting four
     * shipped fields). Fields today:
     *   kind, label, icon?                  — client-authored
     *   status?: "pending" | "done"         — per-item lifecycle, defaults to
     *       "pending" when omitted, stamped by ONE door only:
     *       `satisfyExpectedOutputs`, on approval of a session-scoped proposal
     *   claimedDone?: boolean               — the AGENT's own UNVERIFIED mark;
     *       deliberately a different field from `status`
     *   satisfiedByProposalId?              — lineage of the approval above
     *   delegatedTo?, delegatedAt?          — agent→agent delegation (never a
     *       claim of delivery; the slot stays pending)
     *   returnedReason?, returnedAt?        — reviewer's note when a proposal
     *       claiming the slot was rejected; the slot returns to the board
     *   owner?: "human" | "agent"           — who the slot waits on. ABSENT
     *       MEANS "agent": no DB default and no backfill, so every row stored
     *       before the field existed is semantically unchanged
     *   blockedReason?                      — closed set (`BLOCKED_REASONS`),
     *       why the agent could not take it; only with owner="human"
     *   why?: string                        — one line, WHICH thing is missing
     *
     * Every one of these is a shape-within-jsonb addition — no column, no
     * migration. Adding another follows the same path.
     */
    expectedOutputs: jsonb("expected_outputs").default([]),
    /**
     * The channel room for this session.
     * Nullable — created on session start and wired back via update.
     */
    channelId: uuid("channel_id"),
    /** 0-100 progress, updated by IS. Null until IS sets it. */
    progress: integer("progress"),
    /**
     * Active playbook stage key (PlaybookStage.key). Seeded from the playbook's
     * first stage on instantiation; advanced via the update doors. Stays NULL
     * for stageless playbooks (progress-only) — NEVER becomes NOT NULL.
     */
    currentStage: text("current_stage"),
    /**
     * Every stage this session ENTERED, oldest first (0382): appended in the
     * write that moves `current_stage` (`appendSessionStageHistory`), never
     * into the transition outbox (a stage row there would hide a hold).
     * Empty for moves before 0382.
     */
    stageHistory: jsonb("stage_history")
      .$type<SessionStageHistoryEntry[]>()
      .notNull()
      .default([]),
    /**
     * Agent IDs invited to this session — an INVITE LIST, not a participant set.
     * NOTHING appends to it after create/update: an agent that joins and works
     * never lands here. The authoritative participant set is DERIVED from the
     * proposals filed against the session (`trpc.focusSessions.get` →
     * `participants`). Kept for the create-time invite; do not read it as truth.
     */
    agentIds: text("agent_ids").array().default([]),
    /** Set when the session transitions to `closed`. */
    closedAt: timestamp("closed_at", { withTimezone: true }),
    /** Verification report: Test results and verification outcomes (single closing report). */
    verificationReport: jsonb("verification_report"),
    /**
     * SessionCriterion[] (@synap/playbooks) — the binary contract this session
     * is graded against. Copied from the playbook at instantiate or declared by
     * an agent on an ad-hoc session; graded by rows in `session_evaluations`
     * (never on this row). Added by 0267.
     */
    criteria: jsonb("criteria").notNull().default([]),
    /**
     * PlaybookStage[] — THIS SESSION'S OWN PHASES. Seeded from the playbook at
     * instantiate; `[]` for a session that declares none, which is the same
     * draw a stageless playbook produces.
     *
     * It is the SESSION's answer, not the run's: the stage GATE still resolves
     * against `playbook_runs.definitionSnapshot.stages` first
     * (`services/playbooks/stage-gate.ts`), because that is what the run was
     * started with and what it must be judged against. This column is what the
     * session is doing, which is what a person reads — and it is why a session
     * running NO playbook can have phases at all.
     *
     * Mirrors `expectedOutputs` and `criteria` above: seeded from the template,
     * authorable afterwards, never read back off the template for display.
     */
    stages: jsonb("stages").notNull().default([]),
    /**
     * Free-form session metadata bag (additive — 0160). Shallow-merged by the
     * Hub PATCH door and the automation `session_update` output subtype. Used
     * e.g. for `grantStatus` (a sub-object an automation maintains while driving
     * a playbook session). Defaults to `{}` so a fresh row is never NULL.
     */
    metadata: jsonb("metadata").notNull().default({}),
    startedAt: timestamp("started_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    // Partial unique index — only one session per IS correlation context.
    correlationIdIdx: uniqueIndex("idx_focus_sessions_correlation_id").on(
      table.correlationId
    ),
    workspaceIdIdx: index("idx_focus_sessions_workspace_id").on(
      table.workspaceId
    ),
    userIdIdx: index("idx_focus_sessions_user_id").on(table.userId),
    statusIdx: index("idx_focus_sessions_status").on(table.status),
    playbookIdIdx: index("idx_focus_sessions_playbook_id").on(table.playbookId),
    projectIdIdx: index("idx_focus_sessions_project_id").on(table.projectId),
    trackIdIdx: index("idx_focus_sessions_track_id").on(table.trackId),
    trackStageIdx: index("idx_focus_sessions_track_stage").on(
      table.trackId,
      table.trackStage
    ),
    subjectEntityIdIdx: index("idx_focus_sessions_subject_entity_id").on(
      table.subjectEntityId
    ),
    // Partial unique index: one active session per channel.
    // Also serves as the covering index for channels.ts per-message lookup
    // (WHERE channel_id = ? AND status = 'active'). NULL channel_id excluded
    // so CLI/API sessions without a channel remain unconstrained.
    activeChannelIdx: uniqueIndex("idx_focus_sessions_active_channel")
      .on(table.channelId)
      .where(sql`status = 'active' AND channel_id IS NOT NULL`),
    // Any-status room lookup (0298): the 0297 room triggers and the lens
    // container read match `channel_id = ?` with no status filter, which the
    // partial index above cannot serve.
    channelIdIdx: index("idx_focus_sessions_channel_id").on(table.channelId),
    // "Does this rule run have a session?" (0303): the lens rule-run read, the
    // run ledger and the run reaper anti-join on this expression.
    automationRunIdIdx: index("idx_focus_sessions_automation_run_id")
      .on(sql`(${table.metadata}->>'automationRunId')`)
      .where(sql`(metadata->>'automationRunId') IS NOT NULL`),
    // "Which sessions did this enablement open?" (0323): the worker reads
    // (worker-enablement.ts, listEnabledWorkers) match and group on it.
    automationIdIdx: index("idx_focus_sessions_automation_id")
      .on(sql`(${table.metadata}->>'automationId')`)
      .where(sql`(metadata->>'automationId') IS NOT NULL`),
    // "Which sessions did this conversation start?" (0504): the conversation
    // change feed (synap-bridge's long-poll) reads it on every wake; before
    // it, every one of the person's sessions was read (54k on the founder's).
    clientKeyConversationIdx: index(CLIENT_KEY_CONVERSATION_INDEX).on(
      sql`(${clientKeyConversationSql(table.metadata)})`
    ),
    // One live run per object (0427): see ONE_LIVE_RUN_INDEX. The status
    // list is LIVE_RUN_SESSION_STATUSES (@synap-core/types/focus-sessions),
    // pinned equal by migrations-0427.pglite.test.ts.
    oneLiveRunIdx: uniqueIndex(ONE_LIVE_RUN_INDEX)
      .on(table.playbookId, table.subjectEntityId, table.userId)
      .where(
        sql`one_live_per_subject AND status IN ('active', 'paused', 'forming', 'stale')`
      ),
    // A person's sessions newest first without the automation rows (0462):
    // the agent doors' default population (`notAutomationSessionWhere` in
    // services/focus-sessions/session-kind.ts renders this exact predicate).
    userStartedNotAutomationIdx: index(
      "idx_focus_sessions_user_started_not_automation"
    )
      .on(table.userId, table.startedAt.desc(), table.id.desc())
      .where(
        sql`NOT coalesce((("origin" = 'automation' OR ("metadata" #>> '{automationRunId}' IS NOT NULL or "metadata" #>> '{automationId}' IS NOT NULL)) AND "metadata" #>> '{triage,acceptedAt}' IS NULL AND "status" <> 'scheduled' AND "metadata" #>> '{kind}' IS DISTINCT FROM 'agent-proposal-package'), false)`
      ),
  })
);

export type FocusSession = typeof focusSessions.$inferSelect;
export type NewFocusSession = typeof focusSessions.$inferInsert;
export const insertFocusSessionSchema = createInsertSchema(focusSessions);
export const selectFocusSessionSchema = createSelectSchema(focusSessions);
