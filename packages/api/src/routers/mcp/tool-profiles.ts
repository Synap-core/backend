/**
 * MCP tool profiles — WHICH tools a key's MCP client lists (V1 D4, gap G10).
 *
 * Research the V1 plan leans on: tool-selection accuracy degrades past ~30-40
 * always-loaded tools, and Codex / Cursor do not defer MCP tools the way
 * Claude Code does. So a NEW agent key lists the 13-tool `entry` surface; the
 * rest arrive in named GROUPS, unlocked by `synap_load_skill` (`tools:<group>`,
 * `tools:builder` for all of them, or a skill whose teaching needs a group).
 *
 * Group refs carry the `tools:` prefix because group names and skill stems
 * share one `ref` namespace — `governance` and `capabilities` are BOTH a group
 * and a seeded skill. A bare ref is always a skill; `tools:` is always a group
 * (pinned by `tool-profiles.test.ts`, derived from the skills on disk).
 *
 * A profile narrows LISTING only. It is NOT a permission: `tools/call` of an
 * unlisted tool still runs under the key's scopes and governance, exactly as
 * before. (`synap_call_tool` alone runs only what the key lists:
 * `call-tool.ts`.) That is deliberate — the claude.ai CP connector re-advertises its own
 * static catalog and proxies calls here, so gating calls on the profile would
 * break a connector whose list the pod does not control.
 *
 * `api_keys.tool_profile`: NULL = legacy (every tool — every key minted before
 * 0280, unchanged), `entry`, or `builder` (every tool, chosen).
 *
 * Pure: no DB, no SDK. The coverage test (`tool-profiles.test.ts`) derives the
 * advertised tool set from `tools.list()` and asserts every tool is either
 * entry or in exactly one group — a new tool cannot silently vanish from an
 * entry key's reach.
 */

import type { ApiKeyToolProfile } from "@synap/database/schema";
import type { McpToolGroupName } from "@synap-core/types/agents";

/**
 * The entry surface — what an agent needs for the V1 loop, nothing more.
 *
 * Plan v5 T1 (2026-10-27) added the GOAL and the PICK-UP: `list_tracks` /
 * `start_track` (work is filed into a goal with `trackId`, and an agent that
 * cannot see a goal tool starts a free session — 43 of 51 open work sessions
 * served no goal) and `get_session` (the continuation packet: how any agent
 * picks up a step from the pod alone).
 */
export const ENTRY_TOOLS = [
  "synap_orient",
  "synap_ask",
  "synap_capture",
  "synap_list_tracks",
  "synap_start_track",
  "synap_start_session",
  "synap_get_session",
  "synap_update_session",
  "synap_wait_for_answer",
  "synap_post_message",
  // THE door any AI uses to put one item in front of the person (founder,
  // 2026-11-04): with or without a session, so an outside AI needs no other.
  "synap_ask_person",
  // The answer loop's return half when the person answers in the agent's own
  // chat (`synap_relay_answer`): an entry agent that asks must be able to relay.
  "synap_relay_answer",
  "synap_complete_session",
  "synap_load_skill",
  // Runs a tool `load_skill` unlocked in the same turn, on every client: most
  // never list again mid-conversation (plan "live tool unlock", c28d0683).
  "synap_call_tool",
] as const;

/**
 * Deeper tools, grouped by the job they serve. Every advertised tool that is
 * not in {@link ENTRY_TOOLS} belongs to exactly one group (pinned by test).
 */
export const TOOL_GROUPS = {
  /** Look things up beyond `ask`. */
  read: [
    "synap_get_entities",
    "synap_get_entity",
    "synap_get_document",
    "synap_get_file",
    "synap_get_thread_context",
    "synap_get_relations",
    "synap_get_graph",
    "synap_resolve_identity",
    "synap_list_profiles",
    "synap_find",
    // Search INSIDE a library (Libraries design b6ad886c, P2): a read.
    "synap_search_library",
    "synap_get_channel",
    "synap_diagnose",
    "synap_template_health",
    "synap_get_flow",
    "synap_get_home",
    "synap_read_board",
  ],
  /** Precise writes beyond `capture`. */
  data: [
    "synap_create_entity",
    "synap_update_entity",
    "synap_update_entities",
    "synap_delete_entity",
    "synap_create_document",
    "synap_update_document",
    "synap_request_upload",
    "synap_store_file",
    "synap_remember_fact",
    "synap_link_entities",
    "synap_attach_facet",
    "synap_detach_facet",
    "synap_update_facet",
    "synap_move_entities",
    "synap_organize_library",
  ],
  /** The rest of the session lifecycle. */
  sessions: [
    "synap_list_sessions",
    "synap_needs_you",
    "synap_get_work_graph",
    "synap_get_work_release",
    "synap_get_timeline",
    "synap_list_agents",
    "synap_evaluate_session",
    "synap_revert_session",
    "synap_rerun_session",
    "synap_continue_session",
    "synap_start_orchestrator",
    "synap_promote_session_to_playbook",
  ],
  /** Proposals and trust rules. */
  governance: [
    "synap_list_proposals",
    "synap_get_proposal",
    "synap_governance",
    "synap_revise_proposal",
    "synap_reject_proposal",
    "synap_request_deploy_approval",
    "synap_create_rule",
    "synap_update_rule",
    // Access P3: a refused key asks the person to widen it (one approval).
    // Listed here; callable by any key even unlisted (a refusal names it).
    "synap_request_access",
  ],
  /** Kinds, roles and who may see them. */
  schema: [
    "synap_define_kind",
    "synap_define_role",
    "synap_grant_profile_access",
    "synap_change_kind_scope",
    "synap_retire_field",
    "synap_declare_lifecycle",
    "synap_change_lifecycle_options",
  ],
  /** Spaces, projects and focus. */
  spaces: [
    "synap_set_workspace_focus",
    "synap_set_project_focus",
    "synap_list_workspaces",
    "synap_create_workspace",
    "synap_update_workspace",
    "synap_apply_package_update",
    "synap_update_space_brief",
    "synap_archive_workspace",
    "synap_retire_workspace",
    "synap_declare_workspace_source",
    "synap_list_projects",
    "synap_get_project",
    "synap_create_project",
    "synap_update_project",
    "synap_project_use_workspace",
    "synap_request_workspace_access",
    "synap_file_into_project",
    "synap_export_project_pack",
  ],
  /** Tracks: multi-stage work over time. */
  tracks: [
    "synap_start_stage_session",
    "synap_advance_track",
    "synap_set_track_status",
    "synap_reopen_track",
    "synap_convert_to_goal",
    "synap_set_track_participant",
    "synap_set_track_params",
    "synap_update_track",
    "synap_add_track_stage",
    "synap_list_workers",
    "synap_enable_worker",
    "synap_pause_worker",
    "synap_run_worker",
  ],
  /** Views, cells, playbooks and skills. */
  build: [
    "synap_create_view",
    "synap_list_views",
    "synap_find_surfaces",
    "synap_inspect_surface",
    "synap_create_surface",
    "synap_attach_surface",
    "synap_update_view_content",
    "synap_place_on_board",
    "synap_update_view",
    "synap_set_start_page",
    "synap_list_cells",
    // The old name of synap_list_cells (`tool-aliases.ts`), listed with it.
    "synap_list_widgets",
    "synap_create_cell",
    "synap_promote_cell_to_renderer",
    "synap_propose_app_from_playbook",
    "synap_list_playbooks",
    "synap_match_playbooks",
    "synap_create_playbook",
    "synap_update_playbook",
    "synap_run_playbook",
    "synap_create_skill",
    "synap_update_skill",
  ],
  /** Connected services, verbs and automations. */
  capabilities: [
    "synap_list_capabilities",
    "synap_list_installations",
    "synap_request_installation",
    "synap_run_capability",
    "synap_create_verb",
    "synap_list_automations",
    "synap_trigger_automation",
    "synap_create_automation",
  ],
  // Keyed by the ONE group list (`@synap-core/types/agents`): a group added or
  // dropped here and not there (or there and not here) does not compile.
} as const satisfies Record<McpToolGroupName, readonly string[]>;

export type ToolGroup = keyof typeof TOOL_GROUPS;
export const TOOL_GROUP_NAMES = Object.keys(TOOL_GROUPS) as ToolGroup[];

/**
 * What each group is FOR, in a few words — the line a model reads to pick one
 * (`synap_load_skill`'s description, `synap_orient`'s `yourTools`). Typed on
 * {@link ToolGroup}, so a new group cannot ship without its line.
 */
export const TOOL_GROUP_PURPOSES: Readonly<Record<ToolGroup, string>> = {
  read: "look things up beyond ask",
  data: "precise writes beyond capture",
  sessions: "the rest of the session lifecycle",
  governance: "proposals and trust rules",
  schema: "kinds, roles and who may see them",
  spaces: "spaces, projects and focus",
  tracks: "goals (tracks): multi-stage work over time",
  build: "views, cells, playbooks and skills",
  capabilities: "connected services, verbs and automations",
};

/** The namespace of a tool-group ref: `load_skill('tools:<group>')`. */
export const TOOL_GROUP_REF_PREFIX = "tools:";

/** `load_skill('tools:builder')` unlocks every group. */
export const BUILDER_REF = `${TOOL_GROUP_REF_PREFIX}builder`;

/** The `load_skill` ref that unlocks one group. */
export function toolGroupRef(group: ToolGroup | "builder"): string {
  return `${TOOL_GROUP_REF_PREFIX}${group}`;
}

/**
 * Seeded skills whose teaching USES a group's tools. Loading one unlocks the
 * groups it teaches, so an entry agent that reads "how to define a kind" can
 * then define one. Keyed by the skill's STEM (last path segment, no `.md`).
 */
const SKILL_STEM_GROUPS: Readonly<Record<string, readonly ToolGroup[]>> = {
  "focus-sessions": ["sessions"],
  "work-flow": ["sessions"],
  "hand-off": ["sessions", "read"],
  writes: ["data"],
  capture: ["data"],
  "multi-entity-capture": ["data"],
  linking: ["data", "read"],
  "linking-principle": ["data", "read"],
  "graph-gardening": ["data", "read"],
  reading: ["read"],
  diagnostics: ["read"],
  governance: ["governance"],
  "governance-rules": ["governance"],
  "from-intent": ["schema", "spaces"],
  "workspace-design": ["schema", "spaces"],
  "workspace-edges": ["spaces"],
  lenses: ["spaces"],
  scope: ["spaces"],
  automations: ["capabilities"],
  capabilities: ["capabilities"],
  "escalation-ladder": ["capabilities", "schema"],
  showing: ["build"],
  "document-embeds": ["build", "data"],
  // The libraries skill teaches find's libraries catalog and search_library.
  libraries: ["read"],
};

/**
 * Seeded skill PACKAGES whose every chapter teaches building: a ref INSIDE one
 * (`system/synap-ui/views`, `synap-app/overview`) unlocks its groups whatever
 * the chapter's stem. Keyed by the package directory (`skills/<package>/`), not
 * by stem, because a package's stems are ambiguous across packages: `skill`,
 * `overview`, `views`, `workspaces`, `governance`, `more` also name chapters of
 * `synap`, `synap-design`, `synap-market`… A stem key would unlock `build` for
 * `system/synap-design/skill` too. A BARE stem (`views`) carries no package, so
 * only the stem map above applies to it.
 *
 * synap-ui teaches views, bento, cells (`build`) over profiles and the flow it
 * reads first (`synap_list_profiles`, `synap_get_flow`: `read`); synap-app
 * teaches the same pod-native build before a separate app, and `flow.of`;
 * surfaces teaches the same build (find what an object carries, pick the
 * body, anchor it) over the same reads.
 */
const SKILL_PACKAGE_GROUPS: Readonly<Record<string, readonly ToolGroup[]>> = {
  surfaces: ["build", "read"],
  "synap-ui": ["build", "read"],
  "synap-app": ["build", "read"],
};

function refSegments(ref: string): string[] {
  return ref.trim().replace(/\.md$/i, "").toLowerCase().split("/");
}

function stemOf(ref: string): string {
  const parts = refSegments(ref);
  return parts[parts.length - 1] ?? "";
}

/** The package a ref names (`system/<pkg>/<stem>` or `<pkg>/<stem>`), else null. */
function packageOf(ref: string): string | null {
  const parts = refSegments(ref);
  if (parts.length === 3 && parts[0] === "system") return parts[1] ?? null;
  if (parts.length === 2) return parts[0] ?? null;
  return null;
}

/** Is `ref` in the tool-group namespace (`tools:…`), valid or not? */
export function isToolGroupRef(ref: string): boolean {
  return ref.trim().toLowerCase().startsWith(TOOL_GROUP_REF_PREFIX);
}

/**
 * The groups a `tools:` ref names, or `null` when the name after the prefix is
 * not a group (the caller says so instead of unlocking nothing silently).
 */
export function parseToolGroupRef(ref: string): ToolGroup[] | null {
  const name = ref
    .trim()
    .toLowerCase()
    .slice(TOOL_GROUP_REF_PREFIX.length)
    .trim();
  if (`${TOOL_GROUP_REF_PREFIX}${name}` === BUILDER_REF) {
    return [...TOOL_GROUP_NAMES];
  }
  return (TOOL_GROUP_NAMES as string[]).includes(name)
    ? [name as ToolGroup]
    : null;
}

/** The groups a `load_skill(ref)` unlocks. `[]` = none. */
export function groupsForLoadSkillRef(ref: string): ToolGroup[] {
  if (isToolGroupRef(ref)) return parseToolGroupRef(ref) ?? [];
  // Own keys only: a ref is agent input, and `constructor` is on every object.
  const own = (
    map: Readonly<Record<string, readonly ToolGroup[]>>,
    key: string | null
  ) => (key !== null && Object.hasOwn(map, key) ? map[key]! : []);
  return [
    ...new Set([
      ...own(SKILL_STEM_GROUPS, stemOf(ref)),
      ...own(SKILL_PACKAGE_GROUPS, packageOf(ref)),
    ]),
  ];
}

/** The skill stems that unlock a group (test seam: every key is a real skill). */
export const SKILL_STEMS_THAT_UNLOCK = Object.keys(SKILL_STEM_GROUPS);

/** The skill packages whose every chapter unlocks a group (test seam: every key is a real package). */
export const SKILL_PACKAGES_THAT_UNLOCK = Object.keys(SKILL_PACKAGE_GROUPS);

export interface KeyToolAccess {
  profile: ApiKeyToolProfile | null;
  /** Groups unlocked on the key (`api_keys.tool_groups`). */
  groups: readonly string[];
}

/**
 * The tool names a key lists, or `null` for "every tool" (legacy NULL and
 * `builder`). Unknown group strings in storage are ignored, never widened.
 */
export function visibleToolNames(access: KeyToolAccess): Set<string> | null {
  if (access.profile !== "entry") return null;
  const names = new Set<string>(ENTRY_TOOLS);
  for (const g of access.groups) {
    const tools = (TOOL_GROUPS as Record<string, readonly string[]>)[g];
    if (!tools) continue;
    for (const t of tools) names.add(t);
  }
  return names;
}

/** Filter an advertised tool list down to what the key lists. */
export function filterToolsForAccess<T extends { name: string }>(
  toolDefs: T[],
  access: KeyToolAccess
): T[] {
  const visible = visibleToolNames(access);
  return visible ? toolDefs.filter((t) => visible.has(t.name)) : toolDefs;
}
