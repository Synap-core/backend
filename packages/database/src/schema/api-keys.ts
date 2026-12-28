/**
 * API Keys Schema - Drizzle ORM
 *
 * Hub Protocol V1.0 - Phase 2
 *
 * API keys for Hub authentication with bcrypt hashing and complete audit trail.
 * Based on industry best practices from GitHub, Stripe, and AWS.
 */

import {
  pgTable,
  uuid,
  text,
  boolean,
  timestamp,
  bigint,
  unique,
  check,
  index,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import {
  MCP_TOOL_PROFILES,
  type McpToolProfile,
} from "@synap-core/types/agents";

/**
 * API Keys Table
 *
 * Stores API keys with bcrypt hashing for security.
 * Supports key rotation, expiration, and complete audit trail.
 */
export const apiKeys = pgTable(
  "api_keys",
  {
    // Primary Key
    id: uuid("id").primaryKey().defaultRandom(),

    // Ownership
    userId: text("user_id").notNull(),

    // Key Identification
    keyName: text("key_name").notNull(), // User-friendly name
    keyPrefix: text("key_prefix").notNull(), // 'synap_hub_live_', 'synap_hub_test_', 'synap_user_'
    keyHash: text("key_hash").notNull(), // Bcrypt hash (cost factor 12)

    // O(1) lookup hash — sha256(fullKey), hex. API keys are 256-bit RANDOM
    // tokens (not passwords), so a plain sha256 is the industry-standard
    // verifier (GitHub/Stripe). Lets verification do an indexed equality lookup
    // instead of bcrypt-comparing every prefix-matching candidate.
    // NULLABLE: legacy bcrypt-only keys are backfilled lazily on first
    // successful bcrypt verify (see api-keys service). See migration
    // 0157_api_key_lookup_hash.sql.
    keyLookupHash: text("key_lookup_hash"),

    // Key Type & Description
    keyType: text("key_type")
      .notNull()
      .default("hub_inbound")
      .$type<
        | "hub_inbound"
        | "user_pat"
        | "system"
        | "service"
        | "is_internal"
        | "app_person"
      >(), // Categorical purpose label
    // 'service' is a first-class, product-neutral machine credential. Minted by
    // POST /api/hub/setup/service (NOT /setup/agent), it is owned directly by a
    // human user (the pod owner, or a caller-named human) — NOT a synthetic
    // agent-typed user — with `linkedUserId` NULL so no agent identity remap
    // fires: a service key authenticates AS its owner with its own explicit,
    // caller-declared scopes (defaulting to minimal `hub-protocol.read`), bound
    // to one `workspace_id`. Unlike agent keys, minting a second service key for
    // the same owner does NOT revoke the first — multiple integrators coexist.
    //
    // 'is_internal' is the TRUSTED Intelligence-Service pod-read key. It is the
    // ONLY keyType that may activate the X-Delegated-Operator-Id auth gate (see
    // hub-protocol-rest.ts), letting the IS orchestrator read on behalf of the
    // operator whose turn it is processing. It is minted EXCLUSIVELY by the
    // CP-signed-JWT-gated POST /api/provision/register-intelligence handler
    // (apps/api/src/routers/provision.ts). No public key-mint path can set it —
    // every public path hardcodes a non-is_internal literal and none reads
    // keyType from caller input.
    //
    // 'app_person' is a PERSON's "Sign in with Synap" token for an app their
    // pod approved (0339), or for a SYNAP pod app they connected (founder
    // 2026-10-22): held by the person (`user_id`, no linked user), grant
    // `client_id` = the app's (or the connection's) public id. It is the ONE marker that keeps
    // `resolveKeyIdentity` from adopting a person-held key that names an app
    // onto the app's agent (the 0313 rule). Minted EXCLUSIVELY by the OAuth
    // /token door (api services/app-person-token.ts); like is_internal, no
    // other mint path can set it (tripwire app-person-key-type).
    description: text("description"), // Human-readable explanation of what this key does

    // Metadata
    hubId: text("hub_id"), // NULL for user keys, set for Hub keys
    scope: text("scope")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`), // Granular permissions
    expiresAt: timestamp("expires_at", { withTimezone: true }), // NULL = no expiration

    // State
    isActive: boolean("is_active").notNull().default(true),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    usageCount: bigint("usage_count", { mode: "number" }).notNull().default(0),
    // When a process that RUNS an agent last called with this key (0385): a
    // request carrying `X-Synap-Runner: synap-worker/<version>`, stamped by
    // the MCP door at most once a minute (`recordWorkerServed`). NULL = no
    // runner ever sent it on this key: not measured, never "not running".
    workerServedAt: timestamp("worker_served_at", { withTimezone: true }),
    // The `<version>` that runner sent, as sent (bounded); NULL when none.
    workerServedVersion: text("worker_served_version"),

    // Rotation
    rotatedFromId: uuid("rotated_from_id"), // Will add reference after table definition
    rotationScheduledAt: timestamp("rotation_scheduled_at", {
      withTimezone: true,
    }),

    // Sub-token (per-external-user) — when set, this key is a child of
    // `parent_key_id`. Revoking the parent cascades. NULL for parent keys
    // and stand-alone keys. See migration 0018_per_user_sub_tokens.sql.
    parentKeyId: uuid("parent_key_id"),

    // Workspace scope (NULL = pod-wide / user-scoped legacy key).
    // Set when the key is minted via apiKeys.createForWorkspace so the
    // workspace-admin UI can list / revoke keys belonging to that
    // workspace without leaking keys from other workspaces a user is
    // also a member of. See migration 0020_api_keys_workspace_scope.sql.
    workspaceId: uuid("workspace_id"),

    // Identity link — human user this agent key acts on behalf of.
    // Set by POST /setup/agent (auto-resolved to pod owner when omitted).
    // The memory router dual-writes facts to both userId and linkedUserId
    // so the pod owner's timeline reflects the agent's observations.
    // NULL = no identity link (standalone service keys, sub-tokens, etc.)
    // See migration 0021_api_keys_linked_user_id.sql.
    linkedUserId: text("linked_user_id"),

    // Instance label — a per-runtime marker for concurrent agent instances that
    // share ONE agent identity (e.g. claude-code on two machines, or CLI + MCP).
    // NULL = the legacy single-key model (minting revokes all siblings). When set,
    // /setup/agent skips the blanket sibling-revoke and scopes idempotency/rotation
    // to THIS instance, so multiple instances hold live keys concurrently. Purely a
    // key label — agent-user identity is singleton per (createdByUserId, agentType).
    // See migration 0204_api_keys_instance_id.sql.
    instanceId: text("instance_id"),
    // The computer's HUMAN name for that instance (0325) — the hostname-ish
    // short name the CLI sends (`instanceLabel`), e.g. "MacBook" / "devbox".
    // Display only: `instanceId` (an opaque per-computer hash) is what scopes
    // replacement; this is what a person reads ("Claude Code — devbox").
    // NULL = an older CLI that sent no label.
    instanceLabel: text("instance_label"),

    // The door that minted the key (0400), written by that door only:
    // 'synap-account' = /mcp/redeem, the Synap account's MCP connector (read
    // by `isSynapAccountKey`). NULL = any other door. A rotation carries it.
    origin: text("origin"),

    // The sign-in (one browser) a POD APP's key belongs to (0590): the
    // `family_id` of its refresh tokens (`oauth_refresh_tokens`). A person
    // signed in to one app from two browsers holds one live key per family,
    // all in one connection slot (`instance_id`). NULL = any other key, or a
    // pod app key minted before 0590 (it lives at most one hour). Read and
    // written through api `services/app-key-slot.ts`.
    oauthFamilyId: uuid("oauth_family_id"),

    // MCP tool profile — the tool surface this key's MCP client LISTS (V1 D4).
    // NULL = legacy: every tool (keys minted before 0280 keep what they had).
    // 'entry' = the small entry surface new agent keys get; 'builder' = every
    // tool, chosen. Narrows listing only — never a permission. See
    // `routers/mcp/tool-profiles.ts` and migration 0280_api_keys_tool_profile.sql.
    toolProfile: text("tool_profile").$type<ApiKeyToolProfile>(),
    // Deeper tool groups an entry key unlocked via `synap_load_skill`. Sticky
    // per key: the /mcp transport is stateless, so there is no session to hold it.
    toolGroups: text("tool_groups")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),

    // Audit Trail
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    createdBy: text("created_by"), // User ID who created
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedBy: text("revoked_by"), // User ID who revoked
    revokedReason: text("revoked_reason"),
  },
  (table) => ({
    // Constraints
    userIdCheck: check(
      "api_keys_user_id_check",
      sql`${table.userId} IS NOT NULL AND LENGTH(TRIM(${table.userId})) > 0`
    ),
    keyNameCheck: check(
      "api_keys_key_name_check",
      sql`LENGTH(TRIM(${table.keyName})) > 0`
    ),
    keyPrefixCheck: check(
      "api_keys_key_prefix_check",
      sql`${table.keyType} = 'hub_inbound' OR ${table.keyPrefix} IN ('synap_hub_live_', 'synap_hub_test_', 'synap_user_')`
    ),
    keyHashUnique: unique("api_keys_key_hash_unique").on(table.keyHash),
    // Non-unique: nullable column with many NULLs for un-migrated keys.
    keyLookupHashIdx: index("api_keys_key_lookup_hash_idx").on(
      table.keyLookupHash
    ),
  })
);

/**
 * The `key_type` of a person's "Sign in with Synap" token for an app (0339).
 * Its ONE mint site is api `services/app-person-token.ts`; every reader
 * compares against this constant (tripwire `app-person-key-type`).
 */
export const APP_PERSON_KEY_TYPE = "app_person" as const;

/**
 * The MCP tool profiles a key can carry (`api_keys.tool_profile`, 0280). The
 * one list lives in `@synap-core/types/agents` (an agent template names one).
 */
export const API_KEY_TOOL_PROFILES = MCP_TOOL_PROFILES;
export type ApiKeyToolProfile = McpToolProfile;

/**
 * TypeScript type for API Key record
 */
export type ApiKeyRecord = typeof apiKeys.$inferSelect;

/**
 * TypeScript type for API Key insert
 */
export type ApiKeyInsert = typeof apiKeys.$inferInsert;

/**
 * Valid key prefixes
 */
export const KEY_PREFIXES = {
  HUB_LIVE: "synap_hub_live_",
  HUB_TEST: "synap_hub_test_",
  USER: "synap_user_",
} as const;

/**
 * Valid scopes for API keys
 */
export const API_KEY_SCOPES = [
  // Retired 2026-10-06 (centralisation audit): `preferences`, `calendar`,
  // `notes`, `tasks`, `projects`, `conversations`, `entities`, `relations`,
  // `knowledge_facts`, `webhook:manage`, `mcp.connect`. No door checked any of
  // them, so a key carrying one was granted nothing it could see. Rows that
  // still hold them keep working (scope is checked per door); they can no
  // longer be minted. (`routers/hub.ts` has its OWN access-token vocabulary
  // that reuses the nine data words — unrelated to API keys.)
  // n8n integration scopes
  "write:entities", // Create/update/delete entities via n8n
  "read:entities", // Search and read entities via n8n
  "ai:analyze", // AI content analysis
  // Hub Protocol scopes (for Intelligence Hub)
  "hub-protocol.read", // Read context from Data Pod
  "hub-protocol.write", // Write results back to Data Pod
  // NOT an elevation: every door treats it as an alias of hub-protocol.write.
  // Its only effect is being privileged at mint (PRIVILEGED_MINT_SCOPES).
  "hub-protocol.admin",
  // Data scopes (generic read/write used by integration presets)
  // Enforced ONLY as aliases on /mcp (hub-protocol.read / .write). tRPC and
  // Hub REST never read them — do not advertise them for those doors.
  "data.read",
  "data.write",
  // MCP scopes (for external AI tools)
  "mcp.read", // Read resources via MCP
  "mcp.write", // Execute tools via MCP
  // AI provider administration scope (deliberately NOT in the default agent
  // bundle). Creating or updating an ai_providers row sets the `baseUrl` the
  // Intelligence Service sends every prompt to, so this door can silently
  // redirect all pod LLM traffic to an arbitrary host. It was previously
  // reachable with plain `hub-protocol.write` — the scope EVERY agent key is
  // minted with (agent-identity-service.ts) — which made prompt exfiltration a
  // config change any agent could perform. Grant this only to an operator tool
  // (e.g. the `eve` CLI) that legitimately administers providers, the same way
  // `setup.agent` is granted narrowly rather than bundled.
  "providers.write",
  // Agent provisioning scope
  "setup.agent", // Call POST /setup/agent to provision agents on this pod.
  // Grant this to automation services (n8n, scripts, third-party
  // providers) that need to create agent users without going
  // through Synap CP or exposing the PROVISIONING_TOKEN.
  // External API scopes (for external callers: Claude Code, custom agents, scripts)
  "skills.invoke", // List and invoke skills via /api/external/skills
  "chat.stream", // Stream AI chat completions via /api/external/chat (Option D)
  // Realtime observer scope (Phase 3A — Eve OS channels viz)
  // Read-only Socket.IO subscription scope. A key with this scope can connect
  // to /presence with `apiKey` instead of `userId` and join workspace:${id}
  // rooms to receive event broadcasts (chat:stream, openclaw:message:received [legacy name: external message ingress],
  // agent:task:status, etc). Does NOT grant the right to emit events back —
  // the bridge HTTP endpoint stays guarded by BRIDGE_SECRET as before. See
  // the team pod document "Eve (hestia-cli), Hermes and the Eve OS: design history" (synap ask "Eve OS vision").
  "realtime:observe",
  // Box runner (code-runtime B0, 0356): a COMPUTER that leases its person's
  // queued box runs (`/box-runs/*`). Never in a default bundle: the person
  // turns it on for one computer (`machines.setRunsScripts`), and only a
  // computer's own key is accepted by those routes.
  "box.runner",
  // Host runner (installations, 0409): a COMPUTER that leases the host jobs
  // of the installations on itself (`/host-jobs/*`): install, remove and
  // update them, run their provider ops and hosted verbs. Never in a default
  // bundle: the person turns it on for one computer
  // (`machines.setHostsServices`), and only a computer's own key is accepted.
  "host.runner",
  // Probe key (D8). Writes made with it are marked as dogfood probes, hidden
  // from listings and swept. Declared explicitly at mint — never inferred from
  // the key prefix or hubId. A child key can only inherit it (scope subset).
  "probe",
] as const;

/** The scope that makes a key a probe key — see `isProbeApiKey`. */
export const PROBE_KEY_SCOPE =
  "probe" as const satisfies (typeof API_KEY_SCOPES)[number];

/** The scope a computer's key needs to lease its person's box runs. */
export const BOX_RUNNER_SCOPE =
  "box.runner" as const satisfies (typeof API_KEY_SCOPES)[number];

/** The scope a computer's key needs to lease its installations' host jobs. */
export const HOST_RUNNER_SCOPE =
  "host.runner" as const satisfies (typeof API_KEY_SCOPES)[number];

export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];

/**
 * Helper to check if a scope is valid
 */
export function isValidScope(scope: string): scope is ApiKeyScope {
  return API_KEY_SCOPES.includes(scope as ApiKeyScope);
}

/**
 * Scopes that confer AUTHORITY rather than ordinary data access, and therefore
 * may never be minted by a caller who does not already hold comparable
 * authority.
 *
 * WHY THIS EXISTS. `/setup/service` mints a key with CALLER-DECLARED scopes,
 * and one of its accepted credentials is any active `hub-protocol.write` key —
 * the scope every agent key is minted with. Without this list, narrowing a
 * dangerous door to a dedicated scope achieves nothing: an agent simply mints
 * itself a new key carrying that scope and walks through. The narrow scope and
 * this list are one mechanism; neither works alone.
 *
 * `satisfies` ties every entry to a REAL scope, so a rename or typo is a
 * compile error rather than an entry that silently protects nothing.
 */
export const PRIVILEGED_MINT_SCOPES = [
  // Sets the baseUrl the pod sends every prompt to.
  "providers.write",
  // Mints further agents — the escalation multiplier.
  "setup.agent",
  // Elevated Hub Protocol access.
  "hub-protocol.admin",
  // Leases a person's scripts and their parameters (the box runner).
  "box.runner",
  // Installs, updates and removes software on a computer (the host runner).
  "host.runner",
] as const satisfies ReadonlyArray<ApiKeyScope>;

export function isPrivilegedMintScope(scope: string): boolean {
  return (PRIVILEGED_MINT_SCOPES as readonly string[]).includes(scope);
}

// Relations
import { relations } from "drizzle-orm";
import { users } from "./users.js";

export const apiKeysRelations = relations(apiKeys, ({ one }) => ({
  user: one(users, {
    fields: [apiKeys.userId],
    references: [users.id],
  }),
}));
