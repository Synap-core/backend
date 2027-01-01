/**
 * Tools Schema — registered integrations the AI can use
 *
 * CONFIGURATION (not entity DATA). A Tool is a registered integration: an API,
 * MCP server, data-source provider, a builtin IS tool, or an external (BYOA)
 * tool. It owns the credential binding (an opaque vault:// ref) and an input
 * schema. Skills `require` Tools; Playbooks `grant` Tools (see the `links`
 * table). Part of the Playbooks & Capability Substrate
 * (team/platform/playbooks-capability-substrate.mdx).
 */

import {
  pgTable,
  uuid,
  text,
  jsonb,
  boolean,
  timestamp,
  index,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { ABSTRACT_INTENTS } from "@synap-core/types/capability-intents";
import { TOOL_AUTH_BINDINGS } from "@synap-core/types/capability-manifest";
import { createInsertSchema, createSelectSchema } from "drizzle-zod";

/** The kind of integration a Tool represents. */
export type ToolKind =
  "builtin" | "api" | "mcp" | "provider" | "external" | "script";
/** Which "hands" run this Tool. Mirrors @synap/playbooks ExecutorRef. */
export type ToolExecutorRef = "is-agent" | "external-agent" | "hybrid";

/**
 * How a Tool's credential is resolved at execution time.
 *   static     — the tool's own `credentialRef` (one shared credential). DEFAULT.
 *   fixed      — the tool's own `credentialRef`, always (a company account).
 *   per_user   — the acting human user's own credential (a
 *                `participant(userId) --provides_credential--> secret` link).
 *   per_agent  — the acting agent-user's own credential (same link, agent id).
 *   per_entity — the run's SUBJECT entity's credential (e.g. per client) — an
 *                `entity(subjectId) --provides_credential--> secret` link.
 * Dynamic bindings let ONE tool ("Email", "LinkedIn") run against many accounts.
 */
// The ONE list is TOOL_AUTH_BINDINGS (@synap-core/types/capability-manifest):
// the column, the install check and the capability manifest read it. This
// union is spelled out so @synap-core/api-types keeps exporting the name (an
// alias derived from the const is inlined away by its bundler); the column's
// `satisfies` below fails the build if the list gains a value it lacks.
export type ToolAuthBinding =
  "static" | "fixed" | "per_user" | "per_agent" | "per_entity";

/**
 * The CLOSED vocabulary of abstract intents — the ROUTING axis over the verb
 * catalog. A verb's `id` is vendor-keyed (`gmail_send`, `unipile_send_message`);
 * its `intent` says what it MEANS, so an agent can ask for "send a message"
 * without already knowing the vendor.
 *
 * CLOSED, deliberately. W3C Web Intents — the same idea as a web standard — was
 * abandoned partly because an open verb-space let every developer mint their own
 * action, which diluted the vocabulary into noise. A verb that fits none of
 * these leaves `intent` UNSET; it never invents a fourteenth value.
 *
 * This is a ROUTING axis and never an authorization axis: an intent resolves to
 * a concrete verb id BEFORE the governance gate, which continues to decide on
 * the concrete verb exactly as it did before.
 *
 * ── THIS IS THE SEED, NOT THE VOCABULARY ────────────────────────────────────
 * THE SSOT IS THE `capability_intents` TABLE (migrations `0283` seeded the 13
 * below; `0284` added `publish_post` and `0314` added `delegate_agent_task`, both
 * deliberately NOT members of this union).
 * Read membership at runtime through the table; this array exists so a fresh pod
 * resolves the 13 seed slugs before any query, and so the applier can REJECT an
 * unknown value instead of persisting one.
 *
 * Declared ONCE, as `ABSTRACT_INTENTS` in `@synap-core/types/capability-intents`
 * (with the post-seed `REGISTERED_EXTRAS`), and re-exported here under the
 * pod's name. One other copy remains: the control plane's
 * `src/seeds/capability-intent-vocabulary.ts` (a separate deploy target with
 * its own lockfile, which does not resolve `@synap-core/types`). A third copy
 * in `@synap/playbooks` was DELETED 2026-10-01 — stale, and with zero importers.
 *
 * To add a slug: the migration, then `ABSTRACT_INTENTS` (or `REGISTERED_EXTRAS`)
 * and the control plane's copy, then rebuild `packages/types` (consumers
 * typecheck its `dist`). The arity floors in
 * `packages/api/src/__tripwires__/intent-vocabulary-one-ssot.tripwire.test.ts`
 * stop the build until they are updated. Full procedure:
 * `skills/synap-schema/intent-vocabulary-ssot.md`.
 */
export const ABSTRACT_VERBS = ABSTRACT_INTENTS;

/** One value of the closed intent vocabulary — see `ABSTRACT_VERBS`. */
export type AbstractVerb = (typeof ABSTRACT_VERBS)[number];

/** Runtime membership test for the closed vocabulary. */
export function isAbstractVerb(value: unknown): value is AbstractVerb {
  return (
    typeof value === "string" &&
    (ABSTRACT_VERBS as readonly string[]).includes(value)
  );
}

/**
 * One verb in a Tool's structured capability catalog (the capability-matrix
 * axis). Kept in lock-step with `ToolVerb` in @synap/playbooks — re-declared here
 * (not imported) so the schema package stays dependency-free, exactly like the
 * other `.$type<>()` unions in this file.
 */
export type ToolVerbCatalogEntry = {
  /** Stable id — the requiring skill's name. */
  id: string;
  label: string;
  /** read = pull · write/action = push. */
  kind: "read" | "write" | "action";
  argsSchema?: Record<string, unknown>;
  /** Aligns to the seeded grant exec-mode. */
  govDefault: "auto" | "propose" | "dry-run";
  /**
   * ROUTING axis: what this verb MEANS, independent of its vendor. OPTIONAL and
   * always additive — `id` is untouched (verb ids are persisted durably in
   * `capability_run_receipts.verb_id` and inside stored automation flows, so
   * re-keying them would corrupt live rows). A legacy entry with no `intent`
   * reads exactly as before. Never an authorization axis.
   *
   * A string, not the seed union. `ABSTRACT_VERBS` is the seed of
   * `capability_intents`. A slug that is neither the seed nor a row is
   * rejected at apply time.
   */
  intent?: string;
  /**
   * The ways to connect of this tool that may serve this verb, by key
   * (design 26e884d9: a tool with `methods[]`). Absent: every way. Read by
   * the dispatcher's pick; the verb's governance does not change with it.
   */
  methods?: string[];
};

export const tools = pgTable(
  "tools",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Nullable = pod-wide (visible to all workspaces). */
    workspaceId: uuid("workspace_id"),
    /** Owner: the person (an agent only if nobody installed it). */
    createdBy: text("created_by").notNull(),
    /** Actor: the agent that authored it, null for a person's own. FK in SQL. */
    agentUserId: text("agent_user_id"),
    name: text("name").notNull(),
    description: text("description"),
    kind: text("kind").$type<ToolKind>().notNull(),
    /** JSON Schema for the tool's invocation arguments. */
    inputSchema: jsonb("input_schema").notNull().default({}),
    /** Opaque vault reference (vault://…), resolved server-side per executor.
     * For a dynamic `authBinding` this is the static/fallback ref; the effective
     * credential is resolved per principal at execution. */
    credentialRef: text("credential_ref"),
    /** How the credential is resolved at execution — see ToolAuthBinding. */
    authBinding: text("auth_binding", {
      enum: TOOL_AUTH_BINDINGS satisfies readonly ToolAuthBinding[],
    })
      .$type<ToolAuthBinding>()
      .notNull()
      .default("static"),
    /**
     * SEVERAL WAYS TO CONNECT (0491, design 26e884d9). A capability tool that
     * declares `methods[]` installs as ONE anchor row (its name, governance,
     * grants, verb catalog; the proposal target; `methodOf` NULL, no
     * credentialRef) plus ONE row per method, each carrying that method's
     * credentialRef, binding and config, `methodOf` = the anchor's id (FK in
     * SQL, ON DELETE CASCADE) and `authMethod` = the method key. A plain tool
     * leaves both NULL: it is its own one implicit method.
     */
    methodOf: uuid("method_of"),
    authMethod: text("auth_method"),
    executor: text("executor", {
      enum: ["is-agent", "external-agent", "hybrid"],
    })
      .$type<ToolExecutorRef>()
      .notNull()
      .default("is-agent"),
    /** Provider-specific config (may contain vault:// refs). */
    config: jsonb("config").notNull().default({}),
    /**
     * Structured verb catalog — the enumerable capability-matrix axis. Each entry
     * is one operation the AI can invoke on this tool (id = a requiring skill's
     * name; kind = read/write/action; govDefault aligns to the seeded grant
     * exec-mode). Derived from the `CapabilityDefinition` at apply time
     * (`createCapabilityFromDefinition`), never hand-authored. Empty `[]` for a
     * verb-less tool (e.g. a bare connect that hasn't applied its family template).
     */
    capabilities: jsonb("capabilities")
      .$type<ToolVerbCatalogEntry[]>()
      .notNull()
      .default([]),
    status: text("status", { enum: ["active", "inactive", "error"] })
      .notNull()
      .default("active"),
    /**
     * Per-capability approval gate (orthogonal to `status`, which is
     * lifecycle/health). A tool is born NOT approved (DEFAULT false) so a
     * freshly-created/AI-seeded tool cannot execute until an owner approves it.
     * The dispatcher (`external-dispatch.ts`) refuses to run an unapproved tool.
     * Mirrors `mcp_servers.approved`. Existing rows are grandfathered to true by
     * migration 0143.
     */
    approved: boolean("approved").notNull().default(false),
    /**
     * Who stands behind where this tool sends its key (0621), and a digest of
     * what they stood behind: `<pod | user id | several>:<digest>`. NULL =
     * written before the column.
     * Written only through `services/capabilities/shared-key-target.ts`
     * (packages/api); no door's input carries it.
     */
    targetVouchedBy: text("target_vouched_by"),
    metadata: jsonb("metadata").notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    workspaceIdIdx: index("idx_tools_workspace_id").on(table.workspaceId),
    kindIdx: index("idx_tools_kind").on(table.kind),
    approvedIdx: index("idx_tools_approved").on(table.approved),
    agentUserIdIdx: index("idx_tools_agent_user_id").on(table.agentUserId),
    // Pod-wide tools are keyed by their credentialRef: ONE pod-wide tool per
    // distinct credential reference. This partial unique index makes the
    // connection→tool materialization race-safe (concurrent syncToolRows for the
    // same provider can't insert duplicates) and is scheme-agnostic — it covers
    // nango://, vault://, mcp://, and any future credentialed pod-wide tool.
    // Scoped to credential_ref IS NOT NULL + workspace_id IS NULL so it never
    // affects builtin/script tools (which legitimately carry NULL credentialRef)
    // or workspace-scoped tools (pod-wide identity only).
    podwideCredentialRefIdx: uniqueIndex("idx_tools_podwide_credential_ref")
      .on(table.credentialRef)
      .where(sql`credential_ref IS NOT NULL AND workspace_id IS NULL`),
    // One row per method of an anchor (0491).
    methodOfIdx: uniqueIndex("idx_tools_method_of_auth_method")
      .on(table.methodOf, table.authMethod)
      .where(sql`method_of IS NOT NULL`),
  })
);

export type Tool = typeof tools.$inferSelect;
export type NewTool = typeof tools.$inferInsert;
export const insertToolSchema = createInsertSchema(tools);
export const selectToolSchema = createSelectSchema(tools);
