/**
 * Agent Identity Service
 *
 * Contracts the two agent representations: the `agents` REGISTRY row (capabilities,
 * routing) and the optional `users` (userType='agent') row (authorship, permissions),
 * linked 1:1 via `agents.userId`. The user row is optional — autonomous agents
 * (e.g. cron workers) need only the registry row, so resolveAgentUser returns null
 * gracefully when no user row is linked.
 *
 * Authorship: 'delegated' when a human triggered the action, else 'autonomous'.
 */

import {
  db,
  eq,
  and,
  or,
  inArray,
  isNull,
  apiKeys,
  proposals,
  GrantRepository,
  type ApiKeyScope,
  drizzleSql,
  getRequestClientKey,
  personalRequestVisibleWhere,
  clientKeyScope,
  isPerCallClientKey,
} from "@synap/database";
import { agents, apps, users } from "@synap/database/schema";
import type {
  AgentCreatedVia,
  AgentMetadata,
  ApiKeyToolProfile,
} from "@synap/database/schema";
import type { SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { randomUUID } from "crypto";
import { MACHINE_AGENT_TYPE } from "@synap-core/types/agents";
import { computerlessAgentsOf, moveAgentToComputer } from "./agent-move.js";
import type { WornAgentRole } from "./personalities/agent-personalities.js";
import {
  createAndVerifyHubInboundKey,
  type RegistrationResult,
} from "./external-registration.js";
import {
  agentKeyGrantPermissions,
  aiDefaultCapabilities,
} from "@synap-core/types/grants";
import { attachGrantOrRevoke } from "./key-grant.js";
import { owingKeyStore } from "./owing-key-create.js";
import { narrowKeyGrants } from "./agent-connect.js";
import {
  AGENT_KEY_TTL_DAYS,
  AGENT_KEY_ROTATION_LEAD_DAYS,
  SETUP_AGENT_HUB_SCOPES,
  revokeActiveHubInboundKeysForUser,
} from "./hub-integration-registration.js";
import { assertPresencePass, type PresencePass } from "./presence/pass.js";

type AgentRow = typeof agents.$inferSelect;
type UserRow = typeof users.$inferSelect;

/**
 * The revoke reason when a direct re-provision (`setup/agent`) replaces this
 * runtime's key. Read back by the holder's key-state (`isReplacementReason`).
 */
export const REPROVISIONED_REPLACED =
  "Re-provisioning — replaced by new key via setup/agent";

export type AuthorshipMode = "autonomous" | "delegated";

/** Fetch a registry row by id (or null). */
export async function getAgentById(agentId: string): Promise<AgentRow | null> {
  const [row] = await db
    .select()
    .from(agents)
    .where(eq(agents.id, agentId))
    .limit(1);
  return row ?? null;
}

/**
 * Resolve an ACTIVE registry row by its slug — the string the IS calls
 * `agentType` (chat-stream.ts reads a channel's assigned agent and hands its
 * `agents.slug` to the IS as `agentType`; `resolve-or-create-channel.ts`,
 * `personal-channel.ts` and `channels/crud.ts` all do the same slug+active
 * lookup). Returns null for an unknown or deactivated slug so a caller that
 * targets a named agent can FAIL rather than silently dispatch to the default
 * orchestrator.
 */
export async function resolveActiveAgentBySlug(
  slug: string
): Promise<AgentRow | null> {
  const [row] = await db
    .select()
    .from(agents)
    .where(and(eq(agents.slug, slug), eq(agents.active, true)))
    .limit(1);
  return row ?? null;
}

/**
 * Resolve the agent's linked user row (authorship/permission identity), or null
 * when the agent has no user identity (autonomous-only registry agent).
 */
export async function resolveAgentUser(
  agentId: string
): Promise<UserRow | null> {
  const agent = await getAgentById(agentId);
  if (!agent?.userId) return null;
  const [user] = await db
    .select()
    .from(users)
    .where(eq(users.id, agent.userId))
    .limit(1);
  return user ?? null;
}

/** Whether a registry agent has a paired user identity. */
export async function hasUserIdentity(agentId: string): Promise<boolean> {
  const agent = await getAgentById(agentId);
  return Boolean(agent?.userId);
}

/**
 * Canonical visibility predicate for a caller's OWN user-owned adjunct registry
 * rows. `agents.userId` is the ACTOR (the agent-user), NOT the human owner — so
 * "mine" means the actor was created by me (`users.createdByUserId`), the SAME
 * owner signal the governance scorecards use. Prior code floored on
 * `eq(agents.userId, humanId)`, which never matched for a local adjunct (actor id
 * ≠ human id) → a human could not see their own CLI adjunct. Defined ONCE here so
 * every catalog reader (agents router + object-graph) floors identically. Shared
 * built-ins (ownerType 'system'/'synap'/'provider') are OR'd in by the caller.
 */
export function ownAdjunctFilter(userId: string) {
  return and(
    eq(agents.ownerType, "user"),
    ownAgentUserFilter(agents.userId, userId)
  );
}

/**
 * The AGENT-LINEAGE set: ids of the agent-users a given human created.
 *
 * Split out of `ownAdjunctFilter` for the same reason `memberWorkspaceIds` /
 * `ownedWorkspaceIds` were split out of `userVisibleWhere`
 * (database/src/utils/user-visible-where.ts): the lineage set is needed BOTH as
 * an `agents`-table predicate (the catalog readers) and as a bare id subquery
 * over other tables (`proposals.agentUserId` in the MCP proposal queue and in
 * orient's pending aggregate). One definition, so a floor can never widen on
 * one door and not the other.
 *
 * Both halves matter: `userType = 'agent'` keeps it to agent principals, and
 * `createdByUserId = userId` keeps it to THIS human's agents — it can never
 * admit a teammate's agents, which is the boundary a workspace-membership floor
 * would have crossed.
 *
 * App agents stay IN (no `notAnAppAgent`): an app's proposals are this human's
 * review queue like any of their agents'.
 */
function ownAgentUserIds(userId: string) {
  return db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.userType, "agent"), eq(users.createdByUserId, userId)));
}

/**
 * The lineage set as a predicate over ANY agent-user column — `agents.userId`
 * for the catalog readers, `proposals.agentUserId` for the MCP proposal queue
 * and orient's pending aggregate. Exported in predicate form (not as the raw
 * subquery) because a `db.select()` builder's inferred type cannot be named
 * outside `@synap/database` (TS2742); the subquery above stays the ONE
 * definition and nothing re-derives it.
 */
export function ownAgentUserFilter(
  agentUserIdColumn: AnyPgColumn,
  userId: string
): SQL {
  return inArray(agentUserIdColumn, ownAgentUserIds(userId));
}

/**
 * "This proposal is MINE" — the authorship floor, as ONE predicate.
 *
 * Three branches, and all three are needed because `proposals.createdBy` is
 * OVERLOADED: it holds the userId **or** the agentUserId that authored the row,
 * depending on which door wrote it.
 *
 *   1. `createdBy = me`                    — I authored it directly.
 *   2. `agentUserId ∈ my agents`           — my agent authored it, attributed.
 *   3. `createdBy ∈ my agents`             — my agent authored it, and the door
 *                                            put the agent id in `createdBy`.
 *
 * This is NOT a workspace widening: there is no membership term, and every
 * branch is floored on THIS user's own lineage, so it can never admit another
 * human's rows (or their agents'). That distinction matters — a
 * workspace-membership branch bolted on here would do exactly that.
 *
 * Extracted because this exact three-branch `or(...)` was already copy-pasted
 * verbatim in `diagnose/global.ts` and `diagnose/index.ts`, and the site that
 * did NOT have it (`diagnose/resolve-object-kind.ts`) was the live bug: the
 * global summary told the user "4 more of yours sit outside your workspace
 * lens", and asking diagnose about one of them answered "no diagnosable
 * object found". One definition, so a lens question and an ownership question
 * can never silently become the same query again.
 */
export function authoredByUser(userId: string): SQL {
  return and(
    or(
      eq(proposals.createdBy, userId),
      ownAgentUserFilter(proposals.agentUserId, userId),
      ownAgentUserFilter(proposals.createdBy, userId)
    ),
    // Filed by me on somebody else's account: theirs alone to read.
    personalRequestVisibleWhere(userId)
  ) as SQL;
}

/**
 * WHOSE focus a set/read touches. `conversation` = this conversation only
 * (`agentMetadata.conversationFocus[<client key>]`); `agent` = shared by every
 * conversation on the agent's key — option A, used only when the door knows no
 * conversation (see `clientKeyForApiKey`). Sharing a focus across two
 * conversations stays possible, deliberately: set the same focus in each.
 */
export type FocusScope = "conversation" | "agent";

/** The reply fields a focus door returns, so the caller knows who shares it. */
export function focusScopeReply(scope: FocusScope): {
  focusScope: FocusScope;
  focusScopeNote: string;
} {
  return {
    focusScope: scope,
    focusScopeNote:
      scope === "conversation"
        ? "Applies to this conversation only."
        : "Applies to every conversation on this agent key (this door carries no conversation id).",
  };
}

/** Idle conversation-focus entries older than this are pruned on write. */
const CONVERSATION_FOCUS_TTL_DAYS = 30;

/**
 * The request's conversation client key, or undefined (key scope). A per-call
 * run (`…|call:`) names no conversation: a focus keyed on it would be lost on
 * the next call, so it reads and sets the agent's focus, as option A did.
 */
function focusConversationKey(): string | undefined {
  const key = getRequestClientKey();
  return key &&
    clientKeyScope(key) === "conversation" &&
    !isPerCallClientKey(key)
    ? key
    : undefined;
}

/**
 * Merge `patch` into this conversation's focus entry in ONE statement (the
 * row lock serializes concurrent conversations — a read-modify-write here
 * would let one conversation's set erase another's), pruning idle entries.
 */
async function setConversationFocus(
  agentUserId: string,
  conversationKey: string,
  patch: { workspaceId?: string | null; projectId?: string | null }
): Promise<void> {
  const entry = JSON.stringify({ ...patch, at: new Date().toISOString() });
  const meta = drizzleSql`coalesce(${users.agentMetadata}, jsonb_build_object('agentType', 'unknown', 'createdByUserId', ${agentUserId}::text))`;
  const all = drizzleSql`coalesce(${meta} -> 'conversationFocus', '{}'::jsonb)`;
  await db
    .update(users)
    .set({
      agentMetadata: drizzleSql`jsonb_set(${meta}, '{conversationFocus}', (
        select coalesce(jsonb_object_agg(e.k, e.v), '{}'::jsonb)
        from jsonb_each(${all} || jsonb_build_object(${conversationKey}::text,
          coalesce(${all} -> ${conversationKey}::text, '{}'::jsonb) || ${entry}::jsonb)) as e(k, v)
        where (e.v ->> 'at')::timestamptz > now() - (${CONVERSATION_FOCUS_TTL_DAYS}::int * interval '1 day')
      ))`,
    })
    .where(eq(users.id, agentUserId));
}

/**
 * docs/decisions/agent-workspace-focus.md, Layer 2 (advisory slice).
 *
 * Read the agent-user's live runtime workspace focus (`agentMetadata.focusWorkspaceId`).
 * LIVE, not cached — the whole point of the design is that
 * `synap_set_workspace_focus` can flip it between calls with no key/provisioning
 * round-trip. Returns null when the agent has no user row, no agentMetadata, or
 * no focus set — every caller treats null as "no advisory default", never an error.
 */
export async function getAgentFocusWorkspaceId(
  agentUserId: string
): Promise<string | null> {
  const [row] = await db
    .select({ agentMetadata: users.agentMetadata })
    .from(users)
    .where(eq(users.id, agentUserId))
    .limit(1);
  const meta = row?.agentMetadata as AgentMetadata | null | undefined;
  const conv = focusConversationKey();
  if (conv) return meta?.conversationFocus?.[conv]?.workspaceId ?? null;
  return meta?.focusWorkspaceId ?? null;
}

/**
 * Set or clear the agent-user's runtime workspace focus. `workspaceId: null`
 * clears it (the tool's "use no workspace until further notice" path).
 * Dual-write-safe: merges into whatever `agentMetadata` JSONB already holds
 * (autoApproveFor, writesRequireProposal, …) rather than overwriting the column.
 * `.set()` on a JSONB column MUST use `drizzleSql` per repo convention, but this
 * is a plain object literal (no `sql` tag needed) since we read-modify-write the
 * whole JS object through drizzle's `$type<AgentMetadata | null>()`.
 */
export async function setAgentFocusWorkspace(
  agentUserId: string,
  workspaceId: string | null
): Promise<FocusScope> {
  const conv = focusConversationKey();
  if (conv) {
    await setConversationFocus(agentUserId, conv, { workspaceId });
    return "conversation";
  }
  const [row] = await db
    .select({ agentMetadata: users.agentMetadata })
    .from(users)
    .where(eq(users.id, agentUserId))
    .limit(1);
  const current = (row?.agentMetadata as AgentMetadata | null | undefined) ?? {
    agentType: "unknown",
    createdByUserId: agentUserId,
  };
  const next: AgentMetadata = { ...current };
  if (workspaceId) {
    next.focusWorkspaceId = workspaceId;
    next.focusMode = "advisory";
  } else {
    delete next.focusWorkspaceId;
    delete next.focusMode;
  }
  await db
    .update(users)
    .set({ agentMetadata: next })
    .where(eq(users.id, agentUserId));
  return "agent";
}

/**
 * Read the agent-user's live runtime PROJECT focus (`agentMetadata.focusProjectId`)
 * — the cross-cutting sibling of `getAgentFocusWorkspaceId`, and read the same
 * way: LIVE, so `synap_set_project_focus` flips it between calls with no
 * re-provisioning. Returns null when the agent has no user row, no
 * agentMetadata, or no focus set; every caller treats null as "no declared
 * project", never an error — and NEVER as a licence to guess one.
 */
export async function getAgentFocusProjectId(
  agentUserId: string,
  /** The caller's open transaction, when it reads inside one. */
  reader: Pick<typeof db, "select"> = db
): Promise<string | null> {
  const [row] = await reader
    .select({ agentMetadata: users.agentMetadata })
    .from(users)
    .where(eq(users.id, agentUserId))
    .limit(1);
  const meta = row?.agentMetadata as AgentMetadata | null | undefined;
  const conv = focusConversationKey();
  if (conv) return meta?.conversationFocus?.[conv]?.projectId ?? null;
  return meta?.focusProjectId ?? null;
}

/**
 * Set or clear the agent-user's runtime PROJECT focus. `projectId: null` clears.
 *
 * CALLER CONTRACT — non-negotiable: the caller MUST have verified that
 * `projectId` names a REAL project VISIBLE to the acting human, using an
 * EXISTING visibility predicate, BEFORE calling this. `belongs_to_project`
 * widens access, and `relations.target_entity_id` has no FK to `projects`, so
 * an unverified focus would later stamp a GHOST membership edge that the
 * project lens never resolves — a silent drop reported as success. The one
 * caller today (`synap_set_project_focus`) resolves the target out of the
 * caller's own visible project rows, which IS that verification.
 *
 * Dual-write-safe: merges into whatever `agentMetadata` JSONB already holds
 * (focusWorkspaceId, autoApproveFor, …) rather than overwriting the column.
 */
export async function setAgentFocusProject(
  agentUserId: string,
  projectId: string | null
): Promise<FocusScope> {
  const conv = focusConversationKey();
  if (conv) {
    await setConversationFocus(agentUserId, conv, { projectId });
    return "conversation";
  }
  const [row] = await db
    .select({ agentMetadata: users.agentMetadata })
    .from(users)
    .where(eq(users.id, agentUserId))
    .limit(1);
  const current = (row?.agentMetadata as AgentMetadata | null | undefined) ?? {
    agentType: "unknown",
    createdByUserId: agentUserId,
  };
  const next: AgentMetadata = { ...current };
  if (projectId) {
    next.focusProjectId = projectId;
  } else {
    delete next.focusProjectId;
  }
  await db
    .update(users)
    .set({ agentMetadata: next })
    .where(eq(users.id, agentUserId));
  return "agent";
}

/**
 * Populate the 1:1 registry↔user link (agents.userId). Intended to be called
 * from the agent / agent-user creation flows; not yet wired there.
 */
export async function linkAgentToUser(
  agentId: string,
  userId: string
): Promise<void> {
  await db
    .update(agents)
    .set({ userId, updatedAt: new Date() })
    .where(eq(agents.id, agentId));
}

/**
 * Derive the authorship mode for a mutation/proposal.
 * - null      → no agent involved (a human acted directly)
 * - delegated → an agent acted because a (different) human triggered it
 * - autonomous→ an agent acted on its own
 */
export function deriveAuthorshipMode(
  callingUserId: string | undefined,
  agentUserId: string | undefined
): AuthorshipMode | null {
  if (!agentUserId) return null;
  if (callingUserId && callingUserId !== agentUserId) return "delegated";
  return "autonomous";
}

/**
 * Ensure a managed `agents` registry row exists for a local/CLI adjunct,
 * linked 1:1 to its agent-user via `agents.userId`.
 *
 * Idempotent by `agents.userId`: if a row already exists for this agent-user we
 * leave it alone (only backfilling `userId` is not needed — we look it up by it).
 * The row is `ownerType:'user'`, `metadata.kind:'local'`, and carries the CLI
 * command (`metadata.agentCommand`) so the renderer can route a selected/mentioned
 * adjunct to its terminal-cell. The slug is keyed on the agent-user id so it is
 * stable and never collides with another user's same-typed adjunct under the
 * `(intelligenceServiceId, slug)` unique index (intelligenceServiceId is null here).
 */
export async function ensureLocalAdjunctRegistryRow(opts: {
  agentUserId: string;
  name: string;
  agentType: string;
}): Promise<void> {
  const existing = await db
    .select({ id: agents.id })
    .from(agents)
    .where(eq(agents.userId, opts.agentUserId))
    .limit(1);
  if (existing.length > 0) return;

  // The CLI command is the first token of the agentType (e.g. "claude" from a
  // "claude" agentType); falls back to the agentType itself.
  const agentCommand = opts.agentType.split(/\s/)[0] || opts.agentType;
  const slug = `local:${opts.agentUserId.slice(0, 8)}`;

  await db.insert(agents).values({
    id: randomUUID(),
    name: opts.name,
    slug,
    description: `Local agent adjunct (${agentCommand})`,
    // Set explicitly: the live `agents.capabilities` column is NOT NULL, but the
    // drizzle schema declares it `.array().default([])` (nullable-with-default) —
    // a drift, so omitting it emits DEFAULT → NULL → not-null violation (500 on
    // every /setup/agent surface provision). An explicit [] is drift-proof.
    capabilities: [],
    ownerType: "user",
    userId: opts.agentUserId,
    active: true,
    metadata: {
      kind: "local",
      agentCommand,
      agentType: opts.agentType,
    },
  });
}

export interface CreateNamedAgentResult {
  agentUserId: string;
  email: string;
  /** Plaintext Hub Protocol API key — shown once, never retrievable. */
  apiKey: string;
}

/** Minimal logging surface so callers can thread their own logger through. */
interface ProvisionLogger {
  info: (obj: unknown, msg?: string) => void;
  warn: (obj: unknown, msg?: string) => void;
}

/**
 * The ONE insert shape of a non-personal (service) agent user — no lookup.
 * `findOrCreateServiceAgentUser` wraps it with the singleton lookup and race
 * recovery; a COMPUTER (`agent_type = 'machine'`, which the singleton index
 * deliberately excludes — a person has several) is created through it
 * directly by `ensureMachineAgent`.
 */
export async function insertServiceAgentUser(opts: {
  creatorId: string;
  agentType: string;
  label: string;
  metadata?: Partial<AgentMetadata>;
  createdVia?: AgentCreatedVia;
  hostUserId?: string | null;
  /** The OS user on that computer (0395). NULL = no seat. */
  hostSeat?: string | null;
  /** The agent's default role (0395; not its identity since 0530). NULL = none. */
  agentRole?: string | null;
}): Promise<{ agentUserId: string; email: string }> {
  const { creatorId, agentType, label } = opts;
  const hostUserId = opts.hostUserId ?? null;
  const agentUserId = randomUUID();
  const shortId = agentUserId.slice(0, 8);
  const email = `agent-${agentType}-${shortId}@synap.agent`;
  // Defaults first, caller metadata second, identity invariants last (forced).
  const agentMetadata: AgentMetadata = {
    capabilities: [],
    ...opts.metadata,
    agentType,
    createdByUserId: creatorId,
    isPersonalAgent: false,
    // Non-twin service agents always route writes through proposals.
    writesRequireProposal: true,
  };

  await db.insert(users).values({
    id: agentUserId,
    email,
    name: label,
    emailVerified: true,
    userType: "agent",
    // INVARIANT: an agent NEVER carries a Kratos identity. `kratosIdentityId IS
    // NULL` is the canonical human↔agent discriminator (agents authenticate on
    // the Hub-key rail, not Kratos). Keep this NULL — the tripwire
    // agent-kratos-identity-invariant.test.ts locks it.
    kratosIdentityId: null,
    agentType,
    isPersonalAgent: false,
    createdByUserId: creatorId,
    createdVia: opts.createdVia ?? "cli",
    hostUserId,
    hostSeat: opts.hostSeat ?? null,
    agentRole: opts.agentRole ?? null,
    agentMetadata,
    timezone: "UTC",
    locale: "en",
  });
  return { agentUserId, email };
}

/**
 * Find-or-create a non-personal (service) agent user for **(creatorId, agentType)**
 * — singleton per **(createdByUserId, agentType)** on ONE computer and ONE
 * seat: with `hostUserId` it is "Claude Code on devbox", a distinct principal
 * from the same type with no computer (`host_user_id IS NULL`, every agent
 * before 0320); with `hostSeat` it is that OS user's, a distinct principal
 * from the NULL seat one (0395, plan 31470fd5 D1).
 *
 * ONE AGENT PER PROGRAM PER COMPUTER (0530): a role is NOT part of the
 * identity, and this door never takes one. A role asked of the agent it
 * finds or makes is WORN only on the person's decision, through
 * `wearDecidedRole` below (before 0530 a role made a second agent in the
 * same place).
 *
 * Shared by `createNamedAgent` and `provisionSurfaceAgentKey` so both doors share
 * one insert shape and the same race recovery against
 * `idx_users_service_agent_place_unique` (migration 0530, which replaced
 * 0395's `idx_users_service_agent_identity_unique`, itself after 0320's
 * `idx_users_service_agent_creator_type_host_unique` and 0228's
 * `idx_users_service_agent_creator_type_unique`). Concurrent inserts re-select
 * the winning (oldest) singleton.
 *
 * Non-twin service agents always stamp `writesRequireProposal: true` and
 * `kratosIdentityId: null` (agents authenticate on the Hub-key rail, never Kratos).
 */
export async function findOrCreateServiceAgentUser(opts: {
  creatorId: string;
  agentType: string;
  label: string;
  /** Merged into agentMetadata; identity fields (agentType/creator/isPersonal) are forced. */
  metadata?: Partial<AgentMetadata>;
  /**
   * Provenance for the Agent dashboard (`users.created_via`). Defaults to "cli",
   * which is what both original callers (createNamedAgent /
   * provisionSurfaceAgentKey) meant; the IS agent-roster sync passes
   * "intelligence-service" so a synced agent-user is not mislabelled as a CLI
   * adjunct.
   */
  createdVia?: AgentCreatedVia;
  /**
   * The COMPUTER this agent runs on (`users.host_user_id`, 0320). Part of the
   * identity: omitted/null finds and creates the agent with NO computer — the
   * pre-0320 singleton, unchanged.
   */
  hostUserId?: string | null;
  /**
   * The OS user on that computer (0395). Part of the identity: omitted/null
   * is the seat-less agent (every agent before 0395), unchanged.
   */
  hostSeat?: string | null;
  logger?: ProvisionLogger;
}): Promise<{ agentUserId: string; email: string }> {
  const { creatorId, agentType, label, logger } = opts;
  const hostUserId = opts.hostUserId ?? null;
  const hostSeat = opts.hostSeat ?? null;
  const sameIdentity = and(
    eq(users.userType, "agent"),
    eq(users.agentType, agentType),
    eq(users.createdByUserId, creatorId),
    eq(users.isPersonalAgent, false),
    hostUserId ? eq(users.hostUserId, hostUserId) : isNull(users.hostUserId),
    hostSeat ? eq(users.hostSeat, hostSeat) : isNull(users.hostSeat)
  );
  // Deterministic: if a race produced more than one row for this pair, reuse the
  // OLDEST so the singleton is stable across calls.
  const existing = await db.query.users.findFirst({
    where: sameIdentity,
    orderBy: (u, { asc }) => [asc(u.createdAt)],
    columns: { id: true, email: true, createdVia: true },
  });

  if (existing) {
    // A row older than migration 0225 carries NULL `created_via`, and reuse
    // used to return it untouched — so the IS roster sync LINKED the pod's own
    // persona to a NULL row, and `resolveAgentDirection` (NULL ⇒ external)
    // listed it as an agent a person connected. A caller that names its
    // provenance stamps it here, but ONLY over NULL: a value any writer
    // already recorded is never rewritten (0287 is the backfill half).
    if (opts.createdVia && existing.createdVia == null) {
      await db
        .update(users)
        .set({ createdVia: opts.createdVia })
        .where(and(eq(users.id, existing.id), isNull(users.createdVia)));
    }
    logger?.info(
      { agentUserId: existing.id, agentType, createdByUserId: creatorId },
      "findOrCreateServiceAgentUser: reusing existing agent user for creator×type"
    );
    return { agentUserId: existing.id, email: existing.email };
  }

  // Adoption moves an agent made before computers onto its only computer —
  // into the seat-less identity only (0395): a seat's agent is always its own
  // new principal. Whatever its role (0530).
  if (hostUserId && !hostSeat) {
    const adopted = await adoptComputerlessAgent({
      creatorId,
      agentType,
      hostUserId,
    });
    if (adopted) {
      logger?.info(
        { agentUserId: adopted.agentUserId, agentType, hostUserId },
        "findOrCreateServiceAgentUser: adopted the creator's computer-less agent onto its only computer"
      );
      return adopted;
    }
  }

  try {
    const { agentUserId, email } = await insertServiceAgentUser({
      creatorId,
      agentType,
      label,
      metadata: opts.metadata,
      createdVia: opts.createdVia,
      hostUserId,
      hostSeat,
    });
    logger?.info(
      { agentUserId, agentType, createdByUserId: creatorId },
      "findOrCreateServiceAgentUser: created agent user for creator×type"
    );
    // No posture is applied here: a new agent follows the POD default
    // ("reversible writes act", founder 2026-09-28 — the reversible-default
    // rule). A stricter named posture is an explicit operator choice
    // (`PATCH /agent-users/:id/governance`), never a silent seed.
    return { agentUserId, email };
  } catch (err) {
    // DB firewall: unique (created_by_user_id, agent_type) for service agents
    // rejects a concurrent insert. Re-resolve the winning singleton and reuse.
    const raced = await db.query.users.findFirst({
      where: sameIdentity,
      orderBy: (u, { asc }) => [asc(u.createdAt)],
      columns: { id: true, email: true },
    });
    if (!raced) throw err;
    logger?.info(
      { agentUserId: raced.id, agentType, createdByUserId: creatorId },
      "findOrCreateServiceAgentUser: lost provision race — reusing existing agent user"
    );
    return { agentUserId: raced.id, email: raced.email };
  }
}

/**
 * The agent `agentUserId` WEARS `role` because a PERSON decided it (0530:
 * one agent per program per computer; a role is worn, never a second
 * agent): its default when it has none (with its skills as the `duty`
 * preset), else one it can also be (`wearAgentRole`). The ONE caller of
 * `wearAgentRole`, and its callers are each a person's decision, never a
 * key's request (tripwire `personality-writes-person-only`):
 *   - pod admin's add click (`addAgentToComputer`, signed in, with presence);
 *   - the device flow's mint, once the person approved the computer's
 *     request on its page (`mintForApprovedRequest`);
 *   - the approval, by the agent's person, of its connection that carried
 *     the role (`approvePendingAgentKey`, `agent/connect`; a pod admin's
 *     approval files an `agent/wear_role` request for the person instead);
 *   - the person's approval of a "wear this role" request (`agent/wear_role`);
 *   - `/setup/agent` asked by an operator credential (an issuer JWT, the
 *     provisioning token, or a `setup.agent` key held for a pod admin),
 *     never by a computer's or a person's own key: their ask is one of the
 *     two requests above.
 * The owner checked is the agent's own person (`created_by_user_id`).
 */
export async function wearDecidedRole(input: {
  agentUserId: string;
  role: string;
  logger?: ProvisionLogger;
}): Promise<WornAgentRole> {
  const [agent] = await db
    .select({ owner: users.createdByUserId })
    .from(users)
    .where(and(eq(users.id, input.agentUserId), eq(users.userType, "agent")))
    .limit(1);
  if (!agent?.owner) return "not_wearable";
  const { wearAgentRole } =
    await import("./personalities/agent-personalities.js");
  const worn = await wearAgentRole({
    agentUserId: input.agentUserId,
    ownerUserId: agent.owner,
    role: input.role,
  });
  input.logger?.info(
    { agentUserId: input.agentUserId, role: input.role, worn },
    "wearDecidedRole: the agent wears the role its person decided"
  );
  return worn;
}

/**
 * Q-D2 (founder 2026-10-26): the creator's agent of this type that runs on NO
 * computer (every agent `/setup/agent` minted before D1) is moved onto
 * `hostUserId` ONCE, when that is unambiguous: the creator has exactly one
 * computer, and it is this one. The agent keeps its history, rules and
 * posture; from now its keys are clipped to the computer's grant and revoking
 * the computer revokes them. With two computers nothing is guessed: the
 * caller creates a fresh "<type> on <computer>", and the old agent stays
 * listed under "No computer" — until its person moves it explicitly: the
 * computer's own key (`POST /computers/me/agents/move`), the device flow's
 * "Move your <engine> here", or `agentUsers.move`. Null = not adopted.
 *
 * The move itself is the ONE re-host door (`moveAgentToComputer`): same
 * identity check, same clip to the computer's reach.
 */
async function adoptComputerlessAgent(opts: {
  creatorId: string;
  agentType: string;
  hostUserId: string;
}): Promise<{ agentUserId: string; email: string } | null> {
  const computers = await db
    .select({ id: users.id })
    .from(users)
    .where(
      and(
        eq(users.agentType, MACHINE_AGENT_TYPE),
        eq(users.createdByUserId, opts.creatorId)
      )
    )
    .limit(2);
  if (computers.length !== 1 || computers[0]!.id !== opts.hostUserId)
    return null;
  // Into the seat-less identity only (0395), whatever its role (0530).
  const [candidate] = await computerlessAgentsOf({
    creatorId: opts.creatorId,
    agentTypes: [opts.agentType],
  });
  if (!candidate) return null;
  const moved = await moveAgentToComputer({
    machineUserId: opts.hostUserId,
    agentUserId: candidate.id,
    agentType: opts.agentType,
    door: { kind: "computer" },
  });
  return moved.ok
    ? { agentUserId: moved.agentUserId, email: moved.email }
    : null;
}

/**
 * The grant every key an agent holds carries: its capabilities
 * (`users.agent_metadata.capabilities`), the agent's ONE limit, read through
 * `agentKeyGrantPermissions` (full stays `*`; otherwise its patterns plus every
 * read). A capability that does not parse is left out — narrower, never wider.
 */
export async function agentKeyGrant(
  agentUserId: string,
  logger?: ProvisionLogger
): Promise<{ permissions: string[] }> {
  const row = await db.query.users.findFirst({
    where: eq(users.id, agentUserId),
    columns: { agentMetadata: true },
  });
  const capabilities = (row?.agentMetadata as AgentMetadata | null | undefined)
    ?.capabilities;
  const { permissions, dropped } = agentKeyGrantPermissions(capabilities);
  if (dropped.length > 0)
    logger?.warn(
      { agentUserId, dropped },
      "agentKeyGrant: capabilities that are not grant patterns were left out of the key's grant"
    );
  return { permissions };
}

/**
 * Attach the agent's grant to a key just minted for it. A key that cannot carry
 * it is REVOKED (`attachGrantOrRevoke`) — an agent key never survives without
 * its limits.
 */
export async function attachAgentKeyGrant(args: {
  apiKeyId: string;
  agentUserId: string;
  /** The human the key acts for; the creator for a pod-wide key. */
  onBehalfOf: string;
  expiresAt: Date | null;
  createdBy: string;
  logger?: ProvisionLogger;
}): Promise<void> {
  await attachGrantOrRevoke({
    apiKeyId: args.apiKeyId,
    principalUserId: args.agentUserId,
    onBehalfOf: args.onBehalfOf,
    grant: await agentKeyGrant(args.agentUserId, args.logger),
    expiresAt: args.expiresAt,
    createdBy: args.createdBy,
  });
}

/**
 * Re-apply an agent's capabilities to every key it holds that is not revoked
 * (live and pending), so a narrowing binds its keys at once. Each key's grant
 * set is INTERSECTED with the capabilities (`narrowKeyGrants`): its places
 * (workspace, project, object), end, label, role and client stay; nothing is
 * ever widened — a key its owner narrowed stays narrowed, and a widening of
 * the capabilities reaches a key only when its owner grants it. A key left
 * with nothing in common touches nothing (its live grants revoked). An APP's
 * agent is skipped: its keys' reach is the app's approved requests
 * (`applyApprovedReach`). Returns how many keys were re-granted.
 */
export async function reapplyAgentKeyGrants(args: {
  agentUserId: string;
  createdBy: string;
}): Promise<number> {
  const app = await db.query.apps.findFirst({
    where: eq(apps.agentUserId, args.agentUserId),
    columns: { id: true },
  });
  if (app) return 0;
  const keys = await db
    .select({ id: apiKeys.id })
    .from(apiKeys)
    .where(
      and(eq(apiKeys.userId, args.agentUserId), isNull(apiKeys.revokedAt))
    );
  if (keys.length === 0) return 0;
  const grant = await agentKeyGrant(args.agentUserId);
  const repo = new GrantRepository(db);
  for (const key of keys) {
    const holds = await narrowKeyGrants({
      keyId: key.id,
      wanted: [grant],
      createdBy: args.createdBy,
    });
    if (!holds) await repo.revokeForKeys([key.id], args.createdBy);
  }
  return keys.length;
}

/**
 * Set an agent's capabilities — its ONE limit — and re-grant every key it
 * holds, so a narrowing binds its live keys at once. The apply half of an
 * `agent/updateCapabilities` proposal (`executors/agent.ts`). Merges into the
 * stored metadata in one statement. Returns how many keys were re-granted.
 */
export async function applyAgentCapabilities(args: {
  agentUserId: string;
  capabilities: readonly string[];
  actorId: string;
  /**
   * false = store the limit only, its keys untouched: a computer's limit
   * widened for an agent it hosts (its keys may hold more than its limit
   * after a "raise the computer's limit", and a re-grant would cut them).
   * Default true.
   */
  regrantKeys?: boolean;
}): Promise<number> {
  await db
    .update(users)
    .set({
      agentMetadata: drizzleSql`jsonb_set(coalesce(${users.agentMetadata}, '{}'::jsonb), '{capabilities}', ${JSON.stringify(args.capabilities)}::jsonb)`,
      updatedAt: new Date(),
    })
    .where(and(eq(users.id, args.agentUserId), eq(users.userType, "agent")));
  if (args.regrantKeys === false) return 0;
  return reapplyAgentKeyGrants({
    agentUserId: args.agentUserId,
    createdBy: args.actorId,
  });
}

/**
 * Creates a named agent user (userType="agent") and issues a Hub Protocol
 * API key for it. Idempotent by (agentType + createdByUserId): if an agent
 * of the same type already exists for this user, a fresh key is issued for
 * the existing agent rather than creating a duplicate.
 *
 * The key's `linkedUserId` is set to `createdByUserId` so the Hub Protocol
 * middleware can auto-inject `agentUserId` for proposal attribution.
 */
export async function createNamedAgent(opts: {
  name: string;
  agentType: string;
  createdByUserId: string;
  /** The gate's pass for `agentUsers.create` (`passPresenceForAction`): it mints an agent key. */
  presence: PresencePass | null;
}): Promise<CreateNamedAgentResult> {
  assertPresencePass(opts.presence, {
    actions: ["agentUsers.create"],
    userId: opts.createdByUserId,
  });
  const { agentUserId, email } = await findOrCreateServiceAgentUser({
    creatorId: opts.createdByUserId,
    agentType: opts.agentType,
    label: opts.name,
    // A NEW AI starts with "AI — read & propose"; an existing one keeps its own.
    metadata: { capabilities: aiDefaultCapabilities() },
  });

  // Ensure a managed REGISTRY row exists for this agent-user so it appears as a
  // first-class ADJUNCT in the agent picker / management UI (agents.workspaceList
  // now surfaces ownerType:'user' rows). Local CLI adjuncts (claude/codex/…) are
  // HUB CLIENTS invoked client-side — the registry row links to the agent-user
  // and carries kind:'local' + the CLI command so the UI can route a turn to the
  // terminal-cell (Option A). Idempotent: keyed on (ownerType:'user' + slug), and
  // re-linked if a row already exists for this user but isn't yet linked.
  await ensureLocalAdjunctRegistryRow({
    agentUserId,
    name: opts.name,
    agentType: opts.agentType,
  });

  // Issue a fresh Hub Protocol key via the CANONICAL mint+verify primitive — the
  // same one /api/hub/setup/agent uses (bounded TTL + O(1) keyLookupHash +
  // immediate self-verify). This replaces a prior bcrypt-only insert that had no
  // lookup hash (so it could not be O(1)-verified by the inbound middleware), no
  // TTL, and no post-mint verification. Scope is left unchanged ([read, write]) —
  // this wave hardens the mint, it does not broaden the agent's privileges.
  const DAY_MS = 24 * 60 * 60 * 1000;
  const nowMs = Date.now();
  // The key and its `apiKey.create` fact commit together.
  const keys = owingKeyStore();
  const registration = await createAndVerifyHubInboundKey(
    keys.store,
    {
      keyName: opts.name,
      scope: ["hub-protocol.read", "hub-protocol.write"],
      userId: agentUserId,
      keyType: "hub_inbound",
      description: `Hub Protocol auth token for ${opts.name} (${opts.agentType}) agent`,
      linkedUserId: opts.createdByUserId,
      expiresAt: new Date(nowMs + AGENT_KEY_TTL_DAYS * DAY_MS),
      rotationScheduledAt: new Date(
        nowMs + (AGENT_KEY_TTL_DAYS - AGENT_KEY_ROTATION_LEAD_DAYS) * DAY_MS
      ),
    },
    opts.createdByUserId,
    agentUserId
  );
  await keys.deliver(opts.createdByUserId);

  if (registration.outcome !== "CONNECTED_VERIFIED") {
    throw new Error(
      `Agent key mint failed verification: ${registration.verificationError ?? registration.outcome}`
    );
  }
  await attachAgentKeyGrant({
    apiKeyId: registration.apiKey.id,
    agentUserId,
    onBehalfOf: opts.createdByUserId,
    expiresAt: registration.apiKey.expiresAt ?? null,
    createdBy: opts.createdByUserId,
  });

  return { agentUserId, email, apiKey: registration.plainKey };
}

export interface ProvisionSurfaceAgentKeyOpts {
  /**
   * Agent kind — singleton key together with `createdByUserId`.
   * One agent user per (human creator, agentType); multi-runtime uses
   * `instanceId` on keys, not a second agent user.
   */
  agentType: string;
  /**
   * Human the agent user is attributed to (createdByUserId on the user row).
   * REQUIRED for surface agents — product invariant: one principal per
   * (creator, agentType). Null is rejected (fail closed).
   */
  createdByUserId: string | null;
  /**
   * Human the KEY acts for (key.linkedUserId → auth-middleware agent remap).
   * Empty/null defaults to `createdByUserId`. Still fails closed with
   * `NO_LINKED_HUMAN` if neither resolves — never mints hub_inbound with null.
   */
  linkedUserId: string | null;
  /** Per-runtime instance label; scopes the sibling-revoke + idempotency check. */
  instanceId?: string | null;
  /** The computer's human name for that instance (display only, 0325). */
  instanceLabel?: string | null;
  /** Hub scopes to grant (default: SETUP_AGENT_HUB_SCOPES). */
  scopes?: readonly ApiKeyScope[];
  /** Display name for the agent user + key (default: capitalized agentType). */
  agentLabel?: string;
  /** Optional integration hub id for the key (issuer-managed flows). */
  hubId?: string;
  /** Key TTL in days (default: AGENT_KEY_TTL_DAYS). */
  ttlDays?: number;
  /** Rotation lead in days before expiry (default: AGENT_KEY_ROTATION_LEAD_DAYS). */
  rotationLeadDays?: number;
  /** Also provision an `agents` registry row (local CLI adjunct). Default false. */
  ensureRegistryRow?: boolean;
  /** agentMetadata.description on the agent user row. */
  agentDescription?: string;
  /** description column on the minted key. */
  keyDescription?: string;
  /** Key display name (default: `${agentLabel} Hub Key`). */
  keyName?: string;
  /**
   * OPT-IN — mint a POD-WIDE agent key (`linkedUserId: null`) bound to the
   * agent-user principal itself, rather than to a human it acts for.
   *
   * DEFAULT (omitted/false): fail-closed. `linkedUserId` defaults to the creator
   * and a null-linked hub_inbound key is NEVER minted (silent governance bypass).
   * An accidental null still errors `NO_LINKED_HUMAN`.
   *
   * When `true`: the key is DELIBERATELY minted with `linkedUserId: null`. The
   * `resolveKeyIdentity` resolver (#1a) then derives `agentUserId` from the key
   * owner's `userType==='agent'`, so the write is still GOVERNED — as the agent's
   * OWN principal (`effectiveUserId = linkedUserId ?? userId` = the agent-user),
   * NOT by impersonating the human creator. Org/workspace access is granted via
   * the `workspace.join` proposal flow, not a linked human. `createdByUserId` is
   * still REQUIRED (the agent-user needs a creator for the (creator × agentType)
   * singleton + attribution) — only the KEY's linked human is dropped.
   */
  podWide?: boolean;
  /**
   * Idempotency: when true, if a live (active, non-revoked) hub_inbound key already exists
   * for this agent-user (scoped to instanceId when set), skip revoke+mint and
   * return `{ alreadyValid: true }`.
   */
  idempotent?: boolean;
  /**
   * The new key awaits its owner's approval (`agent/connect`): its siblings
   * are NOT revoked now — `approvePendingAgentKey` replaces them when it is
   * approved. Filing a request must never switch an agent's working keys off.
   */
  pendingApproval?: boolean;
  /**
   * Hook invoked once the agent-user is resolved/created and (optionally) its
   * registry row ensured, BEFORE the idempotency check and revoke+mint (the
   * device flow sets the agent's write posture there).
   */
  onAgentUserResolved?: (agentUserId: string) => Promise<void>;
  /**
   * The MCP tool surface the new key LISTS (V1 D4). Omitted: a re-mint keeps
   * the agent's newest key's surface (legacy NULL stays legacy — D4 leaves
   * existing agents unchanged); an agent with no key yet gets `"entry"`.
   * `"builder"` lists every tool.
   */
  toolProfile?: ApiKeyToolProfile;
  /**
   * Whose newest key an omitted `toolProfile` is inherited from.
   * `"agent"` (default): the agent user's newest key, whatever its instance.
   * `"instance"`: only keys of THIS `instanceId` (required). For a door whose
   * agent user is SHARED by independent clients — the OAuth AS mints every
   * direct client of one person (claude.ai, Raycast, Cursor…) as the same
   * `claude-web-direct` agent — so one client's surface never leaks into
   * another's, and a client's FIRST connection starts on `entry` like any new
   * key (V1 D4) while its re-authorize keeps what it had.
   */
  inheritToolSurface?: "agent" | "instance";
  /**
   * The surface a FIRST key lists when `toolProfile` is omitted and there is
   * no key to inherit from: the agent's template's (`spec.toolProfile` +
   * `toolGroups`, `loadTemplateToolSurface`). Omitted: `entry`, nothing
   * unlocked. A re-mint still keeps what the agent's key listed.
   */
  firstKeyToolSurface?: {
    toolProfile: ApiKeyToolProfile;
    toolGroups?: string[];
  };
  /**
   * The COMPUTER the agent runs on (0320): the agent is then the distinct
   * "<type> on <computer>" principal, not the creator's computer-less one.
   * Every door names it, null included (D1): a door that forgot to say which
   * computer minted agents their computer could not revoke (12b90604).
   * Tripwire: `agent-creator-type-singleton` reads every call site.
   */
  hostUserId?: string | null;
  /**
   * The OS user on that computer the agent runs as (0395): part of the
   * identity, so a second OS user never lands on another seat's agent.
   * Omitted/null: the seat-less agent.
   */
  hostSeat?: string | null;
  /** Provenance of a NEW agent user (`users.created_via`). Default "cli". */
  createdVia?: AgentCreatedVia;
  /**
   * The minted key's `api_keys.origin` (0400). Only `/mcp/redeem` passes it
   * (`SYNAP_ACCOUNT_KEY_ORIGIN`); tripwire `synap-account-key-origin`.
   */
  keyOrigin?: string | null;
  logger?: ProvisionLogger;
}

export type ProvisionSurfaceAgentKeyResult =
  | { agentUserId: string; alreadyValid: true; registration?: undefined }
  | {
      agentUserId: string;
      alreadyValid?: false;
      registration: RegistrationResult;
      apiKey: RegistrationResult["apiKey"];
      plainKey: string;
      keyId: string;
    };

/**
 * Provision a SURFACE AGENT Hub key — the ONE door for minting an agent-user-owned
 * `hub_inbound` key that is a singleton per **(createdByUserId, agentType)**, whose
 * `linkedUserId` is the human it acts for.
 *
 * Aligns with `createNamedAgent` and product rule: one principal per human per
 * surface type. Multi-machine concurrency uses `instanceId` on keys, not a second
 * agent user. Sequence:
 *   1. find-or-create the agent user for (creator, agentType) — race-safe against
 *      the unique index (migration 0228; replaces pod-wide agentType-only 0037).
 *   2. optionally ensure the `agents` registry row (local CLI adjunct).
 *   3. `onAgentUserResolved` hook (caller-specific side effects — e.g. the
 *      agent's write posture) BEFORE the idempotency check and revoke+mint.
 *   4. idempotent short-circuit (when opts.idempotent) — a live key exists → return.
 *   5. instance-aware sibling revoke, then mint+verify via the canonical primitive.
 */
export async function provisionSurfaceAgentKey(
  opts: ProvisionSurfaceAgentKeyOpts
): Promise<ProvisionSurfaceAgentKeyResult> {
  const {
    agentType,
    createdByUserId,
    linkedUserId,
    instanceId,
    onAgentUserResolved,
    logger,
  } = opts;
  const agentLabel =
    opts.agentLabel ?? agentType.charAt(0).toUpperCase() + agentType.slice(1);
  const scopes = opts.scopes ?? SETUP_AGENT_HUB_SCOPES;
  const ttlDays = opts.ttlDays ?? AGENT_KEY_TTL_DAYS;
  const rotationLeadDays =
    opts.rotationLeadDays ?? AGENT_KEY_ROTATION_LEAD_DAYS;

  // Fail closed: without a human creator we cannot enforce (creator, agentType).
  // Callers (setup/agent) must resolve a human before minting.
  if (!createdByUserId || !createdByUserId.trim()) {
    const err = new Error(
      "provisionSurfaceAgentKey: createdByUserId is required (one agent per human × type)"
    );
    (err as Error & { code?: string }).code = "NO_HUMAN_OWNER";
    throw err;
  }
  const creatorId = createdByUserId.trim();
  // Checked before any side effect: an instance-scoped inherit with no
  // instance would silently widen to the whole agent.
  if (opts.inheritToolSurface === "instance" && !instanceId) {
    throw new Error(
      'provisionSurfaceAgentKey: inheritToolSurface "instance" needs an instanceId'
    );
  }

  // Resolve the human the KEY acts for.
  //
  //  • DEFAULT (podWide !== true) — fail closed: hub_inbound agent keys MUST
  //    carry a linked human. Default to the creator when linked is omitted;
  //    never mint with linkedUserId null (silent governance bypass — agent
  //    writes as the operator with no proposal). An accidental null still errors
  //    NO_LINKED_HUMAN (defense-in-depth; unreachable while a creator is present,
  //    which is enforced above).
  //  • OPT-IN (podWide === true) — DELIBERATELY mint with linkedUserId = null.
  //    The key is governed as its OWN agent-user principal (#1a resolveKeyIdentity
  //    derives agentUserId from userType==='agent'), NOT by impersonating the
  //    creator. This is the ONLY path that opens the null-linked door, so an
  //    accidental omission still fails closed.
  let resolvedLinkedUserId: string | null;
  if (opts.podWide === true) {
    resolvedLinkedUserId = null;
  } else {
    resolvedLinkedUserId = (linkedUserId && linkedUserId.trim()) || creatorId;
    if (!resolvedLinkedUserId) {
      const err = new Error(
        "provisionSurfaceAgentKey: linkedUserId is required (agent keys must act for a human)"
      );
      (err as Error & { code?: string }).code = "NO_LINKED_HUMAN";
      throw err;
    }
  }

  // ── 1. Find or create the agent user (singleton per creator × agentType) ─
  const { agentUserId } = await findOrCreateServiceAgentUser({
    creatorId,
    agentType,
    label: agentLabel,
    metadata: {
      description: opts.agentDescription ?? `${agentLabel} — external agent`,
      // A NEW AI starts with "AI — read & propose"; an existing one keeps its own.
      capabilities: aiDefaultCapabilities(),
    },
    hostUserId: opts.hostUserId ?? null,
    hostSeat: opts.hostSeat ?? null,
    ...(opts.createdVia ? { createdVia: opts.createdVia } : {}),
    logger,
  });

  // ── 2. Managed registry row for LOCAL surface agents (observability) ────
  if (opts.ensureRegistryRow) {
    await ensureLocalAdjunctRegistryRow({
      agentUserId,
      name: agentLabel,
      agentType,
    });
  }

  // ── 3. Caller-specific side effects at the same point they ran inline ───
  if (onAgentUserResolved) {
    await onAgentUserResolved(agentUserId);
  }

  // ── 4. Idempotent short-circuit ─────────────────────────────────────────
  // When requested, skip revoke+mint if a LIVE key already exists — scoped to
  // THIS instance when instanceId is set. Live = active AND not revoked: a key
  // that is inactive but never revoked is still AWAITING its owner's approval
  // (key-holder-state.ts), and answering `alreadyValid` for it would hand the
  // caller a key that does not authenticate.
  if (opts.idempotent === true) {
    const existingKey = await db.query.apiKeys.findFirst({
      where: and(
        eq(apiKeys.userId, agentUserId),
        eq(apiKeys.keyType, "hub_inbound"),
        eq(apiKeys.isActive, true),
        isNull(apiKeys.revokedAt),
        instanceId ? eq(apiKeys.instanceId, instanceId) : undefined
      ),
      columns: { id: true, instanceLabel: true },
    });
    // FB1020 B7: a key minted before the CLI sent its computer's name (0325)
    // is reused here forever, unnamed — so every proposal it files reads the
    // same as its twin on another computer. Re-running `synap init` on that
    // computer names it: only a key matched by THIS instance, only while it
    // has no name (never renames one a person or an earlier mint set).
    if (
      existingKey &&
      instanceId &&
      opts.instanceLabel &&
      !existingKey.instanceLabel
    ) {
      await db
        .update(apiKeys)
        .set({ instanceLabel: opts.instanceLabel })
        .where(
          and(eq(apiKeys.id, existingKey.id), isNull(apiKeys.instanceLabel))
        );
    }
    if (existingKey) {
      logger?.info(
        { agentUserId, agentType, keyId: existingKey.id },
        "provisionSurfaceAgentKey: idempotent — valid key exists, skipping revoke+mint"
      );
      return { agentUserId, alreadyValid: true };
    }
  }

  // ── 5. Revoke siblings, then mint+verify ────────────────────────────────
  // The MCP tool surface (V1 D4: "existing agents unchanged"). An explicit
  // `toolProfile` wins. Otherwise a RE-mint (OAuth re-authorize, mcp-redeem,
  // CLI re-mint) keeps what this agent's newest key listed — a legacy NULL key
  // stays legacy, an entry key keeps its unlocked groups — and only an agent
  // with no key yet starts on `entry`. Read BEFORE the sibling revoke.
  // `inheritToolSurface: "instance"` narrows "this agent" to this connection.
  const inheritByInstance = opts.inheritToolSurface === "instance";
  const inherited =
    opts.toolProfile === undefined
      ? await db.query.apiKeys.findFirst({
          where: and(
            eq(apiKeys.userId, agentUserId),
            eq(apiKeys.keyType, "hub_inbound"),
            inheritByInstance ? eq(apiKeys.instanceId, instanceId!) : undefined
          ),
          orderBy: (k, { desc }) => [desc(k.createdAt)],
          columns: { toolProfile: true, toolGroups: true },
        })
      : undefined;
  const toolSurface: {
    toolProfile: ApiKeyToolProfile | null;
    toolGroups?: string[];
  } =
    opts.toolProfile !== undefined
      ? { toolProfile: opts.toolProfile }
      : inherited
        ? {
            toolProfile: inherited.toolProfile ?? null,
            toolGroups: inherited.toolGroups ?? [],
          }
        : (opts.firstKeyToolSurface ?? { toolProfile: "entry" });

  if (opts.pendingApproval !== true)
    await revokeActiveHubInboundKeysForUser(db, {
      userId: agentUserId,
      revokedBy: agentUserId,
      revokedReason: REPROVISIONED_REPLACED,
      // Instance mode rotates only THIS runtime's key; legacy mode (undefined)
      // revokes all siblings so exactly one key stays live.
      instanceId: instanceId ?? undefined,
    });

  // Agent hub keys carry a bounded lifetime; rotationScheduledAt flags the key
  // for the rotation-check cron a fixed lead before it expires. Only NEW mints
  // get an expiry.
  const DAY_MS = 24 * 60 * 60 * 1000;
  const nowMs = Date.now();
  // The key and its `apiKey.create` fact commit together.
  const keys = owingKeyStore();
  const registration = await createAndVerifyHubInboundKey(
    keys.store,
    {
      keyName: opts.keyName ?? `${agentLabel} Hub Key`,
      hubId: opts.hubId,
      scope: [...scopes],
      userId: agentUserId,
      keyType: "hub_inbound",
      description:
        opts.keyDescription ??
        `Hub Protocol auth token for ${agentLabel} agent`,
      linkedUserId: resolvedLinkedUserId,
      instanceId: instanceId ?? null,
      instanceLabel: opts.instanceLabel ?? null,
      origin: opts.keyOrigin ?? null,
      ...toolSurface,
      expiresAt: new Date(nowMs + ttlDays * DAY_MS),
      rotationScheduledAt: new Date(
        nowMs + (ttlDays - rotationLeadDays) * DAY_MS
      ),
    },
    agentUserId,
    agentUserId
  );
  await keys.deliver(agentUserId);
  await attachAgentKeyGrant({
    apiKeyId: registration.apiKey.id,
    agentUserId,
    onBehalfOf: resolvedLinkedUserId ?? creatorId,
    expiresAt: registration.apiKey.expiresAt ?? null,
    createdBy: creatorId,
    logger,
  });

  return {
    agentUserId,
    registration,
    apiKey: registration.apiKey,
    plainKey: registration.plainKey,
    keyId: registration.apiKey.id,
  };
}
