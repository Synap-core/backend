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
 * WHICH ORIGIN THE POD TRUSTS: exactly ONE, from what the deploy already says,
 * with no hardcoded host:
 *   - `NANGO_CONNECT_URL` (a pod with its own broker), when set: that origin;
 *   - else, for a pod brokered by a Control Plane, the CONVENTION: the Control
 *     Plane's API host is `api.<domain>` and its Connect UI is
 *     `https://connect.<domain>` (`api.synap.live` -> `https://connect.synap.live`).
 *     A Control Plane host that does not start with `api.` frames nothing
 *     unless `NANGO_CONNECT_URL` is set.
 * The link the broker returned must have exactly that origin (https, no port,
 * no credentials). Never a wildcard: `*.synap.live` would also match every
 * client pod (`x.pod.synap.live`) and sibling services. Anything else is not
 * framed: the page keeps today's flow (a tab).
 *
 * Read from the console's own environment, per request (the proxy builds the
 * frame policy with it; `GET /api/connect-frame` hands the same answer to the
 * page), so the policy and the page's check can never disagree.
 */

/** The deploy's own words, as the console's container sees them. */
export interface ConnectFrameEnv {
  /** `process.env` itself is passed: the rest is not read. */
  [name: string]: string | undefined;
  CONTROL_PLANE_URL?: string;
  NANGO_CONNECT_URL?: string;
}

/** What the pod trusts: the exact origin(s) that may be framed (at most one). */
export interface ConnectFrameTrust {
  exact: string[];
}

export const NO_CONNECT_FRAME_TRUST: ConnectFrameTrust = { exact: [] };

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

/** A hostname fit to trust: letters, digits, dashes, dots; no IP. */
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

/**
 * The Connect UI origin a Control Plane host names by convention
 * (`api.<domain>` -> `https://connect.<domain>`), or null when it does not fit.
 */
export function conventionConnectOrigin(cpHost: string): string | null {
  if (!nameHost(cpHost) || !cpHost.startsWith("api.")) return null;
  const domain = cpHost.slice("api.".length);
  return nameHost(domain) ? `https://connect.${domain}` : null;
}

/**
 * The trust read back from `GET /api/connect-frame`; anything odd is none, and
 * so is the console's OWN origin (a mis-set `NANGO_CONNECT_URL`): framed there,
 * scripts + same-origin would undo the sandbox.
 */
export function parseConnectFrameTrust(
  raw: unknown,
  consoleOrigin: string
): ConnectFrameTrust {
  const exact = (raw as { exact?: unknown } | null)?.exact;
  const origin =
    Array.isArray(exact) && typeof exact[0] === "string"
      ? parseHttps(exact[0])?.origin
      : undefined;
  return origin && origin !== consoleOrigin
    ? { exact: [origin] }
    : NO_CONNECT_FRAME_TRUST;
}

export function connectFrameTrust(env: ConnectFrameEnv): ConnectFrameTrust {
  const own = parseHttps(env.NANGO_CONNECT_URL)?.origin;
  if (own) return { exact: [own] };
  const cp = parseHttps(env.CONTROL_PLANE_URL);
  const byConvention = cp ? conventionConnectOrigin(cp.hostname) : null;
  return byConvention ? { exact: [byConvention] } : NO_CONNECT_FRAME_TRUST;
}

/** The Connect UI's origin when the link has exactly the trusted one, else null. */
export function trustedFrameOrigin(
  link: unknown,
  trust: ConnectFrameTrust
): string | null {
  if (typeof link !== "string") return null;
  const url = parseHttps(link);
  return url && trust.exact.includes(url.origin) ? url.origin : null;
}

/** The CSP source list for the trust; empty = nothing may be framed. */
export function connectFrameSources(trust: ConnectFrameTrust): string[] {
  return [...trust.exact];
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
    pathname.replace(/(?<!\/)\/+$/, "") === "/sources/add" &&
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
