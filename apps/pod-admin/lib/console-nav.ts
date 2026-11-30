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
  | "Shapes"
  | "Database"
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
  | "LayoutDashboard";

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
  /** Who sees it: members get Home, Requests, History and Settings; the rest is admin. */
  audience: NavAudience;
  /**
   * A page folded into another item's page: reached from it, never listed in
   * the nav, and it lights that item up (`activeNavId`). Its links
   * (`navHref`) and its page stay.
   */
  within?: string;
}

export interface NavGroup {
  id: string;
  /** null = the ungrouped head of the list (Home, Review). */
  label: string | null;
  items: readonly NavItem[];
}

export const CONSOLE_NAV = [
  {
    id: "main",
    label: null,
    items: [
      {
        id: "home",
        href: "/home",
        label: "Home",
        icon: "House",
        legacy: [{ source: "/overview" }],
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
        audience: "member",
      },
      {
        // How the person reviews (founder B-3/B-4): grouping, each package's
        // layout, and the "always allow" rules they set for an agent.
        id: "settings",
        href: "/settings/review",
        label: "Settings",
        icon: "SlidersHorizontal",
        audience: "member",
      },
    ],
  },
  {
    id: "operate",
    label: "Operate",
    // Jobs (`/sessions`) and Runs (`/runs`) left the console (founder, 16 Nov
    // 2026: no work status in pod admin): `WORK_MOVED_TO_APP` redirects them.
    items: [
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
        audience: "admin",
      },
      {
        // Folded into Processes: a process lists its own automations, and
        // this page is the one list of every automation (Processes links
        // here for the ones outside a process). Not in the nav itself. It
        // lived at `/rules` until "Rule" took its own meaning (founder, 19
        // Nov 2026, document b387ca45 §9): an old link keeps landing here.
        id: "automations",
        href: "/automations",
        label: "Automations",
        icon: "Zap",
        kind: "automation",
        within: "processes",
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
        audience: "admin",
      },
      {
        // Rules: the guidelines (always / never) pushed into every piece of
        // work in their scope; the agent cannot skip one (founder, 19 Nov
        // 2026, document b387ca45 §9). A skill is pulled when needed, so it
        // stays under Tools.
        id: "rules",
        href: "/rules",
        label: "Rules",
        icon: "ListChecks",
        kind: "rule",
        audience: "admin",
      },
    ],
  },
  {
    id: "data",
    label: "Data",
    items: [
      {
        id: "spaces",
        href: "/workspaces",
        label: "Spaces",
        icon: "Building2",
        kind: "workspace",
        audience: "admin",
      },
      {
        id: "kinds",
        href: "/kinds",
        label: "Kinds",
        icon: "Shapes",
        audience: "admin",
      },
      {
        // How the pod's content is shown, in one place: views and boards,
        // pages, how kinds look, attached surfaces, cells and renderers
        // (founder, 29 Nov 2026, plan ed393d79 W2, decision D1). An item of
        // the client scope (`CLIENT_NAV`), so an admin sees it without All
        // tools; this group is its home in the full table.
        id: "display",
        href: "/display",
        label: "Display",
        icon: "LayoutDashboard",
        audience: "admin",
      },
      {
        id: "entities",
        href: "/entities",
        label: "Entities",
        icon: "Database",
        kind: "entity",
        audience: "admin",
      },
    ],
  },
  {
    id: "access",
    label: "Access",
    items: [
      {
        // Who can do what (Access P4, design 8a6437cb §4A): every holder ×
        // every area, and "who can … ?"; its cells open each holder's Change.
        id: "whoCan",
        href: "/access",
        label: "Who can do what",
        icon: "LockKeyhole",
        audience: "admin",
      },
      {
        id: "agents",
        href: "/agents",
        label: "Agents",
        icon: "Bot",
        kind: "agent",
        audience: "admin",
      },
      {
        // Approvals (decision b387ca45 D5): who × what × where → runs on its
        // own / asks first / never, every row with where it came from and a
        // way to take it back; the agent × work matrix is its By work view.
        id: "approvals",
        href: "/approvals",
        label: "Approvals",
        icon: "Grid3x3",
        kind: "governance_rule",
        legacy: [
          { source: "/governance/agents", destination: "/approvals?view=work" },
          { source: "/governance" },
        ],
        audience: "admin",
      },
      {
        // Approvals' two tuning pages (D5: moved from the desktop's Settings
        // › Approvals), reached from its header, never listed in the nav.
        id: "writeLimits",
        href: "/approvals/limits",
        label: "Daily write limits",
        icon: "Gauge",
        within: "approvals",
        audience: "admin",
      },
      {
        id: "calibration",
        href: "/approvals/calibration",
        label: "Calibration",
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
        // French says the client's word, "Équipe" (the shell's copy.ts).
        label: "Members",
        icon: "Users",
        legacy: [{ source: "/people" }],
        audience: "admin",
      },
    ],
  },
  {
    id: "extend",
    label: "Extend",
    items: [
      {
        id: "sources",
        href: "/sources",
        label: "Sources",
        icon: "Plug",
        kind: "source",
        legacy: [{ source: "/connectors" }],
        audience: "admin",
      },
      {
        id: "intelligence",
        href: "/intelligence",
        label: "Intelligence",
        icon: "Sparkles",
        audience: "admin",
      },
      {
        // What is ON the pod, in one list: capabilities (their actions on
        // their own page), instructions and code. "Tools" is the user word for
        // capabilities and skills (concepts.md, founder D2). Marketplace is
        // what can be installed.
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
        audience: "admin",
      },
      {
        id: "marketplace",
        href: "/marketplace",
        label: "Marketplace",
        icon: "Store",
        audience: "admin",
      },
    ],
  },
  {
    id: "pod",
    label: "Pod",
    items: [
      {
        // The pod's machine: memory, disks, database connections against
        // their alert thresholds, and the safe actions that free room
        // (plan P3, G10). Home's "resources" row opens here.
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
    ],
  },
] as const satisfies readonly NavGroup[];

export type NavId = (typeof CONSOLE_NAV)[number]["items"][number]["id"];

export const NAV_ITEMS: readonly NavItem[] = CONSOLE_NAV.flatMap(
  (g): readonly NavItem[] => g.items
);

const BY_ID = new Map(NAV_ITEMS.map((item) => [item.id, item]));

export function navItem(id: NavId): NavItem {
  // Every `NavId` is a literal from `CONSOLE_NAV`, so the lookup cannot miss.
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
 * One computer's page in the console — the ONE spelling of "open this
 * computer", for every surface that names one (Keys, Agents, search, the
 * Devices list). Its id is the computer's user id.
 */
export function computerHref(id: string): string {
  return `${navHref("computers")}/${encodeURIComponent(id)}`;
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
 * The Intelligence page's tabs (`?section=`; Your AI is the default). The pod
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

/**
 * The CLIENT SCOPE of the same table (audit a48761f2 PA-G-06): the seven places a company's
 * founder and team use, in their order. A scope, not a fork: these are
 * {@link CONSOLE_NAV}'s own items, and every other page keeps its route (a
 * link to `/rules` still opens); only the navigation is scoped.
 */
export const CLIENT_NAV = [
  "home",
  "review",
  "history",
  "agents",
  "members",
  // Display (plan ed393d79 D1): an admin sees it without All tools; a
  // member never does (its audience is admin).
  "display",
  "settings",
] as const satisfies readonly NavId[];

/** The head group's id: the client scope, first in every view. */
export const CLIENT_GROUP_ID = "client";

const CLIENT_IDS: ReadonlySet<string> = new Set(CLIENT_NAV);

/** True for an item of the client scope. */
export function isClientNavItem(item: NavItem): boolean {
  return CLIENT_IDS.has(item.id);
}

/**
 * The groups a viewer sees, empty groups dropped.
 *
 * The client scope comes first, as ONE ungrouped list, for everyone: a
 * client's founder IS `pod_admin`, so the role cannot tell the operator
 * apart. An admin turns on `allTools` once (the "All tools" switch,
 * remembered per person) and gets every operator group after it. A member
 * sees the client items their role may open (Home, Requests, History,
 * Settings); `allTools` adds nothing for them.
 */
export function navFor(
  role: NavAudience,
  { allTools }: { allTools: boolean }
): NavGroup[] {
  const client: NavGroup = {
    id: CLIENT_GROUP_ID,
    label: null,
    items: CLIENT_NAV.map(navItem).filter(
      (i) => navVisibleTo(i, role) && !i.within
    ),
  };
  if (role !== "admin" || !allTools) return [client];
  // Every other item, in its own group; a group left empty (the head one,
  // whose items are all client places) is dropped.
  const operator = CONSOLE_NAV.map((g) => ({
    id: g.id,
    label: g.label,
    items: (g.items as readonly NavItem[]).filter(
      (i) => !isClientNavItem(i) && !i.within && navVisibleTo(i, role)
    ),
  }));
  return [client, ...operator].filter((g) => g.items.length > 0);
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
    label: "Members",
    href: (id) => navHref("members", { focus: id }),
  },
  // An agent and a computer are objects with their own page, so a result
  // opens it.
  agent: {
    nav: "agents",
    label: "Agents",
    href: agentHref,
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
  // The approve-rate finding: tuning happens in the app, but the queue it
  // describes is Review's.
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
 * The desktop app that owns the work in Jobs and Runs, by manifest id: Work
 * (`sessions`, browser `navigation/workDestination.ts` `WORK_APP_ID`).
 */
export const WORK_APP_ID = "sessions";

/**
 * `diagnose.global` sections whose page left the console with Jobs and Runs:
 * Home's row hands them to the desktop app's Work (`WORK_EXIT`, lib/open-in.ts),
 * and only an admin sees them, as when they led to the admin pages.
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
 * Jobs and Runs left the console (founder, 16 Nov 2026: pod admin runs the
 * pod; the work is done in the apps). One job, or the flow a Runs link
 * focused, lands on its `/open` page, the same read-only body and the door
 * into the desktop app; a list lands on Home, whose one link opens Work in
 * the desktop app. An old bookmark (`/sessions?focus=<id>`) keeps landing on
 * its object.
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
  { source: "/sessions", destination: "/home", permanent: false },
  { source: "/runs", destination: "/home", permanent: false },
];

/**
 * Every `legacy` entry and {@link WORK_MOVED_TO_APP} rule as a Next redirect.
 * Query-narrowed rules come first: Next applies the first matching rule, and
 * `/trust-keys?section=secrets` must not be swallowed by the bare
 * `/trust-keys` rule. The request's own query string (`?focus=…`) is passed
 * through by Next.
 */
export function consoleRedirects(): ConsoleRedirect[] {
  const legacy = NAV_ITEMS.flatMap((item) =>
    (item.legacy ?? []).map((legacy): ConsoleRedirect => ({
      source: legacy.source,
      destination: legacy.destination ?? item.href,
      permanent: false,
      ...(legacy.query
        ? {
            has: [
              {
                type: "query",
                key: legacy.query.key,
                value: legacy.query.value,
              },
            ],
          }
        : {}),
    }))
  );
  const rules = [...legacy, ...WORK_MOVED_TO_APP];
  return [...rules.filter((r) => r.has), ...rules.filter((r) => !r.has)];
}
