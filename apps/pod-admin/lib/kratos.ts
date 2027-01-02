/**
 * Kratos session helpers — server-side only. Used by `proxy.ts` and
 * the `/login` server component to gate every page.
 *
 * Both helpers fetch over the Next.js process's network namespace, not the
 * browser's, so we use the in-cluster URL (`http://backend:4000` in compose)
 * to avoid TLS / proxy overhead. The browser-public URL is read directly by
 * components that talk to Kratos client-side (forbidden, top-nav sign-out,
 * the login form).
 */

import { podCallerHeaders } from "./pod-caller-headers";
import { CONSOLE_VIEW_AS, POD_ADMIN_ROLES } from "@synap-core/types/console";
import type { PodConsoleView } from "./route-policy";

// Server-side URL: this Next.js process to the backend. Reads POD_URL first
// (set to `http://backend:4000` in compose), falls back to the public URL
// when running locally outside docker.
const INTERNAL_POD_URL = process.env.POD_URL ?? "http://localhost:4000";

export interface KratosIdentity {
  id: string;
  email: string;
  name: string | null;
}

export interface KratosWhoamiResponse {
  id: string;
  active: boolean;
  identity: {
    id: string;
    traits?: { email?: string; name?: string };
  };
}

/**
 * What the pod said about the inbound cookie. Three answers, because two
 * different things stop a whoami from returning an identity:
 *
 *   • `none`        — Kratos looked and there is no live session (401/403, or
 *                     an inactive one). Only this answer may send someone to
 *                     /login.
 *   • `unavailable` — the pod did not answer the question: unreachable, 5xx,
 *                     or 429 from the pod-edge rate limiter (budgeted per
 *                     session or client, see `pod-caller-headers.ts`). Reading
 *                     a 429 as "signed out" once bounced a signed-in operator
 *                     to /login, where the browser's own Kratos call then
 *                     refused a new login flow (`session_already_available`).
 */
export type SessionCheck =
  | { state: "active"; identity: KratosIdentity }
  | { state: "none" }
  | { state: "unavailable"; status: number | null };

/**
 * Check the inbound request's cookie against
 * `${POD_URL}/.ory/kratos/public/sessions/whoami`. Takes the inbound HEADERS,
 * not just the cookie, so the call also carries the client's address.
 */
export async function checkSession(incoming: Headers): Promise<SessionCheck> {
  const url = `${INTERNAL_POD_URL.replace(/\/$/, "")}/.ory/kratos/public/sessions/whoami`;

  let res: Response;
  try {
    res = await fetch(url, {
      method: "GET",
      headers: { Accept: "application/json", ...podCallerHeaders(incoming) },
      cache: "no-store",
    });
  } catch {
    return { state: "unavailable", status: null };
  }

  if (res.status === 401 || res.status === 403) return { state: "none" };
  if (!res.ok) return { state: "unavailable", status: res.status };

  let body: KratosWhoamiResponse;
  try {
    body = (await res.json()) as KratosWhoamiResponse;
  } catch {
    return { state: "unavailable", status: res.status };
  }

  if (!body.active) return { state: "none" };
  return {
    state: "active",
    identity: {
      id: body.identity.id,
      email: body.identity.traits?.email ?? "",
      name: body.identity.traits?.name ?? null,
    },
  };
}

/**
 * The answer an API route gives a caller it cannot serve, or null to proceed:
 * 401 for no session, 503 when the pod could not say — so the page can tell
 * "sign in again" from "try again" and never confuse the two. Every
 * `app/api/*` route that needs a signed-in caller asks this.
 */
export async function apiSessionDenial(req: Request): Promise<Response | null> {
  const check = await checkSession(req.headers);
  if (check.state === "active") return null;
  return check.state === "none"
    ? Response.json({ error: "Not signed in" }, { status: 401 })
    : Response.json(
        { error: "Couldn't reach the pod. Try again in a few seconds." },
        { status: 503 }
      );
}

/**
 * How long a page waits for a read that only shapes what it shows. A pod that
 * hangs must not keep the page blank, the account recovery page least of all:
 * past this the read is `unavailable` and the page draws without it. Never
 * for the session, nor for a role that decides whether the page opens: there
 * a slow answer is still the answer.
 */
export const SHOWN_READ_TIMEOUT_MS = 2_000;

/**
 * Whether the inbound session belongs to a pod admin.
 *
 * The cleanest available signal today is `trpc.sync.getStatus` (uses
 * `podAdminProcedure`) — it 200s for admins and 403s for everyone else.
 * No state-changing side effects on a GET. Any other answer (429, 5xx,
 * unreachable) is `unavailable`, not "member": a rate-limited probe must not
 * send an admin to /forbidden or shrink their nav. `timeoutMs` bounds the
 * wait where the role gates nothing.
 */
export async function podAdminRole(
  incoming: Headers,
  timeoutMs?: number
): Promise<"admin" | "member" | "unavailable"> {
  // Use the non-batched single-call form for simplicity. The tRPC HTTP
  // contract supports both — see https://trpc.io/docs/client/links/httpLink.
  const url = `${INTERNAL_POD_URL.replace(/\/$/, "")}/trpc/sync.getStatus`;

  let res: Response;
  try {
    res = await fetch(url, {
      method: "GET",
      headers: { Accept: "application/json", ...podCallerHeaders(incoming) },
      cache: "no-store",
      ...(timeoutMs ? { signal: AbortSignal.timeout(timeoutMs) } : {}),
    });
  } catch {
    return "unavailable";
  }

  if (res.status === 200) return "admin";
  if (res.status === 403) return "member";
  return "unavailable";
}

/**
 * Which console the inbound session's person is shown
 * (`preferences.consoleView`): their pod role and the level they view as.
 * Raw HTTP like the probe above (`lib/pod-trpc.ts`). A pod older than
 * `viewAs` says only which console: a member's is read as viewing as a
 * member, any other as their own role. Any answer that is not a well-formed
 * 200, or that takes longer than `SHOWN_READ_TIMEOUT_MS`, is `unavailable`:
 * the proxy then shows what the probe said and asks again on the next page.
 */
export async function podConsoleView(
  incoming: Headers
): Promise<PodConsoleView | "unavailable"> {
  const url = `${INTERNAL_POD_URL.replace(/\/$/, "")}/trpc/preferences.consoleView`;
  let res: Response;
  try {
    res = await fetch(url, {
      method: "GET",
      headers: { Accept: "application/json", ...podCallerHeaders(incoming) },
      cache: "no-store",
      signal: AbortSignal.timeout(SHOWN_READ_TIMEOUT_MS),
    });
  } catch {
    return "unavailable";
  }
  if (res.status !== 200) return "unavailable";
  try {
    const body = (await res.json()) as {
      result?: { data?: { json?: Partial<PodConsoleView> } };
    };
    const view = body.result?.data?.json;
    if (
      !view ||
      (view.view !== "admin" && view.view !== "member") ||
      (view.podRole !== null && typeof view.podRole !== "string")
    ) {
      return "unavailable";
    }
    // A role this console does not know (an editor, a custom one) is an
    // answer: the console the pod names, with no pod-admin role.
    const podRole = POD_ADMIN_ROLES.find((r) => r === view.podRole) ?? null;
    const shown = view.view === "admin" ? (podRole ?? "member") : "member";
    return {
      podRole,
      viewAs: CONSOLE_VIEW_AS.find((level) => level === view.viewAs) ?? shown,
      view: view.view,
    };
  } catch {
    return "unavailable";
  }
}
