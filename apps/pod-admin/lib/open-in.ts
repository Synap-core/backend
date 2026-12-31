/**
 * `openIn` — the ONE door for a link pod admin emits.
 *
 * Pod admin is the one app (founder, 7 Dec 2026, decision 544dfb81; 9 Dec
 * 2026: no screen points at the desktop app any more). Every exit resolves to
 * a route pod admin itself serves, or to an https URL on the landing site
 * (account, guides). It never mints a `synap://` link: the one that remains
 * is the phone's pairing link on the invite's Done screen (`pairLink`).
 *
 * The rule this module enforces: **a link is only worth emitting if you have
 * read its receiver.** Before it, exits were hand-written at each call site,
 * and the audit of 2026-09-05 found every one of them broken (relative hrefs
 * to routes pod admin does not serve, links to the retired fluid web app).
 */

import {
  consolePath,
  consoleTargetVisibleTo,
  desktopPlaceConsoleTarget,
  type ConsoleAudience,
  type ConsoleTarget,
} from "@synap-core/types/console";
import { objectNavViewApplies } from "@synap-core/types/navigation";
import { NAV_ITEMS } from "./console-nav";
import { signInHref } from "./sign-in-href";

/**
 * Landing-site origin. A CONSTANT, deliberately.
 *
 * This started as `process.env.NEXT_PUBLIC_SYNAP_WEB_URL ?? …`, which was a
 * false affordance twice over. `NEXT_PUBLIC_*` values are build-time
 * substitutions, and the pod-admin image is REUSABLE across pods whose
 * hostnames change at claim/restore — so a per-pod override could never have
 * taken effect; every deploy would have silently resolved to the default. It
 * was also never set in `deploy/`, so the "override" advertised a knob nobody
 * could turn. `lib/public-pod-url.ts` documents this exact reasoning and
 * solves the pod's own URL with a server-injected runtime value instead.
 *
 * Unlike the pod URL, the landing site is ONE global origin for every pod, so
 * it does not need that machinery — it needs to be a constant and say so.
 *
 * `www.` is deliberate, not cosmetic: the apex 307-redirects to it (verified
 * live 2026-09-06), so emitting the apex made every account, docs and download
 * link pay an extra round trip.
 */
const WEB_BASE = "https://www.synap.live";

/**
 * Landing account pages. Verified present in `synap-landing/app/account/`.
 * These are the surfaces a pod owner needs that a pod can never host itself —
 * plan, invoices, provisioning, deletion, and the renderer's plans and licence
 * (`renderer`, for one pod: `pod` below).
 */
export const ACCOUNT_PAGES = [
  "pod",
  "billing",
  "renderer",
  "settings",
  "developer",
  "support",
] as const;

export type AccountPage = (typeof ACCOUNT_PAGES)[number];

export type ExitTarget =
  /**
   * An object addressed by kind + id: its page here (`/open/<kind>/<id>`, a
   * proposal's `/proposal/<id>`, a connection's `/sources/<id>`). `params` are address parameters the page
   * reads (a run's `flowType`).
   */
  | {
      kind: "object";
      objectKind: string;
      id: string;
      params?: Record<string, string>;
    }
  /**
   * A page in the landing site's account area. `pod`, for `renderer`: the
   * pod's public host, which the page picks among the person's own pods.
   */
  | { kind: "account"; page: Exclude<AccountPage, "renderer"> }
  | { kind: "account"; page: "renderer"; pod: string | null }
  /** A documentation page: `synap.live/guides/<slug>`. */
  | { kind: "guide"; slug: string };

export interface Exit {
  /** Where the link points: a pod admin route, or an https URL. */
  href: string;
}

/** A pod admin page that covers an object or a setting. */
export interface WebAlternative {
  href: string;
  label: string;
}

/**
 * A console page, before the viewer is known. It is a console TARGET, so the
 * one audience rule (`consoleTargetVisibleTo`) says whether this viewer may
 * open it: a member is never handed an admin page that would answer
 * /forbidden.
 */
interface ConsoleCover {
  target: ConsoleTarget;
  label: string;
}

/**
 * The phone's install page for Relay. Same landing origin; `/download/relay`
 * is the page Relay itself sends people to (`relay-app/src/lib/pair-hint.ts`
 * `RELAY_DOWNLOAD_URL`).
 */
export const MOBILE_FALLBACK = {
  href: `${WEB_BASE}/download/relay`,
  label: "Get the Synap mobile app",
} as const;

/** Console pages a settings link can point at that are not in the nav. */
const SELF_SERVICE_PAGE_LABEL: Readonly<Record<string, string>> = {
  "/my-vault": "My vault",
};

/**
 * The console page that does the job of a settings section an old link names
 * (`/open/settings/<section>`), from the table every host reads
 * (`DESKTOP_PLACE_CONSOLE_PAGE`).
 */
function settingsCover(section: string): ConsoleCover | undefined {
  const target = desktopPlaceConsoleTarget(`settings/${section}`);
  const href = target ? consolePath(target) : null;
  if (!target || !href) return undefined;
  const label =
    NAV_ITEMS.find((i) => i.href === href)?.label ??
    SELF_SERVICE_PAGE_LABEL[href];
  return label ? { target, label } : undefined;
}

/** An object's own ADMIN page in the console, when it has one. */
function objectCover(objectKind: string, id: string): ConsoleCover | undefined {
  switch (objectKind) {
    case "settings":
      return settingsCover(id);
    case "workspace":
      return { target: { page: "space", id }, label: "See this space here" };
    case "agent":
      return {
        target: { page: "agent", id },
        label: "See this agent here",
      };
    default:
      return undefined;
  }
}

/**
 * An object's console page for this viewer, when it has one and the viewer
 * may open it (`consoleTargetVisibleTo`, the rule every client link obeys).
 * `/open`'s card for a kind it does not draw offers it.
 */
export function objectWebAlternative(
  objectKind: string,
  id: string,
  role: ConsoleAudience
): WebAlternative | undefined {
  const cover = objectCover(objectKind, id);
  if (!cover || !consoleTargetVisibleTo(cover.target, role)) return undefined;
  const href = consolePath(cover.target);
  return href ? { href, label: cover.label } : undefined;
}

function web(href: string): Exit {
  return { href };
}

/**
 * Resolve an exit: a route pod admin serves itself, or an https URL on the
 * landing site.
 */
export function openIn(target: ExitTarget): Exit {
  switch (target.kind) {
    case "object": {
      // Proposals have their own review route; the backend's /open
      // dispatcher 302s proposal links straight to it.
      if (target.objectKind === "proposal") {
        return web(`/proposal/${encodeURIComponent(target.id)}`);
      }
      // A connection's page is its source's (`/sources/<id>`, a member's own
      // included): `/open` has no such kind and answered "Not found" to the
      // history's "Synced <service>" line.
      if (target.objectKind === "connection") {
        return web(`/sources/${encodeURIComponent(target.id)}`);
      }
      // Every other kind: `/open/<kind>/<id>`. The page draws the kinds it
      // hosts (`HOST_TYPES`, app/open/open-params.ts) and says so plainly for
      // one it does not.
      const path = `/open/${encodeURIComponent(target.objectKind)}/${encodeURIComponent(target.id)}`;
      const search = target.params
        ? new URLSearchParams(target.params).toString()
        : "";
      return web(search ? `${path}?${search}` : path);
    }

    case "account": {
      const page = `${WEB_BASE}/account/${target.page}`;
      return web(
        target.page === "renderer" && target.pod
          ? `${page}?pod=${encodeURIComponent(target.pod)}`
          : page
      );
    }

    case "guide":
      return web(`${WEB_BASE}/guides/${encodeURIComponent(target.slug)}`);
  }
}

/**
 * The exit of an object-nav address (`{ kind, id, view? }`, a lens door, a
 * signal's target): its page here, with the `view` it asks for when that view
 * applies to its kind (`objectNavViewApplies`, the one allowlist): a
 * session's `room` reads `/open/session/<id>?view=room`, and the session page
 * opens its room beside on arrival (finding fe236a17: it opened the session
 * page only). An unknown view is dropped, never forwarded raw.
 *
 * `decision-set` is the needs-you union's grouped decisions row: its `id` is
 * the decision ids, comma separated, and its page is Review's one-press set
 * (`/review?decisions=`, `decision-set.tsx`), never an object page. So is
 * `guide-set`: its `id` is a package's slug (`/review?guides=`, `guide-set.tsx`).
 */
export function objectDoorExit(door: {
  kind: string;
  id: string;
  view?: string;
}): Exit {
  if (door.kind === "decision-set") {
    const ids = door.id.split(",").map(encodeURIComponent).join(",");
    return web(`/review?decisions=${ids}`);
  }
  if (door.kind === "guide-set")
    return web(`/review?guides=${encodeURIComponent(door.id)}`);
  return openIn({
    kind: "object",
    objectKind: door.kind,
    id: door.id,
    ...(objectNavViewApplies(door.kind, door.view)
      ? { params: { view: door.view! } }
      : {}),
  });
}

/**
 * A marketplace publisher's own page — where a showcase-only listing installs
 * from. The one exit to a third-party origin, so it is its
 * own door: only an https address resolves (the pod already refuses any other
 * scheme in a source's index; this is the second check, at the link), and
 * anything else is `null` — no link at all rather than a `javascript:` one.
 */
export function publisherExit(url: string | null | undefined): Exit | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
      return null;
    }
    return web(parsed.toString());
  } catch {
    return null;
  }
}

/**
 * The phone's pairing link for a person who has just joined this pod (the
 * invite's Done screen): `synap://pair?v=1&pod=<pod origin>[&email=]`, the
 * grammar of `buildPairLink`
 * (`synap-app/packages/headless/src/deep-link-constants`, mirrored and pinned
 * in `__tripwires__/cross-repo-parity.test.ts`). On a phone Relay reads it and
 * offers that pod's own sign-in with the email filled in. It carries hints
 * only, never a secret: a forged link can at worst pre-fill an email field.
 * Offered on a phone only (`joinedDoors`).
 *
 * `null` (no link at all) for a pod no app can reach from a link, as
 * `buildPairLink` refuses it: not http(s), loopback, or plain http on a public
 * host.
 */
export function pairLink(podUrl: string, email?: string): string | null {
  let url: URL;
  try {
    url = new URL(podUrl);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "::1" ||
    host === "0.0.0.0" ||
    /^127\./.test(host)
  ) {
    return null;
  }
  // A pod's console is served over https; plain http only on a local network,
  // which the console never names publicly. Refuse it rather than mirror the
  // LAN list: no invite email links to a LAN console.
  if (url.protocol === "http:") return null;
  const params = new URLSearchParams({ v: "1", pod: url.origin });
  if (email) params.set("email", email);
  return `synap://pair?${params.toString()}`;
}

/**
 * Where a person who has just joined this pod goes next (the invite's Done
 * screen), most useful first.
 *
 *   1. `relay` — ON A PHONE only: the mobile app (`pairLink`: it opens this
 *      pod's sign-in with the email filled in), with its install page beside
 *      it. Absent when the pod has no public https address.
 *   2. `app` — each app the company uses on this pod ("Apps your company
 *      uses": the apps a pod admin approved for everyone, `apps.podApproved`,
 *      which every member reads), at its own https page.
 *   3. `phone` — the mobile app's install page, when no `relay` door stands.
 *   4. `console` — this pod's console home (signed in) or its sign-in.
 */
export type JoinedDoor =
  | { kind: "relay"; href: string }
  | { kind: "app"; href: string; name: string }
  | { kind: "phone"; exit: Exit }
  | { kind: "console"; href: string; signIn: boolean };

/** An app the company uses, as `apps.podApproved` lists it (the fields a door reads). */
export interface JoinedPodApp {
  name: string;
  domain: string | null;
  /** Its own https page, as the pod read it; null = nowhere to open. */
  href: string | null;
}

export function joinedDoors({
  podUrl,
  email,
  signedIn,
  onPhone,
  apps = [],
}: {
  podUrl: string;
  email?: string;
  signedIn: boolean;
  onPhone: boolean;
  apps?: readonly JoinedPodApp[];
}): JoinedDoor[] {
  const doors: JoinedDoor[] = [];
  const pair = onPhone ? pairLink(podUrl, email) : null;
  if (pair) doors.push({ kind: "relay", href: pair });
  const seen = new Set<string>();
  for (const app of apps) {
    // Only a plain https page: `publisherExit` is the one door to an origin
    // that is not ours.
    const exit = publisherExit(app.href);
    if (!exit || seen.has(exit.href)) continue;
    seen.add(exit.href);
    doors.push({
      kind: "app",
      href: exit.href,
      name: app.name || app.domain || new URL(exit.href).host,
    });
  }
  if (!pair) {
    doors.push({ kind: "phone", exit: web(MOBILE_FALLBACK.href) });
  }
  doors.push({
    kind: "console",
    href: signedIn ? "/" : signInHref("/"),
    signIn: !signedIn,
  });
  return doors;
}
