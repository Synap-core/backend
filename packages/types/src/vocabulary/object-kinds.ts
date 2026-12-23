/**
 * Object KINDS — THE single source of truth for object IDENTITY.
 *
 * This is the DATA half of `@synap-core/object-registry`, relocated here so
 * that ONE table serves both repos. The backend cannot import a synap-app
 * workspace package, and the two used to be kept in step by a drift test — a
 * fork waiting to happen (and it happened once: `focus_session` was "Focus
 * session" here and "Session" there). `@synap-core/object-registry` now
 * RE-EXPORTS everything below, so its ~41 importers are unaffected; the React
 * renderers (`react.tsx`) and altitude helpers (`altitudes.tsx`) stay there
 * because they are UI-coupled.
 *
 * It answers, for ANY object kind:
 *
 * (entity of any profile, view, document, channel, project, session, workspace,
 * cell, or a system capability — skill, automation, playbook,
 * capability, command, tool, agent — plus proposals/notifications):
 *
 *   • what ICON represents this kind?   (a Lucide icon NAME, resolved lazily)
 *   • what COLOR does it read as?        (a `--synap-identity-*` TOKEN, never hex)
 *   • what LABEL do we call it?          (singular + plural)
 *   • (dense chips) what GLYPH?          (an optional compact char)
 *
 * This REPLACES the ~14 hand-rolled `kind → icon/color/label` maps that had
 * drifted across chips, mention menus, context pills, capture, badges and
 * per-app copies (e.g. `person` was cyan in a card but teal in a graph). It is
 * a zero-dependency DATA leaf so every surface — however light — can import it
 * without pulling React or the heavy entity-card stack. React renderers live in
 * the `@synap-core/object-registry/react` entry.
 *
 * Identity is resolved as: a STATIC default for the kind, OVERLAID by the
 * object's own profile `uiHints` when available — so a surface holding only a
 * bare `type: string` and a surface holding the full profile resolve to the
 * SAME answer (`resolveObjectIdentity`). User-defined profiles, which have
 * identity ONLY via `uiHints`, are therefore first-class.
 */

import type { Locale } from "../i18n/locale.js";
import { catalogLocaleOf, sentences, translatedWord } from "./translate.js";

// ─── Taxonomy ────────────────────────────────────────────────────────────────

/**
 * The category an object kind belongs to. Orthogonal to the entity PROFILE:
 * every entity profile (task/person/deal/…) is `category: "entity"`; the other
 * categories are the non-entity object families the UI also renders.
 */
export type ObjectCategory =
  | "entity"
  | "view"
  /** Retired (23 Nov 2026): no kind carries it; `widget` resolves to `cell`. */
  | "widget"
  | "cell"
  | "channel"
  | "document"
  | "project"
  | "session"
  | "workspace"
  | "skill"
  | "personality"
  | "automation"
  | "playbook"
  | "capability"
  | "command"
  | "tool"
  | "application"
  | "issuer"
  | "agent"
  | "proposal"
  | "notification"
  | "package"
  | "run"
  | "source"
  | "participant";

/** One canonical identity entry. Colors are TOKENS, icons are NAMES. */
export interface ObjectKindDef {
  /** The kind key — a profile slug ("task", "person", <custom>) or a category-name ("view"). */
  kind: string;
  category: ObjectCategory;
  /** Lucide icon NAME (PascalCase or kebab both resolve) — never a bound component. */
  icon: string;
  /** A `--synap-identity-*` token (or `--synap-ai` for agents), wrapped in `var()`. Never hex. */
  color: string;
  label: string;
  labelPlural: string;
  /**
   * The English words this kind was CALLED before a rename (singular and
   * plural). Never shown: read only to recognise durable stored text that
   * still spells the old word (a proposal summary filed before the rename,
   * `resolveFormerObjectNouns`).
   */
  formerLabels?: readonly string[];
  /** Optional compact char for the densest inline chips (fallback when no icon fits). */
  glyph?: string;
}

/** How many categorical identity hues exist (`--synap-identity-1..N`, themed). */
export const IDENTITY_SLOT_COUNT = 12;
type IdentitySlot = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12;
/** The identity-scale tokens (12 earthy categorical hues, themed dark+light). */
const ID = (n: IdentitySlot) => `var(--synap-identity-${n})`;
/** AI/agent is ALWAYS `--synap-ai` (the logo yellow) — never a categorical identity hue. */
const AI = "var(--synap-ai)";
/** Neutral fallback for unknown/untyped objects. */
export const FALLBACK_COLOR = "var(--synap-muted)";
export const FALLBACK_ICON = "Box";
/** The glyph for a kind the registry gives none — one mark, never a per-surface choice. */
export const FALLBACK_GLYPH = "◆";

/**
 * Deterministic kind → identity slot (1..N). The SAME pattern the chat identity
 * palette uses for people (`identitySlotForId`): a stable string hash into the
 * categorical scale. So any kind WITHOUT a hand-assigned semantic hue — a custom
 * profile, a system kind we haven't curated — still gets a consistent, distinct
 * color instead of collapsing to neutral grey. Same kind → same color, always.
 */
export function identitySlotForKind(kind: string): number {
  let h = 0;
  for (let i = 0; i < kind.length; i++) h = (h * 31 + kind.charCodeAt(i)) >>> 0;
  return (h % IDENTITY_SLOT_COUNT) + 1;
}
/** A `--synap-identity-N` token for slot n, wrapped in `var()` (n clamped to the valid range). */
export const identityToken = (n: number): string =>
  `var(--synap-identity-${((Math.abs(Math.trunc(n)) - 1) % IDENTITY_SLOT_COUNT) + 1})`;

// ─── The registry ────────────────────────────────────────────────────────────

/**
 * Seeded from the union of the former sources (ENTITY_CONFIG icons/labels +
 * entity-accent identity tokens + the composer's system-kind maps). Color tokens
 * mirror the CANONICAL `entity-accent` choices (the token source), NOT the old
 * hex `ENTITY_CONFIG` — so this registry ends the person-cyan-vs-teal split.
 */
const OBJECT_KIND_ROWS = {
  // ── Entity profiles (category: entity) ──
  task: {
    kind: "task",
    category: "entity",
    icon: "CheckSquare",
    color: ID(1),
    label: "Task",
    labelPlural: "Tasks",
    glyph: "☐",
  },
  note: {
    kind: "note",
    category: "entity",
    icon: "FileText",
    color: ID(4),
    label: "Note",
    labelPlural: "Notes",
    glyph: "▤",
  },
  person: {
    kind: "person",
    category: "entity",
    icon: "User",
    color: ID(2),
    label: "Person",
    labelPlural: "People",
  },
  contact: {
    kind: "contact",
    category: "entity",
    icon: "UserCheck",
    color: ID(3),
    label: "Contact",
    labelPlural: "Contacts",
  },
  company: {
    kind: "company",
    category: "entity",
    icon: "Building2",
    color: ID(6),
    label: "Company",
    labelPlural: "Companies",
  },
  deal: {
    kind: "deal",
    category: "entity",
    icon: "TrendingUp",
    color: ID(7),
    label: "Deal",
    labelPlural: "Deals",
  },
  // `client` is a ROLE/facet, not a primary kind — but legacy views color it, so
  // it keeps an identity entry (matching the former entity-accent `identity-4`).
  client: {
    kind: "client",
    category: "entity",
    icon: "Handshake",
    color: ID(4),
    label: "Client",
    labelPlural: "Clients",
  },
  event: {
    kind: "event",
    category: "entity",
    icon: "Calendar",
    color: ID(3),
    label: "Event",
    labelPlural: "Events",
  },
  meeting: {
    kind: "meeting",
    category: "entity",
    icon: "Calendar",
    color: ID(3),
    label: "Meeting",
    labelPlural: "Meetings",
  },
  file: {
    kind: "file",
    category: "entity",
    icon: "Image",
    color: ID(10),
    label: "File",
    labelPlural: "Files",
  },
  code: {
    kind: "code",
    category: "entity",
    icon: "Code",
    color: ID(11),
    label: "Code",
    labelPlural: "Code",
    glyph: "⟨⟩",
  },
  bookmark: {
    kind: "bookmark",
    category: "entity",
    icon: "Bookmark",
    color: ID(12),
    label: "Bookmark",
    labelPlural: "Bookmarks",
  },
  website: {
    kind: "website",
    category: "entity",
    icon: "Globe",
    color: ID(9),
    label: "Website",
    labelPlural: "Websites",
  },
  article: {
    kind: "article",
    category: "entity",
    icon: "Newspaper",
    color: ID(8),
    label: "Article",
    labelPlural: "Articles",
  },
  // `decision` and `report` are profiles agents produce as session outputs. They
  // had no entry, so every surface showed the neutral `Box` and a terminal
  // client kept its own kind → glyph map. Colour = the hash slot the fallback
  // already gave them, so nothing on screen changes hue.
  decision: {
    kind: "decision",
    category: "entity",
    icon: "Scale",
    color: identityToken(identitySlotForKind("decision")),
    label: "Decision",
    labelPlural: "Decisions",
    glyph: "◇",
  },
  report: {
    kind: "report",
    category: "entity",
    icon: "ClipboardList",
    color: identityToken(identitySlotForKind("report")),
    label: "Report",
    labelPlural: "Reports",
    glyph: "▤",
  },
  capture: {
    kind: "capture",
    category: "entity",
    icon: "Camera",
    color: ID(1),
    label: "Capture",
    labelPlural: "Captures",
  },
  idea: {
    kind: "idea",
    category: "entity",
    icon: "Lightbulb",
    color: ID(4),
    label: "Idea",
    labelPlural: "Ideas",
  },

  // ── Non-entity object families ──
  entity: {
    kind: "entity",
    category: "entity",
    icon: "FileText",
    color: FALLBACK_COLOR,
    label: "Entity",
    labelPlural: "Entities",
  },
  view: {
    kind: "view",
    category: "view",
    icon: "LayoutGrid",
    color: ID(2),
    label: "View",
    labelPlural: "Views",
    glyph: "◰",
  },
  /* The made UI block is a Cell, for users and agents alike (founder decision,
     23 Nov 2026: "Cell everywhere"; "card" is only a renderer slot). It
     replaced "Card" (D3, 31 Oct 2026) and the retired `widget` kind, which now
     resolves here through `OBJECT_KIND_ALIASES` (`widget` → `cell`). Fixing
     the word at this one door fixes every surface at once — which is exactly
     why a local label map at a call site is forbidden. */
  cell: {
    kind: "cell",
    category: "cell",
    icon: "SquareDashedBottomCode",
    color: ID(5),
    label: "Cell",
    labelPlural: "Cells",
    // Stored text filed before the rename says "Card" or "Widget".
    formerLabels: ["Card", "Cards", "Widget", "Widgets"],
    glyph: "⊞",
  },
  document: {
    kind: "document",
    category: "document",
    icon: "FileText",
    color: ID(4),
    label: "Document",
    labelPlural: "Documents",
    glyph: "▤",
  },
  channel: {
    kind: "channel",
    category: "channel",
    icon: "MessageSquare",
    color: ID(2),
    label: "Channel",
    labelPlural: "Channels",
    glyph: "#",
  },
  project: {
    kind: "project",
    category: "project",
    icon: "FolderKanban",
    color: ID(5),
    label: "Project",
    labelPlural: "Projects",
    glyph: "◈",
  },
  // A GOAL pursued inside one project (`project_tracks`, 0272). The USER word
  // is "Goal" (founder decision 89d53f13, 2026-10-23); the kind token, the
  // table and every tool stem stay `track`. Same hue as its project: a goal is
  // read as a lane OF the project, never beside it.
  track: {
    kind: "track",
    category: "project",
    icon: "Route",
    color: ID(5),
    label: "Goal",
    labelPlural: "Goals",
  },
  // One stretch of a track (`project_tracks.stages[]`, the `stage` key on a
  // track-filed session). The USER word is "Step" — `skills/synap/concepts.md`
  // is the glossary, and a drift tripwire holds the two together. Same hue and
  // icon family as its track: a step is read as a segment OF the track.
  stage: {
    kind: "stage",
    category: "project",
    icon: "Route",
    color: ID(5),
    label: "Step",
    labelPlural: "Steps",
  },
  // The user word is "Session" ("Session", feminine in French; founder, 23 Dec
  // 2026, replacing "Job"); `session` is also the kind token, table, API param
  // and MCP tool stem.
  session: {
    kind: "session",
    category: "session",
    icon: "Rss",
    color: ID(11),
    label: "Session",
    labelPlural: "Sessions",
    // Stored text filed before 23 Dec 2026 says "Job" (founder G1, 30 Oct 2026).
    formerLabels: ["Job", "Jobs"],
  },
  workspace: {
    kind: "workspace",
    category: "workspace",
    icon: "LayoutDashboard",
    color: ID(6),
    // Founder N1 (2026-09-27): the user word is "Space"; `workspace` stays the
    // kind token, table, API param and MCP tool stem.
    label: "Space",
    labelPlural: "Spaces",
  },

  // ── System capabilities (the `/` universe) — spread across the wider palette ──
  // Concept glossary (`skills/synap/concepts.md` → Tools, founder D2): skill,
  // capability and tool are three DB kinds but ONE user word, "Tool". A detail
  // page still names the kind — through `resolveToolKindLabel`, never here.
  // A `skills` row of kind `instruction` is NOT a Tool (founder, 10–11 Dec
  // 2026): it is a Skill, Know-how's (`instruction_skill` below). Name a row
  // through `skillObjectKind` (`@synap-core/types/skill-rule`), never by
  // its table.
  skill: {
    kind: "skill",
    category: "skill",
    icon: "GraduationCap",
    color: ID(9),
    label: "Tool",
    labelPlural: "Tools",
  },
  // Know-how's three objects (founder, 10–11 Dec 2026): what the work is
  // told. An instruction skill (a `skills` row of kind `instruction` that is
  // not a rule) is a "Skill": know-how an agent loads when the work calls for
  // it, which runs nothing. A rule is a `skills` row too (`isRuleSkill`):
  // the always / never every agent is held to, never an automation's word.
  // A personality is a `personalities` row: a way of working any agent can
  // take on, which never changes access.
  instruction_skill: {
    kind: "instruction_skill",
    category: "skill",
    icon: "GraduationCap",
    color: ID(9),
    label: "Skill",
    labelPlural: "Skills",
  },
  rule: {
    kind: "rule",
    category: "skill",
    icon: "ListChecks",
    color: ID(9),
    label: "Rule",
    labelPlural: "Rules",
  },
  personality: {
    kind: "personality",
    category: "personality",
    icon: "VenetianMask",
    color: ID(9),
    label: "Personality",
    labelPlural: "Personalities",
  },
  // The user word is "Automation" (concepts.md, founder D2, 2026-10-31): something
  // that runs by itself, on a schedule or an event. "Rule" is a skill rule (the
  // `rule` noun, `OBJECT_NOUNS`), and NOT the governance "Approvals" rules.
  automation: {
    kind: "automation",
    category: "automation",
    icon: "Zap",
    color: ID(7),
    label: "Automation",
    labelPlural: "Automations",
    glyph: "⚡",
  },
  // The user word is "Playbook" (founder, 23 Dec 2026, replacing "Process",
  // D1 of 16 Nov 2026). "Template" now names only the space package
  // (`resolvePackageNoun`, "Space template"). A goal's method says WHICH
  // playbook through `resolveTemplateNoun(scope)` ("Goal playbook").
  playbook: {
    kind: "playbook",
    category: "playbook",
    icon: "BookOpen",
    color: ID(8),
    label: "Playbook",
    labelPlural: "Playbooks",
    // Stored summaries filed before D1 say "Template" ("Update Template"),
    // "Work/Goal template"; those filed between D1 and 23 Dec 2026 say "Process".
    formerLabels: [
      "Template",
      "Templates",
      "Work template",
      "Goal template",
      "Process",
      "Processes",
    ],
  },
  // Concept glossary (`skills/synap/concepts.md` → Tools, founder D2): skill,
  // capability and tool are three DB kinds but ONE user word, "Tool". A detail
  // page still names the kind — through `resolveToolKindLabel`, never here.
  capability: {
    kind: "capability",
    category: "capability",
    icon: "Boxes",
    color: ID(10),
    label: "Tool",
    labelPlural: "Tools",
  },
  command: {
    kind: "command",
    category: "command",
    icon: "TerminalSquare",
    color: ID(1),
    label: "Command",
    labelPlural: "Commands",
  },
  tool: {
    kind: "tool",
    category: "tool",
    icon: "Wrench",
    color: ID(12),
    label: "Tool",
    labelPlural: "Tools",
  },
  // A NEED (0426, founder decisions D2 and D3): a seat a provider fills once
  // per space ("Code host", "Payments"). Its own word, "Need", never "Role"
  // (which already means four things). Category `tool`: a tool fills it.
  need: {
    kind: "need",
    category: "tool",
    icon: "Puzzle",
    color: ID(12),
    label: "Need",
    labelPlural: "Needs",
  },
  // An Application (App Connect v1) — an app that REACHES the pod with a grant.
  // NOT `category: "tool"`: a tool is what the pod USES (outbound); an
  // application is what USES the pod (inbound). The user word is "Connected app"
  // (founder D3, 2026-10-31): "App" is what you open IN Synap (`app` noun).
  application: {
    kind: "application",
    category: "application",
    icon: "SquareCode",
    color: ID(11),
    label: "Connected app",
    labelPlural: "Connected apps",
  },
  // A trusted issuer — an outside service whose signed identity tokens the pod
  // accepts (sign-in, provisioning). Inbound trust like an application, so it
  // shares that hue; its own category because it is not an app: it never
  // calls the pod with a grant, it vouches for who is calling.
  issuer: {
    kind: "issuer",
    category: "issuer",
    icon: "BadgeCheck",
    color: ID(11),
    label: "Trusted issuer",
    labelPlural: "Trusted issuers",
  },

  // ── Graph-only kinds ──
  // `source`, `participant` and `run` are returned by `getObjectGraph`
  // (`GRAPH_KINDS`) and by the Playbooks queue, but had no identity entry, so
  // every surface that showed them either fell back to the neutral `Box` or
  // kept its own hand-written glyph/label map beside the registry. Registered
  // here so there is one answer.
  run: {
    kind: "run",
    category: "run",
    icon: "Play",
    color: ID(11),
    label: "Run",
    labelPlural: "Runs",
  },
  source: {
    kind: "source",
    category: "source",
    icon: "Database",
    color: ID(3),
    label: "Source",
    labelPlural: "Sources",
  },
  participant: {
    kind: "participant",
    category: "participant",
    icon: "User",
    color: ID(6),
    label: "Participant",
    labelPlural: "Participants",
  },
  // The pod's event log as a person grants it (`event.read` / `event.create`:
  // observations, commits, builds, CI results). NOT `event`, which is the
  // calendar kind (`entity.event.*`, "Events" with a Calendar icon): naming the
  // log "Events" on a permission page read as calendar access. The grant
  // catalog names this noun for its `event` subject (`grants/catalog.ts`).
  // A mass noun: the plural heading is "Activity", as the Work tab says it.
  activity: {
    kind: "activity",
    category: "run",
    icon: "Activity",
    color: ID(11),
    label: "Activity",
    labelPlural: "Activity",
  },

  // A bundle of templates installed together. Internally a `suite` package
  // (see the alias below); the user word is "Pack" (`skills/synap/concepts.md`).
  // A pack depends on the workspace templates it needs — it never creates a
  // workspace of its own — so it is NOT `category: "workspace"`.
  pack: {
    kind: "pack",
    category: "package",
    icon: "Boxes",
    color: ID(10),
    label: "Pack",
    labelPlural: "Packs",
  },

  // ── AI / governance (agent is ALWAYS --synap-ai) ──
  agent: {
    kind: "agent",
    category: "agent",
    icon: "Bot",
    color: AI,
    label: "Agent",
    labelPlural: "Agents",
  },
  // A computer (MACHINE-IDENTITY-PLAN): an agent user of type `machine` that
  // holds its own key and hosts agents. "Machine" is the code word; the person
  // reads "Computer".
  machine: {
    kind: "machine",
    category: "agent",
    icon: "Laptop",
    color: AI,
    label: "Computer",
    labelPlural: "Computers",
  },
  // A device: anything the person connects that describes itself (a
  // computer, a VM, a printer, a camera, a sensor), a `devices` row. The
  // product word that replaces "Computers" in the nav; a computer stays a
  // device KIND. `fleet` is only the code word.
  device: {
    kind: "device",
    category: "agent",
    icon: "MonitorSmartphone",
    color: ID(7),
    label: "Device",
    labelPlural: "Devices",
  },
  // A `governance_rules` row: "which AI writes wait for me?" (concepts.md).
  // The user word is "Approvals" — never "Trust rules" (the old nav label),
  // and never "Rules", which is the automation (`automation` above).
  governance_rule: {
    kind: "governance_rule",
    category: "proposal",
    icon: "ShieldCheck",
    color: ID(4),
    label: "Approval",
    labelPlural: "Approvals",
  },
  // Founder G1 (2026-10-30): what waits for a person's yes is a "Request"
  // ("Demande"); `proposal` stays the kind token, table and tool stem.
  proposal: {
    kind: "proposal",
    category: "proposal",
    icon: "GitPullRequest",
    color: ID(4),
    label: "Request",
    labelPlural: "Requests",
  },
  notification: {
    kind: "notification",
    category: "notification",
    icon: "Bell",
    color: ID(1),
    label: "Notification",
    labelPlural: "Notifications",
  },

  // ── Account setup / landing page kinds ──
  // Founder G1 (2026-10-30): a client reads their pod as "Your company"
  // ("Votre entreprise"); `pod` / `data-pod` stay the kind tokens.
  pod: {
    kind: "pod",
    category: "workspace",
    icon: "Server",
    color: ID(6),
    label: "Your company",
    labelPlural: "Your companies",
  },
  "data-pod": {
    kind: "data-pod",
    category: "workspace",
    icon: "Server",
    color: ID(6),
    label: "Your company",
    labelPlural: "Your companies",
  },

  // ── Surface kinds (landing page) ──
  desktop: {
    kind: "desktop",
    category: "tool",
    icon: "Monitor",
    color: ID(2),
    label: "Desktop app",
    labelPlural: "Desktop apps",
  },
  cli: {
    kind: "cli",
    category: "tool",
    icon: "Terminal",
    color: ID(1),
    label: "CLI agent",
    labelPlural: "CLI agents",
  },
  telegram: {
    kind: "telegram",
    category: "tool",
    icon: "MessageSquare",
    color: ID(3),
    label: "Telegram",
    labelPlural: "Telegram",
  },
  raycast: {
    kind: "raycast",
    category: "tool",
    icon: "Keyboard",
    color: ID(11),
    label: "Raycast",
    labelPlural: "Raycast",
  },
} satisfies Record<string, ObjectKindDef>;

export const OBJECT_KINDS: Record<string, ObjectKindDef> = OBJECT_KIND_ROWS;

/** The registry's rows, exactly typed: the kinds of the `kind.*` catalog. */
export type ObjectKindRows = typeof OBJECT_KIND_ROWS;

// ─── View lenses ─────────────────────────────────────────────────────────────

/**
 * View-lens → Lucide icon NAME. The `view` kind is one identity, but a view
 * READS as its lens (a kanban vs a calendar vs a graph) — so a chip/menu row for
 * a view resolves its icon by lens via `subtype`. Seeded to MATCH the icons in
 * `VIEW_DEFINITIONS` (`@synap-core/capabilities`); a parity test in
 * `@synap-core/view-renderer` guards against drift (this leaf can't import
 * capabilities without a cycle, so the two are kept in lockstep by test).
 */
export const VIEW_LENS_ICONS: Record<string, string> = {
  sheet: "Sheet",
  table: "Table2",
  list: "List",
  grid: "LayoutGrid",
  gallery: "Images",
  kanban: "Columns",
  pipeline: "Columns",
  matrix: "Grid3x3",
  masonry: "LayoutGrid",
  calendar: "CalendarDays",
  gantt: "GanttChart",
  timeline: "GitCommitHorizontal",
  graph: "Network",
  flow: "Workflow",
  branch_tree: "GitBranch",
  bento: "LayoutDashboard",
  whiteboard: "PenTool",
  map: "MapPin",
  mindmap: "BrainCircuit",
  zoom_map: "Map",
};

/**
 * View-lens → identity colour TOKEN (founder, 7 Dec 2026: each view TYPE has
 * its own colour AND its own icon; the icon and the type word stay, so colour
 * is never the only cue). Lenses are grouped in 8 families so the eye learns
 * 8 hues, not 18, and every family keeps off the hues that already read as a
 * state (ochre `identity-1` ≈ needs you, sage `identity-3` ≈ done) and off
 * clay `identity-4` (Document) and plum `identity-5` (Cell):
 *
 *   table (sheet, table, list) slate blue 6 · board (kanban, pipeline)
 *   sienna 12 · time (calendar, gantt, timeline) periwinkle 11 · graph
 *   (graph, flow, branch_tree, mindmap) dusty rose 8 · canvas (bento,
 *   whiteboard) berry 7 · place (map, zoom_map) aqua 9 · gallery (gallery,
 *   grid, masonry) moss 10 · matrix: teal 2, the `view` kind's own colour.
 *
 * Same keys as {@link VIEW_LENS_ICONS} (pinned by `view-lens-colors.test.ts`);
 * {@link resolveObjectIdentity} swaps a view's colour by lens exactly as it
 * swaps its icon. Tokens only, themed light and dark.
 */
export const VIEW_LENS_COLORS: Record<string, string> = {
  sheet: ID(6),
  table: ID(6),
  list: ID(6),
  kanban: ID(12),
  pipeline: ID(12),
  calendar: ID(11),
  gantt: ID(11),
  timeline: ID(11),
  graph: ID(8),
  flow: ID(8),
  branch_tree: ID(8),
  mindmap: ID(8),
  bento: ID(7),
  whiteboard: ID(7),
  map: ID(9),
  zoom_map: ID(9),
  gallery: ID(10),
  grid: ID(10),
  masonry: ID(10),
  matrix: ID(2),
};

// ─── Resolution ──────────────────────────────────────────────────────────────

/**
 * The minimal profile shape identity resolution needs — a structural subset of a
 * backend profile row, so callers don't have to pull the full types package. Any
 * object carrying `uiHints` (icon/color) overlays the static default.
 */
export interface ProfileIdentityInput {
  /** The profile slug / entity type this profile represents. */
  slug?: string;
  label?: string;
  labelPlural?: string;
  /** Backend `profiles.uiHints` — the data-driven identity source. */
  uiHints?: { icon?: string | null; color?: string | null } | null;
  /** "kind" (a real object) vs "role" (a facet — client/partner/… — never its own object). */
  profileKind?: string | null;
}

/** Humanize an unknown kind key ("meeting_note" → "Meeting Note") for a fallback label. */
function humanize(kind: string): string {
  return kind
    .replace(/[-_]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * Resolve the identity for an object kind. THE one door — every surface calls
 * this instead of a local map.
 *
 * Order of precedence: the object's own `profile.uiHints` (data-driven, wins) →
 * the static `OBJECT_KINDS` default → a neutral humanized fallback for unknown
 * kinds. Passing `profile` is optional: a bare-`kind` surface and a full-profile
 * surface get the same answer, differing only in that the profile can override.
 */
export function resolveObjectIdentity(
  kind: string | null | undefined,
  profile?: ProfileIdentityInput | null,
  /** For `view` kind: the lens (kanban/calendar/graph/…) — overrides the icon. */
  subtype?: string | null,
  /** The catalog locale of the registry's label; the ambient one when absent. */
  locale?: Locale
): ObjectKindDef {
  const raw = (kind ?? profile?.slug ?? "").toString();
  // A token with no row of its own reads as the kind it aliases (the ONE
  // alias table, as `resolveObjectNoun` and `resolveObjectGlyph` read it), so
  // a retired `widget` is a Cell here too, never a humanized "Widget".
  const key =
    !Object.hasOwn(OBJECT_KINDS, raw) && Object.hasOwn(OBJECT_KIND_ALIASES, raw)
      ? OBJECT_KIND_ALIASES[raw]!
      : raw;
  const base: ObjectKindDef =
    localizedKind(key, catalogLocaleOf(locale)) ??
    ({
      kind: key || "unknown",
      category: "entity",
      icon: FALLBACK_ICON,
      // Unknown/custom kind → a DISTINCT color from the hash pattern (not grey),
      // so every kind reads as its own thing. Untyped → neutral fallback.
      color: key ? identityToken(identitySlotForKind(key)) : FALLBACK_COLOR,
      label: profile?.label ?? (key ? humanize(key) : "Object"),
      labelPlural: profile?.labelPlural ?? (key ? humanize(key) : "Objects"),
    } satisfies ObjectKindDef);

  // A view reads as its lens — swap the icon and the colour for the lens's
  // when known (`Object.hasOwn`: a lens key is data, never a prototype name).
  const isLens =
    base.category === "view" &&
    !!subtype &&
    Object.hasOwn(VIEW_LENS_ICONS, subtype);
  const withLens = isLens
    ? {
        ...base,
        icon: VIEW_LENS_ICONS[subtype!]!,
        color: VIEW_LENS_COLORS[subtype!] ?? base.color,
      }
    : base;

  if (!profile) return withLens;

  const hintIcon = profile.uiHints?.icon?.trim();
  const hintColor = profile.uiHints?.color?.trim();
  return {
    ...withLens,
    icon: hintIcon || withLens.icon,
    // A profile may carry a token OR a hex; honor whatever the user/AI set.
    color: hintColor || withLens.color,
    label: profile.label ?? withLens.label,
    labelPlural: profile.labelPlural ?? withLens.labelPlural,
  };
}

/**
 * A registry kind's entry with its label in `locale` (the catalog's words);
 * undefined for a kind the registry does not hold. A profile's own label is
 * content and still wins over it in {@link resolveObjectIdentity}.
 */
function localizedKind(key: string, locale: Locale): ObjectKindDef | undefined {
  if (!Object.hasOwn(OBJECT_KINDS, key)) return undefined;
  const def = OBJECT_KINDS[key]!;
  const label = translatedWord(`kind.${key}.one`, locale);
  const labelPlural = translatedWord(`kind.${key}.other`, locale);
  return label === undefined || labelPlural === undefined
    ? def
    : { ...def, label, labelPlural };
}

/**
 * The compact one-glyph mark for an object kind — for surfaces with no icon
 * font (a terminal band, a plain-text notification). Aliases resolve first
 * (`focus_session` → `session`), the same way {@link resolveObjectNoun} does,
 * so the glyph and the noun always name the same kind. A kind with no glyph
 * reads {@link FALLBACK_GLYPH}, never an empty string: a reader that had to
 * supply its own fallback would be a second table.
 */
export function resolveObjectGlyph(kind: string | null | undefined): string {
  const key = (kind ?? "").toString().trim().toLowerCase();
  const canonical = OBJECT_KIND_ALIASES[key] ?? key;
  return OBJECT_KINDS[canonical]?.glyph ?? FALLBACK_GLYPH;
}

/**
 * Turn an object's raw title into a compact, human display label for a chip —
 * collapses whitespace, unwraps a bare URL to `host/…tail`, and caps length with
 * an ellipsis. Used wherever an object is referenced by a label that might be a
 * giant URL or an overlong title (e.g. an entity whose title IS a LinkedIn URL).
 * This is DISPLAY cleaning; it is orthogonal to `sanitizeMarkerLabel` (which
 * makes a label safe to embed in the `[[…]]` grammar).
 */
export function toChipLabel(raw: string | null | undefined, max = 42): string {
  let s = (raw ?? "").replace(/\s+/g, " ").trim();
  if (!s) return "Untitled";
  // Bare URL → host + a short path tail (drop protocol, query, trailing slash).
  const urlMatch = s.match(/^https?:\/\/([^/\s]+)(\/[^?#\s]*)?/i);
  if (urlMatch) {
    const host = urlMatch[1].replace(/^www\./, "");
    const path = (urlMatch[2] ?? "").replace(/\/+$/, "");
    const tail = path ? (path.split("/").filter(Boolean).pop() ?? "") : "";
    s = tail ? `${host}/${tail}` : host;
  }
  if (s.length > max) s = `${s.slice(0, max - 1).trimEnd()}…`;
  return s;
}

// ─── targetType → object-kind normalization ──────────────────────────────────

/**
 * Irregular targetType/subjectType → object-kind aliases. The backend
 * apply-registry (`approve-executors.ts`) and governance layer speak
 * `subjectType` strings (`focus_session`, `entity_facet`, `relation`, …) that
 * don't match the `OBJECT_KINDS` vocabulary 1:1. This map is the SSOT for the
 * irregulars; regular plural→singular is handled mechanically below.
 */
export const OBJECT_KIND_ALIASES: Record<string, string> = {
  focus_session: "session",
  focus_sessions: "session",
  // The retired `widget` kind is a Cell (founder, 23 Nov 2026: "Cell
  // everywhere"); a stored `widget` token still reads as one.
  widget: "cell",
  widgets: "cell",
  entity_facet: "facet",
  entity_facets: "facet",
  relation: "link",
  relations: "link",
  property_def: "property",
  property_defs: "property",
  // The table name (`project_tracks`) reaches titles as a target type.
  project_track: "track",
  project_tracks: "track",
  // The user word for a track stage is "Step"; both spellings reach one kind.
  step: "stage",
  track_stage: "stage",
  // A placed cell's row (`cell_instances`), the surface end of an `attaches`
  // link: the same kind as a cell.
  cell_instance: "cell",
  cell_instances: "cell",
  // A device of kind `computer` (`DEVICE_KINDS`) is what the registry calls a
  // machine: one word, "Computer", wherever either token is read.
  computer: "machine",
  // The package layer's tag for a bundle (`workspace` package tagged `suite`).
  suite: "pack",
  suites: "pack",
  /**
   * Operational EVENT domains are table names, not object kinds — they arrive
   * pluralized/underscored (`entities`, `api_keys`, `focus_sessions`) straight
   * off the DB. Without these rows `resolveObjectNoun("api_keys")` fell to
   * `humanizeToken` and rendered "Api keys" — plural, wrong case, exactly the
   * hand-rolled-map failure this file exists to prevent (`event-renderer`'s
   * local `DOMAIN_NAMES` map used to carry this normalization on its own; it
   * belongs here so every consumer, not just the event feed, gets it right).
   */
  entities: "entity",
  proposals: "proposal",
  documents: "document",
  notifications: "notification",
  users: "user",
  artifacts: "artifact",
  webhooks: "webhook",
  tasks: "task",
  notes: "note",
  apikey: "api_key",
  api_keys: "api_key",
  apikeys: "api_key",
  /**
   * The Control Plane's PUBLISH vocabulary calls this kind `workflow`; the pod's
   * install/runtime vocabulary calls the same thing `automation`. Without this
   * row `resolveObjectNoun("workflow")` fell through to `humanizeToken` and the
   * icon lookup missed entirely — so one package rendered as "Automation" on the
   * landing site and "Workflow" with a fallback Box icon in the browser and
   * pod-admin. Same object, three presentations, which is precisely what this
   * table exists to prevent.
   */
  workflow: "automation",
  workflows: "automation",
  // Table names reach titles/event domains pluralized. Unaliased they humanized
  // to the RETIRED words ("Playbooks", "Automations", "Capabilities") after
  // the glossary renamed the kinds — and `playbooks` pluralized to "Playbookss".
  playbooks: "playbook",
  automations: "automation",
  // Table names reach titles pluralized; the D3 nouns of a profile and a
  // provider connection are no exception (`profiles`, `connections`).
  profiles: "profile",
  connections: "connection",
  // The `governance_rules` table reaches labels as a target type.
  governance_rules: "governance_rule",
  capabilities: "capability",
  skills: "skill",
  tools: "tool",
  // Same trap for the N1 rename: `workspaces` pluralized to "Workspacess".
  workspaces: "workspace",
  pod: "pod",
  "data-pod": "pod",
  desktop: "desktop",
  cli: "cli",
  telegram: "telegram",
  raycast: "raycast",
};

/**
 * Normalize a backend `targetType`/`subjectType`/`proposalType` subject string to
 * the object-kind key the manifest is keyed by. Mechanical + irregular-aware:
 *   `focus_session` → `session`, `entity_facet` → `facet`, `relation` → `link`,
 *   `workspaces` → `workspace`, `views` → `view`, `companies` → `company`.
 * Unknown/empty → `entity` (the safe default kind). Pure + zero-dep — the render
 * layer and any backend-mirroring caller share ONE normalization.
 */
export function normalizeObjectKind(
  targetType: string | null | undefined
): string {
  const raw = (targetType ?? "").toString().trim().toLowerCase();
  if (!raw) return "entity";
  if (OBJECT_KIND_ALIASES[raw]) return OBJECT_KIND_ALIASES[raw];
  // Regular depluralization → singular.
  let singular = raw;
  if (raw.endsWith("ies"))
    singular = `${raw.slice(0, -3)}y`; // companies → company
  else if (raw.endsWith("ses"))
    singular = raw.slice(0, -2); // processes → process
  else if (raw.endsWith("s") && !raw.endsWith("ss"))
    singular = raw.slice(0, -1); // workspaces → workspace
  // Re-check the alias map after depluralizing (e.g. `relations` → `relation` → `link`).
  return OBJECT_KIND_ALIASES[singular] ?? singular;
}

/** Convenience accessors (each just reads one field off `resolveObjectIdentity`). */
export const resolveObjectIcon = (
  kind?: string | null,
  profile?: ProfileIdentityInput | null,
  subtype?: string | null
): string => resolveObjectIdentity(kind, profile, subtype).icon;
export const resolveObjectColor = (
  kind?: string | null,
  profile?: ProfileIdentityInput | null
): string => resolveObjectIdentity(kind, profile).color;
export const resolveObjectLabel = (
  kind?: string | null,
  profile?: ProfileIdentityInput | null
): string => resolveObjectIdentity(kind, profile).label;

// ─── Template nouns (derived, never declared) ────────────────────────────────

/**
 * The user noun for a playbook or a space template, DERIVED from what it is —
 * never a field the author declares (`skills/synap/concepts.md`).
 *
 * A playbook is a "Playbook" (founder, 23 Dec 2026, replacing "Process", D1
 * of 16 Nov 2026, which replaced "Work template" / "Goal template"). Its
 * `scope` qualifies it: `"project"` is a method a project runs over weeks as a
 * goal → "Goal playbook" (starting a goal from it COPIES its steps and params into
 * the goal, `buildTrackSnapshot`); `"session"` (the playbook default) is one
 * sitting of work → "Playbook". A missing scope reads as session because the
 * schema says so (`playbooks.scope`: "NULL reads as session"), not as a guess
 * about the row. `"space"` names a space template (the New space dialog's, a
 * `workspace` package): "Template" now names only that package (founder D3,
 * N6, D1). The function keeps its name so no caller moves with the words.
 */
export type TemplateScope = "session" | "project" | "space";

export function resolveTemplateNoun(
  scope: TemplateScope | string | null | undefined,
  opts: { plural?: boolean; locale?: Locale } = {}
): string {
  const t = sentences(catalogLocaleOf(opts.locale));
  if (scope === "space") {
    return t(
      opts.plural
        ? "vocabulary.templateNoun.space.other"
        : "vocabulary.templateNoun.space.one"
    );
  }
  if (scope === "project") {
    return t(
      opts.plural
        ? "vocabulary.templateNoun.goal.other"
        : "vocabulary.templateNoun.goal.one"
    );
  }
  return t(
    opts.plural
      ? "vocabulary.templateNoun.work.other"
      : "vocabulary.templateNoun.work.one"
  );
}
