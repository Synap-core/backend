/**
 * FROZEN since 0504 (personalities, one object): every duty was copied into
 * `personalities` (a pod-wide row, same slug) and nothing reads or writes
 * this table any more. It stays one release so a rollback finds it; a later
 * migration drops it. Read duties through `services/agent-duties.ts`.
 *
 * Agent Duties (0469) — ONE row per duty the pod knows: what an agent is for
 * ("Reviewer", "CRM keeper"), chosen from this catalog, never typed as free
 * text (founder decisions of 30 Nov 2026, proposal 76e083c6, option A).
 *
 * Built like `agent_templates` (0404): `source = 'official'` rows are the
 * Synap starter duties (`OFFICIAL_AGENT_DUTIES`), `source = 'pod'` rows this
 * pod's own. `slug` is the value `users.agent_role` holds and a playbook's
 * `runner: { role }` names (no FK: the doors that write a role check it).
 */

import {
  boolean,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type {
  AgentDutySource,
  AgentDutyWriteMode,
} from "@synap-core/types/agents";

export const agentDuties = pgTable(
  "agent_duties",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    /** = `users.agent_role` of its agents (unique on the pod). */
    slug: text("slug").notNull(),
    /** Its name: the catalog's English word, or what its author wrote. */
    label: text("label").notNull(),
    /** One plain sentence; null = it still needs one (a backfilled value). */
    sentence: text("sentence"),
    /** Skills its agent loads (attached as the agent's `duty` preset). */
    skills: jsonb("skills").$type<string[]>().notNull().default([]),
    /** The write mode it suggests at approval; null = as approved. */
    writeMode: text("write_mode").$type<AgentDutyWriteMode | null>(),
    /** Meant to run headless (`synap worker --agent <slug>`). */
    worker: boolean("worker").notNull().default(false),
    source: text("source").$type<AgentDutySource>().notNull().default("pod"),
    /** Who added a pod-local duty (the approver, for an agent's proposal). */
    createdByUserId: text("created_by_user_id"),
    /** `backfilledBy`, `proposalId`, `proposedByAgentUserId`. */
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
  (t) => [uniqueIndex("agent_duties_slug_unique").on(t.slug)]
);

export type AgentDutyRow = typeof agentDuties.$inferSelect;
