/**
 * The embedded sign-in of a person who came from an APP (`/sources/add` with
 * `app` + `return`): the broker's Connect UI is drawn in a frame on the connect
 * page, where it opens the provider's popup, closes it, and posts `connect`,
 * `error` and `close` to its parent (nango-server hosted-0.71.7,
 * `packages/connect-ui/src/lib/events.ts`: `{ type: "ready" }`,
 * `{ type: "connect", payload }`, `{ type: "error", payload }`,
 * `{ type: "close" }`, always with target origin `*`). As its own top-level tab
 * it only says "close this tab", so a person returning to an app by a phone's
 * secure sign-in window never came back by themselves.
 *
 * WHICH ORIGIN THE POD TRUSTS, with no hardcoded host. The link the Control
 * Plane (or the pod's own broker) returns names the Connect UI's host, and the
 * pod admits it only from what the deploy already says:
 *   - `NANGO_CONNECT_URL` (a pod with its own broker): that exact origin;
 *   - `CONTROL_PLANE_URL` (a pod brokered by a Control Plane): a host under the
 *     Control Plane's parent domain (`api.synap.live` trusts `*.synap.live`,
 *     so `connect.synap.live`). The Control Plane runs the Connect UI beside
 *     its own API; the pod already trusts that domain with its relay key.
 * Anything else (http, an IP, another domain, a port, credentials in the
 * address) is not framed: the page keeps today's flow (a tab).
 * Limit: the parent is "one label up", with a short list of two-label public
 * suffixes (`co.uk`...) kept out. It is not the Public Suffix List.
 *
 * Read from the console's own environment, per request (the proxy builds the
 * frame policy with it; `GET /api/connect-frame` hands the same answer to the
 * page), so the policy and the page's check can never disagree.
 */

/** The deploy's own words, as the console's container sees them. */
export interface ConnectFrameEnv {
  CONTROL_PLANE_URL?: string;
  NANGO_CONNECT_URL?: string;
}

/** What the pod trusts: exact origins, and the parent of its Control Plane. */
export interface ConnectFrameTrust {
  exact: string[];
  parent: string | null;
}

export const NO_CONNECT_FRAME_TRUST: ConnectFrameTrust = {
  exact: [],
  parent: null,
};

/** Two-label public suffixes where "one label up" would be a whole registry. */
const TWO_LABEL_SUFFIXES = new Set([
  "co.uk",
  "org.uk",
  "ac.uk",
  "gov.uk",
  "com.au",
  "co.nz",
  "co.jp",
  "co.in",
  "co.za",
  "com.br",
]);

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

/** A hostname fit for a wildcard: letters, digits, dashes, dots; no IP. */
function nameHost(host: string): boolean {
  return (
    /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(
      host
    ) && !IPV4.test(host)
  );
}

function parseHttps(raw: string | undefined | null): URL | null {
  if (!raw) return null;
  try {
    const url = new URL(raw.trim());
    if (url.protocol !== "https:") return null;
    if (url.username || url.password || url.port) return null;
    return nameHost(url.hostname) ? url : null;
  } catch {
    return null;
  }
}

/** The parent domain a Control Plane host's siblings live under, or null. */
export function parentDomainOf(host: string): string | null {
  if (!nameHost(host)) return null;
  const labels = host.split(".");
  if (labels.length === 2) return TWO_LABEL_SUFFIXES.has(host) ? null : host;
  const parent = labels.slice(1).join(".");
  return TWO_LABEL_SUFFIXES.has(parent) ? host : parent;
}

/** The trust read back from `GET /api/connect-frame`; anything odd is none. */
export function parseConnectFrameTrust(raw: unknown): ConnectFrameTrust {
  if (typeof raw !== "object" || raw === null) return NO_CONNECT_FRAME_TRUST;
  const { exact, parent } = raw as { exact?: unknown; parent?: unknown };
  return {
    exact: Array.isArray(exact)
      ? exact.filter(
          (o): o is string => typeof o === "string" && parseHttps(o) !== null
        )
      : [],
    parent:
      typeof parent === "string" && parentDomainOf(parent) === parent
        ? parent
        : null,
  };
}

export function connectFrameTrust(env: ConnectFrameEnv): ConnectFrameTrust {
  const exact = parseHttps(env.NANGO_CONNECT_URL)?.origin;
  const cp = parseHttps(env.CONTROL_PLANE_URL);
  return {
    exact: exact ? [exact] : [],
    parent: cp ? parentDomainOf(cp.hostname) : null,
  };
}

/** The Connect UI's origin when the link is one the pod trusts, else null. */
export function trustedFrameOrigin(
  link: unknown,
  trust: ConnectFrameTrust
): string | null {
  if (typeof link !== "string") return null;
  const url = parseHttps(link);
  if (!url) return null;
  if (trust.exact.includes(url.origin)) return url.origin;
  if (trust.parent && url.hostname.endsWith(`.${trust.parent}`)) {
    return url.origin;
  }
  return null;
}

/** The CSP source list for the trust; empty = nothing may be framed. */
export function connectFrameSources(trust: ConnectFrameTrust): string[] {
  return [
    ...trust.exact,
    ...(trust.parent ? [`https://*.${trust.parent}`] : []),
  ];
}

const APP_ID = /^[A-Za-z0-9_-]{1,200}$/;

/**
 * The ONE route that may frame the Connect UI: the connect page of a person
 * who came from an app (`/sources/add?app=<id>&return=https://...`, the same
 * test as `readConnectParams`). Every other path, and this one without an app,
 * keeps `frame-src 'none'`.
 */
export function isConnectFrameRequest(
  pathname: string,
  search: URLSearchParams
): boolean {
  return (
    pathname.replace(/\/+$/, "") === "/sources/add" &&
    APP_ID.test(search.get("app")?.trim() ?? "") &&
    (search.get("return") ?? "").startsWith("https://")
  );
}

/**
 * The frame policy of that route: only the trusted origins; `'none'` when the
 * pod trusts none (the page then keeps today's flow).
 */
export function connectFramePolicy(trust: ConnectFrameTrust): string {
  const sources = connectFrameSources(trust);
  return `frame-src ${sources.length > 0 ? sources.join(" ") : "'none'"}`;
}

/** What the frame may do: its popup, its own storage and calls, nothing more. */
export const CONNECT_FRAME_SANDBOX = [
  // The Connect UI's own scripts and its requests to its broker (CORS needs
  // its real origin, so allow-same-origin: it is NOT this console's origin).
  "allow-scripts",
  "allow-same-origin",
  // The provider's sign-in opens in a popup the frame starts itself, and that
  // popup must not inherit this sandbox or the provider's page breaks.
  "allow-popups",
  "allow-popups-to-escape-sandbox",
  // The broker's own page submits forms.
  "allow-forms",
  // Deliberately absent: allow-top-navigation (the frame cannot move this
  // page), allow-modals, allow-downloads, allow-pointer-lock.
].join(" ");

/** How long the frame has to say `ready` before the page keeps today's flow. */
export const CONNECT_FRAME_TIMEOUT_MS = 8_000;

export type ConnectFrameEvent =
  | { type: "ready" }
  | { type: "connect" }
  | { type: "error" }
  | { type: "close" };

export interface MessageLike {
  origin: string;
  source: unknown;
  data: unknown;
}

/**
 * A message of the frame, or null. Taken only from the trusted origin AND from
 * that frame's own window (a popup or another frame of the same origin is not
 * the frame); anything that is not one of the four known shapes is dropped.
 * The payload is never read: what the broker says proves nothing, the pod's
 * own read does.
 */
export function readConnectFrameMessage(
  event: MessageLike,
  expected: { origin: string; source: unknown }
): ConnectFrameEvent | null {
  if (!expected.source || event.source !== expected.source) return null;
  if (event.origin !== expected.origin) return null;
  const data = event.data;
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    return null;
  }
  const type = (data as { type?: unknown }).type;
  return type === "ready" ||
    type === "connect" ||
    type === "error" ||
    type === "close"
    ? { type }
    : null;
}
