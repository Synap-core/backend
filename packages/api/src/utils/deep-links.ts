/**
 * deep-links.ts — the ONE builder for clickable links into the app.
 *
 * Every create/propose response surfaces a single canonical link of the form
 * `${PUBLIC_URL}/open/<id>` — a BARE object id (no type). The pod's public
 * `GET /open/:id` route (see apps/api/src/index.ts) resolves the id's type
 * and dispatches: proposals and (for humans) entity/view 302 to pod-admin;
 * unfurl bots and other kinds bounce to `synap://open/<type>/<id>`.
 * Emitting the bare-id origin (the pod itself) keeps one link shape.
 *
 * PUBLIC_URL is normalized exactly like capture.ts does it: force https (chat
 * clients such as Discord only linkify https, and `synap://` alone is not
 * clickable there) and strip any trailing slash. When PUBLIC_URL is unset we
 * fall back to the pod-relative path so the value is always a usable string.
 */

import { toPodAdminOrigin } from "./pod-admin-origin.js";

function publicBase(): string | undefined {
  return process.env.PUBLIC_URL?.replace(/^http:/, "https:").replace(/\/$/, "");
}

/**
 * The pod's public ORIGIN (`https://pod.example.com`), from the same
 * normalized PUBLIC_URL every link uses, or `undefined` when unset or
 * unparseable. A push carries it so a lock-screen answer queued before a pod
 * switch is never sent to the wrong pod.
 */
export function podPublicOrigin(): string | undefined {
  const base = publicBase();
  if (!base) return undefined;
  try {
    return new URL(base).origin;
  } catch {
    return undefined;
  }
}

/** `raw` as an http(s) base with no trailing slash, or `undefined`. */
function httpBase(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim().replace(/\/+$/, "");
  if (!trimmed) return undefined;
  try {
    const url = new URL(trimmed);
    return url.protocol === "https:" || url.protocol === "http:"
      ? trimmed
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Where this pod's published shares are read as a PAGE: its normalized base
 * (trailing slash stripped), or `undefined` when the pod has no public
 * address at all.
 *
 *   1. `SYNAP_SHARE_PAGE_URL`, when it is an http(s) URL: a Website Factory
 *      showcase site (one per brand) that serves `/d/<token>`.
 *   2. Else this pod's own console (pod admin, `toPodAdminOrigin` of
 *      `PUBLIC_URL`), which serves the same `/d/<token>` page itself
 *      (`apps/pod-admin/app/d/[token]`), so a hosted and a self-hosted pod
 *      both hand out a working page with no external site.
 *
 * `undefined` only when neither is usable: the pod hands out no page link,
 * and a publication still has its developer address.
 */
export function sharePageBase(): string | undefined {
  const configured = httpBase(process.env.SYNAP_SHARE_PAGE_URL);
  if (configured) return configured;
  const pod = httpBase(publicBase());
  if (!pod) return undefined;
  const admin = httpBase(toPodAdminOrigin(pod));
  // A host that names no console (`toPodAdminOrigin` hands it back as it
  // is) is the pod's API, which serves no `/d/` page: no page then.
  return admin && admin !== new URL(pod).origin ? admin : undefined;
}

/**
 * The page a stranger opens for a published share: `${base}/d/<token>` (the
 * showcase site's `/d/[token]` route, or pod admin's), or `undefined` when the
 * pod has no page base ({@link sharePageBase}).
 */
export function sharePageUrl(token: string): string | undefined {
  const base = sharePageBase();
  return base ? `${base}/d/${encodeURIComponent(token)}` : undefined;
}

/**
 * The DEVICE flavour of a link, chosen by the PRODUCER at build time.
 *
 * A producer always knows its audience — a push notification addressed to a
 * registered phone knows it is going to a phone — so the pod never has to guess
 * from a user-agent. `dispatchOpen` (apps/api/src/open-dispatch.ts) reads this
 * off the query string and, for `"mobile"`, bounces to `synap://` instead of
 * 302-ing to the desktop-only pod-admin review page.
 *
 * These two literals are the CONSUMER's `OPEN_CLIENT_PARAM` /
 * `OPEN_CLIENT_MOBILE`; `apps/api/src/open-kinds.lock.test.ts` freezes a copy of
 * this pair against them so the producer and the route cannot drift.
 */
export const OPEN_CLIENT_PARAM = "client";
export type OpenLinkClient = "mobile";

/**
 * Absolute, clickable link into the app: `${PUBLIC_URL}/open/<id>`.
 *
 * `opts.client` appends the device flavour (`?client=mobile`). Omit it for the
 * canonical, device-agnostic link — that stays byte-identical to what every
 * existing caller emits. `opts.kind` + `opts.surface` name ONE surface
 * attached to the object: `/open/<kind>/<id>?surface=<surfaceId>` (Surfaces
 * P3) — the object's page, opened on that surface.
 */
export function openLink(
  id: string,
  opts?: { client?: OpenLinkClient } & OpenPathOptions
): string {
  const base = publicBase();
  const path = openPath(id, opts);
  const withClient = opts?.client
    ? `${path}${path.includes("?") ? "&" : "?"}${OPEN_CLIENT_PARAM}=${opts.client}`
    : path;
  return base ? `${base}${withClient}` : withClient;
}

/**
 * `kind` types the link (`/open/<kind>/<id>`); `surface` opens the object's
 * page on one surface attached to it (`?surface=<surfaceId>`, needs `kind`).
 */
export interface OpenPathOptions {
  kind?: string;
  surface?: string;
}

/**
 * Pod-relative path: `/open/<id>`, `/open/<kind>/<id>`, or
 * `/open/<kind>/<id>?surface=<surfaceId>`.
 */
export function openPath(id: string, opts?: OpenPathOptions): string {
  const kind = opts?.kind ? `${encodeURIComponent(opts.kind)}/` : "";
  const path = `/open/${kind}${encodeURIComponent(id)}`;
  return opts?.kind && opts.surface
    ? `${path}?surface=${encodeURIComponent(opts.surface)}`
    : path;
}

/**
 * Typed deep link: `${PUBLIC_URL}/open/<type>/<id>`.
 *
 * The bare-id `/open/:id` route (apps/api/src/index.ts) is public, so it probes
 * only what changes its HTTP answer (proposal → review page; entity / view →
 * web host) and bounces every other id TYPELESS as `synap://open/<id>`; the
 * signed-in app then resolves the kind through `GET /api/hub/resolve/:id`
 * (which does know capability containers). A producer that already KNOWS the
 * kind uses the typed route `/open/:type/:id`, which carries it through with
 * no resolve round-trip.
 *
 * `type` is deliberately narrow (only what this pod actually emits) and MUST
 * stay a subset of `TYPED_OPEN_KINDS` (apps/api/src/open-dispatch.ts), which is
 * itself locked against pod-admin's HOST ∪ BOUNCE list by
 * `apps/api/src/open-kinds.lock.test.ts` — the lock carries a frozen copy of
 * this union so a kind emitted here can never outrun the route that serves it.
 *
 * `settings` takes a Settings SECTION as its id (`agents`): the door an owed
 * slot hands a person whose fix lives in Settings (e.g. "bind an agent").
 */
export const TYPED_DEEP_LINK_KINDS = ["capability", "settings"] as const;
export type TypedDeepLinkKind = (typeof TYPED_DEEP_LINK_KINDS)[number];

/** Absolute, clickable typed link: `${PUBLIC_URL}/open/<type>/<id>`. */
export function openTypedLink(type: TypedDeepLinkKind, id: string): string {
  const base = publicBase();
  const path = `/open/${type}/${encodeURIComponent(id)}`;
  return base ? `${base}${path}` : path;
}
