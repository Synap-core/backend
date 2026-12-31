/**
 * PackageDefinition — Unified workspace provisioning from ONE JSON config.
 *
 * Composes all existing definition types (workspace, capabilities, automations,
 * playbooks, loops, agents, channels) into a single declarative format. The
 * `applyPackageDefinition` function orchestrates provisioning in dependency order
 * without duplicating any existing logic — it delegates to the canonical
 * createWorkspaceFromDefinition, capabilities/apply, loops/apply, etc.
 *
 * This is the COMPOSITION layer, not a replacement. Individual endpoints remain
 * for fine-grained operations. Templates use PackageDefinition.
 */

import type { RecordClause } from "@synap-core/types/automations";
import type { GuidanceDeclaration } from "@synap-core/types/guidance";
import type { WorkspaceDefinitionInput } from "./create-workspace-from-definition.js";
import type {
  WorkspaceSpaceBrief,
  WorkspaceSpaceBriefCollectTarget,
  WorkspaceSpaceBriefExpertise,
  WorkspaceSpaceTemplateRule,
} from "../schema/workspaces.js";
import type { PackageCellRendererType } from "../schema/widget-definitions.js";

// ─── Package-level metadata ──────────────────────────────────────────────────

export interface PackageMeta {
  slug: string;
  icon?: string;
  color?: string;
  tags?: string[];
  /** CP marketplace tier requirement (null = free) */
  requiredTier?: string | null;
  isPublic?: boolean;
  version?: string;
}

// ─── Capability installation ─────────────────────────────────────────────────

export interface PackageCapability {
  /** Template key to install (matches capability template key) */
  templateKey: string;
  /** Override default params with {{var}} interpolation */
  params?: Record<string, string>;
  /** Installation mode: "apply" (create+update) or "install" (create only) */
  mode?: "apply" | "install";
}

// ─── Automation seeding ──────────────────────────────────────────────────────

export interface PackageAutomation {
  name: string;
  description?: string;
  trigger: {
    type: "event" | "cron" | "webhook" | "manual";
    eventPattern?: string;
    cron?: string;
    filters?: Record<string, unknown>;
    record?: RecordClause;
  };
  flow?: {
    nodes: Array<Record<string, unknown>>;
    edges: Array<Record<string, unknown>>;
  };
  status?: "draft" | "active" | "paused";
  /** Wait before activating (ms). Default 0 = active immediately. */
  activateDelayMs?: number;
}

// ─── Playbook seeding ────────────────────────────────────────────────────────

export interface PackagePlaybook {
  name: string;
  description?: string;
  goalTemplate: string;
  params?: Array<{
    name: string;
    type: "text" | "number" | "entity" | "choice" | "boolean";
    label?: string;
    required?: boolean;
    defaultValue?: unknown;
  }>;
  executor?: "is-agent" | "external-agent" | "hybrid" | "generate";
  /**
   * The stored `{kind, ...}` object (jsonb). Was typed as the bare kind string,
   * which the exporter emitted — and which no apply door's schema accepts.
   */
  inputStrategy?: Record<string, unknown>;
  channelSpec?: {
    type: "GROUP" | "AGENT_COLLAB" | "THREAD";
    members?: string[];
    aiReactionMode?: "on_mention" | "always" | "never";
  };
  schedule?: { cron: string } | null;
  grants?: string[]; // tool/skill keys
  /**
   * The entity kind this playbook operates over, persisted to
   * `playbooks.subject_profile` — makes it matchable by `playbooks.matchForEntity`.
   */
  subjectProfile?: { profileSlug: string; filter?: Record<string, unknown> };
  status?: "draft" | "active" | "paused";
  /**
   * `session` (default) | `project` — a PROJECT method runs as a track across
   * its `stages`. Authored by grants.yaml; the doors used to strip it. Shape
   * validated by the ONE playbook definition schema at every apply door
   * (@synap/api schemas/playbook-definition.ts).
   */
  scope?: "session" | "project";
  /** Ordered stages (`{key, name, category, domain?, ...}`), validated at apply. */
  stages?: Array<Record<string, unknown>>;
  /** Binary acceptance criteria, validated at apply. */
  criteria?: Array<Record<string, unknown>>;
  /**
   * The rules this playbook follows: refs by kind or skill slug, never ids
   * (`@synap-core/types/guidance`), validated at apply by the ONE playbook
   * definition schema. Portable across pods as written.
   */
  guidance?: GuidanceDeclaration[];
  expectedOutputs?: Array<Record<string, unknown>>;
  /** Free-form → `playbooks.metadata` (never a `marketSource` link). */
  metadata?: Record<string, unknown>;
  /** Its own page: `cell:<slug>:<key>` of one of this package's `cells[]`. */
  page?: string;
}

// ─── Loop seeding ──────────────────────────────────────────────────────────

export interface PackageLoop {
  name: string;
  description?: string;
  trigger: {
    type: "cron" | "event" | "manual";
    cron?: string;
    eventType?: string;
  };
  playbookRef: string; // references PackagePlaybook.name
  params?: Record<string, string>;
}

// ─── The space brief (stored at `workspace.settings.onboarding`) ─────────────
//
// ONE type: `SpaceBrief` in `@synap-core/types/space-brief` (the database side
// calls it `WorkspaceSpaceBrief`, an alias). The names below are ALIASES kept
// so existing importers compile; they are not a second declaration.
//
// The interview fields (goal / collect / openingQuestions / doneWhen) are the
// brief's ONBOARDING MODE, read by the shared `onboard` skill; purpose /
// anchors / rules / fetch are its steady state, read by every agent.

/** @deprecated alias — use `WorkspaceSpaceBriefCollectTarget`. */
export type OnboardingCollectTarget = WorkspaceSpaceBriefCollectTarget;
/** @deprecated alias — use `WorkspaceSpaceBriefExpertise`. */
export type OnboardingExpertise = WorkspaceSpaceBriefExpertise;
/** @deprecated alias — use `WorkspaceSpaceBrief`. */
export type OnboardingSpec = WorkspaceSpaceBrief;

// ─── Template-composition dependencies ───────────────────────────────────────
//
// A dependency this package declares on ANOTHER template/package. The install
// resolver (`POST /api/hub/packages/apply` → `resolvePackageDependencies`) reads
// these to build the pod's template graph: every dependency is ensured present
// before this package is applied — missing built-in `workspace` templates install
// first (topologically) — and a `compose` dependency LAYERS this package's schema
// additively onto the dependency's workspace instead of creating a second
// workspace. Mirrors `TemplateDependency` in @synap-core/workspace-templates
// VERBATIM so the wire shape never drifts.

// The accepted-on-the-wire dependency vocabulary — locked to the CP's
// `POST /api/packages` `dependencies[].kind` enum (CP `PACKAGE_TYPES`
// = workspace/capability/skill/workflow/view/cell, PLUS legacy `automation`
// which the CP keeps for back-compat with stored deps published before the
// automation→workflow rename). This union, the hub Zod enum
// (`rest/packages.ts`), and the tRPC `createFromDefinition` Zod enum
// (`routers/workspaces.ts`) MUST stay EXACTLY these 7 literals in lockstep
// with the CP — no more, no less.
//
// What `resolvePackageDependencies` DOES with each:
//   - `workspace`  → resolve+install (compose/require) via the workspace path.
//   - `capability` → resolve+install via `createCapabilityFromDefinition`.
//   - `cell`       → resolve+install via `applyMarketInstall({kind:'cell'})`
//                    → `defineCell` (pod-wide, idempotent).
//   - `automation` / `skill` / `workflow` / `view` → ACCEPTED but surfaced as
//     `required-absent` (non-fatal): the pod has no standalone by-slug catalog
//     sync + applier for these yet. When one grows on the pod, move it out of
//     the catch-all into its own install branch — the enum already permits it.
export type PackageDependencyKind =
  | "workspace"
  | "capability"
  | "skill"
  | "workflow"
  | "view"
  | "cell"
  | "automation";
export type PackageDependencyRelation = "compose" | "require";

export interface TemplateDependency {
  /** Slug of the template/package this one depends on. */
  slug: string;
  /**
   * What the dependency is. Default `'workspace'`. Only `'workspace'`
   * dependencies can be `compose`d; `'capability'`/`'cell'`/`'automation'` are
   * always `require`d present without merging.
   */
  kind?: PackageDependencyKind;
  /**
   * How this template relates to the dependency:
   * - `'compose'`: this template is an OVERLAY on the dependency's workspace.
   *   The base is installed first if absent, then this template's profiles /
   *   roles / relations / views are applied ADDITIVELY onto the base workspace
   *   — no separate workspace is created for this template.
   * - `'require'` (default): the dependency must be present on the pod as its
   *   own artifact, but this template does not merge into it.
   */
  relation?: PackageDependencyRelation;
  /** Short human reason shown in the install-time "this also installs…" prompt. */
  reason?: string;
}

// ─── The unified definition ──────────────────────────────────────────────────

export interface PackageDefinition {
  /** CP marketplace metadata (optional — only needed for marketplace templates) */
  _meta?: PackageMeta;

  // ── Core: workspace (existing WorkspaceDefinitionInput) ──────────────────
  workspaceName?: string;
  /** Names this template gave its space before (`template-item-name.ts`). */
  formerWorkspaceNames?: string[];
  /** Names this template gave the Home bento before. */
  formerBentoNames?: string[];
  /** What an overlay overrides on its base (`template-overrides.ts`). */
  overrides?: WorkspaceDefinitionInput["overrides"];
  /** Its items in other languages (`template-labels.ts`). */
  labels?: WorkspaceDefinitionInput["labels"];
  /** Names of the items this template no longer ships. */
  removedItems?: { playbooks?: string[]; views?: string[] };
  description?: string;
  // workspacePurpose removed — redundant with workspace_type, fixed enums are bad engineering
  workspaceSubtype?: string;
  workspaceVisibility?: WorkspaceDefinitionInput["workspaceVisibility"];
  workspaceCapabilities?: string[];
  icon?: string;
  color?: string;

  /** Entity profiles with propertyDefs */
  profiles?: WorkspaceDefinitionInput["profiles"];
  /** Views: table, kanban, calendar, bento, graph, etc. */
  views?: WorkspaceDefinitionInput["views"];
  /** Seed entities created on provisioning */
  suggestedEntities?: WorkspaceDefinitionInput["suggestedEntities"];
  /** Relations between seed entities */
  suggestedRelations?: WorkspaceDefinitionInput["suggestedRelations"];
  /** Entity card display templates */
  displayTemplates?: WorkspaceDefinitionInput["displayTemplates"];
  /** Schema-level profile-to-profile links */
  entityLinks?: WorkspaceDefinitionInput["entityLinks"];
  /** Home bento dashboard layout */
  bentoLayout?: WorkspaceDefinitionInput["bentoLayout"];
  /** Per-profile entity detail bento layouts */
  profileEntityBentoTemplates?: WorkspaceDefinitionInput["profileEntityBentoTemplates"];
  /** Sidebar layout: apps, profiles, sections */
  layoutConfig?: WorkspaceDefinitionInput["layoutConfig"];
  /** Workspace composition: import from other workspaces */
  extends?: WorkspaceDefinitionInput["extends"];

  // ── New layers (not in WorkspaceDefinitionInput today) ───────────────────
  /** Capabilities to install (tools, skills, vault secrets) */
  capabilities?: PackageCapability[];
  /** Automations to seed */
  automations?: PackageAutomation[];
  /** Playbooks to seed */
  playbooks?: PackagePlaybook[];
  /** Loops to seed (playbook + trigger bundles) */
  loops?: PackageLoop[];
  /**
   * Per-workspace onboarding context (the dynamic "what this workspace needs"
   * the shared `onboard` skill reads). Written to workspace.settings.onboarding.
   */
  onboarding?: WorkspaceSpaceBrief;
  /**
   * Rules this template installs in its space — applied by
   * `applyPackagePostWorkspace` through the ONE rule door
   * (`createRuleGoverned`), each row stamped `metadata.rule.seed` so the
   * reconcile can tell a template rule the user edited from one they did not.
   * The brief lists them as refs (`onboarding.rules`), never their bodies.
   */
  rules?: WorkspaceSpaceTemplateRule[];
  /**
   * Personalities this template brings (founder, 26 Dec 2026, option A):
   * written POD-WIDE by a marketplace install that a person clicked or
   * approved, the approval card showing each one's full words; an install by a
   * key alone never writes one. A slug the pod already holds (a person's, a
   * pod-wide one, an archived one) is left as it is and reported on the
   * install. Applied by `installPackagePersonalities`
   * (`services/personalities/personalities.ts`), never by layer 2.
   */
  personalities?: PackagePersonality[];
  /**
   * Template-composition dependencies — other templates this package needs. The
   * install resolver installs missing built-in `workspace` dependencies first
   * and, for a `compose` dependency, layers this package additively onto the
   * dependency's workspace. See {@link TemplateDependency}.
   */
  dependencies?: TemplateDependency[];
  /**
   * Inline Cards (view-renderer / frame cells) authored in this workspace's
   * Cell Studio. Shape mirrors the CP `packageDefinitionSchema.cells[]` slot
   * (`synap-control-plane-api/src/routes/packages.ts`) and the pod's own
   * `PackageApplySchema.cells[]` (`routers/hub-protocol/rest/packages.ts`)
   * field-for-field, so a round-tripped export validates against both without
   * a translation step. Applied by `applyPackagePostWorkspace` through the
   * shared `installCellFromDefinition` → `defineCell` door.
   */
  cells?: PackageCellDef[];
  /**
   * Engagement UI for a Project minted by suite install (P2 "project as a place").
   * Applied into `projects.settings.layout` — same descriptor vocabulary as
   * workspace `layoutConfig` (primarySurface, sidebarItems, …). NOT a seventh
   * PACKAGE_TYPE. Browser ProjectDetail reads it; Relay ignores workbench layout.
   */
  projectSurface?: WorkspaceDefinitionInput["layoutConfig"];
}

// ─── Personalities ────────────────────────────────────────────────────────

/**
 * A personality a package carries: the fields of a person's own write
 * (`PersonalityUpsertInputSchema`, `services/personalities/personalities.ts`)
 * that travel between pods — its slug, its name, its words and the skills
 * (and rules) it loads by slug. Ids (`contextRefs`) are pod-local and stay
 * out. Parsed by `PackagePersonalitySchema`, a `pick` of that same schema.
 */
export interface PackagePersonality {
  slug: string;
  name: string;
  /** Its words: what the turn's prompt wears. */
  instructions?: string;
  /** Skill (and rule) slugs it loads. */
  skills?: string[];
}

// ─── Card (frame-cell) definitions ────────────────────────────────────────

/**
 * A Card authored in Cell Studio, as carried inline on a `PackageDefinition`.
 * Field-for-field parity with the CP/pod `cells[]` zod slots — see the
 * `cells` field doc above for why this must not drift from them.
 */
export interface PackageCellDef {
  key: string;
  name: string;
  /** Raw ESM source (`widget_definitions.renderer_source`). */
  code: string;
  /**
   * Rendering MECHANISM — `"frame"` (sandboxed ESM React cell), `"iframe"`
   * (raw HTML document) or `"mcp-app"` (a self-contained HTML document for
   * outside MCP-Apps hosts) — `PACKAGE_CELL_RENDERER_TYPES`. Needs a slot for the SAME reason `viewTypes` and
   * `contentKind` do: without one the field is stripped, `defineCell` applies
   * its default `"frame"` on install, and an HTML Card round-trips into an ESM
   * React cell that fails to mount — silently, at every hop.
   *
   * `"builtin"` is deliberately absent: a builtin renderer is HOST code, not
   * anything a package can carry. `"native"` is absent by construction
   * everywhere (NATIVE_RENDERER_REJECTED).
   */
  rendererType?: PackageCellRendererType;
  deps?: Record<string, string>;
  defaultSize?: { w: number; h: number };
  /**
   * Minimum grid footprint (`widget_definitions.min_size`). Needs a slot for the
   * same reason `viewTypes` / `contentKind` / `rendererType` do: without one the
   * field is stripped, and an authored Card round-trips without its floor — it
   * can then be placed in a grid too small for it to render anything.
   */
  minSize?: { w: number; h: number };
  configSchema?: Record<string, unknown>;
  /** View types this cell can render — see `widget_definitions.view_renderer_view_types`. */
  viewTypes?: string[];
  /**
   * Sandboxed-frame egress allowlist: the origins a person allowed, either when
   * they installed the cell's package or when they saved the Card themselves
   * (`widgetDefinitions.upsert`, never from an agent or a key). An export
   * carries it as a declaration only: whoever installs the package is asked
   * again.
   */
  externalHosts?: string[];
  /** Renderer slot (`ContentKind`) this cell fills. */
  contentKind?: string;
  /**
   * How a host presents it (`content`, `control`, or `page`: the cell IS the
   * page of the record it is placed for). A template cell that is a kind's
   * page declares `page`.
   */
  presentation?: "content" | "control" | "page";
}
