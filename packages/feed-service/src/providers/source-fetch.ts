/**
 * How a source's address is fetched. A person typed it, so it goes through the
 * pod's one guarded fetch (`safePublicFetch`): an outside address only, vetted
 * and pinned on every hop, redirects included.
 *
 * The one exception is an address on a service the OPERATOR configured in the
 * environment: RSSHub (`RSSHUB_URL`) for a feed or a JSON API, the control
 * plane (`CONTROL_PLANE_URL`) for a relay. Those may sit on the local network.
 * The whole origin must be the configured one (scheme, host and port): a
 * source cannot name another host, and a redirect is never followed there.
 */
import { safePublicFetch, type SafePublicFetchDeps } from "@synap/shared-utils";
import { controlPlaneBaseUrl } from "@synap-core/core/control-plane-url";

export interface SourceRequest {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
}

export interface SourceRedirects {
  /** Redirects followed to an outside address. Default 0: refused. */
  maxRedirects?: number;
  /** Which host a hop may name, and which ports (`safePublicFetch`). */
  deps?: Pick<SafePublicFetchDeps, "allowedPorts" | "isAllowedHost">;
}

const USER_AGENT = "SynapFeedService/1.0";

function originOf(url: string | null | undefined): string | null {
  try {
    return url ? new URL(url).origin : null;
  } catch {
    return null;
  }
}

async function fetchAddress(
  url: string,
  request: SourceRequest,
  operatorUrl: string | null | undefined,
  { maxRedirects = 0, deps }: SourceRedirects
): Promise<Response> {
  const configured = originOf(operatorUrl?.trim());
  if (configured !== null && originOf(url) === configured) {
    return fetch(url, { ...request, redirect: "manual" });
  }
  // The guarded fetch names no client by itself, and some APIs refuse that.
  const named = Object.keys(request.headers ?? {}).some(
    (name) => name.toLowerCase() === "user-agent"
  );
  return safePublicFetch(
    url,
    named
      ? request
      : {
          ...request,
          headers: { "User-Agent": USER_AGENT, ...request.headers },
        },
    maxRedirects,
    deps
  );
}

/** Fetch a feed or an API a person follows by its address. */
export function fetchSource(
  url: string,
  request: SourceRequest,
  redirects: SourceRedirects = {}
): Promise<Response> {
  return fetchAddress(url, request, process.env.RSSHUB_URL, redirects);
}

/**
 * Call a source's relay. It is sent this pod's own credential, so a redirect
 * is never followed.
 */
export function fetchRelay(
  url: string,
  request: SourceRequest
): Promise<Response> {
  return fetchAddress(url, request, controlPlaneBaseUrl(), {
    deps: { allowedPorts: "any" },
  });
}
