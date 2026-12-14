import {
  pgTable,
  uuid,
  text,
  jsonb,
  timestamp,
  index,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { users } from "./users.js";
import { createInsertSchema, createSelectSchema } from "drizzle-zod";
import { channels } from "./channels.js";
import { commandRuns } from "./command-runs.js";
import { messages } from "./messages.js";
// The row's revision entry is declared once in `@synap-core/types` (the wire
// shape); imported to type the JSONB column below.
import type { ProposalRevision } from "@synap-core/types/proposals/row";

export type { ProposalRevision } from "@synap-core/types/proposals/row";

/**
 * Proposal Status
 */
export const ProposalStatus = {
  PENDING: "pending",
  APPROVED: "approved",
  REJECTED: "rejected",
  /** Action was on the autoApproveFor whitelist — executed immediately, audited here for traceability. */
  AUTO_APPROVED: "auto_approved",
  /** An applied (approved/auto-approved) proposal whose materialized rows were undone via `proposals.revert`. */
  REVERTED: "reverted",
  /** An external-action proposal whose dispatch call failed — proposal NOT approved. */
  APPROVAL_FAILED: "approval_failed",
  /** A pending proposal retracted by its own proposer (not a reviewer action). */
  WITHDRAWN: "withdrawn",
  /**
   * A pending proposal whose MOMENT PASSED before anyone acted — never decided.
   *
   * Distinct from every other terminal state: nobody approved it, nobody
   * rejected it, and the proposer did not recall it. It simply stopped being
   * answerable, because the live session it belonged to closed (an agent's
   * outbound call is urgent for minutes and worthless after) or because its
   * class-specific backstop elapsed.
   *
   * Measured 2026-09-02: 441 of 660 pending proposals were `capability.run`,
   * median age 11.7 days, ZERO under 24h — an entire class of corpses making the
   * real decisions harder to see.
   *
   * ⚠️ This must never be a SILENT drop. A default TTL used to exist and was
   * deliberately removed (see the C2 note in `insert-pending-proposal.ts`)
   * because it took rows out of the actionable queue with no status change and
   * no notification, while `synap_orient` still counted them — a lying count.
   * Expiry is honest precisely BECAUSE it writes a status a reader can see.
   *
   * NOT SCORED, like {@link WITHDRAWN}: `agent-scorecard`'s denominator is
   * `approved + rejected + reverted`, so an expired row moves no approve-rate
   * and can never silently raise an agent's daily-cap ceiling.
   */
  EXPIRED: "expired",
} as const;
export type ProposalStatus =
  (typeof ProposalStatus)[keyof typeof ProposalStatus];

/**
 * Universal Proposals Table
 *
 * Stores all pending update requests (proposals) for any entity type.
 * This effectively "pauses" an event until it is validated.
 */
/**
 * The APPLIED proposals that can land an automation or a playbook: the rows
 * the needs-you "turn it on" read scans (api `signals/landed-needs.ts`), and
 * the predicate of the partial index `idx_proposals_landable_applied`
 * (migration 0519). LITERAL SQL on purpose: Postgres uses a partial index
 * only when the query's own WHERE proves the index predicate, and a bound
 * parameter proves nothing in a generic plan (postgres.js prepares
 * statements). The read puts exactly this text in its WHERE; the migration
 * and the baseline carry the same text (`landed-needs-index.pglite.test.ts`
 * checks both, and that the real statement's generic plan uses the index).
 * Measured (founder's pod, 14 Dec 2026): 3,388 such rows of 95,644; 178 in
 * the last 7 days.
 */
export const LANDABLE_APPLIED_PREDICATE = `"status" IN ('approved', 'auto_approved') AND ("target_type" IN ('automation', 'playbook') OR ("data" -> 'materialized') ?| ARRAY['automationIds', 'playbookIds'] OR ("data" -> 'landed') @> '[{"kind":"automation"}]'::jsonb OR ("data" -> 'landed') @> '[{"kind":"playbook"}]'::jsonb)`;

export const proposals = pgTable(
  "proposals",
  {
    id: uuid("id").defaultRandom().primaryKey(),

    // Scoping
    workspaceId: text("workspace_id"),

    // Categorization (for filtering hooks)
    targetType: text("target_type").notNull(), // 'document', 'entity', 'whiteboard', etc.
    targetId: text("target_id").notNull(),

    // Proposal Concept
    proposalType: text("proposal_type").notNull(), // 'edit', 'comment', 'review_request'
    data: jsonb("data").notNull(), // Payload (was 'request')

    // Status Tracking
    status: text("status", {
      enum: [
        ProposalStatus.PENDING,
        ProposalStatus.APPROVED,
        ProposalStatus.REJECTED,
        ProposalStatus.AUTO_APPROVED,
        ProposalStatus.REVERTED,
        ProposalStatus.APPROVAL_FAILED,
        ProposalStatus.WITHDRAWN,
        ProposalStatus.EXPIRED,
      ],
    })
      .notNull()
      .default(ProposalStatus.PENDING),

    // Provenance: which conversation / message / run generated this proposal?
    // All nullable — existing proposals have no provenance.
    // ON DELETE SET NULL: losing the thread/run doesn't destroy the proposal record.
    createdBy: text("created_by"), // userId or agentUserId that authored this proposal
    // The HUMAN userId that filed this proposal, when a person (not an agent)
    // is the proposer. Nullable — agent-authored proposals leave this NULL and
    // carry `agentUserId` instead. Distinct from `createdBy` (which is
    // overloaded across paths) so "who proposed this" is unambiguous for the
    // proposer-only `withdraw` gate and the review UI's "mine to approve" vs
    // "mine I proposed" split.
    proposedByUserId: text("proposed_by_user_id"),
    /**
     * THE EFFECTIVE USER of the principal that authored this proposal — the
     * `effectiveUserId` of `access/key-identity.ts`, i.e.
     * `apiKeys.linkedUserId ?? apiKeys.userId`. THE OWNER FLOOR (0248).
     *
     * ── ONE FACT, TWO READINGS. Both are named; neither may drift. ──────────
     *
     * The original wording of this comment was "the HUMAN this proposal is FOR
     * … NOT the author", and that is TRUE for every human-linked principal but
     * FALSE for a POD-WIDE agent. A pod-wide agent key is minted with
     * `linkedUserId: null` on purpose (`provisionSurfaceAgentKey({podWide:true})`),
     * so its `effectiveUserId` IS its own agent-user row. Every door stamps
     * `ctx.userId`, so for such an agent this column holds an AGENT id.
     *
     * That is deliberate and must be PRESERVED, because it is the only place on
     * the row where the LINKAGE fact survives. `createdBy` is overloaded,
     * `agentUserId` says only "an agent acted", and `users.createdByUserId` is
     * the ACCOUNTABILITY anchor (who created the agent) — a value every agent
     * has, delegated or not, so it cannot distinguish them. Rewriting this
     * column to `createdByUserId` would make a global agent and a delegated
     * agent byte-identical and destroy the distinction.
     *
     * READING 1 — THE FLOOR ("who reviews this?"). NOT a raw equality. When
     * this column holds an AGENT user id, the reviewing human is that agent's
     * `users.createdByUserId`; otherwise the value IS the human. A floor that
     * compares `subjectUserId === viewerId` directly would floor a pod-wide
     * agent's proposals to a principal that is not a person — visible to
     * nobody, reviewable by nobody, undecidable forever. The resolution step is
     * mandatory, not an optimisation.
     *
     * READING 2 — THE PRINCIPAL ("did a human delegate this?"), the label
     * `routers/proposals/display.ts` emits and the browser renders:
     *     null                    → unresolved  (pre-0248 row — say so, never blank)
     *     === row.agentUserId     → global      (the agent acted as its own principal)
     *     otherwise               → delegated   (a human's identity is behind it)
     * This is a LABEL and never a FILTER. `ownAgentUserFilter`,
     * `assertProposalVisibleTo` and `computeCanReviewApproval` all key on
     * `users.createdByUserId` and must stay untouched.
     *
     * WRITER INVARIANT: every door passes the EFFECTIVE USER of the acting
     * principal (`ctx.userId`), never a derived owner. Pinned by
     * `packages/api/src/__tripwires__/subject-user-id-is-the-effective-user.test.ts`.
     *
     * The fourth, distinct "who" on this row, and the only one answerable at
     * every door:
     *   - `createdBy` is OVERLOADED (userId OR agentUserId, per door) — it has
     *     already caused ~5 bugs and is NOT an owner.
     *   - `proposedByUserId` is the human PROPOSER (human-member path only).
     *   - `agentUserId` is the AGENT actor, never a human.
     *
     * Why it exists: `userVisibleWhere`'s first branch is `isNull(workspaceId)`
     * — owner-BLIND — so a NULL-workspace proposal is visible to every user of
     * the pod. Measured 2026-09-06: 28/40 most recent proposals (70%) carry a
     * NULL workspace. There was no column to floor on.
     *
     * NOT YET A FLOOR. Nothing reads it while the existing population is NULL;
     * flooring a mostly-NULL column would HIDE rows. See the backfill note in
     * migration 0248.
     */
    subjectUserId: text("subject_user_id"),
    threadId: uuid("thread_id").references(() => channels.id, {
      onDelete: "set null",
    }),
    commandRunId: uuid("command_run_id").references(() => commandRuns.id, {
      onDelete: "set null",
    }),
    sourceMessageId: uuid("source_message_id").references(() => messages.id, {
      onDelete: "set null",
    }),

    // Attribution: which AI agent user created this proposal?
    // text to match users.id (Kratos identity IDs are stored as text, not UUID)
    agentUserId: text("agent_user_id").references(() => users.id, {
      onDelete: "set null",
    }),

    // Event-sourcing linkage: ties this proposal back to the `.requested`
    // event on the spine. correlationId groups the whole request chain;
    // requestedEventId points at the concrete originating event row.
    // Both nullable — pre-existing proposals have no linkage.
    correlationId: uuid("correlation_id"),
    requestedEventId: uuid("requested_event_id"),
    sessionId: uuid("session_id"),
    // Workflow attribution spine (D3a): the automation step run + flow node that
    // produced this proposal. Soft references (no FK) — the same pattern as
    // sessionId/correlationId above; automation_step_runs cascade-delete with
    // their run, so a soft ref keeps the proposal row durable as a trace.
    stepRunId: uuid("step_run_id"),
    nodeId: text("node_id"),
    // Project lens-context (project-centric-scope): the active project (or a
    // surface override) at proposal time. At materialization the worker stamps
    // `entity --belongs_to_project--> project` from this (falling back to the
    // producing session's projectId). Nullable — most proposals have no project.
    projectId: uuid("project_id"),

    // Agent-proposal exact-match dedup hash (G3): sha256 of the normalized
    // proposed change (see computeProposalDedupHash). Stored only for
    // agent/automation-authored rows; NULL for human-authored proposals. The
    // partial unique index below makes a duplicate PENDING agent proposal a
    // DB-level impossibility — the read-then-insert peek closes the common
    // case, this column + index closes the concurrent-insert race.
    dedupHash: text("dedup_hash"),

    // Expiry: proposals older than this are treated as expired
    expiresAt: timestamp("expires_at", { withTimezone: true }),

    // Review Metadata
    reviewedBy: text("reviewed_by"),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    // Executor-safety E2 (0209): at-most-once dispatch claim for the four
    // external executors. Atomically stamped BEFORE an irreversible external
    // send; a re-run that finds it already set skips the send. Never un-stamped.
    externalDispatchedAt: timestamp("external_dispatched_at", {
      withTimezone: true,
    }),
    rejectionReason: text("rejection_reason"),
    // Structured rejection cause (0232) — an app-level code from
    // PROPOSAL_REJECTION_REASONS (@synap/types), NOT a DB enum, so the set can
    // extend without a migration. Nullable + additive: it pairs with (never
    // replaces) the free-text `rejectionReason`.
    reasonCode: text("reason_code"),
    // Structured GOVERNANCE reason (0238) — the PROPOSE_REASON KEY the pure
    // engine (`decideAgentPolicy`, @synap/governance-policy) stamped when it
    // routed this write to review (e.g. "UNTRUSTED_ORIGIN", "DAILY_WRITE_CEILING",
    // "SCOPE_IDENTITY_CHANGE"). Nullable + additive: it is the machine-readable
    // companion to the free-text `data.reasoning` prose, so the review UI can
    // branch on WHY a write needs a human (a distinct force-propose treatment)
    // without string-matching the sentence. DISTINCT from `reasonCode` above,
    // which carries REJECTION semantics; this carries CREATION-TIME governance
    // cause. NULL for human-authored proposals and the plain default-propose case.
    governanceReason: text("governance_reason"),
    // APP ATTRIBUTION (App Connect v1): the APPLICATION (its `public_id`,
    // `app_<uuid>`) whose key filed this proposal, or NULL for a bare/human
    // write. Stamped from the request's grant (`getRequestGrant()?.clientId`)
    // at the write door, so a proposal filed by an app can render "via <app>"
    // while still naming the connecting human (`subjectUserId`). Text, not a
    // FK — the app row is revocable/deletable and attribution must survive it.
    appId: text("app_id"),
    // The calling KEY (0346, FB1020 B7): the `api_keys.id` the filing request
    // authenticated with, stamped from the request context
    // (`callingKeyAttribution()`). Tells two computers running the same agent
    // apart, and is what "the agent's OWN records" means for governance. Not a
    // FK — a key is revocable and the attribution must survive it.
    apiKeyId: uuid("api_key_id"),
    comments: jsonb("comments").default("[]"),
    // Revision history (D3b): append-only before/after snapshots of every
    // reviseProposal edit — the "human corrected the AI" quality signal the
    // analyzer loop feeds on. Each entry: { at, by, before, patch }.
    revisionHistory: jsonb("revision_history")
      .$type<ProposalRevision[]>()
      .notNull()
      .default([]),

    // Timestamps
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    // Index for "My Pending Inbox"
    workspaceStatusIdx: index("idx_proposals_workspace_status").on(
      table.workspaceId,
      table.status
    ),

    // Index for "History of this Item"
    targetIdx: index("idx_proposals_target").on(
      table.targetType,
      table.targetId
    ),

    // Provenance indexes (partial — only where value exists)
    threadIdIdx: index("idx_proposals_thread_id").on(table.threadId),
    commandRunIdIdx: index("idx_proposals_command_run_id").on(
      table.commandRunId
    ),
    sourceMessageIdIdx: index("idx_proposals_source_message_id").on(
      table.sourceMessageId
    ),
    createdByIdx: index("idx_proposals_created_by").on(table.createdBy),

    // Composite: pending proposals for a thread (used by getWorkspaceBranchTree)
    threadStatusIdx: index("idx_proposals_thread_status").on(
      table.threadId,
      table.status
    ),
    agentUserIdIdx: index("idx_proposals_agent_user_id").on(table.agentUserId),
    correlationIdIdx: index("proposals_correlation_id_idx").on(
      table.correlationId
    ),
    sessionIdIdx: index("proposals_session_id_idx").on(table.sessionId),
    projectIdIdx: index("proposals_project_id_idx").on(table.projectId),
    stepRunIdIdx: index("idx_proposals_step_run_id").on(table.stepRunId),
    // At-most-one PENDING proposal per normalized change, GLOBAL across agents
    // (indexed on dedup_hash alone — deliberately NOT on agent_user_id, so a
    // different agent proposing the identical change dedups onto the first
    // rather than colliding). findExistingPendingDuplicate peeks with the SAME
    // global scope; keep the two in sync. Partial — only pending, agent-authored,
    // hash-bearing rows are constrained; human and non-pending rows stay
    // unconstrained. Pairs with the SQL in 0208_proposals_dedup_hash.sql.
    agentDedupUnique: uniqueIndex("proposals_agent_dedup_uq")
      .on(table.dedupHash)
      .where(
        sql`${table.status} = 'pending' AND ${table.agentUserId} IS NOT NULL AND ${table.dedupHash} IS NOT NULL`
      ),
    // A channel's PROPOSED messages (0393): the pending
    // `messaging.external.send` proposals filed for it (`data.channelId`),
    // read by GET /channels/:id/proposed-messages. Pairs with the SQL there.
    // Pending requests by filing time (0490): the expiry sweep's bound
    // (api `expire-lapsed-proposals.ts`, the class lapse and the unanswered
    // requests of plan W5).
    pendingCreatedIdx: index("idx_proposals_pending_created_at")
      .on(table.createdAt)
      .where(sql`${table.status} = 'pending'`),
    // The applied rows that can land an automation or a playbook, newest
    // update first (0519): the needs-you landed read's window
    // (`LANDABLE_APPLIED_PREDICATE`).
    landableAppliedIdx: index("idx_proposals_landable_applied")
      .on(table.updatedAt.desc())
      .where(sql.raw(LANDABLE_APPLIED_PREDICATE)),
    messageChannelIdx: index("proposals_msg_channel_idx")
      .on(sql`(${table.data} ->> 'channelId')`)
      .where(
        sql`${table.proposalType} = 'messaging.external.send' AND ${table.status} = 'pending'`
      ),
  })
);

// The proposal row (`Proposal`, `NewProposal`) is an explicit interface declared
// in `@synap-core/types/proposals/row`, so clients resolve it without
// drizzle-orm. Its `status` is that package's `ProposalStatus`, proven equal to
// the const above in `../wire-parity/proposals.ts`.
export type { Proposal, NewProposal } from "@synap-core/types/proposals/row";

// Zod Schemas
export const insertProposalSchema = createInsertSchema(proposals);
export const selectProposalSchema = createSelectSchema(proposals);
