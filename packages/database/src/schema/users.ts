/**
 * Users Table - Cache for Kratos Identity Data
 *
 * Purpose: Store Kratos identity data in Synap DB for performance
 * - Allows JOINs without calling Kratos API
 * - Can add Synap-specific fields (avatar, timezone)
 * - Kratos remains source of truth for authentication
 */

import type { AgentOrigin, WorkProtocol } from "@synap-core/types/agents";
import type { ComputerBelongsTo } from "@synap-core/types/computers";
import type { AgentPostureName } from "@synap/governance-policy/postures";
import { pgTable, text, boolean, timestamp, jsonb } from "drizzle-orm/pg-core";
import { relations } from "drizzle-orm";
import { workspaces, workspaceMembers } from "./workspaces.js";
import { entities } from "./entities.js";
import { apiKeys } from "./api-keys.js";
import { userPreferences } from "./user-preferences.js";

/**
 * Every value `users.created_via` may hold (null for humans and for agents
 * older than migration 0225): `@synap-core/types/agents` `AgentOrigin`, the
 * one list (`AGENT_ORIGINS`), which `AGENT_DIRECTION_BY_ORIGIN` must classify
 * entry by entry.
 */
export type AgentCreatedVia = AgentOrigin;

export interface AgentMetadata {
  agentType: string;
  agentTemplate?: "twin" | "assistant" | "custom";
  /**
   * The person said this agent runs none of the installed agent templates'
   * programs ("None of these" on the self-healing card, D10): it is never
   * asked again. Written only by `applyAgentTemplateAnswer`.
   */
  templateNone?: boolean;
  description?: string;
  createdByUserId: string;
  capabilities?: string[];
  isPersonalAgent?: boolean;
  parentAgentId?: string;
  writesRequireProposal?: boolean;
  /**
   * The named governance posture last applied to this agent
   * (`@synap/governance-policy/postures`), written ONLY by
   * `applyAgentPosture`. Absent ⇒ never set by name (untouched, or a custom
   * autoApproveFor list — which clears it). A marker for readers (`synap init`
   * reads before it writes), never a decision input: the decision store is
   * `governance_rules`.
   */
  governancePosture?: AgentPostureName;
  /**
   * @deprecated RETIRED as a write target (Governance Convergence, contract
   * phase). NO write surface persists this anymore — the per-agent auto-approve
   * boundary lives in `governance_rules` (resolver rung 2.8). Kept optional
   * ONLY so `backfillGovernanceRules` can project pre-migration legacy JSONB
   * into rows at boot. Never read it to make a decision; never write it.
   */
  autoApproveFor?: string[];
  activePersonality?: string;
  /**
   * Runtime, sticky workspace focus (docs/decisions/agent-workspace-focus.md,
   * Layer 2, advisory slice). Settable at provisioning OR at runtime via the
   * `synap_set_workspace_focus` MCP tool; cleared by unsetting the field.
   * Read LIVE at request time — no migration, no key-stamping. Read live, when
   * present and the caller supplied no explicit workspace lens, it becomes the
   * ADVISORY default for `ctx.workspaceId` (writes only; never enforced, never
   * a 403 on mismatch — an explicit per-call workspace always overrides it).
   */
  focusWorkspaceId?: string;
  /**
   * Runtime, sticky PROJECT focus — the cross-cutting sibling of
   * `focusWorkspaceId`, settable at runtime via the `synap_set_project_focus`
   * MCP tool and cleared by unsetting the field. Read LIVE at request time; no
   * migration (this column is JSONB).
   *
   * DECLARATION, NEVER INFERENCE. `belongs_to_project` is a whitelisted
   * exposure relation — filing something into a project WIDENS cross-workspace
   * access — so this field may only ever be written by an EXPLICIT
   * `synap_set_project_focus` call whose target was verified to exist and be
   * visible to the caller at SET time. Nothing may derive it from content,
   * titles, embeddings or similarity, and no rung of
   * `resolveProjectPlacement` may default to a project when this is unset:
   * project placement abstains where workspace placement defaults.
   */
  focusProjectId?: string;
  /**
   * PER-CONVERSATION focus, keyed by the conversation's client key
   * (`clientKeyForApiKey`, `key:<id>|conv:<id>`). A conversation-scoped request
   * reads and writes ONLY its own entry — never the two agent-wide fields above
   * (those are the KEY-scope focus, option A), so one conversation's
   * `set_project_focus` can no longer pin every other conversation on the same
   * agent key. `null` = explicitly cleared. Entries idle 30 days are pruned on
   * write. Same declaration rules as the agent-wide fields.
   */
  conversationFocus?: Record<
    string,
    { workspaceId?: string | null; projectId?: string | null; at: string }
  >;
  /** Reserved for the enforced (hard read+write scope) follow-on wave; only
   * "advisory" is implemented today — the field exists so a future "enforced"
   * value doesn't require another migration. */
  focusMode?: "advisory";
  /**
   * COMPUTER principals only (`agent_type = 'machine'`, MACHINE-IDENTITY-PLAN
   * §2a): what the device flow reported. `hostname` is how a re-enrolment
   * offers to reuse the computer; the editable display name is `users.name`.
   */
  hostname?: string;
  platform?: string;
  /** Node's `process.arch` as the device flow reported it, when it did. */
  arch?: string;
  /**
   * COMPUTER principals only: this computer's key lifetime in days. Absent ⇒
   * the pod default (`pod_settings.settings.machineDefaults.keyTtlDays`), else
   * 90. Applies to the computer's key and to the keys of the agents it hosts.
   */
  keyTtlDays?: number;
  /**
   * COMPUTER principals only (0356): the person turned on "Runs scripts" — the
   * computer's key carries `box.runner` and leases its person's box runs. Kept
   * here so a re-enrolment (device flow) mints the new key with the same scope.
   */
  runsScripts?: boolean;
  /**
   * COMPUTER principals only: the person turned on "Wakes agents" — the pod
   * may count on this computer's waker (`synap waker`) to start its agents
   * when work is handed to them (plan v2 slice 4; `machines.setWakesAgents`).
   * Absent = off, the default.
   */
  wakesAgents?: boolean;
  /**
   * COMPUTER principals only: the work this computer takes, by work protocol
   * (`code`, `work-folder`; decision a47cab7b; `machines.setTakes`). Absent =
   * every protocol, the default. A hand-off of a session to an agent on it is
   * refused before the person approves it when the session's protocol is not
   * here or not in the agent's template `accepts` (`computerTakesOf`).
   */
  takes?: WorkProtocol[];
  /**
   * COMPUTER principals only: the person turned on "Update automatically"
   * (plan d8d386c6 §2; `machines.setAutoUpdate`): when the pod says its CLI
   * is below the minimum, the computer updates it itself. Absent = off; a
   * computer connected from 0511 on starts with it on (`ensureMachineAgent`).
   */
  autoUpdate?: boolean;
  /**
   * COMPUTER principals only: the folders its person added to what it trusts
   * (plan d8d386c6 §3; `machines.setTrustedFolders`, `computerTrustedFoldersOf`).
   * A run started inside a trusted folder loads that folder's project
   * settings; anywhere else it runs isolated from them. Its worker always
   * trusts the folder it starts in and its work root. Absent = none added.
   */
  trustedFolders?: string[];
  /**
   * How many pushes a day this agent's work may send its person (founder
   * decision 9bc9f75c, 2026-11-04). Absent = unlimited, the default. Written
   * only by `agentUsers.setPushLimit`; read by the push producer
   * (`push-decision.ts` rule 4b).
   */
  pushDailyLimit?: number;
  /**
   * COMPUTER principals only (0409): the person turned on "Installs from the pod" —
   * the computer's key carries `host.runner` and leases the host jobs of the
   * installations on itself. Kept here for the same reason as `runsScripts`.
   */
  hostsServices?: boolean;
}

export const users = pgTable("users", {
  // Kratos identity ID (UUID as text)
  id: text("id").primaryKey(),

  // Cached from Kratos traits
  email: text("email").notNull().unique(),
  name: text("name"),
  emailVerified: boolean("email_verified").default(false).notNull(),

  // Synap-specific fields
  avatarUrl: text("avatar_url"),
  timezone: text("timezone").default("UTC").notNull(),
  /**
   * When the person CHOSE their zone (`users.setTimeZone`, source person).
   * Null = never chosen: the device's zone may still fill in the default.
   */
  timezoneChosenAt: timestamp("timezone_chosen_at", { withTimezone: true }),
  locale: text("locale").default("en").notNull(),

  // User type: 'human' (Kratos-authenticated) or 'agent' (AI agent)
  userType: text("user_type").notNull().default("human"),

  // Agent-specific metadata (null for human users)
  agentMetadata: jsonb("agent_metadata").$type<AgentMetadata | null>(),

  // Agent identity — promoted out of agent_metadata to real, indexed, FK-backed
  // columns (migration 0038). agent_metadata is still dual-written for
  // back-compat during the transition; query predicates use these columns.
  createdByUserId: text("created_by_user_id").references((): any => users.id, {
    onDelete: "set null",
  }),
  isPersonalAgent: boolean("is_personal_agent").notNull().default(false),
  agentTemplate: text("agent_template"),
  agentType: text("agent_type"),
  // The agent's link to its installed agent template (0404), by
  // `agent_templates.slug`; no FK (an agent can exist before its template is
  // installed). NOT `agent_template` above, which means twin/assistant/custom.
  agentTemplateSlug: text("agent_template_slug"),
  // How this agent-user came to exist — provenance for the Agent dashboard
  // ('cli' | 'intelligence-service' | 'ui' | 'system'). Null for humans and for
  // agents created before migration 0225. Stamped at each creation call-site.
  createdVia: text("created_via").$type<AgentCreatedVia>(),
  parentAgentId: text("parent_agent_id").references((): any => users.id, {
    onDelete: "set null",
  }),
  // The COMPUTER this agent runs on (0320, MACHINE-IDENTITY-PLAN §2b). NULL =
  // no computer (every agent before 0320). Deliberately NOT `parent_agent_id`,
  // which means orchestrator → persona and hands the parent read access to
  // the child's configs. Uniqueness: one agent per (person, type, computer).
  hostUserId: text("host_user_id").references((): any => users.id, {
    onDelete: "set null",
  }),
  // The OS USER on that computer the agent runs as (0395, "Computer once,
  // agents inside" D1): "antoine", "agent". NULL = an agent made before seats.
  // Part of the identity, so a second OS user never lands on another's agent.
  hostSeat: text("host_seat"),
  // The agent's DEFAULT ROLE (0395; a personality's slug since 0506,
  // "crm-worker"). NULL = none. `agent_type` stays the ENGINE. NOT part of the
  // identity since 0530: one agent per (person, engine, computer, seat), and
  // a role is something it wears (this default, plus `agent_personalities`).
  agentRole: text("agent_role"),
  // PAUSED (0329, agent routing W1b): THE route skips a paused agent when it
  // picks for a person, and refuses it by name. Pausing never revokes keys.
  // NULL = not paused. Written only through `agentUsers.setPaused`.
  agentPausedAt: timestamp("agent_paused_at", {
    mode: "date",
    withTimezone: true,
  }),
  agentPausedBy: text("agent_paused_by"),
  // WHOSE COMPUTER it is (0388, computers plan v2 §4 K3): set on a `machine`
  // agent user only, NULL on every other row. 'person' (the default: agents on
  // it are guests), 'agent' (a box an agent owns: a person's auto rule for an
  // agent on it is also written for the computer, decision c83e0661),
  // 'shared'. Written only by the device approval and `machines.setBelongsTo`.
  computerBelongsTo: text("computer_belongs_to").$type<ComputerBelongsTo>(),

  // Sync metadata (nullable — agents have no Kratos identity)
  kratosIdentityId: text("kratos_identity_id"),
  lastSyncedAt: timestamp("last_synced_at", {
    mode: "date",
    withTimezone: true,
  }),

  // Timestamps
  createdAt: timestamp("created_at", { mode: "date", withTimezone: true })
    .defaultNow()
    .notNull(),
  updatedAt: timestamp("updated_at", { mode: "date", withTimezone: true })
    .defaultNow()
    .notNull(),
});

// Relations to other Synap tables
export const usersRelations = relations(users, ({ many }) => ({
  workspaces: many(workspaces),
  workspaceMemberships: many(workspaceMembers),
  entities: many(entities),
  apiKeys: many(apiKeys),
  preferences: many(userPreferences),
}));

export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;
