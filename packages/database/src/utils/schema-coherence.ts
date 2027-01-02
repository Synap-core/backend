/**
 * Schema Coherence Validator
 *
 * Guards against silent schema drift on pod startup.
 *
 * Why this exists
 * ---------------
 * The repo abandoned drizzle-kit after migration 0003. Every schema change
 * since has been a hand-written .sql file in migrations/ or
 * migrations/. Some columns/tables declared in the Drizzle schema
 * drifted — they were only added defensively in later migrations (ADD COLUMN
 * IF NOT EXISTS), and a pod that stopped at an earlier version would be
 * missing columns the runtime code expects.
 *
 * `0000_baseline_schema.sql` is the consolidated catch-up (the older
 * `0099_schema_reconciliation.sql` was folded into it). This file
 * is the *tripwire*: it runs on every server boot (right after migrations,
 * before the HTTP server starts listening) and fails loudly if any critical
 * column is still missing. If it throws, the pod exits non-zero and the
 * supervisor surfaces the error.
 *
 * The column list below is deliberately short — ~30 columns that cover the
 * recent drift. It is NOT a full schema check. Its job is to catch known
 * at-risk columns and block startup if the reconciliation migration failed
 * to run (or was reverted).
 */

import { entityIdentitySignals } from "../schema/entity-identity-signals.js";
import { getTableConfig } from "drizzle-orm/pg-core";
import { sql } from "../client-pg.js";
import {
  governancePrincipalEnum,
  governanceTargetEnum,
  governanceVerdictEnum,
} from "../schema/governance-rules.js";
import { governanceCeilingAxisEnum } from "../schema/governance-ceilings.js";
import { entityExternalLinks } from "../schema/entity-external-links.js";
import { notificationPreferences } from "../schema/notifications.js";
import { documents } from "../schema/documents.js";
import { workspaces } from "../schema/workspaces.js";
import { projectTracks } from "../schema/project-tracks.js";
import { trackParticipants } from "../schema/track-participants.js";
import { libraryGroups } from "../schema/library-groups.js";
import { documentPassages } from "../schema/document-passages.js";
import { statusWaitEpisode } from "../schema/status-wait-episode.js";
import { agentConfigs } from "../schema/agent-configs.js";
import { agentTemplates } from "../schema/agent-templates.js";
import { agentDuties } from "../schema/agent-duties.js";
import { focusSessions } from "../schema/focus-sessions.js";
import { links } from "../schema/links.js";
import { relations } from "../schema/relations.js";
import { waits } from "../schema/waits.js";
import { eventOutbox } from "../schema/event-outbox.js";
import { writeReceipts } from "../schema/write-receipts.js";
import { connectionSyncState } from "../schema/connection-sync-state.js";
import { views } from "../schema/views.js";
import { codeHostLandings } from "../schema/code-host-landings.js";
import { handsOffWindows } from "../schema/hands-off-windows.js";

/**
 * A single column the runtime requires to exist.
 *
 * `addedBy` is the filename of the migration expected to create it — used in
 * the error message so an operator knows which migration to investigate.
 */
interface RequiredColumn {
  table: string;
  column: string;
  addedBy: string;
}

/**
 * Critical columns that must exist for the API to function.
 *
 * Every column that 0099_schema_reconciliation.sql adds is listed here, plus
 * a handful of high-value columns that were added in earlier migrations but
 * whose absence has historically caused outages.
 *
 * Keep this list in sync with 0099_schema_reconciliation.sql.
 */
export const REQUIRED_COLUMNS: ReadonlyArray<RequiredColumn> = [
  // The devices registry (0461): every computer's enrolment and every runner
  // poll writes a row; a missing table or column fails them (logged, the
  // poll itself still answers) and the Devices page reads nothing.
  {
    table: "devices",
    column: "principal_user_id",
    addedBy: "0461_devices.sql",
  },
  {
    table: "devices",
    column: "manifest",
    addedBy: "0461_devices.sql",
  },
  {
    table: "devices",
    column: "last_report_at",
    addedBy: "0461_devices.sql",
  },
  {
    table: "devices",
    column: "capability_reports",
    addedBy: "0461_devices.sql",
  },
  {
    table: "devices",
    column: "retired_at",
    addedBy: "0461_devices.sql",
  },
  {
    table: "compute_leases",
    column: "device_id",
    addedBy: "0461_devices.sql",
  },
  {
    table: "space_access",
    column: "object_type",
    addedBy: "0448_space_access.sql",
  },
  {
    table: "space_access",
    column: "object_id",
    addedBy: "0448_space_access.sql",
  },
  {
    table: "space_access",
    column: "granted_by",
    addedBy: "0448_space_access.sql",
  },
  // Wave B3 provenance — tripwire on the KG core (0107). Checking 2 of the 5
  // per table is enough to confirm the migration ran (it adds all 5 together).
  //
  // Federated sign-in writes a replay receipt on EVERY exchange. If this column
  // is missing the insert throws, the pod still boots "healthy", and every
  // federated sign-in fails with an unexplained exchange error — the exact
  // silent-runtime-failure this check exists to prevent.
  {
    table: "federated_assertion_receipts",
    column: "replay_context",
    addedBy: "0196_federated_application_connection_request_lifecycle.sql",
  },
  {
    table: "entities",
    column: "created_by_kind",
    addedBy: "0107_provenance_columns.sql",
  },
  {
    table: "entities",
    column: "correlation_id",
    addedBy: "0107_provenance_columns.sql",
  },
  {
    table: "documents",
    column: "created_by_kind",
    addedBy: "0107_provenance_columns.sql",
  },
  {
    table: "documents",
    column: "correlation_id",
    addedBy: "0107_provenance_columns.sql",
  },
  {
    table: "skills",
    column: "document_ids",
    addedBy: "0149_skills_document_ids.sql",
  },
  {
    table: "skills",
    column: "body_document_id",
    addedBy: "0150_skills_body_document.sql",
  },
  {
    table: "skills",
    column: "provider_spec",
    addedBy: "0156_skill_provider_spec.sql",
  },
  {
    table: "relations",
    column: "created_by_kind",
    addedBy: "0107_provenance_columns.sql",
  },
  {
    table: "relations",
    column: "correlation_id",
    addedBy: "0107_provenance_columns.sql",
  },
  // relations — history (0565). Every reader that asks "linked now" filters on
  // `state` (`liveRelationWhere`) from W2 on, so a pod missing it would fail
  // those reads outright.
  {
    table: "relations",
    column: "state",
    addedBy: "0565_relations_state_and_history.sql",
  },
  {
    table: "relations",
    column: "updated_at",
    addedBy: "0565_relations_state_and_history.sql",
  },
  {
    table: "relations",
    column: "released_at",
    addedBy: "0565_relations_state_and_history.sql",
  },
  {
    table: "relations",
    column: "released_by",
    addedBy: "0565_relations_state_and_history.sql",
  },
  {
    table: "relations",
    column: "release_reason",
    addedBy: "0565_relations_state_and_history.sql",
  },
  {
    table: "relations",
    column: "replaced_by_link_id",
    addedBy: "0565_relations_state_and_history.sql",
  },

  // proposals — session_id FK (0119_add_session_id_to_proposals.sql)
  {
    table: "proposals",
    column: "session_id",
    addedBy: "0119_add_session_id_to_proposals.sql",
  },
  // proposals — agent-proposal dedup hash (0208). Its partial unique index is
  // the DB-level backstop against duplicate PENDING agent proposals; if the
  // column is missing the agent write path throws on every insert.
  {
    table: "proposals",
    column: "dedup_hash",
    addedBy: "0208_proposals_dedup_hash.sql",
  },
  // notifications — the open-row dedupe key (0281). Its partial unique index
  // is the race guard behind the registry's dedupe window; if the column is
  // missing, every windowed notification insert throws.
  {
    table: "notifications",
    column: "dedupe_key",
    addedBy: "0281_notifications_open_dedupe_key.sql",
  },
  // notifications — when a row's push was sent (0375). The daily push cap
  // counts it on every earned push; missing, the cap read throws and the
  // push is skipped (the row is still written and the bell still shows it).
  {
    table: "notifications",
    column: "pushed_at",
    addedBy: "0375_notifications_pushed_at.sql",
  },
  // notifications — the agent a push was about (0402). An agent's own push
  // limit counts it; missing, that count throws and the push is skipped for
  // an agent with a limit (the row is still written and the bell shows it).
  {
    table: "notifications",
    column: "push_agent_id",
    addedBy: "0402_notifications_push_agent.sql",
  },
  // The status watcher's episode claims (0376). Absent, every watcher tick
  // fails at its claim and no signal is raised.
  {
    table: "status_signal_raised",
    column: "episode_key",
    addedBy: "0376_status_signal_raised.sql",
  },
  // Wait episodes (0386, status-first PR-H). Absent, every watcher tick's
  // episode write fails (logged; the signals still raise) and the wait
  // history reads nothing.
  {
    table: "status_wait_episode",
    column: "ref_key",
    addedBy: "0386_status_wait_episode.sql",
  },
  // The status a thing waited in and the blocker's name (0408). The episode
  // writer inserts both, so without them every watcher tick fails its write.
  {
    table: "status_wait_episode",
    column: "status",
    addedBy: "0408_wait_episode_blocker.sql",
  },
  {
    table: "status_wait_episode",
    column: "blocker_key",
    addedBy: "0408_wait_episode_blocker.sql",
  },
  // Waits (0499, Waits plan W1). The one write door inserts and
  // compare-and-sets these; without them every create or settle fails.
  { table: "waits", column: "until_ref", addedBy: "0499_waits.sql" },
  { table: "waits", column: "state", addedBy: "0499_waits.sql" },
  { table: "waits", column: "since", addedBy: "0499_waits.sql" },
  { table: "waits", column: "settled_event_id", addedBy: "0499_waits.sql" },
  // A living document's scope and refresher (0387). Every document read
  // selects the row, so without them every document get and list 500s.
  {
    table: "documents",
    column: "scope",
    addedBy: "0387_document_scope_refresher.sql",
  },
  {
    table: "documents",
    column: "refresh_automation_id",
    addedBy: "0387_document_scope_refresher.sql",
  },
  // Document releases (0533, versions plan b24e4f1a). Every document read
  // selects `documentReadColumns`, which names `released_version_id`: without
  // it every document get and list 500s. The version history reads every
  // `document_versions` column (`getVersionPreview` spreads the row).
  {
    table: "documents",
    column: "released_version_id",
    addedBy: "0533_document_releases.sql",
  },
  {
    table: "document_versions",
    column: "kind",
    addedBy: "0533_document_releases.sql",
  },
  {
    table: "document_versions",
    column: "release_number",
    addedBy: "0533_document_releases.sql",
  },
  {
    table: "document_versions",
    column: "label",
    addedBy: "0533_document_releases.sql",
  },
  {
    table: "document_versions",
    column: "released_by",
    addedBy: "0533_document_releases.sql",
  },
  {
    table: "document_versions",
    column: "released_at",
    addedBy: "0533_document_releases.sql",
  },
  // notification_preferences — per-person push categories (0289). The
  // producer reads it on every os-channel notification; missing, the push
  // decision read throws, the row is still written and the bell still
  // shows it, but NO push is sent (blocking asks fall back to the category
  // default).
  {
    table: "notification_preferences",
    column: "push_prefs",
    addedBy: "0289_notification_preferences_push_prefs.sql",
  },
  // notification_preferences — per-connection pin + notify level (0316).
  // `NotificationService.create` reads it for every connection notice;
  // missing, that read throws and the notice is lost (create is non-fatal).
  {
    table: "notification_preferences",
    column: "connection_prefs",
    addedBy: "0316_notification_preferences_connection_prefs.sql",
  },
  // proposals — structured rejection cause code (0232). App-level enum
  // (PROPOSAL_REJECTION_REASONS in @synap-core/types), free-text
  // `rejection_reason` stays; the reject door persists this alongside it.
  {
    table: "proposals",
    column: "reason_code",
    addedBy: "0232_proposals_reason_code.sql",
  },
  // proposals — the HUMAN this proposal is FOR (0248). The owner floor: the
  // access layer's `userVisibleWhere` admits a NULL-workspace proposal to every
  // pod user because there was no owner column to floor on (~70% of rows).
  // Every proposal-writing door now stamps it; if the column is missing every
  // one of those inserts throws.
  {
    table: "proposals",
    column: "subject_user_id",
    addedBy: "0248_proposals_subject_user_id.sql",
  },
  // proposals — structured GOVERNANCE cause stamped at creation (0238). The
  // PROPOSE_REASON key the pure engine returned; the review UI branches on it.
  // App-level enum (@synap/governance-policy), distinct from `reason_code`
  // (which is rejection cause). If missing, the chat-AI propose insert throws.
  {
    table: "proposals",
    column: "governance_reason",
    addedBy: "0238_proposals_governance_reason.sql",
  },
  // proposals — APP ATTRIBUTION (0310, App Connect v1). The app's `public_id`
  // whose key filed the proposal, read by the review projection to render
  // "via <app>". Both proposal-writing doors (PENDING + AUTO_APPROVED receipt)
  // name it, so without the column every governed app-key write 42703s.
  {
    table: "proposals",
    column: "app_id",
    addedBy: "0310_app_attribution.sql",
  },
  // proposals — the calling KEY (0346, FB1020 B7). Stamped by every proposal
  // insert door from the request context, so without the column every
  // governed key write 42703s.
  {
    table: "proposals",
    column: "api_key_id",
    addedBy: "0346_proposals_api_key_id.sql",
  },
  // proposal_cluster_mutes — durable per-pod mute of a rejection SHAPE-cluster
  // (0233). If the table/column is missing, the mute door + the rejected-clusters
  // read's active-mute filter throw. Column check confirms the table exists.
  {
    table: "proposal_cluster_mutes",
    column: "fingerprint",
    addedBy: "0233_proposal_cluster_mutes.sql",
  },

  // property_defs — audit flagged these (0057 / 0064 / 0065)
  {
    table: "property_defs",
    column: "profile_id",
    addedBy: "0064_property_defs_profile_scoped_unique.sql",
  },
  {
    table: "property_defs",
    column: "workspace_id",
    addedBy: "0065_property_defs_workspace_scope.sql",
  },
  {
    table: "property_defs",
    column: "relation_def_id",
    addedBy: "0057_unified_relations.sql",
  },
  {
    table: "property_defs",
    column: "target_profile_id",
    addedBy: "0057_unified_relations.sql",
  },
  {
    table: "property_defs",
    column: "target_profile_ids",
    addedBy: "0598_property_defs_target_profile_ids.sql",
  },

  // channels — V2 columns (0066 drizzle + 0099 custom catch-up)
  {
    table: "channels",
    column: "scope",
    addedBy:
      "0066_channel_system_v2.sql / 0099_schema_reconciliation.sql (custom)",
  },
  {
    table: "channels",
    column: "feed_scope",
    addedBy:
      "0066_channel_system_v2.sql / 0099_schema_reconciliation.sql (custom)",
  },
  {
    table: "channels",
    column: "result_summary",
    addedBy: "0099_schema_reconciliation.sql (custom)",
  },
  {
    table: "channels",
    column: "merged_at",
    addedBy: "0099_schema_reconciliation.sql (custom)",
  },
  {
    table: "channels",
    column: "external_source",
    addedBy: "0017_channels_external_id.sql",
  },
  {
    table: "channels",
    column: "external_id",
    addedBy: "0017_channels_external_id.sql",
  },
  {
    table: "channels",
    column: "project_id",
    addedBy: "0171_channels_project_id.sql",
  },

  // inbox_items — 0003 created an early shape; the current Drizzle schema
  // grew to carry a full Life Feed payload but no numbered migration ever
  // added the new columns. The 0099 reconciliation adds them all; these
  // entries trip pod boot if a pod is missing the critical ones.
  {
    table: "inbox_items",
    column: "provider",
    addedBy: "0099_schema_reconciliation.sql",
  },
  {
    table: "inbox_items",
    column: "external_id",
    addedBy: "0099_schema_reconciliation.sql",
  },
  {
    table: "inbox_items",
    column: "timestamp",
    addedBy: "0099_schema_reconciliation.sql",
  },
  {
    table: "inbox_items",
    column: "status",
    addedBy: "0099_schema_reconciliation.sql",
  },
  {
    table: "inbox_items",
    column: "snoozed_until",
    addedBy: "0099_schema_reconciliation.sql",
  },

  // messages — renamed from conversation_messages in 0038 (custom)
  {
    table: "messages",
    column: "author_type",
    addedBy: "0038_channels_refactor.sql (custom)",
  },
  {
    table: "messages",
    column: "message_category",
    addedBy: "0038_channels_refactor.sql (custom)",
  },
  {
    table: "messages",
    column: "external_source",
    addedBy: "0038_channels_refactor.sql (custom)",
  },
  {
    table: "messages",
    column: "inbox_item_id",
    addedBy: "0038_channels_refactor.sql (custom)",
  },
  {
    table: "messages",
    column: "session_id",
    addedBy: "0047_session_scoped_memory.sql (custom)",
  },
  {
    table: "messages",
    column: "edited_at",
    addedBy: "0176_messages_edited_at.sql",
  },
  {
    table: "messages",
    column: "ephemeral",
    addedBy: "0178_messages_ephemeral.sql",
  },
  {
    table: "messages",
    column: "resolved_at",
    addedBy: "0279_object_rooms_and_comment_resolve.sql",
  },
  {
    table: "messages",
    column: "resolved_by",
    addedBy: "0279_object_rooms_and_comment_resolve.sql",
  },
  // A channel with a person (0393): every external message read and write
  // names these; missing, the channel doors and inbound recording throw.
  {
    table: "messages",
    column: "direction",
    addedBy: "0393_channel_messages_direction_status.sql",
  },
  {
    table: "messages",
    column: "delivery_status",
    addedBy: "0393_channel_messages_direction_status.sql",
  },
  {
    table: "messages",
    column: "external_message_id",
    addedBy: "0393_channel_messages_direction_status.sql",
  },

  // entities
  {
    table: "entities",
    column: "system_data",
    addedBy: "0046_entities_system_data.sql (custom)",
  },
  {
    table: "entities",
    column: "profile_id",
    addedBy: "0003_sparkling_thundra.sql",
  },

  // profiles
  {
    table: "profiles",
    column: "semantic_slug",
    addedBy: "0054_profile_semantic_slug.sql",
  },
  {
    table: "profiles",
    column: "entity_scope",
    addedBy: "0060_entity_scope_column.sql",
  },
  // NOTE: this list checks column EXISTENCE only. `profiles.entity_scope` also
  // has a required DEFAULT ('pod', migration 0220) — a wrong default silently
  // INVERTS the kind/role doctrine rather than failing, so it is checked
  // separately in `validateSchemaCoherence()` below.
  {
    table: "profiles",
    column: "default_values",
    addedBy: "0035_consolidate_data_model.sql",
  },
  {
    table: "profiles",
    column: "default_list_renderer",
    addedBy: "0024_profile_renderer_columns.sql",
  },
  {
    table: "profiles",
    column: "default_detail_renderer",
    addedBy: "0024_profile_renderer_columns.sql",
  },
  {
    table: "profiles",
    column: "default_dashboard_renderer",
    addedBy: "0106_profile_dashboard_renderer.sql",
  },
  {
    table: "profiles",
    column: "default_renderers",
    addedBy: "0112_profiles_default_renderers.sql",
  },
  // Query-understanding vocabulary (0197): plural + synonyms drive data-driven
  // type-word matching in understandQuery. Absence means a pod is on a pre-0197
  // schema where the catalog builder's `p.plural`/`p.synonyms` reads reference a
  // missing column (understandQuery still works via the KIND_CUES fallback).
  {
    table: "profiles",
    column: "plural",
    addedBy: "0197_profile_vocabulary.sql",
  },
  {
    table: "profiles",
    column: "synonyms",
    addedBy: "0197_profile_vocabulary.sql",
  },
  // Role-category grouping key (0222): drives `entity.query`'s `roleCategory`
  // selector — "entities wearing ANY role-facet in this category". Absence means
  // a pod is on a pre-0222 schema where the selector can never resolve a cohort.
  {
    table: "profiles",
    column: "role_category",
    addedBy: "0222_profiles_role_category.sql",
  },
  // Provenance + lifecycle (0263). Absence means every profile writer's
  // `origin` stamp and the probe-exclusion listing floor reference a missing
  // column — the listing read would 42703.
  {
    table: "profiles",
    column: "origin",
    addedBy: "0263_profiles_origin_lifecycle.sql",
  },
  {
    table: "profiles",
    column: "lifecycle",
    addedBy: "0263_profiles_origin_lifecycle.sql",
  },
  {
    table: "profiles",
    column: "owner_kind",
    addedBy: "0263_profiles_origin_lifecycle.sql",
  },
  {
    table: "profiles",
    column: "owner_id",
    addedBy: "0263_profiles_origin_lifecycle.sql",
  },

  // api_keys
  {
    table: "api_keys",
    column: "key_type",
    addedBy: "0044_api_keys_type_description.sql (custom)",
  },
  {
    table: "api_keys",
    column: "description",
    addedBy: "0044_api_keys_type_description.sql (custom)",
  },
  {
    table: "api_keys",
    column: "parent_key_id",
    addedBy: "0018_per_user_sub_tokens.sql",
  },
  {
    table: "api_keys",
    column: "workspace_id",
    addedBy: "0020_api_keys_workspace_scope.sql",
  },
  {
    table: "api_keys",
    column: "linked_user_id",
    addedBy: "0021_api_keys_linked_user_id.sql",
  },
  {
    table: "api_keys",
    column: "instance_id",
    addedBy: "0204_api_keys_instance_id.sql",
  },
  {
    table: "api_keys",
    column: "instance_label",
    addedBy: "0325_api_keys_instance_label.sql",
  },
  {
    table: "api_keys",
    column: "tool_profile",
    addedBy: "0280_api_keys_tool_profile.sql",
  },
  {
    table: "api_keys",
    column: "tool_groups",
    addedBy: "0280_api_keys_tool_profile.sql",
  },
  // Served-by-a-runner stamp (0385): the presence read selects it for every
  // agent roster, so without it agent lists 500.
  {
    table: "api_keys",
    column: "worker_served_at",
    addedBy: "0385_api_keys_worker_served.sql",
  },
  {
    table: "api_keys",
    column: "worker_served_version",
    addedBy: "0385_api_keys_worker_served.sql",
  },
  // The door that minted the key (0400): /mcp/redeem's 'synap-account' is
  // how the connector's keys are told apart (isSynapAccountKey).
  {
    table: "api_keys",
    column: "origin",
    addedBy: "0400_synap_account_key_origin.sql",
  },
  // Which signed-in browser a pod app's key belongs to (0592): every mint,
  // refresh and sign-out of a pod app reads it.
  {
    table: "api_keys",
    column: "oauth_family_id",
    addedBy: "0592_api_keys_oauth_family.sql",
  },

  // api_key_external_users — sub-token mappings (0018)
  {
    table: "api_key_external_users",
    column: "parent_api_key_id",
    addedBy: "0018_per_user_sub_tokens.sql",
  },
  {
    table: "api_key_external_users",
    column: "external_user_id",
    addedBy: "0018_per_user_sub_tokens.sql",
  },
  {
    table: "api_key_external_users",
    column: "synap_user_id",
    addedBy: "0018_per_user_sub_tokens.sql",
  },

  // proposals
  {
    table: "proposals",
    column: "agent_user_id",
    addedBy: "0034_proposals_agent_user_expiry.sql",
  },
  {
    table: "proposals",
    column: "project_id",
    addedBy: "0138_proposals_project_id.sql",
  },
  {
    table: "proposals",
    column: "thread_id",
    addedBy: "0037_proposals_thread_linkage.sql (custom)",
  },
  {
    table: "proposals",
    column: "correlation_id",
    addedBy: "0035_proposal_correlation.sql",
  },
  {
    table: "proposals",
    column: "proposed_by_user_id",
    addedBy: "0181_proposals_proposed_by_user_id.sql",
  },
  {
    table: "proposals",
    column: "external_dispatched_at",
    addedBy: "0209_proposals_external_dispatched.sql",
  },

  // users
  {
    table: "users",
    column: "user_type",
    addedBy: "0032_ai_agent_users.sql (custom)",
  },
  {
    table: "users",
    column: "agent_metadata",
    addedBy: "0032_ai_agent_users.sql (custom)",
  },
  {
    table: "users",
    column: "created_via",
    addedBy: "0225_users_created_via.sql",
  },
  {
    table: "users",
    column: "timezone_chosen_at",
    addedBy: "0518_users_timezone_chosen_at.sql",
  },
  // widget_definitions
  {
    table: "widget_definitions",
    column: "role",
    addedBy: "0108_widget_definitions_role.sql",
  },
  {
    table: "widget_definitions",
    column: "content_kind",
    addedBy: "0111_widget_definitions_renderer_type.sql",
  },
  {
    table: "widget_definitions",
    column: "source",
    addedBy: "0056_widget_native_columns.sql",
  },
  {
    table: "widget_definitions",
    column: "bundle_source",
    addedBy: "0056_widget_native_columns.sql",
  },
  {
    table: "widget_definitions",
    column: "deps",
    addedBy: "0030_widget_frame_renderer.sql",
  },
  {
    table: "widget_definitions",
    column: "trust_level",
    addedBy: "0034_widget_trust_level.sql",
  },
  {
    table: "widget_definitions",
    column: "view_renderer_view_types",
    addedBy: "0221_widget_definitions_view_renderer_view_types.sql",
  },
  {
    table: "widget_definitions",
    column: "external_hosts",
    addedBy: "0249_widget_definitions_external_hosts.sql",
  },
  {
    table: "widget_definitions",
    column: "content_sha256",
    addedBy: "0396_widget_definitions_content_sha256.sql",
  },
  {
    table: "widget_definitions",
    column: "reads",
    addedBy: "0456_frame_declared_reads.sql",
  },
  {
    table: "widget_definitions",
    column: "writes",
    addedBy: "0456_frame_declared_reads.sql",
  },
  {
    table: "widget_definitions",
    column: "status",
    addedBy: "0457_cell_type_lifecycle_columns.sql",
  },
  {
    table: "widget_definitions",
    column: "fallback",
    addedBy: "0457_cell_type_lifecycle_columns.sql",
  },
  {
    table: "widget_definitions",
    column: "placements",
    addedBy: "0457_cell_type_lifecycle_columns.sql",
  },
  {
    table: "widget_definitions",
    column: "anchor_kinds",
    addedBy: "0457_cell_type_lifecycle_columns.sql",
  },
  // The frame read door writes one row per read; a missing table fails every
  // frame read (the door logs before it answers).
  {
    table: "frame_read_log",
    column: "declared",
    addedBy: "0456_frame_declared_reads.sql",
  },
  // The door writes the project lens and the spaces read on every line; a
  // missing column fails every frame read.
  {
    table: "frame_read_log",
    column: "spaces_read",
    addedBy: "0473_frame_read_log_project.sql",
  },
  // The door writes the frame load and the read's depth on every line; a
  // missing column fails every frame read.
  {
    table: "frame_read_log",
    column: "depth",
    addedBy: "0513_frame_read_log_load_depth.sql",
  },
  // The frame read door claims a draft id here before it answers a draft's
  // read; a missing table fails every draft read.
  {
    table: "frame_drafts",
    column: "user_id",
    addedBy: "0463_frame_drafts.sql",
  },
  // Access P3: every grant refusal upserts here and files the key's one
  // request; "Refused lately" and the requests read them.
  {
    table: "access_refusals",
    column: "permissions_key",
    addedBy: "0465_access_requests.sql",
  },
  {
    table: "access_requests",
    column: "status",
    addedBy: "0465_access_requests.sql",
  },
  // Personalities, slice 1: every chat turn that names or inherits one reads
  // this table before it reaches the IS.
  {
    table: "personalities",
    column: "slug",
    addedBy: "0471_personalities.sql",
  },
  // Personalities, one object (0506): every door that sets an agent's duty
  // reads a personality's write mode and worker flag; an agent's "can also
  // be" list and the runner's `{ role }` match read agent_personalities.
  {
    table: "personalities",
    column: "write_mode",
    addedBy: "0506_personalities_one_object.sql",
  },
  {
    table: "personalities",
    column: "worker",
    addedBy: "0506_personalities_one_object.sql",
  },
  {
    table: "personalities",
    column: "metadata",
    addedBy: "0506_personalities_one_object.sql",
  },
  {
    table: "agent_personalities",
    column: "personality_id",
    addedBy: "0506_personalities_one_object.sql",
  },
  // Pod health (0476): the 15-min health tick writes every due metric's
  // reading here and diagnose `work` / `reactions` read it; a missing table
  // fails both.
  {
    table: "health_snapshots",
    column: "metric_key",
    addedBy: "0476_health_snapshots.sql",
  },
  {
    table: "health_snapshots",
    column: "mark",
    addedBy: "0476_health_snapshots.sql",
  },
  {
    table: "health_snapshots",
    column: "detail",
    addedBy: "0476_health_snapshots.sql",
  },
  // Cell versions (0480): every cell write records a version and moves the
  // row's pointer in the same transaction; a missing table or column fails
  // every cell write.
  {
    table: "widget_definitions",
    column: "live_version",
    addedBy: "0480_widget_definition_versions.sql",
  },
  {
    table: "widget_definition_versions",
    column: "definition",
    addedBy: "0480_widget_definition_versions.sql",
  },
  // Renderer bundle soak (0481): every 10-minute update pass reads and
  // writes the version the soak counts from; a missing column fails the pass.
  {
    table: "renderer_bundle_updates",
    column: "waiting_since_version",
    addedBy: "0481_renderer_bundle_waiting_since.sql",
  },
  {
    table: "renderer_bundle_updates",
    column: "waiting_since_published_at",
    addedBy: "0481_renderer_bundle_waiting_since.sql",
  },
  // Renderer bundle release notes (0493): every update pass writes the
  // newest version's notes; a missing column fails the pass.
  {
    table: "renderer_bundle_updates",
    column: "latest_changes",
    addedBy: "0493_renderer_bundle_latest_changes.sql",
  },
  // Draft cell versions (0482): every version write names whether it is a
  // draft; a missing column fails every cell write.
  {
    table: "widget_definition_versions",
    column: "draft",
    addedBy: "0482_widget_definition_version_drafts.sql",
  },
  {
    table: "widget_definition_versions",
    column: "approved_from",
    addedBy: "0482_widget_definition_version_drafts.sql",
  },
  // What a connection may reach (0485): the connection mirror writes and
  // pod admin's Sources reads the granted scopes; a missing column fails both.
  {
    table: "secrets",
    column: "granted_scopes",
    addedBy: "0485_secrets_granted_scopes.sql",
  },
  {
    table: "secrets",
    column: "scopes_source",
    addedBy: "0485_secrets_granted_scopes.sql",
  },
  {
    table: "secrets",
    column: "scopes_read_at",
    addedBy: "0485_secrets_granted_scopes.sql",
  },
  {
    table: "secrets",
    column: "account_label",
    addedBy: "0586_secrets_account_label.sql",
  },
  {
    table: "secrets",
    column: "account_label_read_at",
    addedBy: "0586_secrets_account_label.sql",
  },
  // A run that could not run (0484): its turn's end reads the refusals made
  // in its session; a missing column fails every run turn's end.
  {
    table: "access_refusals",
    column: "last_session_id",
    addedBy: "0484_access_refusal_session.sql",
  },
  // Several ways to connect (0491): the capability installer writes a method
  // row per way to connect, tied to its anchor tool; a missing column fails
  // every install of a capability that declares methods[].
  {
    table: "tools",
    column: "method_of",
    addedBy: "0491_tool_auth_methods.sql",
  },
  {
    table: "tools",
    column: "auth_method",
    addedBy: "0491_tool_auth_methods.sql",
  },
  {
    table: "secrets",
    column: "auth_method",
    addedBy: "0491_tool_auth_methods.sql",
  },

  // knowledge_facts — Ebbinghaus decay columns (0113)
  {
    table: "knowledge_facts",
    column: "access_count",
    addedBy: "0113_ebbinghaus_decay.sql",
  },
  {
    table: "knowledge_facts",
    column: "relevance_score",
    addedBy: "0113_ebbinghaus_decay.sql",
  },
  {
    table: "knowledge_facts",
    column: "fact_hash",
    addedBy: "0216_knowledge_facts_dedup.sql",
  },
  {
    table: "knowledge_facts",
    column: "dedup_bucket",
    addedBy: "0216_knowledge_facts_dedup.sql",
  },

  // focus_sessions — goal-bound user work sessions (0114)
  {
    table: "focus_sessions",
    column: "goal",
    addedBy: "0114_focus_sessions.sql",
  },
  {
    table: "focus_sessions",
    column: "status",
    addedBy: "0114_focus_sessions.sql",
  },

  // focus_sessions — project-centric-scope Phase 4 (0136)
  {
    table: "focus_sessions",
    column: "project_id",
    addedBy: "0136_focus_sessions_project.sql",
  },

  // focus_sessions — short optional name, separate from goal (0262)
  {
    table: "focus_sessions",
    column: "title",
    addedBy: "0262_focus_sessions_title.sql",
  },

  // Session criteria + evaluations (0267) — the contract a session is graded
  // against, and the grade. Every session read selects `criteria`; a missing
  // column 500s every session door.
  {
    table: "focus_sessions",
    column: "criteria",
    addedBy: "0267_session_criteria_and_evaluations.sql",
  },
  {
    table: "playbooks",
    column: "criteria",
    addedBy: "0267_session_criteria_and_evaluations.sql",
  },
  {
    table: "session_evaluations",
    column: "evaluator_kind",
    addedBy: "0267_session_criteria_and_evaluations.sql",
  },
  // What a grade graded (0571): every evaluation read and write names it.
  {
    table: "session_evaluations",
    column: "criterion",
    addedBy: "0571_session_evaluations_criterion.sql",
  },

  // The ONE tools list of a playbook (0419): every playbook read selects it
  // and every run turn resolves its tools from it. `required_intents` (0291)
  // is no longer read: 0419 folded it in.
  {
    table: "playbooks",
    column: "tools",
    addedBy: "0419_playbook_tools.sql",
  },
  // The rules a playbook follows (0411): without it every playbook read and
  // write that selects the column fails.
  {
    table: "playbooks",
    column: "guidance",
    addedBy: "0411_playbook_guidance.sql",
  },
  // Who runs a playbook, the tools it needs, and its kept versions (0416):
  // every playbook read selects `runner` / `requires` (absence 500s every
  // playbook list), and every definition write records a version.
  {
    table: "playbooks",
    column: "runner",
    addedBy: "0416_playbook_runner_and_versions.sql",
  },
  {
    table: "playbooks",
    column: "requires",
    addedBy: "0416_playbook_runner_and_versions.sql",
  },
  {
    table: "playbook_versions",
    column: "definition",
    addedBy: "0416_playbook_runner_and_versions.sql",
  },
  // A playbook's declared work type (0501): every playbook read selects it,
  // and every hand-off and wake reads it (`work-fit.ts`).
  {
    table: "playbooks",
    column: "work",
    addedBy: "0501_playbook_work.sql",
  },
  // Who works each step of a run (0422): the stage runner writes a row on
  // every step entry, so its absence fails every stage advance.
  {
    table: "session_stage_runs",
    column: "runner_via",
    addedBy: "0422_session_stage_runs.sql",
  },
  // A `forEach` step's batches and child runs (0424): every step entry
  // selects the row, so its absence fails every stage advance.
  {
    table: "session_stage_runs",
    column: "fan_out",
    addedBy: "0424_session_stage_runs_fan_out.sql",
  },
  // Who holds a run, and its actor (0446): every run insert names them, so
  // their absence fails every run birth.
  {
    table: "playbook_runs",
    column: "holder",
    addedBy: "0446_run_holder_and_actor.sql",
  },
  {
    table: "playbook_runs",
    column: "agent_user_id",
    addedBy: "0446_run_holder_and_actor.sql",
  },
  // One live run per object (0427): every session insert names it, so its
  // absence fails every session birth.
  {
    table: "focus_sessions",
    column: "one_live_per_subject",
    addedBy: "0427_one_live_run_per_subject.sql",
  },

  // Backup run ledger (0295). The backup container writes it with psql and
  // GET /status/backup reads it; without it every run's record is lost and the
  // pod reports "never backed up" while backups run.
  {
    table: "backup_runs",
    column: "snapshot_id",
    addedBy: "0295_backup_runs.sql",
  },

  // A SKILL's own routing intent (0292). Every registry read selects it, so a
  // missing column 500s the whole capability registry — the same shape as
  // `focus_sessions.stages` below.
  {
    table: "skills",
    column: "intent",
    addedBy: "0292_skills_intent.sql",
  },
  // The URLs a READER verb reads (0330). Selected by every registry read (the
  // url-reader resolver routes on it), so a missing column 500s the registry.
  {
    table: "skills",
    column: "url_patterns",
    addedBy: "0330_skills_url_patterns.sql",
  },
  // Home's last-seen stamp (0333). `lifecycle.home` selects it on every Home
  // read, so a missing column 500s Home.
  {
    table: "user_preferences",
    column: "home_last_seen_at",
    addedBy: "0333_user_preferences_home_last_seen.sql",
  },
  // The person's designated orchestrator (0534). The roster selects it on
  // every read (`orchestrator: true`), so a missing column 500s the roster.
  {
    table: "user_preferences",
    column: "orchestrator_agent_id",
    addedBy: "0534_orchestrator_pointer.sql",
  },
  // The grant before it named a code host (0539). Read and written beside
  // 0591's, so a missing column 500s every agent push.
  {
    table: "user_preferences",
    column: "agent_github_push",
    addedBy: "0539_agent_github_push.sql",
  },
  // The person's "agents may push" grant (0591). The code-pass door reads it
  // on every pass, so a missing column 500s every agent push.
  {
    table: "user_preferences",
    column: "agent_code_push",
    addedBy: "0591_agent_code_push.sql",
  },
  // A webhook subscription's creating key (0335). Every delivery selects it
  // to decide liveness + grant, so a missing column stops every webhook.
  {
    table: "webhook_subscriptions",
    column: "api_key_id",
    addedBy: "0335_webhook_subscriptions_api_key.sql",
  },
  // A webhook row's direction (0362). Both outbound producers select it, so
  // a missing column stops every webhook delivery.
  {
    table: "webhook_subscriptions",
    column: "direction",
    addedBy: "0362_webhook_subscriptions_direction.sql",
  },
  // An inbound source's vault reference (0562). The inbound door selects
  // every column, so a missing one 401s every source's delivery.
  {
    table: "webhook_subscriptions",
    column: "secret_ref",
    addedBy: "0562_webhook_subscriptions_secret_ref.sql",
  },
  // Site collections (0336). Every publish lookup filters on `site_share_id`
  // and the site doors read `site_config`, so without them every publish and
  // every site door 500s. The three member columns are read from C1b on.
  {
    table: "resource_shares",
    column: "site_share_id",
    addedBy: "0336_site_collections.sql",
  },
  {
    table: "resource_shares",
    column: "site_config",
    addedBy: "0336_site_collections.sql",
  },
  {
    table: "resource_shares",
    column: "public_id",
    addedBy: "0336_site_collections.sql",
  },
  {
    table: "resource_shares",
    column: "public_slug",
    addedBy: "0336_site_collections.sql",
  },
  {
    table: "resource_shares",
    column: "published_collection",
    addedBy: "0336_site_collections.sql",
  },
  // A page shared with one person (0588). The guest probe of every signed-in
  // write reads `grantee_user_id`, so without it every write 500s.
  {
    table: "resource_shares",
    column: "grantee_user_id",
    addedBy: "0588_person_page_shares.sql",
  },
  {
    table: "resource_shares",
    column: "grantee_email",
    addedBy: "0588_person_page_shares.sql",
  },
  // A public link kept, encrypted (0613). Every publish that makes a link
  // writes it, so without it publishing 500s.
  {
    table: "resource_shares",
    column: "token_encrypted",
    addedBy: "0613_share_link_kept.sql",
  },

  // A session's OWN phases (0270). Every session read selects `stages`, so a
  // missing column 500s every session door exactly as `criteria` would.
  {
    table: "focus_sessions",
    column: "stages",
    addedBy: "0270_focus_session_stages.sql",
  },

  // The Process Plane — typed tier discriminators (0240)
  {
    table: "focus_sessions",
    column: "origin",
    addedBy: "0240_process_plane_tiers.sql",
  },
  {
    table: "playbooks",
    column: "scope",
    addedBy: "0240_process_plane_tiers.sql",
  },

  {
    table: "projects",
    column: "phase",
    addedBy: "0240_process_plane_tiers.sql",
  },

  // focus_sessions — Process North Star subject spine (0139)
  {
    table: "focus_sessions",
    column: "subject_entity_id",
    addedBy: "0139_process_subject_spine.sql",
  },

  // focus_sessions — first-class playbook stages (0159)
  {
    table: "focus_sessions",
    column: "current_stage",
    addedBy: "0159_playbook_stages.sql",
  },

  // focus_sessions — free-form metadata bag (0160)
  {
    table: "focus_sessions",
    column: "metadata",
    addedBy: "0160_focus_session_metadata.sql",
  },

  // playbooks — Process North Star subject spine (0139)
  {
    table: "playbooks",
    column: "flow_automation_id",
    addedBy: "0139_process_subject_spine.sql",
  },
  {
    table: "playbooks",
    column: "subject_profile",
    addedBy: "0139_process_subject_spine.sql",
  },

  // playbooks — first-class playbook stages (0159)
  {
    table: "playbooks",
    column: "stages",
    addedBy: "0159_playbook_stages.sql",
  },

  // channel_context_items
  {
    table: "channel_context_items",
    column: "relevance_score",
    addedBy: "0047_session_scoped_memory.sql (custom)",
  },

  // agent_configs — declared in schema, never in any earlier migration
  {
    table: "agent_configs",
    column: "agent_type",
    addedBy: "0099_schema_reconciliation.sql (custom)",
  },

  // entity_identity_signals — declared in schema, never in any earlier migration
  {
    table: "entity_identity_signals",
    column: "signal_type",
    addedBy: "0099_schema_reconciliation.sql (custom)",
  },
  {
    table: "entity_identity_signals",
    column: "signal_value",
    addedBy: "0099_schema_reconciliation.sql (custom)",
  },

  // sync_generation — split-brain prevention (0101)
  {
    table: "sync_generation",
    column: "generation",
    addedBy: "0101_sync_generation_split_brain.sql",
  },
  {
    table: "sync_generation",
    column: "role",
    addedBy: "0101_sync_generation_split_brain.sql",
  },
  {
    table: "sync_generation",
    column: "split_brain_detected",
    addedBy: "0101_sync_generation_split_brain.sql",
  },

  // sync_peers.local_role — local-twin role for split-brain handling (0120)
  {
    table: "sync_peers",
    column: "local_role",
    addedBy: "0120_sync_peers_local_role.sql",
  },

  // trusted_issuers — pod-level registry of approved external services (0001)
  {
    table: "trusted_issuers",
    column: "status",
    addedBy: "0001_trusted_issuers.sql",
  },
  {
    table: "trusted_issuers",
    column: "issuer_url",
    addedBy: "0001_trusted_issuers.sql",
  },
  // Generic trusted-issuer federation (0192/0193). These server-only ledger
  // tables are a hard authentication dependency: if any is absent, fail at
  // boot rather than accepting a replayable assertion or failing mid-login.
  {
    table: "federated_identity_links",
    column: "issuer_id",
    addedBy: "0192_generic_federation_identity_links.sql",
  },
  {
    table: "federated_access_receipts",
    column: "issuer_id",
    addedBy: "0192_generic_federation_identity_links.sql",
  },
  {
    table: "issuer_identity_link_receipts",
    column: "receipt_id",
    addedBy: "0192_generic_federation_identity_links.sql",
  },
  {
    table: "federated_assertion_receipts",
    column: "issuer_id",
    addedBy: "0193_federated_assertion_receipts.sql",
  },
  // Pod-owned browser application connection ledger (0194). This remains
  // generic: it names issuers and application clients, never a particular
  // control plane or hosted deployment.
  {
    table: "federated_application_connections",
    column: "issuer_id",
    addedBy: "0194_federated_application_connections.sql",
  },
  {
    table: "federated_application_connection_requests",
    column: "continuation_hash",
    addedBy: "0194_federated_application_connections.sql",
  },

  // source_configs — pluggable feed source providers (0008)
  {
    table: "source_configs",
    column: "provider_type",
    addedBy: "0008_source_configs.sql",
  },
  {
    table: "source_configs",
    column: "config",
    addedBy: "0008_source_configs.sql",
  },
  {
    table: "source_configs",
    column: "enabled",
    addedBy: "0008_source_configs.sql",
  },

  // source_subscriptions — feeds × sources × params + cursor (0008)
  {
    table: "source_subscriptions",
    column: "feed_id",
    addedBy: "0008_source_configs.sql",
  },
  {
    table: "source_subscriptions",
    column: "source_config_id",
    addedBy: "0008_source_configs.sql",
  },
  {
    table: "source_subscriptions",
    column: "cursor",
    addedBy: "0008_source_configs.sql",
  },

  // pod_settings — singleton row holding pod-wide defaults (0020)
  {
    table: "pod_settings",
    column: "settings",
    addedBy: "0020_pod_settings.sql",
  },

  // pod_members — durable pod-membership identity (0205). Absence means a pod is
  // on a pre-0205 schema where the AccessContext pod-membership lookup / the
  // Wave 2 podShared floor branch would reference a missing table.
  {
    table: "pod_members",
    column: "user_id",
    addedBy: "0205_pod_members.sql",
  },
  {
    table: "pod_members",
    column: "pod_role",
    addedBy: "0205_pod_members.sql",
  },
  // Why a failed run stopped (0361, F3): run-turn-end writes it on a
  // budget-stopped unattended run, parent-settle and the breakers read it.
  // Missing means every run capture and every re-settle 500s.
  {
    table: "playbook_runs",
    column: "stop_reason",
    addedBy: "0361_run_stop_reason.sql",
  },
  {
    table: "automation_runs",
    column: "stop_reason",
    addedBy: "0361_run_stop_reason.sql",
  },
  // A pod_members row is access only while `removed_at` is NULL (0357, Q-B1):
  // every floor that reads the row filters on it, so a missing column 500s
  // every scoped read.
  {
    table: "pod_members",
    column: "removed_at",
    addedBy: "0357_pod_members_removed_at.sql",
  },

  // account_recovery_codes — pod-local recovery codes (0294). Absence means a
  // pod is on a pre-0294 schema where /api/account-recovery/* would reference
  // a missing table (status would 500 and redeem could never match).
  {
    table: "account_recovery_codes",
    column: "code_hash",
    addedBy: "0294_account_recovery_codes.sql",
  },
  {
    table: "account_recovery_codes",
    column: "used_at",
    addedBy: "0294_account_recovery_codes.sql",
  },

  // invite_acceptances — who an accepted invite let in (0334). Absence means
  // a pod is on a pre-0334 schema where every invite accept would fail to
  // record its acceptance.
  {
    table: "invite_acceptances",
    column: "user_id",
    addedBy: "0334_invite_acceptances.sql",
  },
  {
    table: "invite_acceptances",
    column: "invite_expires_at",
    addedBy: "0334_invite_acceptances.sql",
  },

  // grants — what one credential may touch (0305, W1). Absence means a pod is
  // on a pre-0305 schema where key identity would fail to load a grant.
  {
    table: "grants",
    column: "permissions",
    addedBy: "0305_grants.sql",
  },
  {
    table: "grants",
    column: "api_key_id",
    addedBy: "0305_grants.sql",
  },

  // grant_roles — reusable permission lists (0307). Absence means a pod is on
  // a pre-0307 schema where grantRoles.* and a role-lineage mint would fail.
  {
    table: "grant_roles",
    column: "permissions",
    addedBy: "0307_grant_roles.sql",
  },
  {
    table: "grants",
    column: "role_id",
    addedBy: "0307_grant_roles.sql",
  },
  // A built-in role's lineage (0561): every grant read and write names it.
  {
    table: "grants",
    column: "preset_id",
    addedBy: "0562_grants_preset_id.sql",
  },
  // Where a key made from a role is used (0363); every role read selects it.
  {
    table: "grant_roles",
    column: "uses",
    addedBy: "0363_key_requests_and_role_uses.sql",
  },
  // Pod-wide roles (0505): every role read filters on `scope` and the wire
  // shape carries `created_by`.
  {
    table: "grant_roles",
    column: "scope",
    addedBy: "0505_grant_roles_pod_wide.sql",
  },
  {
    table: "grant_roles",
    column: "created_by",
    addedBy: "0505_grant_roles_pod_wide.sql",
  },

  // apps — a developer's application identity (0309, App Connect v1). `public_id`
  // is the app id AND the `client_id` a grant carries; a missing column means a
  // pod is on a pre-0309 schema where register/list/grant-attach would 42703.
  {
    table: "apps",
    column: "public_id",
    addedBy: "0309_apps.sql",
  },
  {
    table: "apps",
    column: "approved_requests",
    addedBy: "0309_apps.sql",
  },
  // The actor column (0442, 0445): every read of these tables names it.
  {
    table: "automations",
    column: "agent_user_id",
    addedBy: "0442_owner_actor_columns.sql",
  },
  {
    table: "playbooks",
    column: "agent_user_id",
    addedBy: "0442_owner_actor_columns.sql",
  },
  // The person's approval of an automation's exact flow (0466): every run
  // reads it to decide whose rights judge its writes.
  {
    table: "automations",
    column: "approved_by_user_id",
    addedBy: "0466_automation_person_approval.sql",
  },
  {
    table: "automations",
    column: "approved_definition_hash",
    addedBy: "0466_automation_person_approval.sql",
  },
  {
    table: "tools",
    column: "agent_user_id",
    addedBy: "0445_owner_actor_more_tables.sql",
  },
  {
    table: "capabilities",
    column: "agent_user_id",
    addedBy: "0445_owner_actor_more_tables.sql",
  },
  {
    table: "skills",
    column: "agent_user_id",
    addedBy: "0445_owner_actor_more_tables.sql",
  },
  // apps.approved_access — the approval in its v2 form (0434, app permissions
  // W2). Missing means every app read and approval write would 42703.
  {
    table: "apps",
    column: "approved_access",
    addedBy: "0434_apps_approved_access.sql",
  },
  // apps.removed_at — "Remove for good" (0312). Missing means every app read
  // (`listForOwner` filters on it) would 42703.
  {
    table: "apps",
    column: "removed_at",
    addedBy: "0312_apps_removed_at.sql",
  },
  // apps.agent_user_id — the app's own agent principal (0313). Missing means
  // every app read and every app key issue would 42703.
  {
    table: "apps",
    column: "agent_user_id",
    addedBy: "0313_apps_agent_user.sql",
  },
  // Pod app connections (0338b). Every app read selects `oauth_client_id`
  // (Drizzle names every column), every code issue / claim writes / reads
  // `app_id`, and every client read selects `requested_templates`: without
  // them every app door and the whole OAuth door 500, the MCP flow included.
  {
    table: "apps",
    column: "oauth_client_id",
    addedBy: "0338b_pod_app_oauth_apps.sql",
  },
  {
    table: "oauth_authorization_codes",
    column: "app_id",
    addedBy: "0338b_pod_app_oauth_apps.sql",
  },
  {
    table: "oauth_clients",
    column: "requested_templates",
    addedBy: "0338b_pod_app_oauth_apps.sql",
  },
  // Pod app permission reasons (0339b). Every client read selects it
  // (Drizzle names every column): without it the whole OAuth door 500s.
  {
    table: "oauth_clients",
    column: "requested_reasons",
    addedBy: "0339b_oauth_client_request_reasons.sql",
  },
  // Pod-wide read requests (0379): every client read selects it, as above.
  {
    table: "oauth_clients",
    column: "requested_pod_wide",
    addedBy: "0379_oauth_client_requested_pod_wide.sql",
  },
  // The kinds grouping of a pod app's requests (0437, F4): every client read
  // selects it, as above.
  {
    table: "oauth_clients",
    column: "requested_kind_groups",
    addedBy: "0437_oauth_client_requested_kind_groups.sql",
  },
  // The writes a pod app asks for at the pod place (0582, decision 097415a5):
  // every client read selects it, as above.
  {
    table: "oauth_clients",
    column: "requested_pod_place",
    addedBy: "0582_app_pod_place.sql",
  },
  // The picture a pod app declares (0614): every client read selects it, as
  // above.
  {
    table: "oauth_clients",
    column: "logo",
    addedBy: "0614_oauth_client_logo.sql",
  },
  // The lasting names of a document's paragraphs (0617). Every markdown save
  // writes them; without the table the save goes on and logs an error.
  {
    table: "document_block_names",
    column: "retired",
    addedBy: "0617_document_block_names.sql",
  },
  // Pod app refresh tokens (0339). /token's refresh grant and /revoke read
  // and write them, and revoking an app revokes them: without the table the
  // pod app refresh grant, a pod app's /token and every app revoke 500.
  {
    table: "oauth_refresh_tokens",
    column: "token_hash",
    addedBy: "0339_oauth_refresh_tokens.sql",
  },
  {
    table: "oauth_refresh_tokens",
    column: "family_id",
    addedBy: "0339_oauth_refresh_tokens.sql",
  },
  {
    table: "oauth_refresh_tokens",
    column: "last_used_at",
    addedBy: "0339_oauth_refresh_tokens.sql",
  },
  // Signed-in devices of the Synap apps (0340). Every refresh redeem reads
  // `device_id`, the first-party /token writes both tables, and every app
  // request carrying a device token reads them: without them the refresh
  // grant (pod apps included) and every device-token request 500.
  {
    table: "oauth_refresh_tokens",
    column: "device_id",
    addedBy: "0340_person_devices.sql",
  },
  {
    table: "person_devices",
    column: "expires_at",
    addedBy: "0340_person_devices.sql",
  },
  {
    table: "person_devices",
    column: "revoked_at",
    addedBy: "0340_person_devices.sql",
  },
  {
    table: "person_device_tokens",
    column: "token_hash",
    addedBy: "0340_person_devices.sql",
  },
  {
    table: "person_devices",
    column: "auth_time",
    addedBy: "0340_person_devices.sql",
  },
  {
    table: "oauth_authorization_codes",
    column: "auth_time",
    addedBy: "0340_person_devices.sql",
  },
  {
    table: "oauth_authorization_codes",
    column: "step_up",
    addedBy: "0340_person_devices.sql",
  },
  // Computers (0320, MACHINE-IDENTITY-PLAN): the host link every governed
  // agent write reads (host step), and the class principal column both rule
  // stores select. Missing means every agent write would 42703.
  {
    table: "users",
    column: "host_user_id",
    addedBy: "0320_machine_identity.sql",
  },
  {
    table: "users",
    column: "agent_paused_at",
    addedBy: "0329_agent_assignment_and_pause.sql",
  },
  {
    table: "users",
    column: "agent_paused_by",
    addedBy: "0329_agent_assignment_and_pause.sql",
  },
  // Whose computer it is (0388): the device approval writes it and the seeding
  // of a person's auto rule onto an agent's box reads it.
  {
    table: "users",
    column: "computer_belongs_to",
    addedBy: "0388_computer_belongs_to.sql",
  },
  {
    table: "device_auth_requests",
    column: "computer_belongs_to",
    addedBy: "0388_computer_belongs_to.sql",
  },
  // How the approved agents' writes land (0394): the device approval writes
  // it, the key collection applies it to each agent before its key exists.
  {
    table: "device_auth_requests",
    column: "agent_write_mode",
    addedBy: "0394_device_agent_write_mode.sql",
  },
  // Agents inside a computer (0395): the seat and job are part of every
  // service agent's identity lookup, and the device door writes the rest.
  // Missing means every agent mint and every device request would 42703.
  {
    table: "users",
    column: "host_seat",
    addedBy: "0395_agents_inside_a_computer.sql",
  },
  {
    table: "users",
    column: "agent_role",
    addedBy: "0395_agents_inside_a_computer.sql",
  },
  {
    table: "device_auth_requests",
    column: "seat",
    addedBy: "0395_agents_inside_a_computer.sql",
  },
  {
    table: "device_auth_requests",
    column: "seat_id",
    addedBy: "0395_agents_inside_a_computer.sql",
  },
  {
    table: "device_auth_requests",
    column: "held",
    addedBy: "0395_agents_inside_a_computer.sql",
  },
  {
    table: "device_auth_requests",
    column: "requested_rows",
    addedBy: "0395_agents_inside_a_computer.sql",
  },
  {
    table: "device_auth_requests",
    column: "agent_actions",
    addedBy: "0395_agents_inside_a_computer.sql",
  },
  {
    table: "governance_rules",
    column: "principal_class",
    addedBy: "0320_machine_identity.sql",
  },
  {
    table: "governance_rules",
    column: "revoked_reason",
    addedBy: "0380_governance_rules_revoked_reason.sql",
  },
  // A rule that names one object at one version (0420): every rule read
  // selects it, so without it the resolver fails on every agent write.
  {
    table: "governance_rules",
    column: "target_subject_id",
    addedBy: "0420_governance_rule_subject.sql",
  },
  {
    table: "governance_rules",
    column: "principal_owner_id",
    addedBy: "0420_governance_rule_subject.sql",
  },
  // The posture marker (0536): every rule read selects it (a posture's
  // `propose` never outranks a deny), so without it the resolver fails on
  // every agent write.
  {
    table: "governance_rules",
    column: "posture",
    addedBy: "0536_governance_rules_posture.sql",
  },
  {
    table: "governance_ceilings",
    column: "principal_class",
    addedBy: "0320_machine_identity.sql",
  },
  {
    table: "governance_ceilings",
    column: "subject_type",
    addedBy: "0330_governance_ceiling_axes_fold.sql",
  },
  {
    table: "governance_ceilings",
    column: "subject_id",
    addedBy: "0330_governance_ceiling_axes_fold.sql",
  },
  // device_auth_requests — the device door (0321). Absence means the CLI
  // cannot connect a computer at all.
  {
    table: "device_auth_requests",
    column: "device_code_hash",
    addedBy: "0321_device_auth_requests.sql",
  },
  {
    table: "device_auth_requests",
    column: "poll_interval_seconds",
    addedBy: "0321_device_auth_requests.sql",
  },
  // Proof of presence (0398): every sensitive approval reads and consumes a
  // challenge; absence means each one would 42P01.
  {
    table: "presence_challenges",
    column: "consumed_at",
    addedBy: "0398_presence.sql",
  },
  {
    table: "presence_device_keys",
    column: "public_key",
    addedBy: "0398_presence.sql",
  },
  // A passkey change redeems its proof once (0401); absence means Kratos'
  // settings guard would 42703 on every passkey change.
  {
    table: "presence_challenges",
    column: "redeemed_at",
    addedBy: "0401_presence_redeemed.sql",
  },
  // The recovery ladder (0405): every typed proof and every recovery request
  // reads these; absence means each one would 42P01.
  {
    table: "presence_totp_factors",
    column: "last_used_step",
    addedBy: "0405_presence_recovery.sql",
  },
  {
    table: "presence_proof_failures",
    column: "method",
    addedBy: "0405_presence_recovery.sql",
  },
  {
    table: "presence_recovery_requests",
    column: "matures_at",
    addedBy: "0405_presence_recovery.sql",
  },
  {
    table: "presence_disowned_passkeys",
    column: "credential_id",
    addedBy: "0405_presence_recovery.sql",
  },
  // "Add this device" (0412, founder decision of 9 Nov 2026): every
  // device-link request reads the table, and Kratos' settings guard reads
  // `grant_session` on every passkey change; absence means each would 42P01 /
  // 42703.
  {
    table: "presence_device_links",
    column: "choices",
    addedBy: "0412_presence_device_links.sql",
  },
  {
    table: "presence_challenges",
    column: "grant_session",
    addedBy: "0412_presence_device_links.sql",
  },
  // key_requests — the CLI's door to a key (0363). Absence means
  // `synap keys create` and the pod-admin review page would 42P01.
  {
    table: "key_requests",
    column: "request_code_hash",
    addedBy: "0363_key_requests_and_role_uses.sql",
  },
  {
    table: "key_requests",
    column: "approved_draft",
    addedBy: "0363_key_requests_and_role_uses.sql",
  },

  // library_groups — the Library's persistent groups (0328). Absence means
  // every Library read and every group edit would 42P01.
  {
    table: "library_groups",
    column: "container_entity_id",
    addedBy: "0328_library_groups.sql",
  },
  {
    table: "library_groups",
    column: "build_proposal_ids",
    addedBy: "0328_library_groups.sql",
  },

  // mcp_connect_codes — one-time CP-MCP consent codes (0206). Absence means a pod
  // is on a pre-0206 schema where apiKeys.beginMcpConnect / POST /api/hub/mcp/redeem
  // would reference a missing table.
  {
    table: "mcp_connect_codes",
    column: "code_hash",
    addedBy: "0206_mcp_connect_codes.sql",
  },
  {
    table: "mcp_connect_codes",
    column: "pod_user_id",
    addedBy: "0206_mcp_connect_codes.sql",
  },

  // oauth_clients / oauth_authorization_codes — the pod as its own OAuth 2.1
  // authorization server (0207, "Path B": claude.ai connects straight to the pod
  // with the control plane out of the trust path). Absence means a pod is on a
  // pre-0207 schema where GET /authorize, POST /register and POST /token would
  // reference missing tables.
  {
    table: "oauth_clients",
    column: "client_id",
    addedBy: "0207_pod_oauth_authorization_server.sql",
  },
  {
    table: "oauth_clients",
    column: "redirect_uris",
    addedBy: "0207_pod_oauth_authorization_server.sql",
  },
  {
    table: "oauth_authorization_codes",
    column: "code_hash",
    addedBy: "0207_pod_oauth_authorization_server.sql",
  },
  // The governance-critical column: the consenting human copied onto the minted
  // key as linkedUserId, which is what makes agentUserId defined on the MCP
  // request and routes Claude's writes through checkPermissionOrPropose().
  {
    table: "oauth_authorization_codes",
    column: "user_id",
    addedBy: "0207_pod_oauth_authorization_server.sql",
  },
  {
    table: "oauth_authorization_codes",
    column: "code_challenge",
    addedBy: "0207_pod_oauth_authorization_server.sql",
  },
  // Single-use rides entirely on this column: the atomic claim is
  // `UPDATE … WHERE consumed_at IS NULL … RETURNING`. Without it a code could be
  // replayed into a second access token, so its absence must fail startup.
  {
    table: "oauth_authorization_codes",
    column: "consumed_at",
    addedBy: "0207_pod_oauth_authorization_server.sql",
  },
  // Pod app clients (0338). Every client lookup at /authorize branches on
  // `client_kind` and a CIMD client is read from the cache columns, and every
  // code issue and claim writes / reads `resource`: without them the whole
  // OAuth door 500s, the MCP (DCR) flow included.
  {
    table: "oauth_clients",
    column: "client_kind",
    addedBy: "0338_pod_app_oauth.sql",
  },
  {
    table: "oauth_clients",
    column: "requested_permissions",
    addedBy: "0338_pod_app_oauth.sql",
  },
  {
    table: "oauth_clients",
    column: "metadata_fetched_at",
    addedBy: "0338_pod_app_oauth.sql",
  },
  {
    table: "oauth_clients",
    column: "metadata_expires_at",
    addedBy: "0338_pod_app_oauth.sql",
  },
  {
    table: "oauth_authorization_codes",
    column: "resource",
    addedBy: "0338_pod_app_oauth.sql",
  },
  // "Sign in with Synap" (0339): an app client's redirect allowlist is read at
  // every /authorize and /token for an `app_…` client_id, and every code issue
  // and claim writes / reads `app_grant` — without them the OAuth door 500s.
  {
    table: "apps",
    column: "redirect_uris",
    addedBy: "0339_app_person_sign_in.sql",
  },
  {
    table: "oauth_authorization_codes",
    column: "app_grant",
    addedBy: "0339_app_person_sign_in.sql",
  },

  // workspaces — soft-archive support (0020)
  {
    table: "workspaces",
    column: "archived_at",
    addedBy: "0020_workspaces_archived_at.sql",
  },
  // workspaces — domain self-description (0152)
  {
    table: "workspaces",
    column: "domain",
    addedBy: "0152_workspace_domain.sql",
  },

  // messaging_accounts — provider-agnostic messaging connector (0022)
  {
    table: "messaging_accounts",
    column: "user_id",
    addedBy: "0022_messaging_accounts.sql",
  },

  // cell_instances — persisted universal cell rendering unit (0041)
  {
    table: "cell_instances",
    column: "cell_type",
    addedBy: "0041_cell_instances.sql",
  },
  {
    table: "cell_instances",
    column: "config",
    addedBy: "0041_cell_instances.sql",
  },

  // workspaces — agent workspace type column promotion (0042)
  {
    table: "workspaces",
    column: "workspace_type",
    addedBy: "0042_workspace_type_column.sql",
  },

  {
    table: "cell_instances",
    column: "source_document_id",
    addedBy: "0041_cell_instances.sql",
  },
  {
    table: "cell_instances",
    column: "trust_level",
    addedBy: "0041_cell_instances.sql",
  },

  // artifacts — artifact ledger, Phase 1 of Desk system (0125)
  {
    table: "artifacts",
    column: "state",
    addedBy: "0125_artifacts.sql",
  },
  {
    table: "artifacts",
    column: "placement",
    addedBy: "0125_artifacts.sql",
  },
  {
    table: "artifacts",
    column: "origin_kind",
    addedBy: "0125_artifacts.sql",
  },

  // tools / playbooks / links — Playbooks & Capability Substrate (0126)
  {
    table: "tools",
    column: "kind",
    addedBy: "0126_playbooks_capability_substrate.sql",
  },
  {
    table: "tools",
    column: "created_by",
    addedBy: "0126_playbooks_capability_substrate.sql",
  },
  {
    table: "playbooks",
    column: "goal_template",
    addedBy: "0126_playbooks_capability_substrate.sql",
  },
  {
    table: "playbooks",
    column: "status",
    addedBy: "0126_playbooks_capability_substrate.sql",
  },
  {
    table: "capabilities",
    column: "created_by",
    addedBy: "0147_capabilities.sql",
  },
  // capabilities — container ADDRESS (0242). Absence means a pod is on a
  // pre-0242 schema where every container-creating door would write a column
  // that does not exist (the applier, the tRPC create procedure, and the
  // capability/create proposal executor all set it), and container identity
  // would silently fall back to name+scope — the duplicate-minting behaviour
  // 0242 exists to end.
  {
    table: "capabilities",
    column: "template_key",
    addedBy: "0242_capabilities_template_key.sql",
  },
  {
    table: "links",
    column: "from_type",
    addedBy: "0126_playbooks_capability_substrate.sql",
  },
  {
    table: "links",
    column: "link_type",
    addedBy: "0126_playbooks_capability_substrate.sql",
  },
  // links — history (0495). Every link insert names every column, so a pod
  // missing one of these fails every link write; `state` is also the
  // predicate every edge conflict clause names (`LINK_UNIQUE_EDGE_CONFLICT`).
  {
    table: "links",
    column: "state",
    addedBy: "0495_links_state_and_history.sql",
  },
  {
    table: "links",
    column: "updated_at",
    addedBy: "0495_links_state_and_history.sql",
  },
  {
    table: "links",
    column: "released_at",
    addedBy: "0495_links_state_and_history.sql",
  },
  {
    table: "links",
    column: "released_by",
    addedBy: "0495_links_state_and_history.sql",
  },
  {
    table: "links",
    column: "release_reason",
    addedBy: "0495_links_state_and_history.sql",
  },
  {
    table: "links",
    column: "settled",
    addedBy: "0495_links_state_and_history.sql",
  },
  {
    table: "links",
    column: "replaced_by_link_id",
    addedBy: "0495_links_state_and_history.sql",
  },
  {
    table: "links",
    column: "valid_from",
    addedBy: "0495_links_state_and_history.sql",
  },

  // tools / skills — per-capability approval gate (0143). Absence means a pod is
  // on a pre-0143 schema where the dispatcher/loader approval checks would read
  // `undefined` and silently treat everything as unapproved (or crash).
  {
    table: "tools",
    column: "approved",
    addedBy: "0143_capability_approval_state.sql",
  },
  {
    table: "skills",
    column: "approved",
    addedBy: "0143_capability_approval_state.sql",
  },

  // tools — structured verb catalog / capability-matrix axis (0145). Absence
  // means a pod is on a pre-0145 schema where the connector verb catalog and the
  // capability-registry verb×grant read-model would read `undefined`.
  {
    table: "tools",
    column: "capabilities",
    addedBy: "0145_tools_capabilities.sql",
  },

  // tools — dynamic auth binding (0146). Absence means a pod is on a pre-0146
  // schema where the dispatcher's per-user/agent/entity credential resolution
  // would read `undefined` and every tool would behave as 'static'.
  {
    table: "tools",
    column: "auth_binding",
    addedBy: "0146_tool_auth_binding.sql",
  },

  // (capability_templates removed in 0154 — templates live on the Control Plane
  // only; the pod stores none, so there is nothing to assert here.)

  // capability_template_cache — pod-local CACHE of the CP catalog (0155). Absence
  // means a pod is on a pre-0155 schema where the catalog read would fail to find
  // the cache and fall back to a blocking CP fetch on every request.
  {
    table: "capability_template_cache",
    column: "definition",
    addedBy: "0155_capability_template_cache.sql",
  },
  {
    table: "capability_template_cache",
    column: "synced_at",
    addedBy: "0155_capability_template_cache.sql",
  },

  // cp_catalog_cache — pod-local CACHE across all four marketplace kinds
  // (capability | automation | template | cell) (0184). Absence means a pod is
  // on a pre-0184 schema where market.search reads would fail to find the cache.
  {
    table: "cp_catalog_cache",
    column: "kind",
    addedBy: "0184_cp_catalog_cache.sql",
  },
  {
    table: "cp_catalog_cache",
    column: "source",
    addedBy: "0184_cp_catalog_cache.sql",
  },
  {
    table: "cp_catalog_cache",
    column: "definition",
    addedBy: "0184_cp_catalog_cache.sql",
  },
  // Template tombstones (0322): retired entries stay KNOWN to template health.
  {
    table: "cp_catalog_cache",
    column: "retired_at",
    addedBy: "0322_cp_catalog_cache_retired.sql",
  },
  {
    table: "cp_catalog_cache",
    column: "replaced_by_slug",
    addedBy: "0322_cp_catalog_cache_retired.sql",
  },
  {
    table: "cp_catalog_cache",
    column: "retired_reason",
    addedBy: "0322_cp_catalog_cache_retired.sql",
  },
  // Third-party source listings (0327): definition URL + digest per row.
  {
    table: "cp_catalog_cache",
    column: "listing",
    addedBy: "0328_cp_catalog_cache_listing.sql",
  },

  // playbook_runs — the run ledger / executor spine (0127)
  {
    table: "playbook_runs",
    column: "playbook_id",
    addedBy: "0129_playbook_runs.sql",
  },
  {
    table: "playbook_runs",
    column: "status",
    addedBy: "0129_playbook_runs.sql",
  },

  // events — agent-run observability telemetry (0131)
  {
    table: "events",
    column: "is_agent",
    addedBy: "0131_agent_run_observability.sql",
  },
  {
    table: "events",
    column: "agent_user_id",
    addedBy: "0131_agent_run_observability.sql",
  },
  {
    table: "events",
    column: "run_status",
    addedBy: "0131_agent_run_observability.sql",
  },
  {
    table: "events",
    column: "workspace_id",
    addedBy: "0223_events_workspace_id_column.sql",
  },
  {
    table: "events",
    column: "proposal_id",
    addedBy: "0231_events_proposal_id_column.sql",
  },
  {
    table: "events",
    column: "session_id",
    addedBy: "0241_events_session_id_column.sql",
  },
  // events — APP ATTRIBUTION (0310, App Connect v1). The app's `public_id`
  // whose key produced the write, recorded next to `user_id`. `auditLog` stamps
  // it on every append, so without the column every event append during an
  // app-key request 42703s. `events` is a hypertable; the ALTER is a nullable,
  // no-default ADD COLUMN (supported on a compressed hypertable).
  {
    table: "events",
    column: "app_id",
    addedBy: "0310_app_attribution.sql",
  },
  // events — DAILY-CEILING BOOKKEEPING EXEMPTION (0365, F2). `auditLog` stamps
  // it on an agent's own-session bookkeeping and the daily write count reads
  // it: without the column every agent append and every count 42703s.
  {
    table: "events",
    column: "ceiling_exempt",
    addedBy: "0365_events_ceiling_exempt.sql",
  },

  // vault_grants → capability grants generalization (0142). The polymorphic
  // subject columns are what the resolver/issuance now key on; their absence
  // means a pod is on a pre-0142 schema and grant redemption would break.
  // (`exec_mode`, also added by 0142, is no longer read since 0435: an approval row
  // is the only verdict, a grant means "may use".)
  {
    table: "vault_grants",
    column: "grantable_type",
    addedBy: "0142_capability_grants.sql",
  },

  // relations — polymorphic endpoints (0041)
  {
    table: "relations",
    column: "source_kind",
    addedBy: "0041_cell_instances.sql",
  },
  {
    table: "relations",
    column: "target_kind",
    addedBy: "0041_cell_instances.sql",
  },
  {
    table: "relations",
    column: "source_cell_id",
    addedBy: "0041_cell_instances.sql",
  },
  {
    table: "relations",
    column: "target_cell_id",
    addedBy: "0041_cell_instances.sql",
  },

  // provider integrations — credential backend registry (0150)
  {
    table: "providers",
    column: "slug",
    addedBy: "0150_provider_integrations.sql",
  },
  {
    table: "providers",
    column: "backend_type",
    addedBy: "0150_provider_integrations.sql",
  },
  {
    table: "provider_integrations",
    column: "provider_id",
    addedBy: "0150_provider_integrations.sql",
  },
  {
    table: "provider_integrations",
    column: "slug",
    addedBy: "0150_provider_integrations.sql",
  },
  {
    table: "secrets",
    column: "provider_integration_id",
    addedBy: "0150_provider_integrations.sql",
  },

  // O(1) sha256 lookup path for API-key verification (0157)
  {
    table: "api_keys",
    column: "key_lookup_hash",
    addedBy: "0157_api_key_lookup_hash.sql",
  },
  // Vault-as-connection-registry: the marker column proving 0161 ran (it adds
  // capability_id/account_hint/context_type/context_id/is_default together).
  {
    table: "secrets",
    column: "capability_id",
    addedBy: "0161_secrets_capability_connections.sql",
  },
  // Pod-wide connection tier (0211): shared vault keys usable without a per-user
  // grant. Absence means a pod is on a pre-0211 schema.
  {
    table: "secrets",
    column: "is_pod_wide",
    addedBy: "0211_secrets_pod_wide_connection_tier.sql",
  },
  // Connection health mirror (0229): the catalog reads `connection_state` to
  // decide "connected" means USABLE, not merely listed in Nango. Absence means the
  // health column never landed → the catalog would fall back to existence-only.
  {
    table: "secrets",
    column: "connection_state",
    addedBy: "0229_secrets_connection_health.sql",
  },

  // channel_egress — channel-agnostic outbound action outbox (0162). Absence
  // means a pod is on a pre-0162 schema where the egress write-helper / read-ack
  // Hub routes would hit a missing table.
  {
    table: "channel_egress",
    column: "external_source",
    addedBy: "0162_channel_egress.sql",
  },
  {
    table: "channel_egress",
    column: "status",
    addedBy: "0162_channel_egress.sql",
  },

  // views — project scope column for scoped surfaces (whiteboard/home/bento per
  // project lens). Absence means a pod is on a pre-0166 schema.
  {
    table: "views",
    column: "project_id",
    addedBy: "0166_views_project_id.sql",
  },

  // automations — per-automation persistent state (watermark/cursor). Absence
  // means a pod is on a pre-0167 schema where the set_state output node and
  // {{automation.state.*}} template resolution would hit a missing column.
  {
    table: "automations",
    column: "state",
    addedBy: "0167_automation_state.sql",
  },

  // entity_centrality — global PageRank score per entity (Horizon Phase 3, 0168).
  // Absence means a pod is on a pre-0168 schema; the Horizon `C` read gracefully
  // falls back to the propagation proxy, but the tripwire still flags the drift.
  {
    table: "entity_centrality",
    column: "score",
    addedBy: "0168_entity_centrality.sql",
  },

  // secret_usages — many-to-many "used by" join for the vault Connections face
  // (Vault Next-Grade WP-B1, 0173). Absence means a pod is on a pre-0173 schema
  // where `secretsVault.usedBy` / `getDetailBundle` would hit a missing table.
  {
    table: "secret_usages",
    column: "consumer_type",
    addedBy: "0173_secret_usages.sql",
  },
  {
    table: "secret_usages",
    column: "consumer_id",
    addedBy: "0173_secret_usages.sql",
  },

  // Kind + Facets Wave 1A (0174): profiles gain profile_kind ('kind'|'role')
  // + applicable_kinds, and entity_facets attaches role-profiles to entities.
  // Absence means a pod is on a pre-0174 schema; the facet repository and
  // getEffectiveFacets() would hit a missing column/table.
  {
    table: "profiles",
    column: "profile_kind",
    addedBy: "0174_entity_facets.sql",
  },
  {
    table: "profiles",
    column: "applicable_kinds",
    addedBy: "0174_entity_facets.sql",
  },
  {
    table: "entity_facets",
    column: "id",
    addedBy: "0174_entity_facets.sql",
  },

  // Lifecycle (0319, work model W12): the kind/role status columns and the
  // one-lifecycle flag. Absence means `moveStatus` and the lifecycle resolver
  // would hit a missing column.
  {
    table: "entities",
    column: "status",
    addedBy: "0319_lifecycle_columns.sql",
  },
  {
    table: "entities",
    column: "status_category",
    addedBy: "0319_lifecycle_columns.sql",
  },
  // The space a pod-wide entity was filed for (0355). Every entity read selects
  // it and the read floor filters on it — absence 500s every entity read.
  {
    table: "entities",
    column: "home_workspace_id",
    addedBy: "0355_entities_home_workspace.sql",
  },
  // When we last spoke to someone (0359). Every entity read selects it and
  // the list doors sort / window on it — absence 500s every entity read.
  {
    table: "entities",
    column: "last_interaction_at",
    addedBy: "0359_entities_last_interaction_at.sql",
  },
  {
    table: "entity_facets",
    column: "status_category",
    addedBy: "0319_lifecycle_columns.sql",
  },
  {
    table: "profile_properties",
    column: "is_lifecycle",
    addedBy: "0319_lifecycle_columns.sql",
  },
  // The temporal role (0477). Absence 500s every effective-property read
  // (the link is selected whole) and the window read.
  {
    table: "profile_properties",
    column: "temporal_role",
    addedBy: "0477_temporal_role.sql",
  },
  // The property role's semantic half (0551). Absence 500s every
  // effective-property read (the link is selected whole).
  {
    table: "profile_properties",
    column: "semantic_role",
    addedBy: "0551_property_semantic_role.sql",
  },
  // The day of an all-day date (0479): the index trigger writes it on every
  // entity write; absence fails every entity write.
  {
    table: "entity_property_index",
    column: "value_day",
    addedBy: "0479_property_index_by_database.sql",
  },
  // The transition outbox (0324, D8). Absence means every status move fails:
  // `applyStatusMove` inserts its owed event here inside the CAS transaction.
  {
    table: "lifecycle_transition_outbox",
    column: "transition_id",
    addedBy: "0324_lifecycle_transition_outbox.sql",
  },
  {
    table: "lifecycle_transition_outbox",
    column: "delivered",
    addedBy: "0324_lifecycle_transition_outbox.sql",
  },
  // Inbound deliveries + observation keys (0372). Absence means every inbound
  // webhook answers 500 (the door stores the delivery before it answers) and
  // every dev-loop fact with a key is refused (the door claims the key first).
  {
    table: "inbound_deliveries",
    column: "delivered",
    addedBy: "0372_inbound_deliveries_and_observation_keys.sql",
  },
  {
    table: "inbound_deliveries",
    column: "claimed_until",
    addedBy: "0372_inbound_deliveries_and_observation_keys.sql",
  },
  // The door of a row with no inbound source (0500). Absence means every
  // delivery of a provider's own door fails to store, and it answers 500.
  {
    table: "inbound_deliveries",
    column: "source",
    addedBy: "0500_inbound_deliveries_source.sql",
  },
  // A source that belongs to a service, and what its delivery became (0577).
  // Absence means the inbound door's source read selects a missing column
  // (every inbound webhook answers 500) and the typed act cannot record.
  {
    table: "webhook_subscriptions",
    column: "service",
    addedBy: "0577_inbound_source_service.sql",
  },
  {
    table: "inbound_deliveries",
    column: "arrival",
    addedBy: "0577_inbound_source_service.sql",
  },
  {
    table: "observation_keys",
    column: "event_id",
    addedBy: "0372_inbound_deliveries_and_observation_keys.sql",
  },
  // The claim's trust and its principal (0555, connected sources wave 1).
  // Absence means every fact with a key fails at its claim (the door selects
  // and writes both), and the observation door refuses the fact.
  {
    table: "observation_keys",
    column: "trust",
    addedBy: "0555_observation_key_trust.sql",
  },
  {
    table: "observation_keys",
    column: "legacy_key",
    addedBy: "0555_observation_key_trust.sql",
  },
  {
    table: "observation_key_copies",
    column: "trust",
    addedBy: "0555_observation_key_trust.sql",
  },
  // The event outbox (0502, durable-events plan E2). Absence means every door
  // that owes its fact (`oweEvent`, in the caller's transaction) fails, and
  // the write it belongs to rolls back with it.
  {
    table: "event_outbox",
    column: "subject_key",
    addedBy: "0502_event_outbox.sql",
  },
  {
    table: "event_outbox",
    column: "delivered",
    addedBy: "0502_event_outbox.sql",
  },
  {
    table: "event_outbox",
    column: "claimed_until",
    addedBy: "0502_event_outbox.sql",
  },
  {
    table: "event_outbox",
    column: "parked_at",
    addedBy: "0502_event_outbox.sql",
  },
  // The events log's projections (0548, design 4bf699b6 L1). Absence means
  // every insert into `events` fails (its triggers write them), and the
  // release, watcher and liveness reads that join them fail.
  {
    table: "repo_state",
    column: "event_at",
    addedBy: "0548_event_projections.sql",
  },
  {
    table: "session_activity",
    column: "event_at",
    addedBy: "0548_event_projections.sql",
  },
  {
    table: "session_activity",
    column: "subject_key",
    addedBy: "0548_event_projections.sql",
  },
  // When each subject last entered its status (0556). Absence means every
  // transition event's insert fails (its trigger writes it).
  {
    table: "subject_entered_status",
    column: "entered_at",
    addedBy: "0556_subject_entered_status.sql",
  },
  // Keyed by role and status, with the latest-move pointer (0558). Absence
  // means every transition event's insert fails (its trigger writes them) and
  // the status board's time in column and the touch evidence reads fail.
  {
    table: "subject_entered_status",
    column: "role_key",
    addedBy: "0558_subject_entered_status_ext.sql",
  },
  {
    table: "subject_entered_status",
    column: "to_status",
    addedBy: "0558_subject_entered_status_ext.sql",
  },
  {
    table: "subject_entered_status",
    column: "move_occurred_at",
    addedBy: "0558_subject_entered_status_ext.sql",
  },
  // The needs-you agent clock's projection (0550). Absence means every insert
  // into `events` by an agent in a session fails (its trigger writes it), and
  // the runs feed's and liveness card's agent clock reads fail.
  {
    table: "session_agent_clock",
    column: "work_at",
    addedBy: "0550_session_agent_clock.sql",
  },
  // Needs-you items (0568). Nothing reads or writes it yet.
  {
    table: "needs_you_items",
    column: "attention_key",
    addedBy: "0568_needs_you_items.sql",
  },
  {
    table: "needs_you_items",
    column: "cause_key",
    addedBy: "0569_needs_you_items_cause_key.sql",
  },
  // What stopped a session (0572). Absence means a run's end, a GitHub pass
  // refusal and a push grant cannot write (each writes it in its transaction).
  {
    table: "session_blocks",
    column: "block_key",
    addedBy: "0572_session_blocks.sql",
  },
  // Skill and rule versions (0554). Absence means every skills read that
  // selects `revision` and every write to `skills` (its trigger writes the
  // version row) fails (42703 / 42P01).
  {
    table: "skills",
    column: "revision",
    addedBy: "0554_skill_versions.sql",
  },
  {
    table: "skill_versions",
    column: "content_hash",
    addedBy: "0554_skill_versions.sql",
  },
  // The scheduled jobs' run ledger (0532). Absence never fails a job (the
  // write is best-effort and logged), but the pod health tick then cannot
  // say that a scheduled job keeps failing.
  {
    table: "scheduled_job_runs",
    column: "consecutive_failures",
    addedBy: "0532_scheduled_job_runs.sql",
  },
  {
    table: "scheduled_job_runs",
    column: "last_success_at",
    addedBy: "0532_scheduled_job_runs.sql",
  },
  // Write receipts (0531): the Hub Idempotency-Key and MCP write claim.
  // Absence means every guarded write's claim fails and runs unguarded (the
  // store fails open), so a retried write duplicates again.
  {
    table: "write_receipts",
    column: "request_hash",
    addedBy: "0531_write_receipts.sql",
  },
  {
    table: "write_receipts",
    column: "response_body",
    addedBy: "0531_write_receipts.sql",
  },
  // A timed-out write's operation (0543). Absence means every `pending`
  // answer's record fails to write (logged), so its retry runs again.
  {
    table: "write_receipts",
    column: "operation_id",
    addedBy: "0543_write_receipts_operations.sql",
  },
  {
    table: "write_receipts",
    column: "delivered_at",
    addedBy: "0543_write_receipts_operations.sql",
  },
  // Connection sync state (0547): each person's sync run state and intake
  // rules, off the shared provider tool row. Absence means every sync run
  // fails at its lease (42P01) and the intake-rule doors fail.
  {
    table: "connection_sync_state",
    column: "state",
    addedBy: "0547_connection_sync_state.sql",
  },
  {
    table: "connection_sync_state",
    column: "intake",
    addedBy: "0547_connection_sync_state.sql",
  },
  // Code-host landings (0574): the space each of a person's GitHub
  // installations brings its facts into. Absence means `connectors.sources`
  // names its GitHub accounts unavailable and choosing a space fails (42P01).
  {
    table: "code_host_landings",
    column: "workspace_id",
    addedBy: "0574_code_host_landings.sql",
  },
  // Hands-off windows (0595). Absence means opening one fails (42P01) and
  // every deploy approval waits for the person, as before.
  {
    table: "hands_off_windows",
    column: "expires_at",
    addedBy: "0595_hands_off_windows.sql",
  },

  // session_runners — who holds a session's change-feed wait (0342). Absence
  // means every wait named by a conversation would fail its runner stamp
  // (logged, never fatal) and the runner loader would 42P01.
  {
    table: "session_runners",
    column: "last_seen_at",
    addedBy: "0342_session_runners.sql",
  },
  {
    table: "session_runners",
    column: "machine_user_id",
    addedBy: "0342_session_runners.sql",
  },
  // The process half of a runner (0373). Absence means two live copies of one
  // conversation overwrite each other's row, and the runner stamp's upsert
  // (ON CONFLICT names process_key) fails.
  {
    table: "session_runners",
    column: "process_key",
    addedBy: "0373_session_runners_process.sql",
  },
  // A runner's state (0384). Absence means every runner stamp fails (its
  // insert names `state`, logged, never fatal) and the runner loader 42703s.
  {
    table: "session_runners",
    column: "state_reported_at",
    addedBy: "0384_session_runners_state.sql",
  },
  // What a runner says it runs on (0389). Absence means every runner stamp
  // fails (its insert names `model`, logged, never fatal) and the runner
  // loader 42703s.
  {
    table: "session_runners",
    column: "provider",
    addedBy: "0389_session_runners_model.sql",
  },
  // How a worker's run ended (0497). Absence means every runner stamp fails
  // (its insert names `exit_code`, logged, never fatal) and a run's end is
  // never recorded.
  {
    table: "session_runners",
    column: "exit_code",
    addedBy: "0497_session_runners_run_end.sql",
  },
  {
    table: "session_runners",
    column: "verdict",
    addedBy: "0497_session_runners_run_end.sql",
  },
  {
    table: "session_runners",
    column: "launched_by",
    addedBy: "0497_session_runners_run_end.sql",
  },
  // Why the run ended as it did (0537). Absence means every runner stamp
  // fails (its insert names `verdict_reason`) and the runners read 42703s.
  {
    table: "session_runners",
    column: "verdict_reason",
    addedBy: "0537_session_runners_verdict_reason.sql",
  },
  // Why the run cannot run, as a held cannot-run code (0557). Absence means
  // every runner stamp fails (its insert names `reason_code`).
  {
    table: "session_runners",
    column: "reason_code",
    addedBy: "0557_session_runners_reason_code.sql",
  },
  // The run fence (0510). Absence means every runner stamp fails (its insert
  // names `run_epoch`), the liveness rule 42703s on `fenced_at`, and a
  // replaced run's writes are never refused.
  {
    table: "session_runners",
    column: "run_epoch",
    addedBy: "0510_session_runners_fence.sql",
  },
  {
    table: "session_runners",
    column: "fenced_at",
    addedBy: "0510_session_runners_fence.sql",
  },
  {
    table: "session_runners",
    column: "fenced_by",
    addedBy: "0510_session_runners_fence.sql",
  },
  // Who fenced a run (0538). Absence means every fence write 42703s: a
  // person's stop, take over or reassign, a hand-off and a close all name it.
  {
    table: "session_runners",
    column: "fenced_by_user_id",
    addedBy: "0538_session_runners_fence_actor.sql",
  },
  {
    table: "session_runners",
    column: "fenced_by_agent_id",
    addedBy: "0538_session_runners_fence_actor.sql",
  },
  // A provider's transcription model (0541). Absence means every
  // `db.query.aiProviders` read 42703s: the provider list, the push to the
  // IS and the chat model picker.
  {
    table: "ai_providers",
    column: "transcription_model",
    addedBy: "0541_ai_providers_transcription_model.sql",
  },
  // Presets per agent (0390). Absence means every preset read and write
  // 42703s (the preset door names `preset_key`).
  {
    table: "agent_configs",
    column: "skill_slugs",
    addedBy: "0390_agent_presets.sql",
  },

  // proposal_apply_runs — a large approval applied by the background job
  // (0352). Absence means every approve at or above the background threshold
  // would fail to record its run (42P01) and the progress read would throw.
  {
    table: "proposal_apply_runs",
    column: "heartbeat_at",
    addedBy: "0352_proposal_apply_runs.sql",
  },

  // api_usage_buckets — calls per key / client / conversation (0364). Absence
  // means every usage flush fails (logged, the counts are dropped) and the
  // usage read door (synap_diagnose type usage, GET /api/hub/usage) 42P01s.
  {
    table: "api_usage_buckets",
    column: "held_ms",
    addedBy: "0364_api_usage_buckets.sql",
  },
  {
    table: "api_usage_buckets",
    column: "limiter_key",
    addedBy: "0364_api_usage_buckets.sql",
  },
  {
    table: "proposal_apply_runs",
    column: "revision",
    addedBy: "0352_proposal_apply_runs.sql",
  },

  // box_runs — a box skill's run, queued in the pod and leased by the
  // person's computer (0356). Absence means running a box skill would fail to
  // queue (42P01) and the lease door would throw for every computer.
  {
    table: "box_runs",
    column: "lease_id",
    addedBy: "0356_box_runs.sql",
  },
  {
    table: "box_runs",
    column: "evidence",
    addedBy: "0356_box_runs.sql",
  },

  // Installations (0409) — capabilities installed on the person's computers.
  // Absence means every host-job lease, report and installation read would
  // throw (42P01).
  {
    table: "installations",
    column: "manifest",
    addedBy: "0409_installations.sql",
  },
  {
    table: "installation_bindings",
    column: "auth_applied",
    addedBy: "0409_installations.sql",
  },
  {
    table: "host_jobs",
    column: "lease_id",
    addedBy: "0409_installations.sql",
  },
  // Adding an agent from pod admin (0498). Absence means every host-job
  // lease, finish and the agent's key collection would throw (42703).
  {
    table: "host_jobs",
    column: "key_collected_at",
    addedBy: "0498_host_jobs_agent_add.sql",
  },
  {
    table: "host_jobs",
    column: "collected_key_id",
    addedBy: "0498_host_jobs_agent_add.sql",
  },
  // A script run once with a key the person pastes (0622). Absence means
  // every host-job lease and finish would throw (42703).
  {
    table: "host_jobs",
    column: "approved_at",
    addedBy: "0622_host_jobs_script_once.sql",
  },
  {
    table: "host_jobs",
    column: "secret_id",
    addedBy: "0622_host_jobs_script_once.sql",
  },
  // An installation's settings (0478). Absence means every installation
  // read, request and host-job lease would throw (42703).
  {
    table: "installations",
    column: "settings",
    addedBy: "0478_installation_settings.sql",
  },
  // Where a tool's data lives (0486). Absence means every installation read,
  // request and host-job lease would throw (42703).
  {
    table: "installations",
    column: "locations",
    addedBy: "0486_installation_locations.sql",
  },

  // Needs (0426) — the need vocabulary. Absence means every run whose tools
  // name a need, the space binding door and the needs read would throw
  // (42P01).
  {
    table: "needs",
    column: "intents",
    addedBy: "0426_needs.sql",
  },
  {
    table: "needs",
    column: "aliases",
    addedBy: "0426_needs.sql",
  },
  {
    table: "installation_bindings",
    column: "origin",
    addedBy: "0426_needs.sql",
  },

  // Compute leases (0431): every compute start writes one before the provider
  // is called, and the TTL sweeper reads them; absence means every start
  // would be refused and nothing would be released (42P01).
  {
    table: "compute_leases",
    column: "expires_at",
    addedBy: "0431_compute_need_and_leases.sql",
  },
  {
    table: "compute_leases",
    column: "release_verb",
    addedBy: "0431_compute_need_and_leases.sql",
  },
  {
    table: "compute_leases",
    column: "registration_code_hash",
    addedBy: "0432_compute_lease_kept.sql",
  },

  // Realtime room tickets (0438): every pod app's room ticket is written and
  // claimed here; absence means no app could open a live room (42P01).
  {
    table: "realtime_room_tickets",
    column: "consumed_at",
    addedBy: "0438_realtime_room_tickets.sql",
  },
  {
    table: "realtime_room_tickets",
    column: "api_key_id",
    addedBy: "0438_realtime_room_tickets.sql",
  },
  // Session room tickets (0470): pod admin's ticket for a cell's live room
  // records its cell here; absence means every session ticket fails (42703).
  {
    table: "realtime_room_tickets",
    column: "for_cell",
    addedBy: "0470_session_room_tickets.sql",
  },
  {
    table: "realtime_room_tickets",
    column: "kratos_session_id",
    addedBy: "0470_session_room_tickets.sql",
  },
  // Presence tickets (0488): pod admin's ticket to its own /presence room;
  // absence means every room ticket mint and claim fails (42703).
  {
    table: "realtime_room_tickets",
    column: "kind",
    addedBy: "0488_presence_tickets.sql",
  },
  // A pod app's presence ticket names its one channel (0552); absence means
  // every presence ticket mint and claim fails (42703).
  {
    table: "realtime_room_tickets",
    column: "channel_id",
    addedBy: "0552_app_presence_tickets.sql",
  },
  // Renderer bundles (0436): the install writes both tables and pod admin
  // reads them on every page that draws pod content; absence means every
  // install and every host-module read would fail (42P01).
  {
    table: "renderer_bundles",
    column: "set_sha256",
    addedBy: "0436_renderer_bundles.sql",
  },
  {
    table: "renderer_bundles",
    column: "defaults",
    addedBy: "0436_renderer_bundles.sql",
  },
  {
    table: "renderer_host_modules",
    column: "sha256",
    addedBy: "0436_renderer_bundles.sql",
  },
  // Renderer bundle updates (0449): every install writes the digest and the
  // kept definition, and the after-sync pass writes its state; absence means
  // every install and every 10-minute pass would fail (42703 / 42P01).
  {
    table: "renderer_bundles",
    column: "content_hash",
    addedBy: "0449_renderer_bundle_updates.sql",
  },
  {
    table: "renderer_bundle_versions",
    column: "definition",
    addedBy: "0449_renderer_bundle_updates.sql",
  },
  // The part a pod runs (0524): every install writes it and the official
  // door reads it before falling back to the public part; absence means every
  // install would fail (42703).
  {
    table: "renderer_bundles",
    column: "part",
    addedBy: "0524_renderer_bundles_part.sql",
  },
  {
    table: "renderer_bundle_updates",
    column: "apply_after",
    addedBy: "0449_renderer_bundle_updates.sql",
  },
  // Renderer pack choices (0503): `renderers.status` reads them on every page
  // that draws pod content, and every install and removal of a pack writes
  // them; absence means every one of those would fail (42P01).
  {
    table: "renderer_pack_choices",
    column: "content_type",
    addedBy: "0503_renderer_packs.sql",
  },

  // Document passages (0358b) — a document body as recall-sized units, and
  // the per-document state the revision sweep reads. Absence means every
  // passage job and sweep tick would fail (42P01).
  {
    table: "document_passages",
    column: "text_hash",
    addedBy: "0358b_document_passages.sql",
  },
  {
    table: "document_passages",
    column: "source_revision",
    addedBy: "0358b_document_passages.sql",
  },
  {
    table: "document_passage_state",
    column: "source_revision",
    addedBy: "0358b_document_passages.sql",
  },
  {
    table: "document_passage_state",
    column: "failure",
    addedBy: "0358b_document_passages.sql",
  },

  // Kind + Facets Wave 3A (0175): the `_conversions` ledger — mirrors
  // `_migrations` for DATA ops. Absence means a pod is on a pre-0175 schema
  // where the conversion engine's applied-set read would hit a missing table.
  {
    table: "_conversions",
    column: "op_key",
    addedBy: "0175_conversions_ledger.sql",
  },

  // Watchtower write-time security cohorts (BF-7 / BF-8, 0177). Absence means a
  // pod is on a pre-0177 schema where getSecurityStats' `noTotp` / `reused`
  // counts would reference missing columns.
  {
    table: "secrets",
    column: "has_totp",
    addedBy: "0177_secrets_watchtower_cohorts.sql",
  },
  {
    table: "secrets",
    column: "password_fingerprint",
    addedBy: "0177_secrets_watchtower_cohorts.sql",
  },

  // playbook_automations — first-class playbook→automations composition (0179).
  // Absence means a pod is on a pre-0179 schema where the editable composition
  // read/write would hit a missing table.
  {
    table: "playbook_automations",
    column: "playbook_id",
    addedBy: "0179_playbook_automations.sql",
  },
  {
    table: "playbook_automations",
    column: "automation_id",
    addedBy: "0179_playbook_automations.sql",
  },
  {
    table: "playbook_automations",
    column: "role",
    addedBy: "0179_playbook_automations.sql",
  },
  {
    table: "playbook_automations",
    column: "sort_order",
    addedBy: "0179_playbook_automations.sql",
  },
  {
    table: "playbook_automations",
    column: "created_at",
    addedBy: "0179_playbook_automations.sql",
  },
  {
    table: "playbook_automations",
    column: "updated_at",
    addedBy: "0179_playbook_automations.sql",
  },

  // playbook_enrollments — entity ↔ playbook enrollment, many entities per
  // playbook (0180). Absence means a pod is on a pre-0180 schema where the
  // enrollment read/write would hit a missing table.
  {
    table: "playbook_enrollments",
    column: "playbook_id",
    addedBy: "0180_playbook_enrollments.sql",
  },
  {
    table: "playbook_enrollments",
    column: "entity_id",
    addedBy: "0180_playbook_enrollments.sql",
  },
  {
    table: "playbook_enrollments",
    column: "status",
    addedBy: "0180_playbook_enrollments.sql",
  },
  {
    table: "playbook_enrollments",
    column: "step_state",
    addedBy: "0180_playbook_enrollments.sql",
  },
  {
    table: "playbook_enrollments",
    column: "enrolled_at",
    addedBy: "0180_playbook_enrollments.sql",
  },
  {
    table: "playbook_enrollments",
    column: "updated_at",
    addedBy: "0180_playbook_enrollments.sql",
  },

  // AI Teaching Substrate Wave 1a (0183): skills gain the tool↔skill teaching
  // linkage + progressive-disclosure grouping, profiles gain a per-kind AI
  // posture base layer. Absence means a pod is on a pre-0183 schema where the
  // skill seeder / brief composer would hit a missing column.
  {
    table: "skills",
    column: "teaches_tools",
    addedBy: "0183_ai_teaching_substrate_columns.sql",
  },
  {
    table: "skills",
    column: "skill_group",
    addedBy: "0183_ai_teaching_substrate_columns.sql",
  },
  {
    table: "skills",
    column: "always_on",
    addedBy: "0183_ai_teaching_substrate_columns.sql",
  },

  // Proof-it-ran (0254): `skills.proven_at` records the FIRST successful run.
  // Absence means a pod is on a pre-0254 schema where `markSkillProven`'s
  // UPDATE (execute-capability.ts) would fail on every capability run — the
  // stamp is best-effort and swallowed, so the miss would be SILENT and every
  // generated capability would read "never proven" forever.
  {
    table: "skills",
    column: "proven_at",
    addedBy: "0254_skills_proven_at.sql",
  },
  {
    table: "profiles",
    column: "ai_posture",
    addedBy: "0183_ai_teaching_substrate_columns.sql",
  },

  // WORKFLOW-AS-PLACE Wave 1 attribution spine (0198): step→proposal
  // attribution, proposal revision history, workflow-definition versioning, and
  // per-run definition snapshots. Absence means a pod is on a pre-0198 schema
  // where the executor's proposal step-refs / version bumps / snapshot writes
  // would hit missing columns.
  {
    table: "proposals",
    column: "step_run_id",
    addedBy: "0198_workflow_attribution_spine.sql",
  },
  {
    table: "proposals",
    column: "node_id",
    addedBy: "0198_workflow_attribution_spine.sql",
  },
  {
    table: "proposals",
    column: "revision_history",
    addedBy: "0198_workflow_attribution_spine.sql",
  },
  {
    table: "playbooks",
    column: "version",
    addedBy: "0198_workflow_attribution_spine.sql",
  },
  {
    table: "automations",
    column: "version",
    addedBy: "0198_workflow_attribution_spine.sql",
  },
  {
    table: "playbook_runs",
    column: "definition_snapshot",
    addedBy: "0198_workflow_attribution_spine.sql",
  },
  {
    table: "playbook_runs",
    column: "replay_of",
    addedBy: "0198_workflow_attribution_spine.sql",
  },
  {
    table: "playbook_runs",
    column: "external_agent",
    addedBy: "0315_playbook_runs_external_agent.sql",
  },
  {
    table: "playbook_runs",
    column: "run_on",
    addedBy: "0403_playbook_runs_run_on.sql",
  },
  // A one-shot (generate) run's record (0417): every playbook_runs select
  // reads it, so its absence would 500 every run list.
  {
    table: "playbook_runs",
    column: "generation",
    addedBy: "0417_playbook_runs_generation.sql",
  },
  {
    table: "users",
    column: "agent_template_slug",
    addedBy: "0404_agent_templates.sql",
  },
  {
    table: "agent_templates",
    column: "wake",
    addedBy: "0404_agent_templates.sql",
  },
  {
    table: "agent_templates",
    column: "metadata",
    addedBy: "0404_agent_templates.sql",
  },
  {
    table: "agent_templates",
    column: "install_package",
    addedBy: "0609_agent_template_install_package.sql",
  },
  {
    table: "agent_templates",
    column: "tool_groups",
    addedBy: "0407_agent_template_tool_surface.sql",
  },
  // The run fields a computer reads and the per-pod tried mark (0496): every
  // agent_templates select reads them, so their absence would 500 the roster.
  {
    table: "agent_templates",
    column: "mcp",
    addedBy: "0496_agent_template_run_fields.sql",
  },
  {
    table: "agent_templates",
    column: "accepts",
    addedBy: "0496_agent_template_run_fields.sql",
  },
  {
    table: "agent_templates",
    column: "run",
    addedBy: "0496_agent_template_run_fields.sql",
  },
  {
    table: "agent_templates",
    column: "requires",
    addedBy: "0496_agent_template_run_fields.sql",
  },
  {
    table: "agent_templates",
    column: "timeout_seconds",
    addedBy: "0496_agent_template_run_fields.sql",
  },
  {
    table: "agent_templates",
    column: "launch",
    addedBy: "0496_agent_template_run_fields.sql",
  },
  {
    table: "agent_templates",
    column: "reopen",
    addedBy: "0496_agent_template_run_fields.sql",
  },
  {
    table: "agent_templates",
    column: "doors",
    addedBy: "0496_agent_template_run_fields.sql",
  },
  {
    table: "agent_templates",
    column: "tried_hash",
    addedBy: "0496_agent_template_run_fields.sql",
  },
  {
    table: "agent_templates",
    column: "tried_at",
    addedBy: "0496_agent_template_run_fields.sql",
  },
  // The agent's own program home (0512): every agent_templates select reads it.
  {
    table: "agent_templates",
    column: "home",
    addedBy: "0512_agent_template_home.sql",
  },
  // Whether a template is Synap's own (0526): the roster and the agent
  // templates door read it, so its absence would 500 both.
  {
    table: "agent_templates",
    column: "official",
    addedBy: "0526_agent_templates_official.sql",
  },
  // The logo and the way to connect of a template (0575): every
  // agent_templates select reads them, so their absence would 500 the roster,
  // the templates door and the grid.
  {
    table: "agent_templates",
    column: "mark",
    addedBy: "0575_agent_templates_mark_connect.sql",
  },
  {
    table: "agent_templates",
    column: "connect",
    addedBy: "0575_agent_templates_mark_connect.sql",
  },
  // Agent duties (0469): every door that sets a role reads the catalog.
  {
    table: "agent_duties",
    column: "sentence",
    addedBy: "0469_agent_duties.sql",
  },
  {
    table: "agent_duties",
    column: "write_mode",
    addedBy: "0469_agent_duties.sql",
  },
  {
    table: "automation_runs",
    column: "definition_snapshot",
    addedBy: "0198_workflow_attribution_spine.sql",
  },
  {
    table: "automation_runs",
    column: "replay_of",
    addedBy: "0198_workflow_attribution_spine.sql",
  },
  {
    table: "automation_runs",
    column: "summary_message_id",
    addedBy: "0199_automation_run_summary_message.sql",
  },
  {
    table: "automation_runs",
    column: "subject_entity_id",
    addedBy: "0201_automation_run_subject.sql",
  },
  {
    table: "automation_runs",
    column: "path_taken",
    addedBy: "0214_automation_run_path_taken.sql",
  },
  {
    table: "automation_runs",
    column: "trigger_event_id",
    addedBy: "0256_automation_runs_trigger_event_id.sql",
  },
  // 0304 — the executor bumps it on every AI dispatch; without it every
  // automation run that reaches a command/playbook_run node 500s.
  {
    table: "automation_runs",
    column: "ai_dispatch_count",
    addedBy: "0304_automation_runs_ai_dispatch_count.sql",
  },
  {
    table: "mcp_servers",
    column: "auth",
    addedBy: "0257_mcp_servers_auth_and_tool_policy.sql",
  },
  {
    table: "mcp_servers",
    column: "tool_policy",
    addedBy: "0257_mcp_servers_auth_and_tool_policy.sql",
  },
  {
    table: "automation_step_runs",
    column: "tokens_used",
    addedBy: "0198_workflow_attribution_spine.sql",
  },
  {
    table: "automation_step_runs",
    column: "cost_usd",
    addedBy: "0198_workflow_attribution_spine.sql",
  },
  // AI telemetry across the pod↔IS seam — the fields that explain an empty
  // `ai.generate`. Checking `finish_reason` confirms 0224 ran (all three
  // columns land in the same statement block).
  {
    table: "automation_step_runs",
    column: "finish_reason",
    addedBy: "0224_automation_step_run_ai_telemetry.sql",
  },
  // P4-lite W0 — cross-pod project refs. NOTE: `projects` is created by 0151,
  // not the baseline, so this tripwire is the column's only startup guard.
  {
    table: "projects",
    column: "slug",
    addedBy: "0200_project_slug.sql",
  },
  // The project horizon (0252) — the only thing that can make a long-horizon
  // object late. SAME baseline exemption as `slug`/`phase` above: `projects` is
  // created by 0151, not by the baseline, so this tripwire is the column's ONLY
  // startup guard.
  {
    table: "projects",
    column: "target_date",
    addedBy: "0252_projects_target_date.sql",
  },
  // The project's identity-palette slot (0271) — same baseline exemption.
  {
    table: "projects",
    column: "color_slot",
    addedBy: "0271_projects_color_slot.sql",
  },
  // The project's icon (0328) — same baseline exemption.
  {
    table: "projects",
    column: "icon",
    addedBy: "0328_projects_icon.sql",
  },
  // A sample (demo) project (0347) — same baseline exemption. Read by the ONE
  // listing rule `listableEntityWhere`; a missing column 500s every list.
  {
    table: "projects",
    column: "sample",
    addedBy: "0347_projects_sample.sql",
  },
  // The project's main goal (0423) — same baseline exemption. Selected by
  // every `projects` row read (`db.query.projects`), so a missing column 500s
  // every project door.
  {
    table: "projects",
    column: "main_goal_id",
    addedBy: "0423_projects_main_goal.sql",
  },
  // Invite links are found by their token's digest (0353, decision B2): a
  // missing column fails every invite preview, accept and create.
  {
    table: "invites",
    column: "token_digest",
    addedBy: "0353_invites_token_digest.sql",
  },
  // An invite's earlier links (0612): the token lookup names the column, so a
  // missing one fails every invite preview, accept and create.
  {
    table: "invites",
    column: "earlier_token_digests",
    addedBy: "0612_invites_earlier_links.sql",
  },
  // A project invite (0529) names its project and the shared record: a
  // missing column fails every invite read (the drizzle select names them).
  {
    table: "invites",
    column: "project_id",
    addedBy: "0529_invites_project.sql",
  },
  {
    table: "invites",
    column: "resource_type",
    addedBy: "0529_invites_project.sql",
  },
  {
    table: "invites",
    column: "resource_id",
    addedBy: "0529_invites_project.sql",
  },
  // Tracks (0272) — a METHOD running inside a project. `project_tracks` is NOT
  // in the baseline (it references `projects`, which 0151 creates), so this is
  // the table's ONLY startup guard. `focus_sessions.track_id` is selected by
  // every session read, so a missing column 500s every session door.
  {
    table: "project_tracks",
    column: "definition_snapshot",
    addedBy: "0272_project_tracks.sql",
  },
  {
    table: "focus_sessions",
    column: "track_id",
    addedBy: "0272_project_tracks.sql",
  },
  // 0274 — the track stage a session was filed at (selected by every session
  // read), and a track's params + stage history (`project_tracks` is not in
  // the baseline, so these are its only startup guards).
  {
    table: "focus_sessions",
    column: "track_stage",
    addedBy: "0274_track_stage_and_params.sql",
  },
  {
    table: "project_tracks",
    column: "params",
    addedBy: "0274_track_stage_and_params.sql",
  },
  {
    table: "project_tracks",
    column: "stage_history",
    addedBy: "0274_track_stage_and_params.sql",
  },
  // 0382 — a session's stage ledger (status-first PR-E). Every session read
  // selects the whole row, so a missing column 500s every session door.
  {
    table: "focus_sessions",
    column: "stage_history",
    addedBy: "0382_focus_session_stage_history.sql",
  },
  // 0302 — a track's direction + optional KPI. Every track read selects the
  // whole row, so a missing column 500s every track door (`project_tracks` is
  // not in the baseline: these are its only startup guards).
  {
    table: "project_tracks",
    column: "direction",
    addedBy: "0302_track_direction_and_kpi.sql",
  },
  {
    table: "project_tracks",
    column: "kpi",
    addedBy: "0302_track_direction_and_kpi.sql",
  },
  // 0344 — how a goal ended (verdict + reason + who/when). Every track read
  // selects the whole row, so a missing column 500s every track door
  // (`project_tracks` is not in the baseline: these are its only startup guards).
  {
    table: "project_tracks",
    column: "verdict",
    addedBy: "0344_track_lifecycle_and_verdict.sql",
  },
  {
    table: "project_tracks",
    column: "verdict_reason",
    addedBy: "0344_track_lifecycle_and_verdict.sql",
  },
  {
    table: "project_tracks",
    column: "verdict_by",
    addedBy: "0344_track_lifecycle_and_verdict.sql",
  },
  {
    table: "project_tracks",
    column: "verdict_at",
    addedBy: "0344_track_lifecycle_and_verdict.sql",
  },
  // 0345 — what a goal holds (end state, criteria, drop conditions, kind of
  // work, uncertainty, who confirmed the kind). Same reason as 0344: every
  // track read selects the whole row.
  {
    table: "project_tracks",
    column: "end_state",
    addedBy: "0345_track_goal_content.sql",
  },
  {
    table: "project_tracks",
    column: "criteria",
    addedBy: "0345_track_goal_content.sql",
  },
  {
    table: "project_tracks",
    column: "drop_conditions",
    addedBy: "0345_track_goal_content.sql",
  },
  {
    table: "project_tracks",
    column: "work_kind",
    addedBy: "0345_track_goal_content.sql",
  },
  {
    table: "project_tracks",
    column: "uncertainty",
    addedBy: "0345_track_goal_content.sql",
  },
  {
    table: "project_tracks",
    column: "kind_confirmed_by",
    addedBy: "0345_track_goal_content.sql",
  },
  {
    table: "project_tracks",
    column: "kind_confirmed_at",
    addedBy: "0345_track_goal_content.sql",
  },
  // 0348 — who is on a goal. `track_participants` is NOT in the baseline (it
  // references `project_tracks`), so these are its only startup guards; every
  // track read selects the whole row.
  {
    table: "track_participants",
    column: "principal_kind",
    addedBy: "0348_track_participants.sql",
  },
  {
    table: "track_participants",
    column: "principal_id",
    addedBy: "0348_track_participants.sql",
  },
  {
    table: "track_participants",
    column: "role",
    addedBy: "0348_track_participants.sql",
  },
  {
    table: "track_participants",
    column: "commitment",
    addedBy: "0348_track_participants.sql",
  },
  {
    table: "track_participants",
    column: "commitment_state",
    addedBy: "0348_track_participants.sql",
  },
  {
    table: "track_participants",
    column: "counter_text",
    addedBy: "0348_track_participants.sql",
  },
  {
    table: "track_participants",
    column: "reported_reason",
    addedBy: "0348_track_participants.sql",
  },
  {
    table: "track_participants",
    column: "reported_at",
    addedBy: "0348_track_participants.sql",
  },
  {
    table: "track_participants",
    column: "acknowledged_at",
    addedBy: "0348_track_participants.sql",
  },
  {
    table: "track_participants",
    column: "escalated_at",
    addedBy: "0348_track_participants.sql",
  },
  {
    table: "track_participants",
    column: "decided_by",
    addedBy: "0348_track_participants.sql",
  },
  {
    table: "track_participants",
    column: "decided_at",
    addedBy: "0348_track_participants.sql",
  },
  // 0350 — the goal's loop (W4). Same reason: every track read selects the
  // whole row.
  {
    table: "project_tracks",
    column: "loop",
    addedBy: "0350_track_goal_loop.sql",
  },
  // 0275 — the document content revision (the ONE content-write door's CAS)
  // and the revision the Yjs cache is known to equal. Every document content
  // write names `content_revision`, so without it every save 500s.
  {
    table: "documents",
    column: "content_revision",
    addedBy: "0275_document_content_revision.sql",
  },
  {
    table: "documents",
    column: "working_state_revision",
    addedBy: "0275_document_content_revision.sql",
  },
  // 0600 — a deck's structure, written and kept with every body.
  {
    table: "documents",
    column: "structure",
    addedBy: "0600_document_structure.sql",
  },
  {
    table: "document_versions",
    column: "structure",
    addedBy: "0600_document_structure.sql",
  },
  // 0618 — what a made page remembers it shows, kept with every body.
  {
    table: "documents",
    column: "follows",
    addedBy: "0618_page_follows.sql",
  },
  {
    table: "document_versions",
    column: "follows",
    addedBy: "0618_page_follows.sql",
  },
  // 0276 — exposure substrate. Every share read and write names the audience,
  // state, anchor and workspace of a `resource_shares` row, so without them
  // every sharing door 500s.
  {
    table: "resource_shares",
    column: "audience",
    addedBy: "0276_exposure_substrate.sql",
  },
  {
    table: "resource_shares",
    column: "state",
    addedBy: "0276_exposure_substrate.sql",
  },
  {
    table: "resource_shares",
    column: "anchor_project_id",
    addedBy: "0276_exposure_substrate.sql",
  },
  {
    table: "resource_shares",
    column: "workspace_id",
    addedBy: "0276_exposure_substrate.sql",
  },
  // The publication snapshot: the public projection reads ONLY this object.
  {
    table: "resource_shares",
    column: "published_properties",
    addedBy: "0276_exposure_substrate.sql",
  },
  // The pinned document checkpoint (by row id) the projection serves.
  {
    table: "resource_shares",
    column: "published_document_version_id",
    addedBy: "0276_exposure_substrate.sql",
  },
  // The views floor will read the exposure marker on every view read, so a
  // missing column would 500 every view read.
  {
    table: "views",
    column: "exposed_at",
    addedBy: "0276_exposure_substrate.sql",
  },
  // Link redemption writes the provenance of a guest membership.
  {
    table: "project_members",
    column: "granted_via_share_id",
    addedBy: "0276_exposure_substrate.sql",
  },
  // Governance Rules (Phase A) — the ONE store for agent/pod auto-approve
  // policy. New table; checking one column confirms the migration ran.
  {
    table: "governance_rules",
    column: "verdict",
    addedBy: "0215_governance_rules.sql",
  },
  // Entity external-link url (0259) — the source-app URL a sync writes onto every external
  // link. The upsert names the column, so without it EVERY sync write 500s.
  {
    table: "entity_external_links",
    column: "url",
    addedBy: "0259_entity_external_links_url.sql",
  },
  // Capability run receipts (0219) — at-most-once claim for a DIRECT-run
  // WRITE/external capability verb. New table; checking one column confirms the
  // migration ran (a missing table would fail the double-send guard silently).
  {
    table: "capability_run_receipts",
    column: "idempotency_key",
    addedBy: "0219_capability_run_receipts.sql",
  },
  // Config Settings (0235) — the general per-granularity config store (guidelines
  // now, bridge specificities later). New table; checking one column confirms the
  // migration ran (the guideline resolver silently returns nothing if absent).
  {
    table: "config_settings",
    column: "scope_kind",
    addedBy: "0235_config_settings.sql",
  },
  // Guideline versions (0258) — every guideline read selects `version` and every
  // edit writes `supersedes_id`; without the columns the list/resolve doors 500.
  {
    table: "config_settings",
    column: "version",
    addedBy: "0258_config_settings_guideline_data_type_and_versions.sql",
  },
  {
    table: "config_settings",
    column: "supersedes_id",
    addedBy: "0258_config_settings_guideline_data_type_and_versions.sql",
  },
  // Governance Ceilings (0236) — the store for NUMERIC governance limits (sibling
  // to governance_rules' verdicts). First axis: daily_write_count. New table;
  // checking one column confirms the migration ran (the ceiling resolver falls
  // back to the code default silently if the table is absent).
  {
    table: "governance_ceilings",
    column: "limit_value",
    addedBy: "0236_governance_ceilings.sql",
  },
  // Renderer Bindings (0243) — the ONE renderer store, read as the top rungs of
  // `getEffectiveRendererWithSource` ABOVE the three legacy stores. New table;
  // checking one column confirms the migration ran. Without this guard a missing
  // table would surface as a query error on EVERY renderer resolution, since the
  // rung is consulted unconditionally.
  {
    table: "renderer_bindings",
    column: "scope_kind",
    addedBy: "0243_renderer_bindings.sql",
  },
  // Renderer binding surface (0299) — `app` | `mcp-app`. Every binding read
  // filters on it, so a pod missing the column fails every renderer resolution.
  {
    table: "renderer_bindings",
    column: "surface",
    addedBy: "0299_renderer_bindings_surface.sql",
  },
  // Renderer binding project scope (0487) — the column a project row is keyed
  // on; the same migration adds the `project` enum value and the unique key.
  {
    table: "renderer_bindings",
    column: "project_id",
    addedBy: "0487_renderer_bindings_project_scope.sql",
  },
  // Calendar feed tokens (0255) — the store behind the personal ICS feed. New
  // table; checking the lookup hash confirms the migration ran. Without it the
  // unauthenticated feed route errors on every poll from a subscribed calendar
  // client, which retries silently forever.
  {
    table: "calendar_feed_tokens",
    column: "token_lookup_hash",
    addedBy: "0255_calendar_feed_tokens.sql",
  },
  // Capability intents (0283) — the open registry of what a tool does. The
  // seed rows are ABSTRACT_VERBS. A missing table makes every intent lookup
  // that is not in the seed fail closed, and a fresh pod would disagree with
  // one that ran the migration.
  {
    table: "capability_intents",
    column: "effect",
    addedBy: "0283_capability_intents.sql",
  },
  // One input per intent (0368): the app intent doors read the intent's
  // input shape and every verb's map from it; without them every app run of
  // an intent fails with a SQL error instead of a refusal.
  {
    table: "capability_intents",
    column: "input_schema",
    addedBy: "0368_intent_input_schema.sql",
  },
  {
    table: "skills",
    column: "input_map",
    addedBy: "0368_intent_input_schema.sql",
  },
  // What a verb offers for something typed (0610): every read of a skill row
  // selects it, so a missing column fails the whole registry.
  {
    table: "skills",
    column: "offer",
    addedBy: "0610_skill_offer.sql",
  },
  // The catalog a link reader came from (0619): read with every skill row.
  {
    table: "skills",
    column: "url_patterns_source",
    addedBy: "0619_reader_publisher.sql",
  },
  // Who stands behind where a row sends its key (0621): every tool call and
  // every MCP server read selects it.
  {
    table: "tools",
    column: "target_vouched_by",
    addedBy: "0621_target_vouched_by.sql",
  },
  {
    table: "mcp_servers",
    column: "target_vouched_by",
    addedBy: "0621_target_vouched_by.sql",
  }, // "Later" on a request (0381): the needs-you read joins it on every
  // Review page and count, so a missing table fails every needs-you read.
  {
    table: "proposal_snoozes",
    column: "snoozed_until",
    addedBy: "0381_governance_deny_and_request_later.sql",
  },
  // server_faults — the exact cause of each 5xx by errorId (0392). Absence
  // means every fault write fails (logged, the cause stays in stdout only)
  // and the admin read (GET /api/hub/errors/:errorId) 42P01s.
  {
    table: "server_faults",
    column: "causes",
    addedBy: "0392_server_faults.sql",
  },
  // When the standing rules were last served to an agent that connects
  // (0564, K2 W1). Absence means every stamp fails (logged): the rules still
  // reach the agent, and Know-how cannot say when they last did.
  {
    table: "agent_standing_served",
    column: "version",
    addedBy: "0564_agent_standing_served.sql",
  },
  // Perf report (0570): the 10-minute statement snapshot writes the baseline
  // and intervals, every API process flushes MCP tool timings, and
  // `perf.report` reads all four. Absence fails each of them (42P01).
  {
    table: "perf_statement_baseline",
    column: "counters",
    addedBy: "0570_perf_report.sql",
  },
  {
    table: "perf_intervals",
    column: "total_exec_ms",
    addedBy: "0570_perf_report.sql",
  },
  {
    table: "perf_interval_statements",
    column: "exec_ms",
    addedBy: "0570_perf_report.sql",
  },
  {
    table: "perf_tool_buckets",
    column: "max_ms",
    addedBy: "0570_perf_report.sql",
  },
];

/**
 * Postgres enums whose FULL value set the runtime writes. A pod that skipped the
 * migration adding a value boots fine and fails only at the first insert that
 * uses it (`invalid input value for enum`), so the set is checked at boot.
 * DERIVED from the drizzle enum definitions — adding a value to the schema adds
 * it to this check.
 */
const REQUIRED_ENUMS = [
  governanceTargetEnum,
  governanceCeilingAxisEnum,
  // 0320: `class` ("for all computers") — the resolver compares it on every
  // governed agent write, so a pod missing it fails every agent write.
  governancePrincipalEnum,
  // 0381: `deny` ("Never") — a pod missing it fails the first "Never" a
  // person taps, and the resolver reads it on every governed agent write.
  governanceVerdictEnum,
] as const;

/** A tagged-template query function shaped like postgres.js's `sql`. */
type EnumQuery = <T>(
  strings: TemplateStringsArray,
  ...values: unknown[]
) => Promise<T>;

/**
 * Every declared enum value missing from the live database, per enum. An enum
 * type that does not exist at all reports every value missing.
 */
export async function findMissingEnumValues(
  query: EnumQuery = sql as unknown as EnumQuery
): Promise<Array<{ type: string; missing: string[] }>> {
  const out: Array<{ type: string; missing: string[] }> = [];
  for (const e of REQUIRED_ENUMS) {
    const rows = await query<Array<{ label: string }>>`
      SELECT e.enumlabel AS label
        FROM pg_enum e
        JOIN pg_type t ON t.oid = e.enumtypid
       WHERE t.typname = ${e.enumName}
    `;
    const present = new Set(rows.map((r) => r.label));
    const missing = e.enumValues.filter((v) => !present.has(v));
    if (missing.length > 0) out.push({ type: e.enumName, missing });
  }
  return out;
}

/**
 * Tables whose declared indexes must all exist. A missing UNIQUE index is a
 * runtime break, not a slow query: every `INSERT … ON CONFLICT (cols)` against it
 * errors ("no unique or exclusion constraint matching the ON CONFLICT
 * specification"). `entity_external_links`' per-connection key (0261) is the
 * one writers conflict on. DERIVED from the drizzle table config — a new index
 * declared in the schema joins this check by existing.
 */
const REQUIRED_INDEX_TABLES = [
  entityExternalLinks,
  // The pod-wide push-prefs upsert conflicts on `notif_prefs_user_pod_unique`
  // (0290); without it every `setPushPrefs` errors.
  notificationPreferences,
  // The presigned-upload finalize relies on `documents_upload_storage_key_unique`
  // (0300) to turn a concurrent second finalize into a 409; without it one
  // object can back two documents (deleting either deletes the other's bytes).
  documents,
  // Workspace identity (0308): the pod-wide active-name and active-template
  // unique indexes ARE the "one space per name / per template" rule; without
  // them a race mints a twin and every typed-conflict pre-check is advisory.
  workspaces,
  // Track identity (0317): the live-name unique index IS "one live track per
  // name on a project"; `TrackRepository.createOrGet` relies on it to turn a
  // concurrent second start into `exists` instead of a twin.
  projectTracks,
  // Who is on a goal (0348): the owner and judge partial unique indexes ARE
  // "one owner, at most one judge"; the participant upsert conflicts on
  // `uniq_track_participants_role`.
  trackParticipants,
  // The Library (0328): the per-person key unique index IS "one group per
  // key"; the documents read index (declared on `documents` above) pages it.
  libraryGroups,
  // Document passages (0358b): the passage worker's upsert conflicts on
  // `uq_document_passages_document_ordinal`.
  documentPassages,
  // Wait episodes (0386): the open-episode partial unique index IS "one open
  // episode per subject, facet, wait kind and ref"; the watcher's insert
  // relies on it (ON CONFLICT DO NOTHING) to keep an episode single.
  statusWaitEpisode,
  // Presets (0390): the preset upsert conflicts on the partial unique index
  // `agent_configs_user_preset_unique`, which IS "one preset per key per agent".
  agentConfigs,
  // Agent templates (0404): the install conflicts on `agent_templates_slug_unique`
  // (ON CONFLICT DO NOTHING), which IS "one installed template per slug".
  agentTemplates,
  // Agent duties (0469): adding a duty conflicts on `agent_duties_slug_unique`
  // (ON CONFLICT DO NOTHING), which IS "one duty per slug on the pod".
  agentDuties,
  // One live run per object (0427): `uniq_focus_sessions_one_live_run` IS
  // "one live run of a playbook per object and person"; without it two
  // clicks that both read "nothing live" start two runs. Every other index
  // declared on focus_sessions is checked too: each is created by the
  // baseline or a numbered migration (`migrations-0427.pglite.test.ts` checks
  // every declared name has a CREATE statement).
  focusSessions,
  // Links (0495): `idx_links_unique_edge` IS "one active edge per pair";
  // every idempotent link insert conflicts on it. Partial since 0535; see
  // `LINK_UNIQUE_EDGE_CONFLICT`.
  links,
  // Relations history (0565): `idx_relations_replaced_by` is what the foreign
  // key's ON DELETE SET NULL reads, so a delete of a relation does not scan.
  relations,
  // Waits (0499): `uq_waits_waiting` IS "one waiting Wait per subject, part
  // and until"; the door's create conflicts on it (ON CONFLICT DO NOTHING).
  // The partial ref, due-date and lapse indexes are what fires a Wait.
  waits,
  // Event outbox (0502): `event_outbox_dedupe_uq` IS "a producer's key is owed
  // once" (the door's insert conflicts on it); the pending and per-subject
  // partial indexes are what the claim's turn check and the sweep read.
  eventOutbox,
  // Write receipts (0531): `write_receipts_claim_uq` IS "one receipt per
  // principal, door, key and request"; the claim conflicts on it. The purge
  // reads `write_receipts_created_at_idx`.
  writeReceipts,
  // Connection sync state (0547): the owner reads (a disconnect's clear, a
  // connection's feed) look rows up by `connection_sync_state_connection_idx`.
  connectionSyncState,
  // The board of a place (0166, per person for the pod place since 0573):
  // `views_scoped_surface_uniq_idx` IS "one board per place, one pod board
  // per person"; the resolver converges a racing second create on it, and
  // without it two opens of an empty place mint twin boards.
  views,
  // Code-host landings (0574): `connectors.sources` and a deleted space's
  // cascade look rows up by `code_host_landings_workspace_idx`.
  codeHostLandings,
  // Hands-off windows (0595): `uq_hands_off_windows_open` IS "one open window
  // per person".
  handsOffWindows,
  // Identity signals (0611): the unique index over (type, value, record) IS
  // "one row per record and signal"; every registration conflicts on it.
  entityIdentitySignals,
] as const;

/** Every index declared in the drizzle schema but absent from the live DB. */
export async function findMissingIndexes(
  query: EnumQuery = sql as unknown as EnumQuery
): Promise<Array<{ table: string; missing: string[] }>> {
  const out: Array<{ table: string; missing: string[] }> = [];
  for (const table of REQUIRED_INDEX_TABLES) {
    const cfg = getTableConfig(table);
    const declared = cfg.indexes
      .map((i) => i.config.name)
      .filter((n): n is string => typeof n === "string");
    const rows = await query<Array<{ indexname: string }>>`
      SELECT indexname
        FROM pg_indexes
       WHERE schemaname = 'public'
         AND tablename = ${cfg.name}
    `;
    const present = new Set(rows.map((r) => r.indexname));
    const missing = declared.filter((n) => !present.has(n));
    if (missing.length > 0) out.push({ table: cfg.name, missing });
  }
  return out;
}

/**
 * The triggers on `events` that write its projections (`repo_state`,
 * `session_activity`, `session_agent_clock`, `subject_entered_status`; design
 * 4bf699b6 L1). Absent, every insert still succeeds and no error says so: the
 * projections stop moving, and the release, watcher, liveness, needs-you and
 * status reads that read them answer from stale rows.
 * The tripwire in `schema-coherence.event-triggers.pglite.test.ts` holds this
 * list equal to the projection triggers the migrations create.
 */
export const REQUIRED_EVENT_TRIGGERS: ReadonlyArray<{
  name: string;
  addedBy: string;
}> = [
  {
    name: "trg_events_project_repo_state",
    addedBy: "0548_event_projections.sql",
  },
  {
    name: "trg_events_project_session_activity",
    addedBy: "0548_event_projections.sql",
  },
  {
    name: "trg_events_project_session_activity_upd",
    addedBy: "0549_session_activity_on_back_stamp.sql",
  },
  {
    name: "trg_events_project_session_agent_clock",
    addedBy: "0550_session_agent_clock.sql",
  },
  {
    name: "trg_events_session_agent_clock_update",
    addedBy: "0550_session_agent_clock.sql",
  },
  {
    name: "trg_events_session_agent_clock_delete",
    addedBy: "0550_session_agent_clock.sql",
  },
  {
    name: "trg_events_project_subject_entered_status",
    addedBy: "0556_subject_entered_status.sql",
  },
  {
    name: "trg_events_project_repo_state_restamp",
    addedBy: "0556_subject_entered_status.sql",
  },
];

/**
 * Every required projection trigger missing from `events` itself. Read on
 * the table (`tgrelid`), not by name alone: TimescaleDB copies a row trigger
 * onto each chunk under the same name, so a name count would be fooled.
 */
export async function findMissingEventTriggers(
  query: EnumQuery = sql as unknown as EnumQuery
): Promise<Array<{ name: string; addedBy: string }>> {
  const rows = await query<Array<{ tgname: string }>>`
    SELECT tgname FROM pg_trigger
     WHERE tgrelid = to_regclass('public.events')
       AND NOT tgisinternal
  `;
  const present = new Set(rows.map((r) => r.tgname));
  return REQUIRED_EVENT_TRIGGERS.filter((t) => !present.has(t.name));
}

export interface SchemaCoherenceResult {
  ok: boolean;
  missing: RequiredColumn[];
  checked: number;
}

/**
 * Check that every critical column exists in the live DB.
 *
 * Returns the result rather than throwing so callers can log cleanly.
 * Use `assertSchemaCoherence()` for the throw-on-failure variant.
 */
export async function checkSchemaCoherence(): Promise<SchemaCoherenceResult> {
  const tables = Array.from(new Set(REQUIRED_COLUMNS.map((c) => c.table)));

  // One query: SELECT table_name, column_name FROM information_schema.columns
  // WHERE table_schema = 'public' AND table_name = ANY($1)
  const rows = await sql<Array<{ table_name: string; column_name: string }>>`
    SELECT table_name, column_name
      FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = ANY(${tables})
  `;

  const present = new Set<string>();
  for (const row of rows) {
    present.add(`${row.table_name}.${row.column_name}`);
  }

  const missing: RequiredColumn[] = [];
  for (const req of REQUIRED_COLUMNS) {
    if (!present.has(`${req.table}.${req.column}`)) {
      missing.push(req);
    }
  }

  return {
    ok: missing.length === 0,
    missing,
    checked: REQUIRED_COLUMNS.length,
  };
}

/**
 * Run the coherence check and throw a loud, structured error if anything is
 * missing. Intended for server bootstrap — call this AFTER migrations run
 * and BEFORE the HTTP server starts listening.
 *
 * On failure the error message lists every missing (table, column) pair and
 * the migration that should have added it.
 */
export async function validateSchemaCoherence(): Promise<void> {
  // Firewall floor (0169): the client-comms immutability trigger MUST exist —
  // without it the DB-layer firewall is down. Refuse to boot if it's missing.
  const trig = await sql<Array<{ present: boolean }>>`
    SELECT EXISTS (
      SELECT 1 FROM pg_trigger
       WHERE tgname = 'trg_channels_branch_purpose_immutable'
         AND NOT tgisinternal
    ) AS present
  `;
  if (!trig[0]?.present) {
    throw new Error(
      "SCHEMA COHERENCE CHECK FAILED — firewall trigger " +
        "'trg_channels_branch_purpose_immutable' is missing (migration 0169). " +
        "The client-comms immutability floor is down; the pod refuses to start."
    );
  }

  // Ownership floor (0528): a pod has exactly one owner. Without this trigger
  // a second `owner` row in the pod-admin space is accepted silently, and
  // "who owns this pod" has two answers (founder, 15 Dec 2026).
  const oneOwner = await sql<Array<{ present: boolean }>>`
    SELECT EXISTS (
      SELECT 1 FROM pg_trigger
       WHERE tgname = 'trg_pod_admin_one_owner'
         AND NOT tgisinternal
    ) AS present
  `;
  if (!oneOwner[0]?.present) {
    throw new Error(
      "SCHEMA COHERENCE CHECK FAILED — the one-owner trigger " +
        "'trg_pod_admin_one_owner' is missing (migration " +
        "0528_pod_admin_one_owner.sql). A pod could get a second owner; the " +
        "pod refuses to start."
    );
  }

  // Index floor (0479): the database keeps entity_property_index. Without
  // these triggers every write leaves the index stale and no error says so
  // (dates in the time window and in indexed view filters stop moving).
  const indexTriggers = await sql<Array<{ tgname: string }>>`
    SELECT tgname FROM pg_trigger
     WHERE tgname IN (${"entities_property_index_insert"}, ${"entities_property_index_update"})
       AND NOT tgisinternal
  `;
  if (indexTriggers.length < 2) {
    throw new Error(
      "SCHEMA COHERENCE CHECK FAILED — the property index triggers " +
        "'entities_property_index_insert' / 'entities_property_index_update' " +
        "are missing (migration 0479_property_index_by_database.sql). Every " +
        "entity write would leave entity_property_index stale; the pod refuses to start."
    );
  }

  // Projection floor (0548, 0549, 0550, 0556, 0558): the database keeps the event log's
  // projections. Without these triggers they stop moving and no error says so.
  const missingEventTriggers = await findMissingEventTriggers();
  if (missingEventTriggers.length > 0) {
    throw new Error(
      "SCHEMA COHERENCE CHECK FAILED — the event projection triggers " +
        missingEventTriggers
          .map((t) => `'${t.name}' (${t.addedBy})`)
          .join(", ") +
        " are missing on events. repo_state, session_activity, " +
        "session_agent_clock or subject_entered_status would stop moving " +
        "silently; the pod refuses to start."
    );
  }

  // Doctrine floor (0220): a KIND is pod-wide. `profiles.entity_scope` must
  // default to 'pod'. Checked as a DEFAULT (not just column existence) because
  // the failure mode here is not an error — it is a silent INVERSION: with the
  // old 'workspace' default, every kind a template or an agent creates without
  // an explicit entityScope lands workspace-scoped, and nothing ever complains.
  // See APP-DOCK-MENTAL-MODEL-PLAN (team pod) §1b.
  const entityScopeDefault = await sql<
    Array<{ column_default: string | null }>
  >`
    SELECT column_default
      FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'profiles'
       AND column_name = 'entity_scope'
  `;
  const defaultExpr = entityScopeDefault[0]?.column_default ?? null;
  if (defaultExpr !== null && !defaultExpr.startsWith("'pod'")) {
    throw new Error(
      "SCHEMA COHERENCE CHECK FAILED — profiles.entity_scope defaults to " +
        `${defaultExpr} instead of 'pod' (migration ` +
        "0220_profiles_entity_scope_pod_default.sql). Kinds are pod-wide; with " +
        "the old default every kind created without an explicit entityScope " +
        "silently lands workspace-scoped. The pod refuses to start."
    );
  }

  // Enum floor: every value the runtime writes must exist in the live enum, or
  // the first insert that uses it fails (e.g. a `connection` governance rule on
  // a pod that skipped 0260_governance_target_connection.sql).
  const missingEnums = await findMissingEnumValues();
  if (missingEnums.length > 0) {
    throw new Error(
      "SCHEMA COHERENCE CHECK FAILED — enum values missing: " +
        missingEnums
          .map(
            (m) =>
              `${m.type} lacks ${m.missing.map((v) => `'${v}'`).join(", ")}`
          )
          .join("; ") +
        ". A migration adding them did not run. The pod refuses to start."
    );
  }

  // Index floor: a declared index missing from the live DB (e.g. 0261's
  // per-connection link key) breaks every `ON CONFLICT` write against it.
  const missingIndexes = await findMissingIndexes();
  if (missingIndexes.length > 0) {
    throw new Error(
      "SCHEMA COHERENCE CHECK FAILED — indexes missing: " +
        missingIndexes
          .map((m) => `${m.table} lacks ${m.missing.join(", ")}`)
          .join("; ") +
        ". A migration creating them did not run. The pod refuses to start."
    );
  }

  const result = await checkSchemaCoherence();

  if (result.ok) {
    return;
  }

  const lines = [
    "",
    "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━",
    "SCHEMA COHERENCE CHECK FAILED",
    "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━",
    `The live database is missing ${result.missing.length} column(s) that`,
    "the Drizzle schema and runtime code require. The server cannot start.",
    "",
    "Missing columns (table.column — expected in migration):",
  ];
  for (const m of result.missing) {
    lines.push(`  • ${m.table}.${m.column}  ← ${m.addedBy}`);
  }
  lines.push("");
  lines.push(
    "Run the migration tool (pnpm --filter @synap/database migrate) to apply"
  );
  lines.push(
    "0099_schema_reconciliation.sql, then restart the pod. If the migration"
  );
  lines.push(
    "itself fails, investigate its error output — the runner no longer"
  );
  lines.push("silently skips failed migrations.");
  lines.push(
    "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
  );
  lines.push("");

  const message = lines.join("\n");
  throw new Error(message);
}
