/**
 * Skills Schema
 *
 * The canonical skills table — merged from the (now-dropped) agent_skills table.
 * Four kinds, differentiated by `kind`:
 *
 *   instruction — text injected into the agent system prompt (always-on
 *                 knowledge/methodology). Uses the `body` column (Markdown).
 *   code        — JS/TS function executed in the Intelligence Hub sandbox
 *                 (callable tool). Uses the `code` column.
 *   declarative — provider-verb spec the pod runs IN-PROCESS (Tier-1). Uses the
 *                 `provider_spec` column; carries no code.
 *   builtin     — first-party op run IN-PROCESS via a governed handler (Tier-0),
 *                 keyed by the skill `name`; carries no code/spec.
 *
 * Columns absorbed from agent_skills: slug, body, topics, source, author,
 * version, tags. Doc-style skills set kind='instruction' with body populated;
 * executable skills set kind='code' with code populated.
 */

import {
  pgTable,
  uuid,
  text,
  timestamp,
  jsonb,
  integer,
  boolean,
  index,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { workspaces } from "./workspaces.js";
import { documents } from "./documents.js";
import { createInsertSchema, createSelectSchema } from "drizzle-zod";
import type { StoredVerbOffer } from "@synap-core/types/verb-offer";

export type SkillKind = "instruction" | "code" | "declarative" | "builtin";

/**
 * Declarative spec for a `kind:'declarative'` capability verb — a deterministic
 * provider HTTP call the POD executes IN-PROCESS via `triggerProviderAction`
 * (no Intelligence Service, no sandbox isolate). The Tier-1 counterpart to a
 * `kind:'code'` skill (which runs untrusted JS in the IS isolate).
 *
 * Re-declared here (NOT imported) so the schema package stays dependency-free,
 * exactly like `ToolVerbCatalogEntry` in `schema/tools.ts`. The canonical copy
 * lives in `@synap/playbooks` and is kept in lock-step.
 *
 * Interpolation: `{{param}}` tokens in `pathTemplate`/`query`/`body` are filled
 * from the (param-mapped) call parameters. `default:"@now"` ⇒ current ISO
 * timestamp. Dot-paths in `responseShape` index into the response body.
 */
export type ProviderVerbSpec = {
  /** Tool NAME — passed verbatim to `triggerProviderAction.provider`. */
  tool: string;
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** Path with `{{param}}` interpolation, e.g. "/calendar/v3/calendars/{{calendarId}}/events". */
  pathTemplate: string;
  /** Query params; values may be `{{param}}`; arrays → repeated query keys. */
  query?: Record<string, string | string[]>;
  body?: Record<string, unknown>;
  baseUrlOverride?: string;
  /** Static custom request headers (e.g. Cal.com's `cal-api-version`). Auth wins. */
  headers?: Record<string, string>;
  /**
   * The name of ONE call parameter whose object value is passed through whole:
   * merged over `body` for a POST/PUT/PATCH, and form-encoded into the query
   * string (bracket nesting) for a GET/HEAD/DELETE. For a generic verb whose
   * fields are the provider's own (e.g. Stripe's `stripe_api_write`), where
   * `body`'s fixed keys cannot name them. A JSON-object string is accepted; any
   * other value is refused before the call.
   */
  bodyFrom?: string;
  /**
   * Transport for the provider call. Absent ⇒ `"rest"` (byte-identical to the
   * prior behavior). `"graphql"` POSTs a `{ query, variables }` body to
   * `pathTemplate` (usually `""` or `"/graphql"`) — see `graphql`.
   */
  transport?: "rest" | "graphql";
  /**
   * GraphQL request — only when `transport:"graphql"`. `query` takes `{{param}}`
   * interpolation (like `pathTemplate`); `variables` is deep-interpolated (like
   * `body`). `operation` classifies the call for GOVERNANCE — `"query"`=READ,
   * `"mutation"`=WRITE (default `"mutation"`, fail-closed). `dataPath` is the
   * dot-path unwrapped from the response body before `responseShape` runs
   * (default `"data"`); a non-empty `errors[]` on a 200 body is surfaced as an
   * error, NEVER swallowed as success.
   */
  graphql?: {
    /**
     * The GraphQL document. Keep it STATIC — put every runtime/user/agent-supplied
     * value in `variables` (bound as GraphQL variables), NEVER interpolate a param
     * into this query text: `{{param}}` substitution here is GraphQL-injection surface.
     */
    query: string;
    variables?: Record<string, unknown>;
    operation?: "query" | "mutation";
    dataPath?: string;
  };
  paramMapping?: Record<
    string,
    {
      required?: boolean;
      default?: unknown;
      clampMin?: number;
      clampMax?: number;
      /**
       * How the value enters `pathTemplate`. `"uri"`: one segment, fully
       * percent-encoded (an id). `"path"`: a relative path of several
       * segments, each encoded, an empty / "." / ".." segment refused (a
       * generic verb's resource path stays under the template's prefix).
       */
      encode?: "uri" | "path";
    }
  >;
  responseShape?: {
    /** Dot-path to the collection array in the response body. */
    collectionPath?: string;
    /** Output key for the mapped collection (default "results"). */
    collectionAs?: string;
    /** outField → dot-path within each collection element. */
    item?: Record<string, string>;
    /** outField → dot-path on the root body (value may be `{{param}}` or `@count`). */
    scalar?: Record<string, string>;
    /** outField → header-name (case-insensitive) — extracts Gmail `payload.headers:[{name,value}]`. */
    headers?: Record<string, string>;
  };
  expand?: {
    /** Dot-path (in the shaped list result) to the array of items to expand. */
    forEachIdFrom: string;
    /** Per-id detail call (its own responseShape merged into each list item). */
    detail: Omit<ProviderVerbSpec, "tool" | "expand">;
    /** Bounded parallelism for the detail fan-out (default 5). */
    concurrency?: number;
    merge: "detail-into-list-item";
  };
};
/**
 * pod       — visible to all users on the data pod (default)
 * user      — visible only to the owning user
 * workspace — visible to all members of the workspace
 */
export type SkillScope = "pod" | "user" | "workspace";

/**
 * `skills.input_map` (0368): a verb parameter ← `"$.<path>"` (the app's input,
 * validated against the intent's input schema), `"$account.<id|label|provider>"`
 * (the account the action targets), `"$to.<address>"` (an address of the
 * recipient the input's `to` names, resolved by the pod; 0369) or
 * `{ const: <value> }`. Validated by
 * `services/capabilities/intent-input.ts` before it is stored.
 */
export type SkillInputMapValue = string | { const: unknown };
/**
 * Where a verb's ACCOUNTS come from when they live inside the tool, not in
 * pod connections (a Postiz key reaches several social channels): a READ verb
 * of the same tool that lists them, and which field of each listed record is
 * its id, its label and its provider.
 */
export type SkillInputMapAccounts = {
  verb: string;
  id: string;
  label: string;
  provider?: string;
};
// Type aliases, not interfaces: a JSON bag the skills router and the
// definition applier pass as `Record<string, unknown>` must accept the map.
export type SkillInputMap = {
  params: Record<string, SkillInputMapValue>;
  accounts?: SkillInputMapAccounts;
};

export const skills = pgTable(
  "skills",
  {
    id: uuid("id").defaultRandom().primaryKey(),

    // ── Ownership ────────────────────────────────────────────────────────

    /** Owner: the person (an agent only if nobody installed it). */
    userId: text("user_id").notNull(),
    /** Actor: the agent that authored it, null for a person's own. FK in SQL. */
    agentUserId: text("agent_user_id"),
    workspaceId: uuid("workspace_id").references(() => workspaces.id, {
      onDelete: "cascade",
    }),

    // ── Identity (from agent_skills merge) ───────────────────────────────

    /** Human-readable unique identifier (e.g. "gsap-react", "synap-ui"). Nullable for legacy rows. */
    slug: text("slug"),

    // ── Classification ───────────────────────────────────────────────────

    /**
     * instruction — text appended to the agent system prompt
     * code        — JS/TS function executed in the IS sandbox (Tier-2)
     * declarative — in-process provider-verb spec (providerSpec) (Tier-1)
     * builtin     — first-party op run in-process via a governed handler (Tier-0)
     */
    kind: text("kind", {
      enum: ["instruction", "code", "declarative", "builtin"],
    })
      .notNull()
      .default("code")
      .$type<SkillKind>(),

    /**
     * pod       — visible to all users on the data pod (default)
     * user      — visible only to the owning user
     * workspace — visible to all members of the workspace
     */
    scope: text("scope", { enum: ["pod", "user", "workspace"] })
      .notNull()
      .default("pod")
      .$type<SkillScope>(),

    /**
     * Which agent types this skill applies to.
     * NULL = applies to all agents.
     * e.g. ["assistant", "research"]
     */
    agentTypes: jsonb("agent_types").$type<string[] | null>(),

    // ── Definition ───────────────────────────────────────────────────────

    name: text("name").notNull(),
    description: text("description"),

    /**
     * For kind='instruction': the skill body (Markdown), stored for agent
     * injection. Absorbed from agent_skills.body.
     */
    body: text("body"),

    /**
     * Canonical MinIO document for the skill body (versioned, collaborative).
     * `body` above is a denormalized CACHE of this document's content, populated
     * on skill save for fast per-turn IS prompt injection. When the body changes,
     * the linked document gets a new immutable version in `document_versions`.
     */
    bodyDocumentId: uuid("body_document_id").references(() => documents.id, {
      onDelete: "set null",
    }),

    /**
     * Document IDs linked to this skill (e.g. reference files like
     * reference/02-scoring-framework.md). The skill owns the relationship —
     * documents are generic substrate that don't know who references them.
     */
    documentIds: text("document_ids").array().default([]),

    /**
     * For kind='code': the JavaScript/TypeScript function body.
     * Nullable — doc-style skills (kind='instruction') have no code.
     */
    code: text("code"),

    /**
     * For kind='declarative': the provider-verb spec the pod executes IN-PROCESS
     * via `triggerProviderAction` (Tier-1, no IS isolate). Nullable — only
     * `declarative` skills populate it.
     */
    providerSpec: jsonb("provider_spec").$type<ProviderVerbSpec | null>(),

    /** Parameter schema (code skills only) — describes callable arguments */
    parameters: jsonb("parameters"),

    category: text("category"), // e.g. 'action', 'context', 'crm', 'research'

    /**
     * ROUTING intent (`ABSTRACT_VERBS` in `./tools`): what this verb MEANS,
     * independent of the vendor that implements it — so an agent can ask "what
     * can send a message?" without already knowing `gmail_send`.
     *
     * WHY A COLUMN HERE AND NOT ONLY ON THE TOOL'S VERB CATALOG. `intent` used
     * to be persisted in exactly one place: `tools.capabilities[].intent`,
     * written by `deriveToolVerbs` for skills that `requires` that tool. Every
     * reader therefore had to join THROUGH a tool. That works only while the
     * definition declares one, and two real shapes do not — `SYNAP_CORE_DEFINITION`
     * and `web-read.capability.json` both declare `tools: []`. So none of
     * Synap Core's 47 builtins could carry an intent at all. Verified live
     * 2026-10-01: an agent asking `intent: "send_message"` on a pod whose
     * `messaging.send` builtin exists received ONLY `gmail_send`, with no
     * signal the provider-agnostic door was there.
     *
     * The skill is the thing that actually executes, so the skill row is the
     * right carrier. `tools.capabilities[].intent` remains, as the DERIVED
     * projection the verb-list door reads — this column is the authority, not
     * a second derivation of it.
     *
     * ROUTING, NEVER AUTHORIZATION. An intent resolves to a CONCRETE verb id;
     * the grant gate then decides on that verb exactly as it did before, so this
     * column cannot widen what a caller may run.
     *
     * NULLABLE, no FK: the vocabulary is OPEN (seeded in `ABSTRACT_VERBS` plus
     * rows in `capability_intents`), so a foreign key would force a migration
     * to register every new intent. Null means "declares none" and is never
     * guessed into a bucket.
     */
    intent: text("intent"),

    /**
     * How this verb's parameters are read from its intent's ONE input
     * (`capability_intents.input_schema`, 0368; decision 5B 2026-10-28):
     * `{ params: { <verb param>: "$.<input field>" | "$account.<field>" |
     * { const } }, accounts?: { verb, id, label, provider? } }`. Path copy and
     * constants only — no expressions. Written by the definition applier
     * alone, from an approved template's skill `inputMap`; a RE_APPROVAL
     * field. NULL = the verb is not offered to pod apps for its intent.
     */
    inputMap: jsonb("input_map").$type<SkillInputMap | null>(),

    /**
     * What this verb offers for something a person typed (0610; design
     * 0d156604): the row's words, the parameter that takes the text, the shape
     * it accepts (`@synap-core/types/verb-offer`). Written by the definition
     * applier alone, from the catalog skill's `offer`. NOT a RE_APPROVAL
     * field: it suggests a verb already turned on and widens nothing, and its
     * words are never shown where the person says yes. `source` is the catalog
     * its package came from, written by the installer whatever the package
     * says. NULL = offers nothing.
     */
    offer: jsonb("offer").$type<StoredVerbOffer | null>(),

    /**
     * The URLs a READER verb reads — the catalog skill's `urls`, projected by
     * the definition applier (only patterns `isValidUrlPattern` accepts;
     * grammar in `@synap-core/types/url-read`). NULL = not a reader. The intent
     * `read_webpage` is for DISCOVERY; these patterns are for ROUTING (which
     * reader reads THIS url). A RE_APPROVAL field: widening them widens what
     * the vendor sees, the same trust class as `allowedHosts`. (0330)
     */
    urlPatterns: text("url_patterns").array(),

    /**
     * The catalog that reader's package came from (0619), written by the
     * definition applier whatever the package says: `synap` = official, another
     * id = a catalog added on this pod, NULL = applied by hand, not recorded
     * yet, or not a reader. The palette sends a pasted link from one choice to
     * an official reader only. NOT a RE_APPROVAL field.
     */
    urlPatternsSource: text("url_patterns_source"),

    // ── Discoverability (from agent_skills merge) ─────────────────────────

    /** Searchable keywords — "animation", "react", "timeline", etc. */
    topics: text("topics").array().default([]),

    // ── Provenance (from agent_skills merge) ──────────────────────────────

    /** Source origin (e.g. "file://~/.claude/skills/gsap-react"). */
    source: text("source"),
    /** Original skill author or package name. */
    author: text("author"),
    /** Semver string. */
    version: text("version"),
    /** Free-form tags. */
    tags: text("tags").array().default([]),

    /**
     * Tool/verb NAMES this instruction skill teaches (e.g. 'create_document',
     * 'entity.create', 'synap_create_document') — the tool↔skill linkage for
     * the AI teaching substrate. Bidirectionally queryable via `= ANY()`.
     * See idx_skills_teaches_tools (GIN).
     */
    teachesTools: text("teaches_tools").array().notNull().default([]),

    /**
     * Progressive-disclosure group for the teaching substrate. Free text (no
     * enum), mirroring the IS SkillGroup: core|research|build|connect|govern|
     * feed|inbox|show.
     */
    skillGroup: text("skill_group"),

    /**
     * Core-DNA skill injected into every agent turn (not gated by
     * discover_tools/load_skill). `description` doubles as the L1 catalog
     * summary line for this skill.
     */
    alwaysOn: boolean("always_on").notNull().default(false),

    // ── Execution (code skills only) ─────────────────────────────────────

    // `box` (0356): the skill is a script that runs on the person's own
    // computer, never in the pod — running it queues a `box_runs` row, and
    // `metadata.box` declares its language, packages, hosts and limits
    // (`services/box-runs/box-spec.ts`). A text column: no DB enum to alter.
    executionMode: text("execution_mode", {
      enum: ["sync", "async", "box"],
    })
      .notNull()
      .default("sync"),

    timeoutSeconds: integer("timeout_seconds").default(30),

    // ── Status ───────────────────────────────────────────────────────────

    status: text("status", {
      enum: ["active", "inactive", "error"],
    })
      .notNull()
      .default("active"),

    /**
     * PROOF-IT-RAN. When this skill first completed a real run successfully.
     * NULL = it has never actually done the work.
     *
     * WHY THIS EXISTS. A capability generated to unblock a stuck agent is not a
     * remedy until it has run once: closed-loop tool generation with 100+ unit
     * tests still lands around 80%, so roughly one generated tool in five is
     * wrong. Retiring a visible block the moment a capability is CREATED
     * converts it into an invisible bad write, which is strictly worse than the
     * block. A surface may show a capability as `Created · not yet used` while
     * this is NULL, and only treat it as proven once it is set.
     *
     * A SEPARATE FIELD, NOT A `status` MEMBER. `status` is
     * `active | inactive | error` and is read in many places; adding a fourth
     * member would change the meaning of every existing branch. This is
     * additive and nullable, so no reader can break on it.
     *
     * IT IS NOT `capability_run_receipts`. That table is a ~10-minute
     * idempotency CAS window keyed on a dedup bucket, and READ verbs never
     * write one — reusing it as a first-run marker would miss every
     * read-shaped capability and expire in ten minutes.
     *
     * WRITE-ONCE, and written in exactly ONE place: `markSkillProven`, called
     * from `runResolvedSkill` (api `services/capabilities/execute-capability.ts`)
     * — the shared post-gate runner BOTH the direct-run door and the
     * `capability.run` approval executor go through. Its update is floored on
     * `proven_at IS NULL`, so the timestamp records the FIRST success and no
     * later run moves it.
     */
    provenAt: timestamp("proven_at", { mode: "date", withTimezone: true }),

    /**
     * Per-capability approval gate (orthogonal to `status` = lifecycle/health).
     * A skill is born NOT approved (DEFAULT false): a freshly-created or
     * AI-created `code` skill cannot execute and is not loaded as an agent tool
     * until an owner approves it. `instruction` skills (prompt-only, no side
     * effects) are seeded approved by the create path. Existing rows are
     * grandfathered to true by migration 0143. Mirrors `mcp_servers.approved`.
     */
    approved: boolean("approved").notNull().default(false),

    errorMessage: text("error_message"),

    // ── Metadata ─────────────────────────────────────────────────────────

    /**
     * Free-form metadata:
     * { executionCount, lastTestedAt, installedFromUrl, skillType (legacy) }
     */
    metadata: jsonb("metadata")
      .$type<Record<string, unknown>>()
      .default({})
      .notNull(),

    /**
     * THE version counter (0554). Never written by a caller: the
     * `skills_bump_revision` trigger raises it by one when a content column
     * (name, description, body, code, category, scope, status, approved,
     * metadata) changes, and `skills_write_version` leaves one `skill_versions`
     * row per revision. `version` above stays the author's free-text label.
     */
    revision: integer("revision").notNull().default(1),

    // ── Timestamps ───────────────────────────────────────────────────────

    createdAt: timestamp("created_at", { mode: "date", withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { mode: "date", withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    slugIdx: uniqueIndex("idx_skills_slug").on(table.slug),
    userIdIdx: index("skills_user_id_idx").on(table.userId),
    agentUserIdIdx: index("skills_agent_user_id_idx").on(table.agentUserId),
    workspaceIdIdx: index("skills_workspace_id_idx").on(table.workspaceId),
    statusIdx: index("skills_status_idx").on(table.status),
    approvedIdx: index("idx_skills_approved").on(table.approved),
    kindIdx: index("skills_kind_idx").on(table.kind),
    nameIdx: index("skills_name_idx").on(table.name),
    topicsIdx: index("idx_skills_topics").on(table.topics),
    teachesToolsIdx: index("idx_skills_teaches_tools").on(table.teachesTools),
  })
);

/**
 * One immutable snapshot per change of a skill's content (0554), written only
 * by the `skills_write_version` trigger and append-only (`skill_versions_append_only`).
 * A context receipt names a rule at `{skillId, versionId, revision}`.
 */
export const skillVersions = pgTable(
  "skill_versions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    skillId: uuid("skill_id")
      .notNull()
      .references(() => skills.id, { onDelete: "cascade" }),
    revision: integer("revision").notNull(),
    contentHash: text("content_hash").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    body: text("body"),
    code: text("code"),
    category: text("category"),
    scope: text("scope"),
    status: text("status"),
    approved: boolean("approved"),
    metadata: jsonb("metadata").$type<Record<string, unknown> | null>(),
    authorId: text("author_id"),
    actorAgentId: text("actor_agent_id"),
    sessionId: uuid("session_id"),
    proposalId: uuid("proposal_id"),
    reason: text("reason"),
    createdAt: timestamp("created_at", { mode: "date", withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    skillRevisionUq: uniqueIndex("skill_versions_skill_revision_uq").on(
      table.skillId,
      table.revision
    ),
  })
);

export type SkillVersion = typeof skillVersions.$inferSelect;

export type Skill = typeof skills.$inferSelect;
export type NewSkill = typeof skills.$inferInsert;

export const insertSkillSchema = createInsertSchema(skills);
export const selectSkillSchema = createSelectSchema(skills);
