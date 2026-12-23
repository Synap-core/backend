/**
 * Links Schema — the config/runtime graph edges
 *
 * A polymorphic edge between CONFIGURATION/RUNTIME objects (playbook · tool ·
 * skill · command · session · source) and, where useful, entity DATA. This is
 * the deliberate mirror of the entity `relations` table — `relations` is the
 * graph for entity DATA; `links` is the graph for everything else — keeping the
 * data/config separation clean while still letting config point at data.
 *
 * ONE table powers every detail page's "related" panel and the capability graph:
 * `SELECT * FROM links WHERE (from_type,from_id)=$ OR (to_type,to_id)=$`.
 *
 * Edge semantics (linkType):
 *   playbook            --grants-->            tool | skill | command
 *   skill               --requires-->          tool
 *   command             --requires-->          tool        (command tool deps)
 *   session             --instantiated_from--> playbook
 *   session             --used-->              tool | skill (run provenance)
 *   session             --targets-->           entity       (e.g. a linked task)
 *   session             --produced-->          entity       (run output)
 *   session             --promoted_to-->       playbook     (promotion lineage)
 *   source              --feeds-->             playbook     (input-strategy source)
 *   tool                --provided_by-->       source       (tool backed by a provider)
 *   participant|channel --member_of-->         session      (room participants)
 *   project             --uses-->              workspace    (INDEX of domains an engagement runs through; NOT an ACL; metadata.purpose)
 *   track               --advances-->          workspace    (the goal moves that pillar of its project; metadata.primary)
 *   participant(agent)  --dispatched_via-->    tool         (BINDING: how the pod hands this agent work — tools.config.agentBinding)
 *   participant(agent)  --assigned_to-->       playbook|profile|project|workspace (who takes that work by default — route())
 *   capability(add-on)  --extends-->           capability (base)  (an add-on's base, written by the applier)
 *   entity(knowledge)   --about-->             tool | skill (knowledge↔config bridge)
 *   entity(knowledge)   --documents-->         tool | skill (knowledge↔config bridge)
 *   entity(knowledge)   --concerns-->          playbook|... (knowledge↔config bridge)
 *   entity|profile|workspace|project|track|playbook|session
 *                       --attaches-->          view | document | cell_instance
 *                                              (an ATTACHED surface)
 *
 * Design doc: team/platform/playbooks-capability-substrate.mdx
 */

import { and, eq, isNull, sql, type SQL } from "drizzle-orm";
import {
  pgTable,
  uuid,
  text,
  jsonb,
  timestamp,
  index,
  uniqueIndex,
  check,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { createInsertSchema, createSelectSchema } from "drizzle-zod";
import type { DependencyOutcome } from "@synap-core/types/connections";

/**
 * The kind of object on either end of a link edge.
 * `participant` = a user-id OR agent-user-id (both live in the `users` table).
 */
export type LinkEndpointType =
  | "playbook"
  | "tool"
  | "skill"
  | "command"
  | "session"
  | "source"
  | "entity"
  | "channel"
  | "participant"
  // An automation scoped to a playbook: `automation --member_of--> playbook`.
  // The matcher resolves a produced entity's session → playbook → these
  // automations, so playbook automations fire for their session's entities.
  | "automation"
  // A row of the `projects` TABLE (migration 0151 consolidated projects off the
  // `project` entity profile — this is NOT an entity id). Edges that use it:
  //   session --targets--> project   (session scoped to a container)
  //   project --targets--> entity    (the container's SUBJECT — the real-world
  //                                   thing it is about; drives the UI noun)
  //   project --uses--> workspace    (INDEX of domains the engagement runs
  //                                   through; NOT an ACL — see LinkType)
  | "project"
  // A vault secret, as the TARGET of a `provides_credential` edge (dynamic
  // tool auth binding: a principal/entity provides the credential for a tool).
  | "secret"
  // A capability CONTAINER (`capabilities` table). Parts attach as members:
  // `tool|skill|command --member_of--> capability` (mirrors automation→playbook).
  | "capability"
  // An AI agent (the `agents` REGISTRY row) — a graph citizen so the object-graph
  // door resolves an agent's grants/channels/automations. In lock-step with the
  // @synap/playbooks LinkEndpointType union.
  | "agent"
  // A workspace (lens). `workspace --feeds--> workspace` = provider→consumer
  // lens propagation; `workspace --requires--> workspace` = install dependency.
  // Governs lens propagation only — never data movement (see links.ts header).
  | "workspace"
  // A `documents` row — the raw capture (an intake source staged by
  // `stageIntakeSource`). `document --produced--> entity` = "this capture made
  // that entity". SYSTEM-WRITTEN ONLY, by `stampMaterialized`; the Hub REST
  // door reads it but refuses to create it.
  | "document"
  // A `project_tracks` row — a METHOD running inside a project (0272). Its own
  // structure (project, sessions via `focus_sessions.track_id`, playbook) is
  // read from FK columns by the object graph; as a links endpoint it can carry
  // dependency / provenance edges like any other unit of work. Visible exactly
  // when its parent project is (`link-endpoint-visibility.ts`).
  | "track"
  // A `profiles` row — a KIND (or role). Target of `participant(agent)
  // --assigned_to--> profile`: an agent assigned to work on that kind.
  | "profile"
  // A `views` row (a View, Bento or Whiteboard) and a `cell_instances` row (a
  // placed Cell): the SURFACE end of an `attaches` edge, and nothing else.
  // Written only by the surfaces door (`services/surfaces/attach.ts`), which
  // floors both ends; the Hub REST links door refuses them.
  | "view"
  | "cell_instance";

// ── `governance_rule` was HERE and was removed, deliberately ────────────────
// It was added so an intent-rule could hold an edge to the governance rule it
// produced (`automation|playbook --produced--> governance_rule`). No such
// producer exists, and no reader does either: `rg 'Type: "governance_rule"'`
// across every repo returns nothing but a proposal `targetType`, which is a
// different axis.
//
// The same wave that added it spent its main effort deleting the `activates`
// edge's decorative half, on the principle that a write with no reader is not a
// store. An endpoint type with neither is that principle's own counterexample —
// and because it was allowlisted for Hub REST writes, an agent could have
// created edges nothing was able to interpret.
//
// Re-add it WITH its producer, not before. That is three lines (this union, the
// dependency-free mirror in `@synap/playbooks`, the REST allowlist), and
// `links-endpoint-type-ssot.test.ts` DISCOVERS those sites by scanning source,
// so nothing can be missed.
//
// ⚠️ THAT TRIPWIRE COVERS `LinkEndpointType` ONLY. This paragraph used to read
// as though it guarded both unions; it never did, and while it said so the
// `LinkType` allowlist in the Hub REST door sat FOUR members behind this file
// (`blocked_by`, `spawned_from`, `activates`, `provides_credential`), which
// meant an IS agent — whose only door to the pod is Hub Protocol — could not
// declare that one unit of work blocks another. `LinkType` now has a tripwire of
// its own, `__tripwires__/links-type-ssot.test.ts`, which additionally derives
// which members are LIVE (something produces or reads them) so the write
// allowlist tracks reality rather than symmetry.

/** The relationship an edge expresses. */
export type LinkType =
  | "grants"
  | "requires"
  | "instantiated_from"
  | "used"
  | "targets"
  | "produced"
  | "member_of"
  | "feeds"
  | "promoted_to"
  | "provided_by"
  // knowledge↔config bridge edges (entity DATA pointing at config objects)
  | "about"
  | "documents"
  | "concerns"
  // automation → playbook activation edge (Process North Star Wave 0)
  | "activates"
  /**
   * session --spawned_from--> session. Work lineage: this session was forked
   * from that one.
   *
   * Deliberately NOT called "branched_from", and there is deliberately no
   * "merged_into" twin. Git's branch/merge model is a researched conceptual
   * defect, and no comparable system merges units of work — the pattern that
   * actually ships is a coordinator with sibling children, where fan-in is a
   * SUMMARY, not a merge. The room says "forked from". Since 2026-09-22
   * (founder decision) the desktop WORK MAP does draw these edges — lanes on
   * a time axis, spawn and `blocked_by` lines only, never a merge line.
   */
  | "spawned_from"
  // dynamic tool-auth binding: principal|entity --provides_credential--> secret.
  // metadata.toolId scopes the credential to a specific tool. Resolved at
  // execution by the dispatcher per the tool's `authBinding`.
  | "provides_credential"
  /**
   * X --blocked_by--> Y. THE dependency between units of work, across kinds
   * (`session` · `entity` · `track`, any pair — `DEPENDENCY_ENDPOINT_KINDS` in
   * `@synap-core/types/connections`): the FROM end cannot proceed until the TO
   * end DELIVERS by its own kind's status vocabulary (a session `closed`, a
   * track `completed`, an entity in lifecycle category `done`). Entity
   * relations `blocks` / `depends_on` are this edge under other names; the
   * relation create door maps them here and migration 0301 moved the stored
   * rows.
   *
   * A TO end that ENDED WITHOUT DELIVERING (a session cancelled or failed, a
   * track archived, an entity `lost`) does NOT clear (founder decision,
   * 2026-10-22): it stays a blocker marked `dropped`, and the FROM end must
   * re-plan — until this edge is removed, or a `replaces` edge names the
   * attempt that replaces it (whoever waited on it then waits on that).
   *
   * Blocked-ness is DERIVED from the subset of these edges whose TARGET has
   * not delivered, never a stored `blocked` status on `focus_sessions` (prior
   * art: Atlassian's "flag, don't status" — a status can only hold one value,
   * so storing blocked-ness destroys the real state and then drifts from the
   * blockers). The ONE producer is `services/links/dependency-links.ts`
   * (session↔session through `session-blocked-by.ts`'s owner floor); the rule
   * is `deriveOpenBlockers`.
   *
   * Unrelated to the run status `blocked_by_policy` — that is a governance
   * outcome on a single run, not an edge between sessions.
   */
  | "blocked_by"
  /**
   * A --replaces--> B. "This step replaces that one" — B failed or was dropped
   * and A is the attempt instead. Same endpoint kinds and producer as
   * `blocked_by`. Read by the node neighbourhood (Related: "Replaces" /
   * "Replaced by") and by `deriveOpenBlockers`: whoever waited on B now waits
   * on A, so a replaced step can neither hold its dependents forever nor clear
   * them early.
   */
  | "replaces"
  /**
   * project --uses--> workspace. INDEX of which domains (workspaces) an
   * engagement runs through. Stamped at provision time so a clean template
   * install (zero seed entities) still answers "which workspaces does this
   * project use?" / "which projects use this workspace?".
   *
   * NOT an ACL: project members do NOT gain workspace membership from this
   * edge. Entity membership stays `belongs_to_project` on the relations table.
   * Distinct from live `used` (session --used--> tool, run provenance).
   */
  | "uses"
  /**
   * participant(agentUserId) --dispatched_via--> tool(toolId). The BINDING of an
   * EXTERNAL agent identity (a `users.userType='agent'` row that works through
   * its own door key) to the tool the pod hands it work through: a `tools` row
   * with `kind:'external'`, `executor:'external-agent'` and a validated
   * `config.agentBinding` ({ protocol, provider, supports, verbs }). AT MOST ONE
   * per agent. Its existence is what makes an agent's reach `'dispatch'`
   * (`resolveAgentReach`); its content is read ONLY through
   * `resolveAgentBinding` (`services/agent-dispatch/agent-binding.ts`).
   *
   * HUMAN-WRITTEN ONLY, through `agentUsers.setBinding` — an agent that could
   * write this edge could re-point its own dispatch at a tool of its choosing.
   * The Hub REST links door lists it (the type-SSOT tripwire requires every
   * produced type there) and refuses it explicitly.
   */
  | "dispatched_via"
  /**
   * participant(agentUserId) --assigned_to--> playbook | profile | project |
   * workspace (0329). The agent that takes that target's work when nobody
   * named one: THE route (`services/agent-dispatch/route.ts`) reads it as the
   * rung after the roster, most specific target first (playbook > profile >
   * project > workspace). ONE agent per target per OWNER (`metadata.ownerId`,
   * unique index — a teammate's assignment in a shared space stays). HUMAN-WRITTEN
   * ONLY, through `agentUsers.setAssignment` — an agent that could write it
   * could staff itself onto anyone's work. The Hub REST door lists and refuses it.
   */
  | "assigned_to"
  /**
   * session|track --serves--> track. The work is done FOR that goal: a session
   * serving a goal, or a sub-goal serving its parent goal. Which of the goal's
   * criteria a session works on is in the session's OWN criteria
   * (`goalCriterionKeys`), never here: an older edge may still carry one in
   * `metadata.criterionKey` (read, no longer written). Written
   * by THE dependency door (`services/links/dependency-links.ts`: pair, self
   * and track→track cycle floors). NOT a dependency — no blocker
   * reader follows it. Goal rollups do (`services/status/status-rollup.ts`):
   * a goal's work counts the sessions filed in it OR serving it, each once,
   * and its sub-goals are listed as `children`.
   *
   * `metadata.primary: true` names the goal's PRIMARY parent: at most one per
   * goal, on a goal → goal edge only (`validateServesEdge`). A goal rolls up
   * fully to its primary parent; other parents only list it.
   *
   * project --serves--> project: a sub-project and its ONE parent, always
   * `primary`. Written only by the governed project create and update
   * (`services/projects/project-parent.ts`), never by a link door.
   */
  | "serves"
  /**
   * track --advances--> workspace. The goal moves one SPACE of its project
   * forward — the space is a "pillar" of the project (the `uses` edge, whose
   * `metadata.purpose` says what the project needs from it). Written by THE
   * dependency door (`services/links/dependency-links.ts`), which refuses a
   * space the goal's project does not `uses`. `metadata.primary: true` on at
   * most one per goal: a goal rolls up FULLY to its primary pillar only; in
   * the others it is listed and changes nothing (`services/projects/
   * pillar-health.ts`).
   */
  | "advances"
  /**
   * session --orchestrated_by--> session. The FROM session is coordinated by
   * the TO session, an orchestrator (founder decision D5, plan b38bc224; design
   * doc 5fccda9b). Deliberately NOT a second `spawned_from`: every lineage
   * reader assumes ONE parent per child (`getParentSessionId`, the packet's
   * parent row, `parentOfGraph`), and the picked sessions already belong to
   * their wave. Not a dependency either: what the child waits on is its HOLD
   * (`until: answer:<orchestrator>/plan-approval`), which the person's yes
   * clears. ONE producer: `services/focus-sessions/start-orchestrator.ts`
   * (same owner at both ends). The Hub REST links door lists and refuses it.
   */
  | "orchestrated_by"
  /**
   * capability(add-on) --extends--> capability(base). The add-on is its own
   * container, package and listing; its actions run through its base's tool
   * rows and are members of the add-on only (founder decision D6, document
   * b387ca45 §6). ONE producer: the capability applier
   * (`services/capabilities/addon.ts`, called by
   * `createCapabilityFromDefinition` for a definition with `extends`), after it
   * found the base installed. Readers: the add-on reads
   * (`loadAddOnParents` / `loadAddOnsOf`), the catalog card's base-tool fallback. The Hub
   * REST links door lists and refuses it: an install writes it, never a key.
   */
  | "extends"
  /**
   * <anchor> --attaches--> view | document | cell_instance. An ATTACHED
   * surface: 0..n extra screens on
   * ONE object, beside its kind's look (`renders`, kind-level, in
   * `renderer_bindings`) and its one body (`entities.document_id`). The anchor
   * is any of entity · profile · workspace · project · track · playbook ·
   * session; one surface may be attached to several objects. `metadata`:
   * `{ position, slot?, label? }` (`@synap-core/types/surfaces`
   * `AttachmentMeta`). ONE producer: `services/surfaces/attach.ts` (governed
   * `surface/create` | `surface/attach` | `surface/detach`, both ends floored);
   * ONE reader: `surfaces.forObject` (`services/surfaces/for-object.ts`). The
   * Hub REST links door lists and refuses it: `POST /surfaces/attach` writes it.
   */
  | "attaches";

/**
 * The STORED state of a link (migration 0495, plan "Links keep their history"
 * W2 L1; decision 0180ee35: a link is never deleted to express a change of
 * state). Only these three are stored (plan D1):
 *
 *   - `active`   — the relationship holds. It is the only state the unique
 *                  edge index covers (plan D4: 0535, the contract step of
 *                  0495), so a released pair is linked again as a NEW row.
 *   - `released` — it held, and was let go (a dependency dropped, an
 *                  assignment ended). A fact about the LINK, so it is stored,
 *                  with `released_at` / `released_by` / `release_reason`.
 *   - `voided`   — it was NEVER true: a link made by mistake (plan P2). Kept,
 *                  so the record shows the mistake, but no reader may count it.
 *
 * *Settled* and *replaced* are not states (plan D1): a link is settled when
 * its `settled` snapshot is set (the target's first verdict), and replaced
 * when its `replaced_by_link_id` names a successor.
 *
 * Only THE write door (`api/services/links/links-service.ts`, plan L2)
 * writes another state: `releaseLinks` (released or voided, a
 * compare-and-set on `active`). Tripwire `links-one-write-door`.
 */
export const LINK_STATES = ["active", "released", "voided"] as const;
export type LinkState = (typeof LINK_STATES)[number];

/**
 * The settle snapshot (`links.settled`): what the TARGET's status log said
 * when the link settled, saved once (first verdict wins, the worker-target
 * pattern of `utils/worker-target-result.ts`). `outcome` is the target's
 * outcome (never `open`: an open target has not settled). `at` is an ISO
 * timestamp; `transitionEventId` the transition that settled it, when there
 * was one. Null = not settled. No writer yet (plan L3).
 */
export interface LinkSettled {
  outcome: Exclude<DependencyOutcome, "open">;
  at: string;
  transitionEventId: string | null;
}

export const links = pgTable(
  "links",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Nullable = pod-wide. */
    workspaceId: uuid("workspace_id"),
    fromType: text("from_type").$type<LinkEndpointType>().notNull(),
    /** Polymorphic id (uuid or string id, depending on endpoint kind). */
    fromId: text("from_id").notNull(),
    toType: text("to_type").$type<LinkEndpointType>().notNull(),
    toId: text("to_id").notNull(),
    linkType: text("link_type").$type<LinkType>().notNull(),
    metadata: jsonb("metadata").notNull().default({}),
    /** Owning principal — human or agent-user id. Nullable for system edges. */
    createdBy: text("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    // ── History (0495). See LINK_STATES. ────────────────────────────────────
    state: text("state").$type<LinkState>().notNull().default("active"),
    /**
     * Last change of state or content. Null on rows older than 0495 (never
     * backfilled): read `COALESCE(updated_at, created_at)`.
     */
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow(),
    /** When it was released or voided. Null while active. */
    releasedAt: timestamp("released_at", { withTimezone: true }),
    /** Who released or voided it: a human or agent-user id, like `created_by`. */
    releasedBy: text("released_by"),
    /** Why, in words (a mistake, a re-plan, a reassignment). */
    releaseReason: text("release_reason"),
    /** The settle snapshot; null = not settled. See LinkSettled. */
    settled: jsonb("settled").$type<LinkSettled | null>(),
    /**
     * The link that replaces this one (plan P2: a replacement is one event
     * that points at its successor). Deleting the successor clears it.
     */
    replacedByLinkId: uuid("replaced_by_link_id").references(
      (): AnyPgColumn => links.id,
      { onDelete: "set null" }
    ),
    /**
     * When the relationship became true in the world, set ONLY when that
     * differs from `created_at` (when the pod learned it; plan P3). Null =
     * it became true when it was recorded.
     */
    validFrom: timestamp("valid_from", { withTimezone: true }),
  },
  (table) => ({
    fromIdx: index("idx_links_from").on(table.fromType, table.fromId),
    toIdx: index("idx_links_to").on(table.toType, table.toId),
    typeIdx: index("idx_links_type").on(table.linkType),
    /** One ACTIVE edge per (from, to, type) (0535); see `LINK_UNIQUE_EDGE_CONFLICT`. */
    uniqueEdge: uniqueIndex("idx_links_unique_edge")
      .on(
        table.fromType,
        table.fromId,
        table.toType,
        table.toId,
        table.linkType
      )
      .where(sql`state = 'active'`),
    /** Finds the rows that point at a deleted successor (the FK's SET NULL). */
    replacedByIdx: index("idx_links_replaced_by")
      .on(table.replacedByLinkId)
      .where(sql`replaced_by_link_id IS NOT NULL`),
    stateCheck: check(
      "links_state_check",
      sql.raw(`state IN (${LINK_STATES.map((s) => `'${s}'`).join(", ")})`)
    ),
  })
);

/**
 * THE conflict target for an insert into `links` that is idempotent on the
 * edge: `.onConflictDoNothing(LINK_UNIQUE_EDGE_CONFLICT)`. Raw SQL spells it
 * `ON CONFLICT (from_type, from_id, to_type, to_id, link_type) WHERE state = 'active'`.
 *
 * Why the predicate: `idx_links_unique_edge` is partial on
 * `state = 'active'` (plan D4, migration 0535), so that a released pair can be linked
 * again as a new row while the old row stays as history. Postgres infers a
 * PARTIAL unique index as the arbiter only when the conflict clause carries a
 * predicate that implies the index's own; a bare column list then fails with
 * "there is no unique or exclusion constraint matching the ON CONFLICT
 * specification", on every call, not only on a duplicate.
 *
 * Against the FULL index 0495 kept the same clause infers it too (any unique
 * index on those columns satisfies the predicate). So the code carried the
 * predicate one release (v1.2.10) before 0535 changed the index: when an
 * update fails and the images roll back, the code that runs still finds its
 * arbiter.
 *
 * The predicate is a LITERAL on purpose: a bound parameter (`state = $1`)
 * cannot be proven to imply the index predicate at plan time, and the insert
 * fails the same way. It is unqualified because it is read against the insert
 * target.
 */
export const LINK_UNIQUE_EDGE_CONFLICT = {
  target: [
    links.fromType,
    links.fromId,
    links.toType,
    links.toId,
    links.linkType,
  ],
  where: sql`state = 'active'`,
};

/**
 * THE live-link predicate (plan "Links keep their history" L4): the link
 * still holds. A released or voided link, or one a newer link replaced,
 * never reads as live. The same rule as `isLiveEdgeRow` / `EdgeView.live`
 * (`@synap-core/types/connections`, `edge-view.ts`), in SQL.
 *
 * Every reader that asks "what is linked now" filters on it; a reader that
 * wants the history (a timeline, an audit) reads the rows unfiltered and
 * derives each one's `EdgeView`. The tripwire `links-reads-live` counts the
 * reads that do neither.
 *
 * `table`: an aliased `links` (a self-join) — default the table itself.
 */
export function liveLinkWhere(table: typeof links = links): SQL {
  return and(eq(table.state, "active"), isNull(table.replacedByLinkId)) as SQL;
}

export type Link = typeof links.$inferSelect;
export type NewLink = typeof links.$inferInsert;
export const insertLinkSchema = createInsertSchema(links);
export const selectLinkSchema = createSelectSchema(links);
