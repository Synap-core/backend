/**
 * Database Schema - Export all tables
 */

// Core user management (Kratos identity cache)
export * from "./users.js";
export * from "./federation.js";

export * from "./events.js";
export * from "./entities.js";
export * from "./entity-vectors.js";
export * from "./entity-facets.js";
export * from "./documents.js";
// The lasting names of a document's paragraphs (0617).
export * from "./document-block-names.js";
// Recall passages of a document body (0358b).
export * from "./document-passages.js";
// The Library's persistent groups (0328).
export * from "./library-groups.js";
export * from "./relations.js";
export * from "./messages.js";
export * from "./chat-turns.js";
export * from "./knowledge-facts.js";
export * from "./ai-suggestions.js";
export * from "./api-keys.js";
export * from "./api-key-external-users.js";
export * from "./mcp-connect-codes.js";
export * from "./device-auth-requests.js";
export * from "./presence.js";
export * from "./key-requests.js";
// Access P3: refusals recorded per key, and the one request that widens it (0465)
export * from "./access-requests.js";
// Personalities: a stored way Synap AI works, picked on a chat turn (0471)
export * from "./personalities.js";
export * from "./pod-oauth.js";
export * from "./webhook_subscriptions.js";

// Channels system (replaces chat-threads + thread-entities + thread-documents)
export * from "./channels.js";
export * from "./message-reactions.js";
export * from "./channel-context-items.js";
export * from "./channel-connections.js";
export * from "./channel-egress.js";
export * from "./agents.js";
export * from "./projects.js";
export * from "./roles.js";
export * from "./sharing.js";

// AI Enrichment schemas (event-based)
export * from "./enrichments.js";

// Life Feed schemas
export * from "./inbox-items.js";
export * from "./user-resource-state.js";
export * from "./user-entity-state.js";
export * from "./onboarding-journeys.js";

// Intelligence Service Registry
export * from "./intelligence-services.js";

// Intelligence Commands & Runs (Raycast-style commands + audit)
export * from "./intelligence-commands.js";
export * from "./command-runs.js";
// At-most-once receipt for a DIRECT-run WRITE/external capability verb (0219).
export * from "./capability-run-receipts.js";
export * from "./capability-intents.js";
export * from "./needs.js";

// NEW: Workspace system
export * from "./workspaces.js";
export * from "./project-members.js";

// NEW: Views system (whiteboards, timelines, etc.)
export * from "./views.js";

// NEW: User preferences
export {
  userPreferences,
  type UserPreference,
  type NewUserPreference,
  type CustomTheme,
  type DefaultTemplates,
  type CustomEntityType,
  type EntityMetadataSchemas,
  type EntityOpenMode,
  type UIPreferences,
  type GraphPreferences,
  insertUserPreferenceSchema,
  selectUserPreferenceSchema,
} from "./user-preferences.js";

// NEW: Universal Proposals
export * from "./proposals.js";
// "Later" on a request, per person (0381)
export * from "./proposal-snoozes.js";
export * from "./proposal-cluster-mutes.js";

// NEW: Entity Templates
export * from "./entity-templates.js";

// NEW: Skills (user-created AI capabilities)
export * from "./skills.js";

// Automations (trigger → step chain workflow engine)
export * from "./automations.js";

// NEW: Admin Invitations (for control plane flow)
export * from "./admin-invitations.js";

// NEW: Provisioning Tokens (one-time tokens for control-plane-provisioned backends)
export * from "./provisioning-tokens.js";

// NEW: Message Links (universal linking system)
export * from "./message-links.js";

// NEW: Agent Configs (centralised user preferences for AI agent behaviour)
export * from "./agent-configs.js";

// Agent Templates (0404): AI programs installed by the catalog kind `agent`
export * from "./agent-templates.js";

// Agent Duties (0469): what an agent is for, chosen from a catalog
export * from "./agent-duties.js";

// NEW: MCP Servers (workspace-level Model Context Protocol server registry)
export * from "./mcp-servers.js";

// NEW: Dynamic Schema System (Profiles + Properties + Relation Definitions)
export * from "./property-defs.js";
export * from "./profiles.js";
export * from "./profile-properties.js";
export * from "./entity-property-index.js";
export * from "./relation-defs.js";
export * from "./profile-relations.js";

// NEW: Secrets Vault (encrypted password/key storage)
export * from "./secrets-vault.js";

// Connection sync state (0547): one person's sync run state and intake rules
// per connection x kind, off the shared provider tool row (finding b2c546a4).
export * from "./connection-sync-state.js";

// Code-host landings (0574): the space each of a person's GitHub installations
// brings its facts into, chosen on the GitHub account page.
export * from "./code-host-landings.js";

// NEW: Session-Scoped Memory System
// Sessions group messages into bounded interaction periods.
// CompactedStates are offline-produced structured memory snapshots.
export * from "./sessions.js";
export * from "./compacted-states.js";

// NEW: Knowledge Keys (pod-wide procedural knowledge for agents)
export * from "./knowledge-keys.js";

// NEW: Dynamic Widget Registry
export * from "./widget-definitions.js";
// Every kept version of a cell definition (0480)
export * from "./widget-definition-versions.js";

// Frame read log: every read a framed surface asked the frame read door for (0456)
export * from "./frame-read-log.js";
export * from "./frame-drafts.js";

// NEW: Entity External Links (connector sync tracking)
export * from "./entity-external-links.js";

// NEW: Entity Identity Signals (cross-source person dedup)
export * from "./entity-identity-signals.js";

// NEW: Unified Notification System
export * from "./notifications.js";

// NEW: Pod-to-Pod Sync (event log replication)
export * from "./sync.js";

// NEW: Sync Generation (split-brain prevention)
export * from "./sync-generation.js";

// NEW: Signal Feed (external content subscriptions, AI classifications, auto-links)
export * from "./signals.js";

// NEW: Trusted Issuers (pod-level registry of approved external services)
export * from "./trusted-issuers.js";

// NEW: Pod Settings (singleton row holding pod-wide defaults — intelligence + proactive)
export * from "./pod-settings.js";

// Account recovery codes (pod-local one-time look-up secrets, hashed)
export * from "./account-recovery-codes.js";
export * from "./grants.js";
export * from "./grant-roles.js";
export * from "./apps.js";

// NEW: Source Configs & Subscriptions (pluggable feed source providers)
export * from "./source-configs.js";

// NEW: Feeds (feed scheduling & status)
export * from "./feeds.js";

// NEW: Messaging Accounts (provider-agnostic connected messaging accounts)
export * from "./messaging-accounts.js";

// NEW: Cell Instances (persisted instances of the universal cell rendering unit)
export * from "./cell-instances.js";

// NEW: AI Provider Registry (pod-level, synced to IS on change)
export * from "./ai-providers.js";

// NEW: AI Provider Credentials (per-workspace and per-user key overrides)
export * from "./ai-provider-credentials.js";

// NEW: Focus Sessions (goal-bound user work sessions — workflow side, not data side)
export * from "./focus-sessions.js";
// Session evaluations — the graded verdicts against focus_sessions.criteria (0267)
export * from "./session-evaluations.js";
export * from "./session-runners.js";
// Proposal apply runs — a large approval applied by a background job (0352)
export * from "./proposal-apply-runs.js";
export * from "./box-runs.js";
// Installations — capabilities installed on the person's computers, their
// bindings, host-runner jobs and remembered provider choices (0409)
export * from "./installations.js";
export * from "./installation-bindings.js";
export * from "./host-jobs.js";
// API usage telemetry — calls per key / client / conversation, 5-min buckets (0364)
export * from "./api-usage-buckets.js";
// Server faults — the exact cause of each 5xx by errorId, pod admins only (0392)
export * from "./server-faults.js";
// Perf report — statement intervals and MCP tool timings, pod admins only (0570)
export * from "./perf-report.js";

// Agent Skills were merged into the `skills` table (migration 0133_merge_agent_skills.sql);
// the `agent_skills` table is gone and its declaration deleted. Use `skills` from skills.ts.

// NEW: Artifacts (artifact ledger — lifecycle + provenance on cell instances; Phase 1 of Desk system)
export * from "./artifacts.js";

// NEW: Playbooks & Capability Substrate (CONFIG) — registered tools, session
// templates (playbooks), and the polymorphic config/runtime graph (links).
export * from "./tools.js";
export * from "./playbooks.js";
// Provider integrations (CONFIG) — credential backend registry (Nango, Vault, etc.)
// + the specific services each exposes (gmail, gdrive, openai…). Links into the
// secrets vault via `provider_integration_id` FK for OAuth/vault routing.
export * from "./provider-integrations.js";
// Capability containers (CONFIG) — named bundles grouping tools/skills/built-ins
// (parts attach via `links`: part --member_of--> capability).
export * from "./capabilities.js";
export * from "./links.js";
// Playbook run ledger (RUNTIME) — one row per playbook execution (executor spine, P3).
export * from "./playbook-runs.js";
export * from "./session-stage-runs.js";
// Playbook → automations composition (CONFIG) — first-class editable join that
// promotes the read-only `automation --member_of--> playbook` link edges (0179).
export * from "./playbook-automations.js";
// Playbook enrollments (RUNTIME) — entity ↔ playbook, many entities per playbook,
// promotes the single focus_sessions.subject_entity_id fake (0180).
export * from "./playbook-enrollments.js";
// Project tracks (RUNTIME) — a METHOD (project-scoped playbook) running inside
// one project; sessions are born inside a track (focus_sessions.track_id, 0272).
export * from "./project-tracks.js";
// Who is on a goal (0348) — owner, judge, delegates with commitments, integrator.
export * from "./track-participants.js";

// Entity centrality (Horizon Phase 3) — batch-computed global PageRank score per
// entity. Side table, recomputed by the pagerank-centrality job; read by Horizon.
export * from "./entity-centrality.js";

// (capability_templates removed in migration 0154 — capability templates live on
// the Control Plane only; the pod stores none.)
//
// Capability Template CACHE (0155) — a pod-local stale-while-revalidate mirror of
// the CP catalog so the catalog NEVER blocks on the CP. NOT a source of truth.
export * from "./capability-template-cache.js";

// CP Catalog Cache (0184) — generalizes the above to all four marketplace
// kinds (capability | automation | template | cell), source-dimensioned for
// future catalog-provider federation (P2.4-B / P2.10.2). The old
// capability_template_cache stays in place unchanged — cutover is a later wave.
export * from "./cp-catalog-cache.js";
export * from "./official-catalog-digests.js";

// Provenance vocabulary (createdByKind column type — must be public so tsc
// can name router return types without referencing internal dist paths)
export type { ProvenanceKind } from "./provenance.js";

// Governance Rules (0215) — the ONE store for agent/pod auto-approve policy
// (Governance Convergence Plan, Phase A). Storage only here; resolver + engine
// rung 2.8 wiring land in a separate wave.
export * from "./governance-rules.js";
export * from "./renderer-bindings.js";
// Renderer bundles (0436): a bundle row + its one host-module set.
export * from "./renderer-bundles.js";

// Governance Ceilings (0236) — the store for NUMERIC governance limits (sibling
// to governance_rules' verdicts). First axis: daily_write_count → rung 2.56.
export * from "./governance-ceilings.js";
export * from "./compute-leases.js";
// Devices (0461): the devices registry (`fleet`).
export * from "./devices.js";
// Realtime room tickets (0438): a pod app opens a live Yjs room.
export * from "./realtime-room-tickets.js";

// Config Settings (0235) — a general, layered per-granularity config store that
// MIRRORS governance_rules. Used first for GUIDELINES (natural-language intent
// injected into message.interpret via resolveGuidelines).
export * from "./config-settings.js";

// Personal ICS calendar-feed tokens (0255) — one live hashed token per user.
export * from "./calendar-feed-tokens.js";

// Lifecycle transition outbox (0324, review D8) — the event a status move owes,
// written in the move's own transaction; dispatched + retried from here.
export * from "./lifecycle-transition-outbox.js";
export * from "./status-signal-raised.js";
export * from "./status-wait-episode.js";

// Inbound webhook deliveries + observation keys (0372, pipeline-health W1):
// stored before the door answers, and one row per observed fact.
export * from "./inbound-deliveries.js";

// Health snapshots (0476, pod health W1): one stored reading per registered
// health metric per tick.
export * from "./health-snapshots.js";

// Waits (0499, Waits plan W1): one row per Wait; the one write door is
// services/waits/waits-service.ts.
export * from "./waits.js";

// The event outbox (0502, durable-events plan E2): one row per fact a door
// owes; the door is `oweEvent` (@synap/events), the store
// services/event-outbox.ts.
export * from "./event-outbox.js";

// The scheduled jobs' run ledger (0532): one row per scheduled pg-boss queue;
// the write is services/scheduled-job-runs.ts.
export * from "./scheduled-job-runs.js";

// Write receipts (0531): a guarded write's claim and first answer, replayed to
// a retry (Hub Idempotency-Key, MCP write tools); the store is
// packages/api/src/services/write-receipts/write-receipts.ts.
export * from "./write-receipts.js";

// Projections of the events log (0548): the newest snapshot per repo and the
// newest activity per session, written by triggers on `events`; read joined to
// their event through the read door (@synap/database/read-events).
export * from "./event-projections.js";

// The needs-you agent clock per session (0550): the newest agent event and
// the newest that is not the asking, written by triggers on `events`; read by
// `sessionAgentEventClocks` (utils/needs-you-predicate.ts) for an unbounded page.
export * from "./session-agent-clock.js";

// When the standing rules were last served to an agent that connects (0564,
// K2 W1); written by `stampStandingServed` (api services/knowhow).
export * from "./agent-standing-served.js";
// Needs-you as one table (0568): one row per attention item.
export * from "./needs-you-items.js";

// What stopped a session (0572).
export * from "./session-blocks.js";

// A person's hands-off windows (0595).
export * from "./hands-off-windows.js";
