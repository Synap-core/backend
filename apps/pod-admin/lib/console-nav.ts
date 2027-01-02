/**
 * The Pod Console's information architecture — ONE pure table.
 *
 * Everything that names or addresses a console page reads it: the side nav and
 * phone drawer, the ⌘K palette's category labels and destinations, Home's
 * "Needs you" exits (`DIAGNOSE_DESTINATION`), and the 307s in `next.config.ts`
 * (`consoleRedirects`). A page that moves is edited here once; nothing else
 * can drift, which is the failure the old 10-pill tab strip, the palette's own
 * `tab` strings and Home's hard-coded hrefs had already produced.
 *
 * Deliberately import-free: `next.config.ts` loads this file at build time,
 * outside the app's module graph, so it may not pull in React, lucide or a
 * workspace package. Icons are therefore lucide NAMES, mapped to components by
 * the nav; kind-backed labels are literals pinned to the vocabulary registry by
 * `__tripwires__/console-nav.test.ts`.
 */

export type NavAudience = "admin" | "member";

/** Lucide icon names the nav renders (`side-nav.tsx` maps each to a component). */
export type NavIconName =
  | "House"
  | "Inbox"
  | "History"
  | "MessagesSquare"
  | "Zap"
  | "Activity"
  | "Workflow"
  | "Building2"
  | "FolderKanban"
  | "Shapes"
  | "Database"
  | "ChartPie"
  | "Bot"
  | "Grid3x3"
  | "ListChecks"
  | "Laptop"
  | "AppWindow"
  | "KeyRound"
  | "Users"
  | "Plug"
  | "Sparkles"
  | "Store"
  | "Boxes"
  | "ShieldCheck"
  | "HardDrive"
  | "Gauge"
  | "RefreshCw"
  | "ScrollText"
  | "Bug"
  | "SlidersHorizontal"
  | "LockKeyhole"
  | "LayoutDashboard"
  | "Layers"
  | "Cog"
  | "BookOpen"
  | "FileText"
  | "Presentation"
  | "GraduationCap"
  | "VenetianMask";

/**
 * A URL that used to be this page. Emitted as a temporary (307) redirect: 308s
 * are cached by browsers forever, which is wrong while the IA is being dogfooded.
 * `query` narrows the rule to `?<key>=<value>`; such rules are emitted before the
 * bare-path rule for the same source so the narrow one wins.
 */
export interface LegacyRoute {
  source: string;
  query?: { key: string; value: string };
  /** Defaults to the item's `href`. */
  destination?: string;
}

export interface NavItem {
  id: string;
  href: string;
  label: string;
  icon: NavIconName;
  /** Extra path prefixes that also light this item up (besides `href`). */
  match?: readonly string[];
  legacy?: readonly LegacyRoute[];
  /**
   * The vocabulary registry kind whose PLURAL noun this label is. Pinned by
   * the tripwire, so a registry rename cannot silently fork the nav's word.
   */
  kind?: string;
  /**
   * Who sees it: a `member` page opens for any signed-in pod user, its reads
   * floored on them (route-policy `MEMBER_CONSOLE_PATHS` says how, page by
   * page); the rest is admin. A `member` item's page must be a member
   * console path, pinned by the console-nav tripwire.
   */
  audience: NavAudience;
  /**
   * A page folded into another item's page: reached from it, never listed in
   * the nav, and it lights that item up (`activeNavId`). Its links
   * (`navHref`) and its page stay.
   */
  within?: string;
  /**
   * Its list reads `?space=<id>` as a filter (the Space chip of Documents,
   * Pages and Building blocks; the Entities and Processes lists): a space's
   * own sidebar opens it filtered to that space (`scope-nav/scope.ts`). A
   * page without it (Views keeps its own Space chip, unread from the
   * address) opens unfiltered there, the space's sidebar kept.
   */
  spaceFilter?: true;
}

export const NAV_PAGES = [
  {
    id: "home",
    href: "/home",
    label: "Home",
    icon: "House",
    legacy: [
      { source: "/overview" },
      // Setup steps with no page any more: Home's setup card replaced them.
      { source: "/start/tools" },
      { source: "/start/projects" },
      { source: "/start/apps" },
      { source: "/start/defaults" },
    ],
    audience: "member",
  },
  {
    id: "review",
    href: "/review",
    // The client's word (audit 110dd4ab G1): a request, "Demande".
    label: "Requests",
    kind: "proposal",
    icon: "Inbox",
    legacy: [
      { source: "/audit", query: { key: "section", value: "queue" } },
      { source: "/audit", query: { key: "section", value: "proposals" } },
    ],
    audience: "member",
  },
  {
    // What was decided, with its receipt and Undo (audit 110dd4ab G2: "what
    // happened" grows from Review › History; `/audit` stays the
    // operator's database log).
    id: "history",
    href: "/history",
    label: "History",
    icon: "History",
    // The past, one step behind the present (decision 8ec6b558): reached
    // from Requests, lit up as Requests, never a row of its own.
    within: "review",
    audience: "member",
  },
  {
    // How the person reviews (founder B-3/B-4): grouping, each package's
    // layout, and the "always allow" rules they set for an agent. The id is
    // older than the Settings pages (`SETTINGS_GROUPS`), of which it is one.
    id: "settings",
    href: "/settings/review",
    label: "How I review",
    icon: "SlidersHorizontal",
    audience: "member",
  },
  {
    // A process is a playbook seen whole: its steps, needs, automations
    // and who may run it (plan 0adf8352 W4, founder D1: "Process"
    // replaces "Template"). Its runs are worked on the desktop (D4).
    id: "processes",
    href: "/processes",
    label: "Processes",
    icon: "Workflow",
    kind: "playbook",
    legacy: [
      { source: "/templates" },
      { source: "/templates/:id", destination: "/processes/:id" },
    ],
    // Read-only for a member: the processes they may see (Lane M audit,
    // route-policy MEMBER_CONSOLE_PATHS); `/processes/<id>` stays admin.
    audience: "member",
    spaceFilter: true,
  },
  {
    // The one list of every automation (a process lists its own), listed
    // under Engine (decision 8ec6b558; it was folded into Processes). It
    // lived at `/rules` until "Rule" took its own meaning (founder, 19
    // Nov 2026, document b387ca45 §9): an old link keeps landing here.
    id: "automations",
    href: "/automations",
    label: "Automations",
    icon: "Zap",
    kind: "automation",
    legacy: [
      { source: "/rules/:id", destination: "/automations/:id" },
      {
        source: "/rules",
        query: { key: "filter", value: "(?<filter>.+)" },
      },
      {
        source: "/rules",
        query: { key: "process", value: "(?<process>.+)" },
      },
    ],
    // Read-only for a member: the automations they may see (Lane M audit);
    // `/automations/<id>` stays admin.
    audience: "member",
  },
  {
    // Skills: the INSTRUCTION skills, know-how an agent loads when the work
    // calls for it (founder, 10–11 Dec 2026: they move out of Tools, which
    // keeps capabilities and code). Each opens its page here,
    // `/knowhow/skills/<id>`. The `instruction_skill` kind's plural (the
    // registry's `skill` is the umbrella "Tool").
    id: "skills",
    href: "/knowhow/skills",
    label: "Skills",
    kind: "instruction_skill",
    // The registry's mark for a skill (`kindIcon("skill")`), as its rows draw.
    icon: "GraduationCap",
    legacy: [
      // Tools' old Instructions filter: those tools live here now.
      { source: "/tools", query: { key: "type", value: "instructions" } },
    ],
    // Read-only for a member: the reads Tools makes (route-policy
    // MEMBER_CONSOLE_PATHS); a member's row opens `/open/skill/<id>`.
    audience: "member",
  },
  {
    // Rules: the guidelines (always / never) pushed into every piece of
    // work in their scope; the agent cannot skip one (founder, 19 Nov
    // 2026, document b387ca45 §9). Listed under Know-how (founder, 10–11
    // Dec 2026), beside the instruction skills. At `/knowhow/rules`, not
    // `/rules`: `/rules/<id>` still answers Automations' old links (its
    // `legacy` above), so a rule's own page could not live there.
    id: "rules",
    href: "/knowhow/rules",
    label: "Rules",
    icon: "ListChecks",
    kind: "rule",
    // The bare `/rules` was this page until 11 Dec 2026. Automations'
    // narrower `/rules?filter=` and `?process=` rules are emitted first. A
    // rule's old focused link (`/rules?focus=<id>`) lands on that rule's
    // row here, its focus named in the destination (never left to chance).
    legacy: [
      {
        source: "/rules",
        query: { key: "focus", value: "(?<focus>[A-Za-z0-9_-]{1,64})" },
        destination: "/knowhow/rules?focus=:focus",
      },
      { source: "/rules" },
    ],
    // Read-only for a member: the rules that apply to their work (decision
    // 8ec6b558; its reads are floored, route-policy MEMBER_CONSOLE_PATHS).
    audience: "member",
  },
  {
    // Personalities: ways of working any agent can take on (founder, 10
    // Dec 2026): instructions, skills, rules, what it reads first, the
    // tools it prefers. It never changes access. Today's `personalities`
    // table; each opens `/knowhow/personalities/<slug>`.
    id: "personalities",
    href: "/knowhow/personalities",
    label: "Personalities",
    kind: "personality",
    icon: "VenetianMask",
    audience: "admin",
  },
  {
    id: "spaces",
    href: "/workspaces",
    label: "Spaces",
    icon: "Building2",
    kind: "workspace",
    // A member's grid of the spaces they may see (`workspaces.overview`,
    // Lane M audit); `/workspaces/<id>` stays admin.
    audience: "member",
  },
  {
    // Every project as a grid card (decision 8ec6b558); a card opens the
    // project's own page, `/projects/[id]`, which lights this item up.
    id: "projects",
    href: "/projects",
    label: "Projects",
    icon: "FolderKanban",
    kind: "project",
    // A member's grid of the projects they may see (`projects.cards`, Lane
    // M audit); their card opens `/open/project/<id>`.
    audience: "member",
  },
  {
    id: "kinds",
    href: "/kinds",
    label: "Kinds",
    icon: "Shapes",
    audience: "admin",
  },
  {
    // The apps the person can open (decision 7020a986), under Interfaces.
    // How apps connect to the pod is Connected apps, in Settings.
    id: "yourApps",
    href: "/interfaces/apps",
    label: "Apps",
    icon: "AppWindow",
    audience: "member",
  },
  {
    // Every view of the pod: tables, boards, calendars, whiteboards
    // (founder, 19-20 Dec 2026: the sidebar says what the backend holds). A
    // member sees the views of their spaces.
    id: "views",
    href: "/views",
    label: "Views",
    icon: "LayoutDashboard",
    audience: "member",
  },
  {
    // The cells and the renderers that draw the pod's content. Its Space
    // chip (Cells) reads `?space=`; Renderers is the pod's. Read-only for a
    // member: choosing what draws the pod is Settings › Renderers.
    id: "buildingBlocks",
    href: "/building-blocks",
    label: "Building blocks",
    icon: "Grid3x3",
    audience: "member",
    spaceFilter: true,
  },
  {
    id: "entities",
    href: "/entities",
    label: "Entities",
    icon: "Database",
    kind: "entity",
    // A member's: the entities they may read.
    audience: "member",
    spaceFilter: true,
  },
  {
    // Every document the person can read, in one list (founder, 17 Dec
    // 2026, plan v4: documents are a first-class part of the pod, under
    // Data). A member's too (founder, 17 Dec 2026, plan v4 D5): its reads
    // are the person's own floor (route-policy MEMBER_CONSOLE_PATHS says
    // how).
    id: "documents",
    href: "/documents",
    label: "Documents",
    icon: "FileText",
    kind: "document",
    audience: "member",
    spaceFilter: true,
  },
  {
    // The HTML pages of the pod: slides, reports, any web page (documents of
    // type html). The same collection as Documents with an html preset, so a
    // member opens it too: its reads are the person's own floor
    // (route-policy MEMBER_CONSOLE_PATHS says how).
    id: "pages",
    href: "/pages",
    label: "Pages",
    icon: "Presentation",
    audience: "member",
    spaceFilter: true,
  },
  {
    // Permissions, roles first (founder, 10–11 Dec 2026, variant A): each
    // role with what it allows and who holds it, then the exceptions; the
    // grid is one click down.
    id: "permissions",
    href: "/permissions",
    label: "Permissions",
    icon: "LockKeyhole",
    // Rules and access' own page (and, before it, Approvals').
    legacy: [{ source: "/governance" }],
    audience: "admin",
  },
  {
    // Roles: the built-in ones (the pod's presets), the custom ones, and
    // people's roles read-only (a separate system). A role's page is
    // `/permissions/roles/<id>`, lit up as this row.
    id: "permRoles",
    href: "/permissions/roles",
    label: "Roles",
    icon: "ShieldCheck",
    audience: "admin",
  },
  {
    // Who can do what (Access P4, design 8a6437cb §4A): every holder ×
    // every area, and "who can … ?"; its cells open each holder's Change.
    // One click down from Permissions' home (its header), never a row.
    id: "whoCan",
    href: "/access",
    label: "Who can do what",
    icon: "LockKeyhole",
    within: "permissions",
    audience: "admin",
  },
  {
    // A member's list holds their own agents; an agent's page here
    // (`/agents/<id>`) stays an admin's, `/open/agent/<id>` is the member's.
    id: "agents",
    href: "/agents",
    label: "Agents",
    icon: "Bot",
    kind: "agent",
    audience: "member",
  },
  {
    // Exceptions (founder, 10–11 Dec 2026): today's Approvals (decision
    // b387ca45 D5: who × what × where → runs on its own / asks first /
    // never, every row with where it came from and a way to take it back;
    // the agent × work matrix is its By work view), listed under
    // Permissions. Its word is the shell catalog's, not the
    // `governance_rule` kind's plural ("Approvals"), until the registry
    // takes the new word.
    id: "approvals",
    href: "/approvals",
    label: "Exceptions",
    icon: "Grid3x3",
    legacy: [
      { source: "/governance/agents", destination: "/approvals?view=work" },
      // `/governance` itself leads to Permissions (its `legacy`).
    ],
    audience: "admin",
  },
  {
    // Exceptions' two tuning pages (D5: moved from the desktop's Settings
    // › Approvals), its Limits and Calibration tabs, never listed in the nav.
    id: "writeLimits",
    href: "/approvals/limits",
    label: "Limits",
    icon: "Gauge",
    within: "approvals",
    audience: "admin",
  },
  {
    id: "calibration",
    href: "/approvals/calibration",
    label: "To review",
    icon: "Activity",
    within: "approvals",
    audience: "admin",
  },
  {
    // Devices (decision 78fc3fa1): the product word over every thing the
    // pod reaches, a computer being one kind. The id stays `computers`
    // (aliases, not a code rename: client links name the page by id).
    // No `kind` until the registry has the `device` noun (backend#1342);
    // `machine` still says "Computers".
    id: "computers",
    href: "/devices",
    label: "Devices",
    icon: "Laptop",
    legacy: [
      { source: "/computers" },
      { source: "/computers/:id", destination: "/devices/:id" },
      // A member's own list (outside the nav) moved with it, and this
      // table is the console's one source of redirects.
      { source: "/my-computers", destination: "/my-devices" },
      { source: "/my-computers/:id", destination: "/my-devices/:id" },
    ],
    audience: "admin",
  },
  {
    id: "apps",
    // Every way an app connects (key, sign in with your pod, Claude/MCP).
    // `/apps/*` stays the member's self-service app page.
    href: "/applications",
    label: "Connected apps",
    icon: "AppWindow",
    kind: "application",
    legacy: [{ source: "/origins" }],
    audience: "admin",
  },
  {
    id: "keys",
    href: "/keys",
    label: "Keys",
    icon: "KeyRound",
    legacy: [
      {
        source: "/trust-keys",
        query: { key: "section", value: "api-keys" },
      },
    ],
    audience: "admin",
  },
  {
    id: "members",
    href: "/members",
    // "People", the Team group's first row (founder, 10–11 Dec 2026); the
    // client's word "Équipe" names the group in French (the shell's copy.ts).
    label: "People",
    icon: "Users",
    // `/people` (an old address of this page) leads here again: its
    // section's `legacy`.
    // Read-only for a member: the people of their own spaces (Lane M
    // audit); the admin sections and acts are not drawn for them.
    audience: "member",
  },
  {
    id: "sources",
    href: "/sources",
    label: "Sources",
    icon: "Plug",
    kind: "source",
    legacy: [{ source: "/connectors" }],
    // A member sees their OWN sources (`connectors.sources` `mine`); the
    // pod-wide lens and "where the pod may call" stay the admin's.
    audience: "member",
  },
  {
    // AI providers (founder, 10–11 Dec 2026): the models the pod may call
    // and the service that answers. The route and the id stay
    // `intelligence` (the pod links its tabs: `SYNAP_AI_CONSOLE_PATH`).
    id: "intelligence",
    href: "/intelligence",
    label: "AI providers",
    icon: "Sparkles",
    audience: "admin",
  },
  {
    // What is ON the pod, in one list: capabilities (their actions on
    // their own page), instructions and code. "Tools" is the user word for
    // capabilities and skills (concepts.md, founder D2). Marketplace is
    // what can be installed. Its own section of Your pod (founder, 10–11
    // Dec 2026).
    id: "tools",
    href: "/tools",
    label: "Tools",
    icon: "Boxes",
    kind: "capability",
    legacy: [
      {
        source: "/marketplace",
        query: { key: "tab", value: "installed" },
        destination: "/tools?type=capabilities",
      },
      {
        source: "/marketplace",
        query: { key: "tab", value: "tools" },
        destination: "/tools?type=capabilities",
      },
    ],
    // Read-only for a member: what is on the pod that they can see (decision
    // 8ec6b558; its reads are floored, route-policy MEMBER_CONSOLE_PATHS).
    audience: "member",
  },
  {
    id: "marketplace",
    href: "/marketplace",
    label: "Marketplace",
    icon: "Store",
    // The Catalog for a member, where an install is a request (Lane M
    // audit); Updates and Sources stay admin views.
    audience: "member",
  },
  {
    // ONE pod's health (pod health W3): its work and reactions (the
    // bundle's `health-section` cell), "Analyze with AI", and its machine
    // as one section, against its alert thresholds with the safe actions
    // that free room (plan P3, G10, Q1). Home's "resources" row opens here.
    id: "health",
    href: "/health",
    label: "Pod health",
    icon: "Gauge",
    audience: "admin",
  },
  {
    id: "security",
    href: "/security",
    label: "Pod security",
    icon: "ShieldCheck",
    legacy: [
      {
        source: "/trust-keys",
        query: { key: "section", value: "secrets" },
        destination: "/security?section=secrets",
      },
      { source: "/trust-keys" },
    ],
    audience: "admin",
  },
  {
    // Where the pod's disk is heading (the bundle's forecast cell) and what
    // frees room on it (ui-design 2b7e9075). Health's disk readings door here.
    id: "storage",
    // Not `/storage`: a pod's edge answers `/storage` itself (the MinIO
    // console's old path, closed with a 404 at the edge: issue 91670ff7), so
    // a console page there is never reached (7 Dec 2026).
    href: "/disk",
    label: "Storage",
    icon: "ChartPie",
    audience: "admin",
  },
  {
    id: "backups",
    href: "/backups",
    label: "Backups",
    icon: "HardDrive",
    audience: "admin",
  },
  {
    // The pod's own software. "Pod updates", because a template's
    // updates live in Marketplace › Updates (founder D1, 2026-10-30).
    id: "updates",
    href: "/updates",
    label: "Pod updates",
    icon: "RefreshCw",
    audience: "admin",
  },
  {
    id: "audit",
    href: "/audit",
    label: "Audit log",
    icon: "ScrollText",
    audience: "admin",
  },
  {
    // The exact cause of each 5xx (`server_faults`); a 5xx body links
    // here (`causeUrl`, @synap/api services/server-faults/record.ts `faultCauseUrl`).
    id: "errors",
    href: "/errors",
    label: "Server errors",
    icon: "Bug",
    audience: "admin",
  },
] as const satisfies readonly NavItem[];

export type NavId = (typeof NAV_PAGES)[number]["id"];

/** Every page the console names, in table order. */
export const NAV_ITEMS: readonly NavItem[] = NAV_PAGES;

const BY_ID = new Map(NAV_ITEMS.map((item) => [item.id, item]));

export function navItem(id: NavId): NavItem {
  // Every `NavId` is a literal from `NAV_PAGES`, so the lookup cannot miss.
  return BY_ID.get(id) as NavItem;
}

export function navLabel(id: NavId): string {
  return navItem(id).label;
}

/**
 * An item's href with query params. `?focus=` / `?section=` / `?tab=` are the
 * console's receivers (`use-focus-row`, `UrlTabs`); values are encoded here so
 * no caller hand-builds a query string.
 */
export function navHref(
  id: NavId,
  params?: Record<string, string | undefined>
): string {
  const query = Object.entries(params ?? {})
    .filter((e): e is [string, string] => e[1] !== undefined)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join("&");
  const href = navItem(id).href;
  return query ? `${href}?${query}` : href;
}

/**
 * Where a row of a member list opens its object (Lane M): an admin gets the
 * console's own page (`adminHref`: `/workspaces/<id>`, `/processes/<id>`…,
 * pod admin pages), a member the signed-in `/open/<kind>/<id>` host, which
 * re-checks the object against them (a space opens on its map, a project on
 * its Home, a playbook, an automation, a skill or a rule on their pages).
 * One door, so a member list never links a member to a page that bounces
 * them.
 */
export function objectHrefFor(
  role: NavAudience,
  adminHref: string,
  kind: "workspace" | "project" | "playbook" | "automation" | "skill" | "agent",
  id: string
): string {
  return role === "admin"
    ? adminHref
    : `/open/${kind}/${encodeURIComponent(id)}`;
}

/**
 * One computer's page in the console — the ONE spelling of "open this
 * computer", for every surface that names one (Keys, Agents, search, the
 * Devices list). Its id is the computer's user id.
 */
export function computerHref(id: string): string {
  return `${navHref("computers")}/${encodeURIComponent(id)}`;
}

/** One of the viewer's OWN computers, on its page for its person (any role). */
export function myComputerHref(id: string): string {
  return `/my-devices/${encodeURIComponent(id)}`;
}

/**
 * One agent's page in the console — the ONE spelling of "open this agent",
 * for every console surface that names one (Agents, Agents & work, a
 * computer's agents, search). Keyed by the agent's USER id, the id
 * `/open/agent/:id` takes; that receiver sends a pod admin here
 * (`openRedirect`), so a link from outside the console lands here too.
 */
export function agentHref(id: string): string {
  return `${navHref("agents")}/${encodeURIComponent(id)}`;
}

/**
 * Where an AI's access is changed, its one home: the agent's page, May do
 * (`area` marks that area's row there, `access-panel.tsx`).
 */
export function agentAccessHref(id: string, area?: string): string {
  return `${agentHref(id)}?tab=may${area ? `&area=${area}` : ""}`;
}

/** One person's page (pod admin), keyed by their user id. */
export function personHref(id: string): string {
  return `${navHref("members")}/${encodeURIComponent(id)}`;
}

/** A person's access: their page, May do (on `area`'s row when named). */
export function personAccessHref(id: string, area?: string): string {
  return `${personHref(id)}?tab=may${area ? `&area=${area}` : ""}`;
}

/** A computer's own access: its page, Settings (`ComputerAccessSection`). */
export function computerAccessHref(id: string, area?: string): string {
  return `${computerHref(id)}?tab=settings${area ? `&area=${area}` : ""}`;
}

/**
 * The AI providers page's tabs (`?section=`; Your AI is the default). The pod
 * links the Your AI tab in its "Synap AI is not connected" refusal
 * (@synap/api `SYNAP_AI_CONSOLE_PATH`): keep them equal.
 */
export type IntelligenceSection = "your-ai" | "models" | "service";

export function intelligenceHref(section?: IntelligenceSection): string {
  return navHref("intelligence", section ? { section } : undefined);
}

/** One AI provider's page, keyed by its `providerId`. */
export function aiProviderHref(providerId: string): string {
  return `${navHref("intelligence")}/providers/${encodeURIComponent(providerId)}`;
}

/** One registered AI service's page, keyed by its row id. */
export function aiServiceHref(id: string): string {
  return `${navHref("intelligence")}/services/${encodeURIComponent(id)}`;
}

/**
 * One server error's page — the ONE spelling of "open this errorId" in the
 * console. The pod builds the same path in a 5xx body's `causeUrl`
 * (@synap/api `faultCauseUrl`, services/server-faults/record.ts): keep them equal.
 */
export function serverErrorHref(errorId: string): string {
  return `${navHref("errors")}/${encodeURIComponent(errorId)}`;
}

/** True when a viewer with `role` may open (and so see) this item. */
export function navVisibleTo(item: NavItem, role: NavAudience): boolean {
  return role === "admin" || item.audience === "member";
}

// ─── The menu (decisions 8ec6b558, 7020a986) ────────────────────────────────

/**
 * The sidebar: groups of SECTIONS, each section a row that opens its page and
 * whose arrow lists its pages (founder, 6 Dec 2026, decision 8ec6b558). It
 * holds what a person opens every day; what is set up once is in Settings
 * ({@link SETTINGS_GROUPS}), one row at the foot of the menu (founder, 29 Dec
 * 2026, decision 7020a986). The present comes first: Home and Requests head
 * the list; History is a page of Requests (`within`).
 *
 * A section either LANDS on a page of the table (`landing`: Spaces opens
 * `/workspaces`), has a page of its own (`/data`, the section's door to its
 * pages), or opens its first page (Team). Its `pages` are table items, in
 * order; an item that is a section's landing is not listed again under it.
 *
 * The menu is decided by ONE thing, the console the viewer is shown
 * (`useConsoleRole`, their "View as" choice included): an admin's has every
 * section; a member's leaves out those marked `memberMenu: false` and lists
 * `memberPages` where they differ. Every row a member is drawn opens for a
 * member's session (the console-nav tripwire asks the route policy). Opening
 * a page to members is a decision about its server reads (route-policy
 * `MEMBER_CONSOLE_PATHS`), never a nav edit.
 */
export interface NavSection {
  id: string;
  /**
   * English. A section with a `kind` says that kind's plural (the
   * vocabulary's, like a kind-backed page); any other, the shell catalog's
   * `nav.section.<id>` (both pinned by shell-copy.test).
   */
  label: string;
  /** The vocabulary kind whose PLURAL noun this section's name is. */
  kind?: string;
  icon: NavIconName;
  /** Where the row leads: the section's own page, or its landing item's href. */
  href: string;
  /** The table item the row stands for: lit up and badged as that item. */
  landing?: NavId;
  /** Where a member's row leads, when the section's own page is an admin's. */
  memberHref?: string;
  /** `false`: never a row of a member's menu. */
  memberMenu?: false;
  pages: readonly NavId[];
  /** The pages a member's menu lists, when they are not `pages`. */
  memberPages?: readonly NavId[];
  /**
   * A URL that used to be this section's own page, or the page of a section
   * it replaced; a redirect to the section's `href` unless it says where.
   */
  legacy?: readonly LegacyRoute[];
}

export interface NavGroupDef {
  id: string;
  /** English, equal to `nav.group.<id>`; null = the head of the list. */
  label: string | null;
  sections: readonly NavSection[];
}

export const NAV_GROUPS = [
  {
    id: "now",
    label: null,
    sections: [
      {
        id: "home",
        label: "Home",
        icon: "House",
        href: "/home",
        landing: "home",
        pages: [],
      },
      {
        id: "review",
        label: "Requests",
        kind: "proposal",
        icon: "Inbox",
        href: "/review",
        landing: "review",
        pages: [],
      },
    ],
  },
  {
    id: "work",
    label: "Your work",
    sections: [
      {
        id: "spaces",
        label: "Spaces",
        kind: "workspace",
        icon: "Building2",
        href: "/workspaces",
        landing: "spaces",
        pages: [],
      },
      {
        id: "projects",
        label: "Projects",
        kind: "project",
        icon: "FolderKanban",
        href: "/projects",
        landing: "projects",
        pages: [],
      },
      {
        // Everything a person looks at (decision 7020a986): the apps they
        // open, the pod's pages and views, and what draws them.
        id: "interfaces",
        label: "Interfaces",
        icon: "Layers",
        href: "/interfaces",
        pages: ["yourApps", "pages", "views", "buildingBlocks"],
      },
    ],
  },
  {
    id: "pod",
    label: "Your pod",
    sections: [
      {
        id: "data",
        label: "Data",
        icon: "Database",
        href: "/data",
        pages: ["kinds", "entities", "documents"],
        // A kind is changed by whoever runs the pod.
        memberPages: ["entities", "documents"],
      },
      {
        id: "engine",
        label: "Engine",
        icon: "Cog",
        href: "/engine",
        memberMenu: false,
        pages: ["processes", "automations"],
      },
      {
        // What the work is told: the instruction skills, the rules and the
        // personalities (founder, 10–11 Dec 2026). Its own page (their
        // three sections, capped), then one row per part. A member, who has
        // no Engine, finds the processes they can run here; its own page is
        // an admin's, so their row opens the first of theirs.
        id: "knowhow",
        label: "Know-how",
        icon: "BookOpen",
        href: "/knowhow",
        memberHref: "/processes",
        pages: ["skills", "rules", "personalities"],
        memberPages: ["processes", "skills", "rules"],
      },
      {
        id: "tools",
        label: "Tools",
        kind: "capability",
        icon: "Boxes",
        href: "/tools",
        landing: "tools",
        pages: [],
      },
      {
        // Who works on the pod, people and agents. It has no page of its
        // own: its row opens People.
        id: "team",
        label: "Team",
        icon: "Users",
        href: "/members",
        pages: ["members", "agents"],
        // People and agents' own page.
        legacy: [{ source: "/people" }],
      },
      {
        // Its row opens the Marketplace window over the page (`side-nav.tsx`);
        // the page is where the link leads otherwise.
        id: "marketplace",
        label: "Marketplace",
        icon: "Store",
        href: "/marketplace",
        landing: "marketplace",
        memberMenu: false,
        pages: [],
      },
    ],
  },
] as const satisfies readonly NavGroupDef[];

/**
 * Sections with a page of their own that Settings opens, not the menu: the
 * page still lists its parts (`section-hub.tsx`).
 */
const SETTINGS_SECTIONS = [
  {
    // How the pod is doing: its machine, its disk, its server errors.
    // Its page is the old Pod page's read-outs (health checks, morning
    // brief, glance).
    id: "status",
    label: "Status",
    icon: "Activity",
    href: "/status",
    pages: ["health", "storage", "errors"],
    // The Pod section's own page.
    legacy: [{ source: "/pod" }],
  },
  {
    // What keeps the pod safe: who may sign in, its keys, its backups,
    // and the audit log, the past, last.
    id: "safety",
    label: "Safety",
    icon: "ShieldCheck",
    href: "/safety",
    pages: ["security", "keys", "backups", "audit"],
  },
] as const satisfies readonly NavSection[];

export type NavSectionId =
  | (typeof NAV_GROUPS)[number]["sections"][number]["id"]
  | (typeof SETTINGS_SECTIONS)[number]["id"];

/** The sections the menu lists. */
export const MENU_SECTIONS: readonly NavSection[] = NAV_GROUPS.flatMap(
  (g): readonly NavSection[] => g.sections
);

/** Every section: the menu's, then the ones Settings opens. */
export const NAV_SECTIONS: readonly NavSection[] = [
  ...MENU_SECTIONS,
  ...SETTINGS_SECTIONS,
];

const SECTION_BY_ID = new Map(NAV_SECTIONS.map((s) => [s.id, s]));

export function navSection(id: NavSectionId): NavSection {
  // Every `NavSectionId` is a literal from the tables above.
  return SECTION_BY_ID.get(id) as NavSection;
}

/** A section as one viewer sees it: where its row leads, the pages it lists. */
export interface NavSectionView {
  section: NavSection;
  href: string;
  pages: readonly NavItem[];
}

export interface NavGroupView {
  id: string;
  label: string | null;
  sections: readonly NavSectionView[];
}

/**
 * The pages of a section for a viewer shown the `role` console, in the
 * menu's order; a section's own page lists them even where the menu has no
 * row for it (Engine for a member, Status for anyone).
 */
export function sectionPagesFor(
  section: NavSection,
  role: NavAudience
): readonly NavItem[] {
  const ids =
    role === "member" ? (section.memberPages ?? section.pages) : section.pages;
  return ids
    .map((id) => navItem(id))
    .filter((item) => navVisibleTo(item, role));
}

/** The section's row in the `role` console's menu, or null when it has none. */
export function sectionFor(
  section: NavSection,
  role: NavAudience
): NavSectionView | null {
  if (role === "member" && section.memberMenu === false) return null;
  return {
    section,
    href:
      role === "member" ? (section.memberHref ?? section.href) : section.href,
    pages: sectionPagesFor(section, role),
  };
}

/** The menu of the `role` console, empty groups dropped. */
export function navFor(role: NavAudience): NavGroupView[] {
  return NAV_GROUPS.map((g) => ({
    id: g.id,
    label: g.label,
    sections: (g.sections as readonly NavSection[])
      .map((s) => sectionFor(s, role))
      .filter((s): s is NavSectionView => s !== null),
  })).filter((g) => g.sections.length > 0);
}

/**
 * The menu section a pathname belongs to: the one whose own page it is, else
 * the one that lists (or lands on) the page it lights up, in the menu of
 * `role` (a process is under Engine for an admin, Know-how for a member).
 * Null when the menu has no row for it: every Settings address, for one.
 */
export function activeSectionId(
  pathname: string,
  role: NavAudience = "admin"
): NavSectionId | null {
  const views = navFor(role).flatMap((g) => g.sections);
  const own = views.find(
    ({ section }) => !section.landing && segmentPrefix(pathname, section.href)
  );
  const page = activeNavId(pathname);
  const owner =
    own ??
    views.find(
      ({ section, pages }) =>
        page !== null &&
        (section.landing === page || pages.some((p) => p.id === page))
    );
  return (owner?.section.id as NavSectionId | undefined) ?? null;
}

function segmentPrefix(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

/**
 * The item a pathname belongs to: the LONGEST matching prefix across every
 * item's `href` and `match`, on segment boundaries (`/sessions` never lights
 * up for `/sessions-archive`). A folded page (`within`) lights up the item it
 * is folded into. null when no item owns the path.
 */
export function activeNavId(pathname: string): NavId | null {
  let best: { id: NavId; length: number } | null = null;
  for (const item of NAV_ITEMS) {
    for (const prefix of [item.href, ...(item.match ?? [])]) {
      if (!segmentPrefix(pathname, prefix)) continue;
      if (!best || prefix.length > best.length) {
        best = { id: (item.within ?? item.id) as NavId, length: prefix.length };
      }
    }
  }
  return best?.id ?? null;
}

// ─── Settings (decision 7020a986) ────────────────────────────────────────────

/**
 * One page of Settings. It has its own word (`settings.page.<id>` in the
 * shell catalog, English equal to `label`): Settings says "Safety and
 * backups" where the page's section says "Safety".
 */
export interface SettingsPage {
  id: string;
  href: string;
  label: string;
  /** Who it is for; `owner` is the pod owner alone. */
  audience: NavAudience | "owner";
  /** Addresses that belong to it without sitting below its `href`. */
  match?: readonly string[];
}

export interface SettingsGroup {
  id: string;
  /** English, equal to `settings.group.<id>`. */
  label: string;
  pages: readonly SettingsPage[];
}

/** Everything a person sets up once, theirs first, then the pod's. */
export const SETTINGS_GROUPS = [
  {
    id: "you",
    label: "You",
    pages: [
      {
        id: "profile",
        href: "/settings/security",
        label: "Profile and security",
        audience: "member",
      },
      {
        id: "language",
        href: "/settings/language",
        label: "Language and theme",
        audience: "member",
      },
      {
        id: "myConnections",
        href: "/my-connections",
        label: "My connections",
        audience: "member",
        // One of their apps opens on its own page.
        match: ["/apps"],
      },
      {
        id: "myDevices",
        href: "/my-devices",
        label: "My devices",
        audience: "member",
      },
      {
        id: "notifications",
        href: "/my-notifications",
        label: "Notifications",
        audience: "member",
      },
      {
        id: "mySecrets",
        href: "/accounts",
        label: "My secrets",
        audience: "member",
        // One secret opens on its own page.
        match: ["/my-vault"],
      },
      {
        id: "review",
        href: navHref("settings"),
        label: "How I review",
        audience: "member",
      },
    ],
  },
  {
    id: "pod",
    label: "Your pod",
    pages: [
      {
        id: "look",
        href: "/settings/look",
        label: "Pod theme",
        audience: "admin",
      },
      {
        id: "renderers",
        href: "/settings/renderers",
        label: "Renderers",
        audience: "admin",
      },
      {
        id: "podDefaults",
        href: "/settings/pod",
        label: "Purpose and defaults",
        audience: "admin",
      },
    ],
  },
  {
    id: "access",
    label: "Access",
    pages: [
      {
        id: "roles",
        href: navHref("permissions"),
        label: "Roles and permissions",
        audience: "admin",
        match: ["/access"],
      },
      {
        id: "exceptions",
        href: navHref("approvals"),
        label: "Exceptions",
        audience: "admin",
      },
    ],
  },
  {
    id: "connections",
    label: "Connections",
    pages: [
      {
        id: "connectedApps",
        href: navHref("apps"),
        label: "Connected apps",
        audience: "admin",
      },
      {
        id: "sources",
        href: navHref("sources"),
        label: "Sources",
        // Members keep the page (their own sources) and find it by search.
        audience: "admin",
      },
      {
        id: "devices",
        href: navHref("computers"),
        label: "Devices",
        audience: "admin",
      },
      {
        id: "aiProviders",
        href: navHref("intelligence"),
        label: "AI providers",
        audience: "admin",
      },
      { id: "keys", href: navHref("keys"), label: "Keys", audience: "admin" },
    ],
  },
  {
    id: "running",
    label: "Running the pod",
    pages: [
      {
        id: "status",
        href: "/status",
        label: "Status",
        audience: "admin",
        match: ["/health", "/disk", "/errors"],
      },
      {
        id: "safety",
        href: "/safety",
        label: "Safety and backups",
        audience: "admin",
        match: ["/security", "/backups"],
      },
      {
        id: "updates",
        href: navHref("updates"),
        label: "Updates",
        audience: "admin",
      },
      {
        id: "audit",
        href: navHref("audit"),
        label: "Audit log",
        audience: "admin",
      },
      {
        id: "ownership",
        href: "/settings/ownership",
        label: "Ownership",
        audience: "owner",
      },
    ],
  },
] as const satisfies readonly SettingsGroup[];

export type SettingsPageId =
  (typeof SETTINGS_GROUPS)[number]["pages"][number]["id"];

const SETTINGS_PAGES: readonly SettingsPage[] = SETTINGS_GROUPS.flatMap(
  (g): readonly SettingsPage[] => g.pages
);

/** Where one page of Settings is. */
export function settingsHref(id: SettingsPageId): string {
  // Every `SettingsPageId` is a literal from the table.
  return (SETTINGS_PAGES.find((p) => p.id === id) as SettingsPage).href;
}

/**
 * The Settings a viewer is shown, empty groups dropped. `level` is what they
 * view the console AS (`useViewAs().viewAs`): only `owner` shows the owner's
 * pages, so an owner viewing as an admin sees an admin's Settings.
 */
export function settingsFor(
  role: NavAudience,
  level: "owner" | "admin" | "member" | null
): SettingsGroup[] {
  const shown = ({ audience }: SettingsPage) =>
    audience === "member" ||
    (role === "admin" && (audience === "admin" || level === "owner"));
  return (SETTINGS_GROUPS as readonly SettingsGroup[])
    .map((g) => ({ ...g, pages: g.pages.filter(shown) }))
    .filter((g) => g.pages.length > 0);
}

/**
 * The page of Settings a pathname belongs to, on segment boundaries: the
 * page itself, an address below it (`/permissions/roles/<id>`), or one of its
 * `match` (`/disk` is Status's). Null outside Settings.
 */
export function activeSettingsPage(pathname: string): SettingsPageId | null {
  const page = SETTINGS_PAGES.find((p) =>
    [p.href, ...(p.match ?? [])].some((prefix) =>
      segmentPrefix(pathname, prefix)
    )
  );
  return (page?.id as SettingsPageId | undefined) ?? null;
}

/** Whether a pathname is a page of Settings, or below one. */
export function isSettingsPath(pathname: string): boolean {
  return activeSettingsPage(pathname) !== null;
}

// ─── Where other surfaces send people ────────────────────────────────────────

/**
 * A pending trusted issuer is a decision, so it lives in Review — under
 * Access, the filter that holds every request for reach into the pod.
 */
export function pendingIssuerHref(id?: string): string {
  return navHref("review", { type: "access", focus: id });
}

export type SearchCategory =
  | "workspace"
  | "person"
  | "agent"
  | "computer"
  | "issuer"
  | "api-key"
  | "entity"
  | "proposal"
  | "audit";

export interface SearchDestination {
  /** The nav item a result opens; also the palette row's chip. */
  nav: NavId;
  /** The palette's group heading. */
  label: string;
  /**
   * The vocabulary registry kind whose PLURAL noun the heading is, pinned by
   * the tripwire like `NavItem.kind`.
   */
  kind?: string;
  /** The href for one result id. */
  href: (id: string) => string;
  /**
   * Its results open an admin page and come from an admin read, though the
   * list page itself (`nav`) opens to members: only an admin searches it.
   */
  adminOnly?: true;
}

/**
 * ⌘K categories → the page that receives them. Two routes are decided by the
 * row, not the category, and stay at the call site: a PENDING issuer goes to
 * Review (`pendingIssuerHref`), and an API key opens where its Keys row opens
 * (`keyHref`: its holder's page, or the space it is confined to).
 */
export const SEARCH_DESTINATION: Readonly<
  Record<SearchCategory, SearchDestination>
> = {
  workspace: {
    nav: "spaces",
    label: "Spaces",
    href: (id) => navHref("spaces", { focus: id }),
  },
  person: {
    nav: "members",
    label: "People",
    href: personHref,
  },
  // An agent and a computer are objects with their own page, so a result
  // opens it.
  agent: {
    nav: "agents",
    label: "Agents",
    href: agentHref,
    adminOnly: true,
  },
  computer: {
    nav: "computers",
    label: "Devices",
    href: computerHref,
  },
  issuer: {
    nav: "security",
    label: "Trusted issuers",
    href: (id) => navHref("security", { focus: id }),
  },
  "api-key": {
    nav: "keys",
    label: "API keys",
    href: (id) => navHref("keys", { focus: id }),
  },
  // The id travels with the link so the list can land on the entity.
  entity: {
    nav: "entities",
    label: "Entities",
    href: (id) => navHref("entities", { focus: id }),
  },
  proposal: {
    nav: "review",
    label: "Requests",
    kind: "proposal",
    href: (id) => navHref("review", { focus: id }),
  },
  audit: {
    nav: "audit",
    label: "Audit events",
    href: (id) => navHref("audit", { focus: id }),
  },
};

/**
 * `diagnose.global` section key → the console page that owns it: where Home's
 * row for that section leads, and whether a member may see the row (the
 * page's audience). Keys are the server's (`packages/api/src/services/diagnose`);
 * the tripwire fails when the server grows one this table and
 * {@link DIAGNOSE_IN_APP} do not place.
 */
export const DIAGNOSE_DESTINATION: Readonly<Record<string, NavId>> = {
  review_backlog: "review",
  duplicate_proposals: "review",
  // The approve-rate finding: the queue it describes is Review's.
  review_queue: "review",
  capabilities: "tools",
  agent_activity: "agents",
  quality_by_prompt_version: "intelligence",
  schema_hygiene: "kinds",
  schema_contract: "kinds",
  // Memory, disks, database connections against their alert thresholds.
  resources: "health",
};

/**
 * `diagnose.global` sections whose list page left the console with Jobs and
 * Runs: Home's row opens in place and lists what it names, each a door to its
 * own page here. Only an admin sees them, as when they led to the admin
 * pages.
 */
export const DIAGNOSE_IN_APP: ReadonlySet<string> = new Set([
  "failed_flows",
  "stuck_runs",
]);

// ─── next.config.ts ──────────────────────────────────────────────────────────

export interface ConsoleRedirect {
  source: string;
  destination: string;
  permanent: false;
  has?: Array<{ type: "query"; key: string; value: string }>;
}

/** One id, in the charset `/open/:type/:id` accepts (open-params `SAFE_ID_RE`). */
const FOCUS_ID = {
  type: "query",
  key: "focus",
  value: "(?<id>[A-Za-z0-9_-]{1,64})",
} as const;

/**
 * The Jobs and Runs list pages left the console (founder, 16 Nov 2026). One
 * job, or the flow a Runs link focused, lands on its `/open` page; a list
 * lands on Home. An old bookmark (`/sessions?focus=<id>`) keeps landing on
 * its object. A bare `/sessions` has no rule: its page (`?root=<id>`, a
 * session's branches) sends it Home itself.
 */
export const WORK_MOVED_TO_APP: readonly ConsoleRedirect[] = [
  {
    source: "/sessions",
    has: [FOCUS_ID],
    destination: "/open/session/:id",
    permanent: false,
  },
  // Runs' `?focus=` named a FLOW (a rule or a template), not a run: the
  // resolver page types the id and opens it (`/open/automation|playbook/<id>`).
  {
    source: "/runs",
    has: [FOCUS_ID],
    destination: "/open/:id",
    permanent: false,
  },
  {
    source: "/sessions/:id",
    destination: "/open/session/:id",
    permanent: false,
  },
  { source: "/runs", destination: "/home", permanent: false },
];

/** A `legacy` entry as a Next redirect, to `href` unless it says where. */
function legacyRedirect(legacy: LegacyRoute, href: string): ConsoleRedirect {
  return {
    source: legacy.source,
    destination: legacy.destination ?? href,
    permanent: false,
    ...(legacy.query
      ? {
          has: [
            { type: "query", key: legacy.query.key, value: legacy.query.value },
          ],
        }
      : {}),
  };
}

/**
 * Every `legacy` entry (of a page, then of a section) and
 * {@link WORK_MOVED_TO_APP} rule as a Next redirect.
 * Query-narrowed rules come first: Next applies the first matching rule, and
 * `/trust-keys?section=secrets` must not be swallowed by the bare
 * `/trust-keys` rule. The request's own query string (`?focus=…`) is passed
 * through by Next.
 */
export function consoleRedirects(): ConsoleRedirect[] {
  const legacy = [
    ...NAV_ITEMS.flatMap((item) =>
      (item.legacy ?? []).map((l) => legacyRedirect(l, item.href))
    ),
    ...NAV_SECTIONS.flatMap((section) =>
      (section.legacy ?? []).map((l) => legacyRedirect(l, section.href))
    ),
  ];
  // Settings has no page of its own: its address opens the one everyone has.
  const settings: ConsoleRedirect = {
    source: "/settings",
    destination: settingsHref("profile"),
    permanent: false,
  };
  const rules = [...legacy, ...WORK_MOVED_TO_APP, settings];
  return [...rules.filter((r) => r.has), ...rules.filter((r) => !r.has)];
}
