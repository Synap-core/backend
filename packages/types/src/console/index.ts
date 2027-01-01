/**
 * Pod Console addresses — the ONE table of console pages a client (the
 * desktop app, Relay, the app kits) may link to, and the pure builder that
 * turns a target into a URL.
 *
 * Why it lives here: `@synap-core/types` is the only package every client and
 * pod-admin all import, so a console path is spelled once. pod-admin's own IA
 * (`apps/pod-admin/lib/console-nav.ts`) stays import-free; the tripwire
 * `apps/pod-admin/__tripwires__/console-nav.test.ts` proves every path below
 * is a real console route, that `focus` / `type` are read by the page they are
 * sent to, and that a page marked `member` never answers a member with
 * `/forbidden`.
 *
 * The console's origin is never guessed: read it from the pod's public
 * {@link CONSOLE_DOORS_PATH} (`RecoveryDoors.podAdminUrl`) through
 * {@link publishedConsoleOrigin}. No origin → no console link (hide the verb).
 *
 * Pure + dependency-free — safe in browser, React Native, Node and Next.js.
 */

/** Who may follow a link: `member` pages open for any signed-in pod user. */
export type ConsoleAudience = "admin" | "member";

/** What the person does next on the page — picks the verb's wording. */
export type ConsoleVerb = "review" | "manage" | "see-all";

interface ConsolePage {
  path: string;
  audience: ConsoleAudience;
  /** The page receives `?focus=<id>` and lands on that row. */
  focus: boolean;
  /** The verb for a link to the page itself (a focused row is always "manage"). */
  verb: ConsoleVerb;
}

export const CONSOLE_PAGES = {
  home: { path: "/home", audience: "member", focus: false, verb: "see-all" },
  review: { path: "/review", audience: "member", focus: true, verb: "review" },
  // Jobs (`/sessions`) and Runs (`/runs`) left the console (founder, 16 Nov
  // 2026): the work is done in the apps, so no client links to them.
  // Rules: the guidelines pushed into every piece of work in their scope
  // (founder, 19 Nov 2026, document b387ca45 §9). What runs by itself is
  // `automations`; who may act without asking is `governance` (Approvals).
  // Tools and Rules open to members, read-only (decision 8ec6b558): their
  // reads are floored on the caller (pod-admin route-policy).
  // Under Know-how since 11 Dec 2026 (`/rules` redirects there).
  rules: {
    path: "/knowhow/rules",
    audience: "member",
    focus: true,
    verb: "see-all",
  },
  // Automations, Members and Marketplace open to members (Lane M, decision
  // 8ec6b558): read-only lists floored on the caller; a member's install is
  // a request (pod-admin route-policy says how, page by page).
  automations: {
    path: "/automations",
    audience: "member",
    focus: true,
    verb: "see-all",
  },
  // A member's own agents (decision 7020a986); one agent's page stays admin.
  agents: { path: "/agents", audience: "member", focus: true, verb: "see-all" },
  // Approvals (D5): the one page where who × what × where → auto / ask /
  // never is read, filtered and taken back. Kept under its old id so client
  // links (`{ page: "governance" }`) keep landing on it.
  governance: {
    path: "/approvals",
    audience: "admin",
    focus: true,
    verb: "manage",
  },
  // Approvals' two tuning pages (D5: they moved from the desktop's Settings ›
  // Approvals): how many writes an agent may run on its own per day, and what
  // agents did that an approval could change.
  writeLimits: {
    path: "/approvals/limits",
    audience: "admin",
    focus: false,
    verb: "manage",
  },
  calibration: {
    path: "/approvals/calibration",
    audience: "admin",
    focus: false,
    verb: "manage",
  },
  // Devices (decision 78fc3fa1): the page moved to `/devices`, the old
  // address redirects. The id stays `computers` so client links keep working.
  computers: {
    path: "/devices",
    audience: "admin",
    focus: true,
    verb: "see-all",
  },
  applications: {
    path: "/applications",
    audience: "admin",
    focus: true,
    verb: "see-all",
  },
  keys: { path: "/keys", audience: "admin", focus: true, verb: "see-all" },
  members: {
    path: "/members",
    audience: "member",
    focus: true,
    verb: "manage",
  },
  sources: {
    path: "/sources",
    audience: "member",
    focus: true,
    verb: "manage",
  },
  // What is ON the pod: capabilities, their actions, skills (`?tab=` installed
  // · actions · skills; `?focus=<capabilityId>` on installed and actions).
  tools: { path: "/tools", audience: "member", focus: true, verb: "manage" },
  marketplace: {
    path: "/marketplace",
    audience: "member",
    focus: true,
    verb: "manage",
  },
  intelligence: {
    path: "/intelligence",
    audience: "admin",
    focus: false,
    verb: "manage",
  },
  security: {
    path: "/security",
    audience: "admin",
    focus: true,
    verb: "manage",
  },
  backups: {
    path: "/backups",
    audience: "admin",
    focus: false,
    verb: "manage",
  },
  updates: {
    path: "/updates",
    audience: "admin",
    focus: false,
    verb: "manage",
  },
  /** The signed-in person's own vault. */
  myVault: {
    path: "/my-vault",
    audience: "member",
    focus: false,
    verb: "manage",
  },
  /**
   * How the signed-in person reviews. The pod's defaults for how agents act
   * moved to `/settings/pod` (29 Dec 2026), a door away for an admin: this
   * page is the one every pod serves.
   */
  reviewSettings: {
    path: "/settings/review",
    audience: "member",
    focus: false,
    verb: "manage",
  },
  /** The signed-in person's own sign-in methods and recovery codes. */
  accountSecurity: {
    path: "/settings/security",
    audience: "member",
    focus: false,
    verb: "manage",
  },
  /** The console's sign-in page (public): where a person links Synap Cloud once. */
  signIn: {
    path: "/login",
    audience: "member",
    focus: false,
    verb: "manage",
  },
  /** Every way back into an account (public). */
  recovery: {
    path: "/recovery",
    audience: "member",
    focus: false,
    verb: "manage",
  },
  /**
   * "I lost my passkey" (`@synap-core/types/presence`): the ONE door that
   * clears a person's proof factors after a 24 h wait any of their devices can
   * cancel. Signed in. Every presence dialog links here.
   */
  presenceRecovery: {
    path: "/recovery/presence",
    audience: "member",
    focus: false,
    verb: "manage",
  },
} as const satisfies Record<string, ConsolePage>;

export type ConsolePageId = keyof typeof CONSOLE_PAGES;

type FocusPageId = {
  [K in ConsolePageId]: (typeof CONSOLE_PAGES)[K]["focus"] extends true
    ? K
    : never;
}[ConsolePageId];

/**
 * The pod's feature mark (`GET /health` `features`) for a console page a
 * released pod may not serve yet. A page listed here is served only by a pod
 * whose `/health` lists its mark; a page not listed is served by every pod.
 * A client shows its link only where {@link consolePageServed} says so, so an
 * older pod is never sent to a page it would answer with a 404.
 * The strings are a wire contract: never rename one, add a new mark instead.
 */
export const CONSOLE_PAGE_FEATURES = {
  /** `/approvals` (backend#1191): earlier pods served `/governance`. */
  governance: "approvals-page",
  /** `/approvals/limits` and `/approvals/calibration`: one release, one mark. */
  writeLimits: "approvals-limits-calibration",
  calibration: "approvals-limits-calibration",
} as const satisfies Partial<Record<ConsolePageId, string>>;

/** Every console page mark, once each (`POD_FEATURES` serves them). */
export const CONSOLE_FEATURE_MARKS: readonly string[] = Array.from(
  new Set<string>(Object.values(CONSOLE_PAGE_FEATURES))
);

/**
 * Does this pod serve the console page? `features` is the pod's `/health`
 * `features` as read; absent or unreadable (an older pod) means only the
 * unmarked pages.
 */
export function consolePageServed(
  page: ConsolePageId,
  features: readonly string[] | null | undefined
): boolean {
  const mark = (CONSOLE_PAGE_FEATURES as Partial<Record<string, string>>)[page];
  if (!mark) return true;
  return Array.isArray(features) && features.includes(mark);
}

/** Review's views (`/review?type=`). */
export const CONSOLE_REVIEW_TYPES = [
  "access",
  "changes",
  "asks",
  "history",
] as const;
export type ConsoleReviewType = (typeof CONSOLE_REVIEW_TYPES)[number];

/** How an app connects — the first segment of `/applications/<via>/<id>`. */
export const CONSOLE_APP_VIAS = ["key", "sign-in", "mcp"] as const;
export type ConsoleAppVia = (typeof CONSOLE_APP_VIAS)[number];

/** One object's own console page, keyed like a page id. */
export const CONSOLE_OBJECT_PAGES = {
  computer: { audience: "admin" },
  /**
   * One of the person's OWN computers (`/my-devices/<id>`), the page a
   * member manages it on. `consoleLink` sends a non-admin's `computer` here.
   */
  myComputer: { audience: "member" },
  /** An agent's own page (`/agents/<id>`, its agent USER id). */
  agent: { audience: "admin" },
  /** A space's own page (`/workspaces/<id>`). */
  space: { audience: "admin" },
  application: { audience: "admin" },
  /** Approving an app's connection request is a pod-admin act. */
  connectionRequest: { audience: "admin" },
  /** A key request is decided by its own person, admin or not. */
  keyRequest: { audience: "member" },
  /**
   * A request to widen an EXISTING key (Access P3): decided by the key's
   * owner or a pod admin, so a member opens their own.
   */
  accessRequest: { audience: "member" },
} as const satisfies Record<string, { audience: ConsoleAudience }>;

export type ConsoleTarget =
  | { page: Exclude<ConsolePageId, FocusPageId> }
  | { page: Exclude<FocusPageId, "review">; focus?: string }
  | { page: "review"; type?: ConsoleReviewType; focus?: string }
  | { page: "computer"; id: string }
  | { page: "myComputer"; id: string }
  | { page: "agent"; id: string }
  | { page: "space"; id: string }
  | { page: "application"; via: ConsoleAppVia; id: string }
  | { page: "connectionRequest"; id: string }
  | { page: "keyRequest"; id: string }
  | { page: "accessRequest"; id: string };

// ─── The origin ──────────────────────────────────────────────────────────────

/** The pod's public read that publishes the console's origin (`podAdminUrl`). */
export const CONSOLE_DOORS_PATH = "/api/account-recovery/doors";

/**
 * `/api/account-recovery/doors` body → the console origin (`https://host`,
 * no trailing slash), or null when absent, not http(s), or unparsable. Never
 * guessed from the pod's host.
 */
export function publishedConsoleOrigin(doorsBody: unknown): string | null {
  if (!doorsBody || typeof doorsBody !== "object") return null;
  return httpOrigin((doorsBody as { podAdminUrl?: unknown }).podAdminUrl);
}

function httpOrigin(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw) return null;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" || u.protocol === "http:" ? u.origin : null;
  } catch {
    return null;
  }
}

// ─── The href ────────────────────────────────────────────────────────────────

function nonEmpty(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

const hasOwn = (o: object, k: string): boolean =>
  Object.prototype.hasOwnProperty.call(o, k);

function isPageId(value: unknown): value is ConsolePageId {
  return typeof value === "string" && hasOwn(CONSOLE_PAGES, value);
}

function query(params: Array<[string, string | null]>): string {
  const pairs = params
    .filter((p): p is [string, string] => p[1] !== null)
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`);
  return pairs.length ? `?${pairs.join("&")}` : "";
}

/** The path (with query) a target opens, or null when it is malformed. */
export function consolePath(target: ConsoleTarget): string | null {
  const t = target as Record<string, unknown>;
  switch (t.page) {
    case "computer": {
      const id = nonEmpty(t.id);
      return id ? `/devices/${encodeURIComponent(id)}` : null;
    }
    case "myComputer": {
      const id = nonEmpty(t.id);
      return id ? `/my-devices/${encodeURIComponent(id)}` : null;
    }
    case "agent": {
      const id = nonEmpty(t.id);
      return id ? `/agents/${encodeURIComponent(id)}` : null;
    }
    case "space": {
      const id = nonEmpty(t.id);
      return id ? `/workspaces/${encodeURIComponent(id)}` : null;
    }
    case "application": {
      const id = nonEmpty(t.id);
      const via = CONSOLE_APP_VIAS.find((v) => v === t.via);
      return id && via
        ? `/applications/${via}/${encodeURIComponent(id)}`
        : null;
    }
    case "connectionRequest": {
      const id = nonEmpty(t.id);
      return id ? `/connection-requests/${encodeURIComponent(id)}` : null;
    }
    case "keyRequest": {
      const id = nonEmpty(t.id);
      return id ? `/keys/requests/${encodeURIComponent(id)}` : null;
    }
    case "accessRequest": {
      const id = nonEmpty(t.id);
      return id ? `/access/requests/${encodeURIComponent(id)}` : null;
    }
  }
  if (!isPageId(t.page)) return null;
  const page: ConsolePage = CONSOLE_PAGES[t.page];
  const type =
    t.page === "review"
      ? (CONSOLE_REVIEW_TYPES.find((v) => v === t.type) ?? null)
      : null;
  const focus = page.focus ? nonEmpty(t.focus) : null;
  return `${page.path}${query([
    ["type", type],
    ["focus", focus],
  ])}`;
}

/**
 * The full URL for a target on a console origin. null when the origin is not
 * an http(s) URL or the target is malformed — the caller hides the link. Only
 * the params a page reads are emitted; anything else on the target is dropped.
 */
export function consoleHref(
  origin: string | null | undefined,
  target: ConsoleTarget
): string | null {
  const base = httpOrigin(origin);
  const path = base ? consolePath(target) : null;
  return base && path ? `${base}${path}` : null;
}

// ─── Access requests (needs-you rows) ────────────────────────────────────────

/**
 * A needs-you access-request row's `target` → where it is decided: a pending
 * trusted issuer in Review's Access view, an app's connection request or a
 * key request on its own page. null for any other kind.
 */
export function accessRequestConsoleTarget(
  target: { kind: string; id: string } | null | undefined
): ConsoleTarget | null {
  if (!target || !nonEmpty(target.id)) return null;
  if (target.kind === "issuer") {
    return { page: "review", type: "access", focus: target.id };
  }
  if (target.kind === "connection-request") {
    return { page: "connectionRequest", id: target.id };
  }
  if (target.kind === "key-request") {
    return { page: "keyRequest", id: target.id };
  }
  if (target.kind === "access-request") {
    return { page: "accessRequest", id: target.id };
  }
  return null;
}

// ─── Who sees the link, and what it says ─────────────────────────────────────

/**
 * Who may follow a target. Review is a member page, but its Access view holds
 * only decisions a pod admin takes, so a link there is admin-only.
 */
export function consoleTargetAudience(target: ConsoleTarget): ConsoleAudience {
  if (target.page === "review" && target.type === "access") return "admin";
  if (hasOwn(CONSOLE_OBJECT_PAGES, target.page)) {
    return CONSOLE_OBJECT_PAGES[
      target.page as keyof typeof CONSOLE_OBJECT_PAGES
    ].audience;
  }
  return isPageId(target.page) ? CONSOLE_PAGES[target.page].audience : "admin";
}

/** Clients hide admin-only links from members (they would land on /forbidden). */
export function consoleTargetVisibleTo(
  target: ConsoleTarget,
  role: ConsoleAudience
): boolean {
  return role === "admin" || consoleTargetAudience(target) === "member";
}

export function consoleVerb(target: ConsoleTarget): ConsoleVerb {
  if (
    target.page === "review" ||
    target.page === "connectionRequest" ||
    target.page === "keyRequest" ||
    target.page === "accessRequest"
  ) {
    return "review";
  }
  if (!isPageId(target.page)) return "manage";
  return "focus" in target && nonEmpty(target.focus)
    ? "manage"
    : CONSOLE_PAGES[target.page].verb;
}

export const CONSOLE_VERB_LABEL: Readonly<Record<ConsoleVerb, string>> = {
  review: "Review in console",
  manage: "Manage in console",
  "see-all": "See all in console",
};

/**
 * The mark every console link carries after its label: it leaves the app.
 * Render it beside the label (glyph or icon), hidden from screen readers.
 */
export const CONSOLE_LINK_MARK = "↗";

/** "Review in console" / "Manage in console" / "See all in console". */
export function consoleVerbLabel(target: ConsoleTarget): string {
  return CONSOLE_VERB_LABEL[consoleVerb(target)];
}

export interface ConsoleLink {
  href: string;
  /** "Review in console" / "Manage in console" / "See all in console". */
  label: string;
}

/**
 * The link to show for a target, or null to show none: no published origin,
 * a malformed target, or a page this person would be refused (a member
 * following an admin page lands on /forbidden). An unknown role (`null`) is
 * treated as a member.
 */
export function consoleLink(
  origin: string | null | undefined,
  role: ConsoleAudience | null | undefined,
  target: ConsoleTarget | null | undefined
): ConsoleLink | null {
  if (!target) return null;
  // A member manages their own computer on its member page; the pod's
  // /my-devices/<id> reads a computer that is not theirs as not found.
  if (target.page === "computer" && (role ?? "member") !== "admin") {
    target = { page: "myComputer", id: target.id };
  }
  if (!consoleTargetVisibleTo(target, role ?? "member")) return null;
  const href = consoleHref(origin, target);
  return href ? { href, label: consoleVerbLabel(target) } : null;
}

// ─── Desktop places a console page covers ────────────────────────────────────

/**
 * The desktop places whose job a console page does, keyed by the desktop path
 * the `synap://open/app/…` grammar names: `<appId>` or `settings/<section>`.
 * A host that cannot open the desktop place (a phone, the console itself)
 * offers this page instead. One table for every host.
 */
export const DESKTOP_PLACE_CONSOLE_PAGE = {
  marketplace: "marketplace",
  connected: "applications",
  "settings/extensions": "marketplace",
  "settings/developer": "keys",
  "settings/pod": "members",
  "settings/pod-redundancy": "backups",
  "settings/connectors": "sources",
  "settings/ai-governance": "intelligence",
  "settings/vault": "myVault",
} as const satisfies Record<string, ConsolePageId>;

export type DesktopPlace = keyof typeof DESKTOP_PLACE_CONSOLE_PAGE;

/**
 * A desktop path (`marketplace`, `settings/developer`; any case) → the console
 * page that covers it, or null when none does. Safe on a path read from a link.
 */
export function desktopPlaceConsoleTarget(
  desktopPath: string | null | undefined
): ConsoleTarget | null {
  const key = desktopPath
    ?.trim()
    .toLowerCase()
    .replace(/^\/+/, "")
    .replace(/(?<!\/)\/+$/, "");
  if (!key || !hasOwn(DESKTOP_PLACE_CONSOLE_PAGE, key)) return null;
  return {
    page: DESKTOP_PLACE_CONSOLE_PAGE[key as DesktopPlace],
  } as ConsoleTarget;
}

// ─── Who is a pod admin ──────────────────────────────────────────────────────

/** The pod's administrators' system space (`workspaces.systemSlug`). */
export const POD_ADMIN_SYSTEM_SLUG = "pod-admin";

/** The roles in that space that make a person a pod admin. */
export const POD_ADMIN_ROLES = ["owner", "admin"] as const;

/**
 * An ownership invite ("Change the owner", founder 15 Dec 2026): a POD invite
 * whose role is `owner`. Only the owner's `workspaces.changeOwner` makes one;
 * accepting it hands the pod over. ONE rule, read by the pod's accept door
 * and by pod admin's invite page. A space invite with role `owner` is not one.
 */
export function isOwnershipInvite(invite: {
  type: string;
  role: string;
}): boolean {
  return invite.type === "pod" && invite.role === "owner";
}

/** A row of the person's own workspace list, as `workspaces.list` returns it. */
export interface PodAdminMembershipRow {
  role?: string | null;
  systemSlug?: string | null;
  /** Older pods carry the system slug in settings only. */
  settings?: unknown;
}

function systemSlugOf(row: PodAdminMembershipRow): string | null {
  if (typeof row.systemSlug === "string") return row.systemSlug;
  const settings = row.settings;
  if (!settings || typeof settings !== "object") return null;
  const slug = (settings as { systemSlug?: unknown }).systemSlug;
  return typeof slug === "string" ? slug : null;
}

/**
 * The pod's own rule (`isPodAdmin`): an owner or admin of the pod-admin system
 * space is a pod admin.
 */
export function isPodAdminMembership(row: PodAdminMembershipRow): boolean {
  return (
    systemSlugOf(row) === POD_ADMIN_SYSTEM_SLUG &&
    (POD_ADMIN_ROLES as readonly string[]).includes(row.role ?? "")
  );
}

/**
 * The person's console role from their own workspace list; null while the
 * list is not read (a caller treats it as a member).
 */
export function consoleRoleFromWorkspaces(
  rows: readonly PodAdminMembershipRow[] | null | undefined
): ConsoleAudience | null {
  if (!rows) return null;
  return rows.some(isPodAdminMembership) ? "admin" : "member";
}

// ─── Which console a person sees (decision 7020a986, 29 Dec 2026) ───────────

/**
 * Where a person's own "View as" choice lives: one key of
 * `user_preferences.ui_preferences` (`preferences.setViewAs` merges it,
 * `preferences.consoleView` reads it). No column of its own.
 */
export const CONSOLE_PREFERENCES_KEY = "console" as const;

/** A pod-admin role (`POD_ADMIN_ROLES`); null for everyone else. */
export type PodAdminRoleName = (typeof POD_ADMIN_ROLES)[number];

/** The levels a person can view the console as, highest first. */
export const CONSOLE_VIEW_AS = ["owner", "admin", "member"] as const;
export type ConsoleViewAs = (typeof CONSOLE_VIEW_AS)[number];

/** The levels this person may view as: their own first, then those below. */
export function viewAsLevels(
  podRole: PodAdminRoleName | null
): readonly ConsoleViewAs[] {
  return CONSOLE_VIEW_AS.slice(CONSOLE_VIEW_AS.indexOf(podRole ?? "member"));
}

/** `value` when this person may view as it, else their own level. */
export function clampViewAs(
  podRole: PodAdminRoleName | null,
  value: unknown
): ConsoleViewAs {
  const levels = viewAsLevels(podRole);
  return levels.find((level) => level === value) ?? podRole ?? "member";
}

/**
 * The level the person chose to view as, read from their `uiPreferences`
 * (any shape: an older row has none). Nothing stored, a malformed value or
 * one above their role is their own level.
 *
 * Before `viewAs` the owner had a "Show pod operations" switch: an owner who
 * turned it OFF (`showOperations: false`) asked for the member console and
 * keeps it until they choose again. It never changed what an admin sees.
 */
export function readViewAs(
  podRole: PodAdminRoleName | null,
  uiPreferences: unknown
): ConsoleViewAs {
  const own =
    uiPreferences && typeof uiPreferences === "object"
      ? (uiPreferences as Record<string, unknown>)[CONSOLE_PREFERENCES_KEY]
      : null;
  if (!own || typeof own !== "object") return clampViewAs(podRole, null);
  const { viewAs, showOperations } = own as {
    viewAs?: unknown;
    showOperations?: unknown;
  };
  if (viewAs === undefined && showOperations === false && podRole === "owner") {
    return "member";
  }
  return clampViewAs(podRole, viewAs);
}

/**
 * The console a person is shown: the member console when they view as a
 * member, else the admin console for a pod owner or admin (founder, 29 Dec
 * 2026, decision 7020a986: one Home and the full menu for the owner, which
 * replaces the 15 Dec default), else the member console.
 *
 * It shapes what the console OFFERS and never what the person may do: every
 * read and write is still checked on the pod.
 */
export function consoleViewFor(
  podRole: PodAdminRoleName | null,
  viewAs: ConsoleViewAs
): ConsoleAudience {
  if (viewAs === "member") return "member";
  return podRole ? "admin" : "member";
}
