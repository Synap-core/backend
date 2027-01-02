/**
 * Who may open a pod-admin path — the pure half of `proxy.ts`.
 *
 * Three tiers, decided by pathname alone:
 *
 *   • public     — the proxy never gates (`MATCHER_EXCLUDED_PREFIXES`): sign-in,
 *                  recovery, setup, invites, `/api/*`, static assets. On the
 *                  public pages it only adds the frame policy (`frame-csp.ts`).
 *   • signed-in  — any Kratos session: the self-service receivers
 *                  (`isSelfService`) and the member console (`/home`,
 *                  `/review`, D8).
 *   • admin      — everything else needs the `pod_admin` role.
 *
 * Kept separate from `proxy.ts` (which needs `next/server` and live Kratos) so
 * the tiers are unit-tested, and so the console-nav tripwire can prove no
 * admin page sits under a prefix that would silently strip its gate.
 */

import {
  clampViewAs,
  consoleViewFor,
  CONSOLE_VIEW_AS,
  type ConsoleViewAs,
  type PodAdminRoleName,
} from "@synap-core/types/console";
import { isSettingsPath } from "./console-nav";
import { isPublicCopyPath } from "./public-copy";

/**
 * Path prefixes the proxy matcher skips, WITHOUT a trailing slash: the matcher
 * is a negative lookahead on the first characters after `/`, so `login` also
 * skips `/login-history` and `api` skips `/api-keys`. That is why an admin page
 * must never start with one of these — it would render with no auth at all.
 *
 * `proxy.ts` must keep its `config.matcher` literal (Next reads it statically);
 * `route-policy.test.ts` proves the literal and this list agree.
 */
export const MATCHER_EXCLUDED_PREFIXES = [
  "api",
  "_next/static",
  "_next/image",
  "favicon.ico",
  "robots.txt",
  "login",
  "recovery",
  "forbidden",
  "setup",
  "invite",
] as const;

/** True when the proxy never gates this path (no session check, no role check). */
export function isMatcherExcluded(pathname: string): boolean {
  const rest = pathname.replace(/^\//, "");
  return MATCHER_EXCLUDED_PREFIXES.some((p) => rest.startsWith(p));
}

/**
 * Self-service surfaces for any signed-in pod user. The backend endpoints they
 * call re-verify the Kratos session (and scope to the caller) server-side — the
 * proxy only needs a valid session here, not the pod_admin role. Each line's
 * reason is the access it would otherwise wrongly deny.
 */
export function isSelfService(path: string): boolean {
  return (
    // CLI/Raycast/Claude Desktop key minting, and viewing/revoking your own
    // keys.
    path === "/connect" ||
    path === "/my-connections" ||
    // An app's detail page (`/apps/<public_id>`) is the same self-service
    // object as the row it opens from `/my-connections`: `apps.get` /
    // `apps.revoke` / `apps.remove` are already scoped to `ctx.userId`
    // server-side, so this grants no reach — it only stops a non-admin from
    // being 403'd on a page that shows their OWN app.
    path.startsWith("/apps/") ||
    // Your OWN vault, exactly like your own keys above. `secretsVault.list` /
    // `.delete` are scoped to `ctx.userId` server-side, so this grants no
    // reach — it only stops `pod_admin` being required to manage secrets that
    // are already yours.
    path === "/my-vault" ||
    // Your OWN secrets (`/accounts`) and the old connect link
    // (`/accounts/connect`), now a redirect to "Add a source". `secretsVault.*`
    // are scoped to `ctx.userId`, and the redirect reads nothing, so this
    // grants no reach — it only stops a member being 403'd on an old link
    // before it lands on Sources.
    path === "/accounts" ||
    path === "/accounts/connect" ||
    // The page of ONE of your secrets: `secretsVault.getDetailBundle`,
    // `revokeGrant` and `markCompromised` all filter on `ctx.userId` (a
    // secret that is not yours is NOT_FOUND), so the sub-path grants no reach.
    path.startsWith("/my-vault/") ||
    // Your OWN computers and the page of each. `machines.list` is floored
    // to the computers you approved, and `rename` / `setKeyTtl` / `revoke`
    // re-load the computer and refuse anyone but its owner or a pod admin
    // (`loadManageableMachine`), so this grants no reach.
    path === "/my-devices" ||
    path.startsWith("/my-devices/") ||
    // Your OWN push settings and phones. `notifCenter.pushPrefs` /
    // `setPushPrefs` / `listDevices` / `revokeDevice` are floored on the
    // caller's `userId` (another person's phone answers NOT_FOUND, pod admins
    // included), so this grants no reach.
    path === "/my-notifications" ||
    // Your OWN sign-in methods and recovery codes. Every call behind it is
    // scoped to the caller's account; the one owner-only control (Synap Cloud
    // trust) is re-checked by the pod (`PUT /api/account-recovery/cloud-trust`).
    path === "/settings/security" ||
    // Your OWN passkeys, the same card on its own page (the door every "Add
    // a passkey" opens): scoped to the caller's account like the page above.
    path === "/settings/security/passkeys" ||
    // Your OWN language and light or dark choice: `users.setLocale` writes the
    // caller's account, the mode stays in their browser. No reach.
    path === "/settings/language" ||
    // Linking YOUR Synap Cloud account (the CP claim-access hop lands here).
    // The pod's identity-link door binds only the caller's own session, so
    // requiring pod_admin would stop every member from linking theirs.
    path === "/link-cloud" ||
    // Authorizing an OAuth client against your own data. Requiring pod_admin
    // would lock every non-admin member out of connecting claude.ai to their
    // own pod.
    path === "/oauth/consent" ||
    path.startsWith("/approve-agent") ||
    // Approving YOUR computer (`synap init`, the device door). The pod's
    // `apiKeys.getDeviceRequest` / `.decideDeviceRequest` re-check the
    // signed-in session and make the computer the approver's own; requiring
    // pod_admin would stop every non-admin member from connecting their own
    // machine.
    path === "/device" ||
    // Approving a KEY your computer asked for (`synap keys create`). The
    // pod's `apiKeys.getKeyRequest` / `.decideKeyRequest` re-check the
    // signed-in session and answer only the request's own person (another
    // person's request is NOT_FOUND); requiring pod_admin would stop every
    // member from approving a key for their own computer.
    path.startsWith("/keys/requests/") ||
    // Allowing a request to widen ONE of your keys (Access P3, a refusal
    // turned into a request). `access.requests.get` / `.allow` / `.dismiss`
    // re-check the signed-in session and answer only the key's owner or a
    // pod admin (anyone else is NOT_FOUND); requiring pod_admin would stop
    // every member from allowing what their own agent was refused.
    path.startsWith("/access/requests/") ||
    path.startsWith("/connection-requests/") ||
    // A proposal reviewer is usually a workspace editor, not a pod admin;
    // `proposals.get`/`.approve` re-check editor role server-side, so we only
    // need a valid Kratos session here — requiring pod_admin would 403 every
    // non-admin reviewer landing from an AI-sent /open/<id> link.
    path.startsWith("/proposal/") ||
    // A page shared with this person by name (`/shared/<id>`).
    // `shares.openPage` answers only the account the share names; requiring
    // pod_admin would 403 every person a page was sent to.
    /^\/shared\/[^/]+$/.test(path) ||
    // Signed-in `/open` is the compact web host for one entity or view.
    // `entities.get` / `views.get` re-check access server-side; requiring
    // pod_admin would 403 every non-admin operator landing from a share link.
    path.startsWith("/open/")
  );
}

/**
 * The console pages a non-admin member may open, plus `/`, which only
 * redirects to Home. Their data is user-floored server-side
 * (`diagnose.global`, `signals`, each line below says how), so opening them
 * grants no reach — the role only decides which nav the viewer is shown.
 * Opening a page is a decision about the reads behind it, read by read, never
 * a nav edit.
 *
 * Exact paths, not prefixes: a page added later under `/home/…` or
 * `/review/…` is an admin page until someone decides otherwise here.
 */
const MEMBER_CONSOLE_PATHS: ReadonlySet<string> = new Set([
  "/",
  "/home",
  "/review",
  // What was decided (Historique): `proposals.list` is floored on the
  // viewer (the same read as Review's History view), and Undo
  // (`proposals.revert`) re-checks the reviewer's authority, so it grants
  // no reach.
  "/history",
  // The person's OWN review settings (`preferences.updateReview` is floored
  // on the caller; a rule it offers is checked by `governanceRules`' own
  // gate), so it grants no reach.
  "/settings/review",
  // Tools, read-only (decision 8ec6b558, audit of plan Lane C): every read
  // is floored on the caller. `capabilities.compositions` and
  // `capabilities.catalog` keep the capabilities of spaces they can see
  // (`userVisibleWhere`), `skills.list {allSpaces}` the pod's, their own and
  // their spaces' skills (`visibleSkillsWhere`), `workspaces.list` their
  // memberships. The page makes no write; a row opens `/open/<kind>/<id>`,
  // which re-checks. So it grants no reach.
  "/tools",
  // Know-how also reads `knowhow.overview`: rows floored by
  // `visibleSkillsWhere`, agents by the roster floor (`queryAgentUsers`),
  // personal rows named to their person only, exceptions counted through
  // `userVisibleWhere` (what `governanceRules.listAll` lists). No write.
  // Know-how › Skills, read-only: the instruction skills they can see, from
  // `knowhow.overview` (floored as above; `workspaces.list`, their
  // memberships, names the spaces). The page makes no write; a member's row
  // opens `/open/skill/<id>`, which re-checks. So it grants no reach.
  "/knowhow/skills",
  // Know-how › Rules, read-only: the rules that apply to their work.
  // `skills.list {allSpaces}` is floored by `visibleSkillsWhere` (pod rules,
  // their own, their spaces'), `skills.listRules` the same way,
  // `workspaces.list` by membership. The page makes no write; a member's
  // row opens `/open/skill/<id>`, which re-checks. So it grants no reach.
  // (It was `/rules` until 11 Dec 2026, which now redirects here.)
  "/knowhow/rules",
  // Spaces, as a member's grid (Lane M audit, decision 8ec6b558): the page
  // reads `workspaces.overview`, floored on the caller (`userVisibleWhere`
  // spaces, entities they may read, projects they may see), never the pod
  // admin's `adminOverview`. A member's card opens `/open/workspace/<id>`
  // (the space's Home, its map a tab away, user-floored), and create / archive / delete are not
  // drawn for them (each is re-checked server-side anyway). No reach.
  "/workspaces",
  // Projects, as a member's grid: `projects.cards`, floored like
  // `projects.list` (owner, space member or project member; used spaces
  // through `userVisibleWhere`), never `adminList`. A card opens
  // `/open/project/<id>`, which re-checks. No reach.
  "/projects",
  // Processes, read-only: `playbooks.processes` is floored (scopedDb,
  // process-read.ts); space names come from `workspaces.list` (their
  // memberships), never `adminListAll`. A row opens `/open/playbook/<id>`.
  "/processes",
  // Automations: `automations.listPage` (scopedDb predicate), `runs.groups`
  // and `skills.listReactionRules` (caller's userId), `playbooks.processes`
  // are floored; space names from `workspaces.list`. Its writes are the
  // member's own acts, re-checked on the loaded row
  // (`automations.pause` / `activate` / `trigger`: `assertWorkspaceWrite`;
  // `automations.move`: `moveToSpace` checks the home and the destination);
  // the pod's own rules (`skills.setReactionRule`) are not switchable by a
  // member here. A row opens `/open/automation/<id>`, which re-checks. No
  // reach.
  "/automations",
  // Members, read-only: `workspaces.listPodMembers` lists the humans of the
  // caller's own spaces. Pod admins (an `adminListAll` read), pending
  // invites (owner-only), Add people and the member drawer (admin acts) are
  // not drawn for a member. No reach.
  "/members",
  // Marketplace, Catalog only: `marketplace.list` is `readableBy` the
  // caller. Its Sources view (pod admin reads) is not drawn for a member; its
  // Updates view lists a member's own items (`packageUpdates.list` is floored
  // on what they may write). A member's install is a request
  // (`personInstallsDirectly`, decided by the install rung). No reach.
  "/marketplace",
  // Data › Documents (founder, 17 Dec 2026, plan v4 D5): every document the
  // member can read. `documents.list` is floored on the caller
  // (`accessScopeWhere`: their spaces and their own pod-wide documents;
  // `filedDocumentWhere`: filed documents only), and its filters only
  // narrow that floor (documents.list-filters.pglite.test: a viewer, a
  // stranger and a member naming a space they are not in list none of
  // another's). Space names come from `workspaces.list` (their
  // memberships), never `adminListAll`. New document is `documents.create`,
  // which re-checks the write on the resolved space (`assertWorkspaceWrite`).
  // A row opens `/open/document/<id>`, which re-checks. No reach.
  "/documents",
  // Pages: the HTML documents of the same list, the same door
  // (`documents.list` with `type: "html"`, the caller's floor); a row opens
  // `/open/document/<id>`, which re-checks. No reach.
  "/pages",
  // Interfaces and its Apps (decision 7020a986): the apps the caller can
  // open (`apps.list`, the caller's own; `apps.podApproved`, what every
  // member reads) and the newest pages and views, through the floors of the
  // two lists below. No reach.
  "/interfaces",
  "/interfaces/apps",
  // Interfaces › Views: the views the caller may read, never the pod
  // admin's whole-pod list, which the page asks for an admin only. A row
  // opens `/open/view/<id>`, which re-checks. No reach.
  "/views",
  // Interfaces › Building blocks, read-only: the cells, where each is in use
  // and the renderers. Its pod admin reads and acts (approve a cell, choose
  // a renderer) are asked and drawn for an admin only, and the pod refuses
  // anyone else. One cell's page is a child, below. No reach.
  "/building-blocks",
  "/building-blocks/cells",
  "/building-blocks/in-use",
  "/building-blocks/renderers",
  // Data and its Entities: the records the caller may read
  // (`accessScopeWhere`), never the pod admin's whole-pod list or counts,
  // which the pages ask for an admin only. A row opens `/open/entity/<id>`,
  // which re-checks. Kinds stays an admin page. No reach.
  "/data",
  "/entities",
  // Team › Agents: the caller's OWN agents, never the pod-wide roster, which
  // the page asks for an admin only. One agent's console page
  // (`/agents/<id>`) stays admin; theirs is `/open/agent/<id>`. No reach.
  "/agents",
  // Sources: the caller's OWN list. `connectors.sources` with `whose: "mine"`
  // is floored on the caller (`everyone` is refused to a non-admin inside the
  // service), the same floor `connectors.syncStatus` has. No reach.
  "/sources",
  // Add a source: a member is offered only their OWN service connection
  // (`connectors.providers`, the connect widget their own accounts page
  // uses). The webhook path calls `integrations.adminCreateInboundSource`
  // (`podAdminProcedure`): its row and its step are absent for a member
  // (`showWebhookRow`, `readFlow`), and the procedure refuses one anyway.
  "/sources/add",
  // The desktop app's palette: the command bar alone, the one every signed-in
  // page already carries, so it reads nothing new. The proxy asks the role
  // here, or an admin would be offered the member's bar. No reach.
  "/desktop/palette",
  // Welcome: the invited member's setup (connect your accounts, the apps your
  // admin trusts, keep your access). Reads: `tools.list` (`userVisibleWhere`),
  // `connectors.providers` (the caller's own connections), `apps.podApproved`
  // (what every member reads), `apps.list` (the caller's own apps),
  // `presence.factors` (the caller's own). Each is floored on the caller and
  // the page writes nothing itself (Connect opens `/sources/add`, a
  // passkey `/settings/security/passkeys`, both self-service). No reach.
  "/welcome",
]);

/**
 * Member pages one segment under a member list: the page of one catalog
 * package (`/marketplace/<slug>`, its reads are `marketplace.get` /
 * `marketplace.list`, `readableBy` the caller; its install is a request for
 * a member). Never a sibling page the list also holds (`except`):
 * `/marketplace/updates` is no package, and only sends on to the Marketplace.
 */
const MEMBER_CONSOLE_CHILDREN: ReadonlyArray<{
  parent: string;
  except: readonly string[];
}> = [
  { parent: "/marketplace", except: ["updates"] },
  // The page of ONE cell: read-only for a member, as its list is.
  { parent: "/building-blocks/cells", except: [] },
  // The page of ONE source (`/sources/<id>`): its reads re-check the owner.
  // The add flow (`/sources/add`) is a sibling page, listed above.
  { parent: "/sources", except: ["add"] },
];

/**
 * One space's update, for its owner (`/workspaces/<id>/updates/<slug>`): its
 * read and its write are `packageUpdates.getForSpace` / `applyForSpace`, which
 * refuse anyone but that space's owner. No reach.
 */
const OWN_SPACE_UPDATE = /^\/workspaces\/[^/]+\/updates\/[^/]+$/;

export function isOwnSpaceUpdatePath(path: string): boolean {
  return OWN_SPACE_UPDATE.test(path);
}

/**
 * The update of a package (`/marketplace/updates/<slug>`): `packageUpdates.get`
 * / `applyUpdate` / `undo` / `detach` answer a member for the items they may
 * write themselves, and for no other (`whose-update.ts`). No reach.
 */
const OWN_ITEMS_UPDATE = /^\/marketplace\/updates\/[^/]+$/;

export function isMemberConsolePath(path: string): boolean {
  if (
    MEMBER_CONSOLE_PATHS.has(path) ||
    isOwnSpaceUpdatePath(path) ||
    OWN_ITEMS_UPDATE.test(path)
  )
    return true;
  return MEMBER_CONSOLE_CHILDREN.some(({ parent, except }) => {
    if (!path.startsWith(`${parent}/`)) return false;
    const rest = path.slice(parent.length + 1);
    return rest.length > 0 && !rest.includes("/") && !except.includes(rest);
  });
}

/**
 * Whether a receiver page may offer this reader a door to Home: only when the
 * pod ANSWERED the role probe (`stampedConsoleRole`), with the two answers
 * `proxy.ts` lets through to `/home` (a member console path). An unanswered
 * probe offers nothing: a door the reader is bounced from is worse than none
 * (`receiver-shell.tsx`). Decided on the server, never guessed on the client.
 */
export function opensHome(role: ConsoleRole | null): boolean {
  return role !== null && isMemberConsolePath("/home");
}

export type RouteAccess = "public" | "signed-in" | "admin";

export function routeAccess(path: string): RouteAccess {
  if (isMatcherExcluded(path) || isPublicCopyPath(path)) return "public";
  if (isSelfService(path) || isMemberConsolePath(path)) return "signed-in";
  return "admin";
}

/**
 * Prefixes no ADMIN page may live under (brief / decisions §0): the matcher
 * exclusions above, and every self-service family — an admin page at
 * `/open/x` or `/my-things` would inherit the signed-in-only tier and lose its
 * `pod_admin` gate without any error. `*` = raw prefix, trailing `/` = that
 * directory, bare = the exact path or below it.
 */
const BANNED_ADMIN_PREFIXES = [
  ...MATCHER_EXCLUDED_PREFIXES.map((p) => `${p}*`),
  "apps/",
  "approve-agent*",
  // The published copy page (`/d/<token>`, `lib/public-copy.ts`).
  "d/",
  "open/",
  "proposal/",
  "shared/",
  "connect",
  "connection-requests/",
  "device",
  "keys/requests/",
  "access/requests/",
  "my-*",
  "settings/security",
  "settings/language",
  "link-cloud",
  "oauth/consent",
] as const;

export function isBannedAdminPath(path: string): boolean {
  const rest = path.replace(/^\//, "");
  return BANNED_ADMIN_PREFIXES.some((p) => {
    if (p.endsWith("*")) return rest.startsWith(p.slice(0, -1));
    if (p.endsWith("/")) return rest.startsWith(p);
    return rest === p || rest.startsWith(`${p}/`);
  });
}

/**
 * The request header the proxy stamps with the viewer's role for the console
 * layout. It shapes the NAV only — every read behind it is re-checked
 * server-side — and the proxy always overwrites whatever the client sent.
 */
export const CONSOLE_ROLE_HEADER = "x-pod-console-role";

export type ConsoleRole = "admin" | "member";

/** The role the proxy stamped, or null when it did not (the pod gave none). */
export function stampedConsoleRole(
  value: string | null | undefined
): ConsoleRole | null {
  return value === "admin" || value === "member" ? value : null;
}

export function parseConsoleRole(
  value: string | null | undefined
): ConsoleRole {
  // Fail toward the smaller nav: a missing header must never show admin pages.
  return stampedConsoleRole(value) ?? "member";
}

/**
 * Self-service pages that show something by the viewer's console role: the
 * receivers (`/open`, `/proposal`: which doors they offer) and the person's
 * own Settings pages (the menu beside them). The proxy asks the role for them
 * too, so they follow "View as" like every console page; it decides nothing
 * there, and a pod that cannot answer leaves the page open without a role.
 */
export function showsConsoleRole(path: string): boolean {
  return (
    path.startsWith("/open/") ||
    path.startsWith("/proposal/") ||
    isSettingsPath(path)
  );
}

// ─── View as (decision 7020a986, 29 Dec 2026) ───────────────────────────────

/**
 * The two headers behind "View as": the viewer's pod role (`owner` or
 * `admin`, absent for a member) and the level they view the console as. Like
 * the role header they shape what the console offers, are always overwritten
 * by the proxy, never forwarded from the client, and grant nothing.
 */
export const CONSOLE_POD_ROLE_HEADER = "x-pod-console-pod-role";
export const CONSOLE_VIEW_AS_HEADER = "x-pod-console-view-as";

/**
 * Set by the proxy when it asked the pod which console to show and an answer
 * is missing: the layout then draws the smaller console, and the shell asks
 * again (`use-ask-role-again.ts`). Never read as a role.
 */
export const CONSOLE_UNSETTLED_HEADER = "x-pod-console-unsettled";

/** Who the viewer is on the pod, and the level they view the console as. */
export interface ViewAs {
  podRole: PodAdminRoleName | null;
  viewAs: ConsoleViewAs;
}

/** The two headers, read back: anything malformed is the smaller console. */
export function parseViewAs(
  podRole: string | null | undefined,
  viewAs: string | null | undefined
): ViewAs {
  return {
    podRole: podRole === "owner" || podRole === "admin" ? podRole : null,
    viewAs: CONSOLE_VIEW_AS.find((level) => level === viewAs) ?? "member",
  };
}

/**
 * A cookie the console sets when the person changes their choice
 * (`/api/console-view`). The proxy's 30 s memory of "which console?"
 * (`gate-cache.ts`) keys on it too, so the next page asks the pod again at
 * once. Its value is a random nonce: it never decides the answer, the pod
 * does.
 */
export const CONSOLE_VIEW_COOKIE = "pod_console_view";

/** The pod's answer to "which console?" (`preferences.consoleView`). */
export interface PodConsoleView extends ViewAs {
  view: ConsoleRole;
}

export interface ConsoleShown extends ViewAs {
  /** The console the nav, Home and the palette offer. */
  role: ConsoleRole;
  /** The pod answered: the proxy may remember it. */
  settled: boolean;
}

/**
 * What the console shows, from the role probe (the gate: may they open admin
 * pages?) and the pod's view answer. It can only SHRINK the probe's answer:
 * a member is a member whatever the view says, and an owner or admin who
 * views as a member keeps the admin gate (their powers and their deep links)
 * but is shown the member console. When the view could not be read, an admin
 * is shown what the probe said, unsettled, so the next page asks again.
 */
export function consoleShown(
  gateRole: ConsoleRole,
  answer: PodConsoleView | "unavailable" | null
): ConsoleShown {
  if (gateRole === "member") {
    return { role: "member", podRole: null, viewAs: "member", settled: true };
  }
  if (answer === null || answer === "unavailable") {
    return { role: "admin", podRole: null, viewAs: "admin", settled: false };
  }
  const { podRole } = answer;
  // Neither owner nor admin by name: the console the pod said, within the gate.
  if (podRole === null) {
    return { role: answer.view, podRole, viewAs: answer.view, settled: true };
  }
  const viewAs = clampViewAs(podRole, answer.viewAs);
  return {
    role: consoleViewFor(podRole, viewAs),
    podRole,
    viewAs,
    settled: true,
  };
}
