import { POD_PUBLIC_URL_CONFIGURATION_ERROR } from "./public-pod-url";

/**
 * The one `fetch` the console's tRPC client uses to reach the pod.
 *
 * The pod's address is a request-time value (`lib/pod-address.ts`). When it is
 * missing (a failed server render leaves the browser to render alone, and the
 * root layout's inline script never runs), the client's URL is a bare
 * `/trpc/...`, which would go to THIS Next app and come back as an HTML 500.
 * That is a deployment error, not a pod answer: refuse it by name instead of
 * sending it (a relative target never reaches the network).
 */
export function podFetch(
  url: URL | RequestInfo,
  options?: RequestInit
): Promise<Response> {
  if (typeof url === "string" && url.startsWith("/")) {
    return Promise.reject(new Error(POD_PUBLIC_URL_CONFIGURATION_ERROR));
  }
  return fetch(url, { ...options, credentials: "include" });
}
