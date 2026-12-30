/**
 * Agent Templates (0404) — ONE row per AI program the pod knows (Claude Code,
 * Codex, Hermes…), installed pod-wide by the catalog kind `agent` (founder
 * decision D8). Each column is a field of the catalog's `definition.agent`
 * (`AgentTemplateSpec`, @synap-core/types/agent-template), so a template
 * update is a per-field keep/drop diff against
 * `metadata.marketSource.baseline`. 0496 stores the fields a computer needs
 * to run it (mcp, accepts, run, requires, timeout, launch, reopen, doors) and
 * where "tried" stands on this pod (`tried_hash`, `tried_at`).
 *
 * An agent links to its template by `users.agent_template_slug` (= `slug`,
 * no FK: an agent can exist before its template is installed). `harness` is
 * the `users.agent_type` of its agents.
 */

import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type {
  AgentAccept,
  AgentTemplateConnect,
  AgentTemplateDetect,
  AgentTemplateHome,
  AgentTemplateLaunch,
  AgentTemplateMcp,
  AgentTemplateReopen,
  AgentTemplateRequires,
  AgentTemplateRun,
  AgentTemplateWake,
} from "@synap-core/types/agent-template";
import type {
  HarnessDoor,
  McpToolGroupName,
  McpToolProfile,
} from "@synap-core/types/agents";

export const agentTemplates = pgTable(
  "agent_templates",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    /** The catalog package slug (unique on the pod). */
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    /** = `users.agent_type` of this program's agents. */
    harness: text("harness").notNull(),
    /** Other `agent_type` spellings that clearly mean this program. */
    aliases: jsonb("aliases").$type<string[]>().notNull().default([]),
    /** Can it run handed work headless (be a worker). */
    worker: boolean("worker").notNull().default(false),
    /** false = its wake was never run on a real computer (a stub). */
    tried: boolean("tried").notNull().default(false),
    /**
     * One of Synap's own templates: installed from the official source AND
     * published by the official vendor (`isOfficialAgentTemplate`, the one
     * predicate), written at install and re-stamped by the official catalog
     * pass (0526). A worker re-pins a changed wake of an official template
     * without a terminal; any other template's change asks. NULL = installed
     * before 0526, not yet settled by the pass (served false); every install
     * writes true or false, and a supplied definition writes false.
     */
    official: boolean("official"),
    detect: jsonb("detect").$type<AgentTemplateDetect | null>(),
    /** How a computer starts it on handed work; null = it cannot be started. */
    wake: jsonb("wake").$type<AgentTemplateWake | null>(),
    practices: jsonb("practices")
      .$type<{ skills: string[] }>()
      .notNull()
      .default({ skills: [] }),
    /**
     * The MCP tool surface its agents' FIRST key lists when the connect asks
     * for none (0407): `entry` | `builder`; null = the pod's default (entry).
     */
    toolProfile: text("tool_profile").$type<McpToolProfile | null>(),
    /** Groups unlocked on that first key from the start (only with entry). */
    toolGroups: jsonb("tool_groups")
      .$type<McpToolGroupName[]>()
      .notNull()
      .default([]),
    /** Where its program reads its MCP servers (0496). */
    mcp: jsonb("mcp").$type<AgentTemplateMcp | null>(),
    /** The work it takes: code | work-folder | playbook; null = not declared (0496). */
    accepts: jsonb("accepts").$type<AgentAccept[] | null>(),
    /** How a run of its wake is read (0496). */
    run: jsonb("run").$type<AgentTemplateRun | null>(),
    /** What must hold before a run: its sign-in check (0496). */
    requires: jsonb("requires").$type<AgentTemplateRequires | null>(),
    /** How long one run may last (0496). */
    timeoutSeconds: integer("timeout_seconds"),
    /** How a person starts a new conversation with it (0496). */
    launch: jsonb("launch").$type<AgentTemplateLaunch | null>(),
    /** How one of its conversations is reopened (0496). */
    reopen: jsonb("reopen").$type<AgentTemplateReopen | null>(),
    /** How it reaches the pod: account | pod; null = not declared (0496). */
    doors: jsonb("doors").$type<HarnessDoor[] | null>(),
    /**
     * The variable that gives each agent its own program home
     * (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`); null = none (0512).
     */
    home: jsonb("home").$type<AgentTemplateHome | null>(),
    /**
     * The service-marks id of its logo (`@synap-core/types/service-marks`);
     * null = the template's slug (0575).
     */
    mark: text("mark"),
    /** The tool package that installs the program; null = none (0609). */
    installPackage: text("install_package"),
    /**
     * How a person connects it: copy text, never run by the pod; null = not
     * declared (0575).
     */
    connect: jsonb("connect").$type<AgentTemplateConnect | null>(),
    /**
     * The `templateRunHash` (wake + run) of the run that proved it on THIS
     * pod, and when (0496, decision 99fec634): tried per pod, per template,
     * per run mark. Written by the first run that settles done; null = never.
     */
    triedHash: text("tried_hash"),
    triedAt: timestamp("tried_at", { withTimezone: true }),
    /** Holds `marketSource` (the catalog source link + install baseline). */
    metadata: jsonb("metadata")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex("agent_templates_slug_unique").on(t.slug),
    index("agent_templates_harness_idx").on(t.harness),
  ]
);

export type AgentTemplateRow = typeof agentTemplates.$inferSelect;
