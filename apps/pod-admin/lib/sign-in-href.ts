/**
 * The ONE way the console builds a link to `/login` (tripwire
 * `__tripwires__/one-sign-in-link.test.ts`).
 *
 * Why one door: "Sign in again" links were hand-written in a dozen places,
 * and some fixed their destination to the page they were first written for.
 * On the onboarding step `/start/access` the recovery codes and authenticator
 * cards sent the person back to `/settings/security` after signing in, not to
 * the step they were on (founder, lab pod on v1.2.12, 19 Dec 2026). A link
 * built here carries the destination it is given, checked once by the same
 * rule `/login` reads it with (`safeReturnTo`).
 */
import { safeReturnTo } from "./safe-return-to";

export interface SignInLinkOptions {
  /**
   * Re-confirm a signed-in person (`/login?refresh=1`, Kratos `refresh=true`):
   * settings and step-ups that need a recent sign-in.
   */
  refresh?: boolean;
  /** `pod`: only a credential at this pod may confirm (no Synap Cloud). */
  credential?: "pod";
}

/**
 * `/login`, coming back to `returnTo` once signed in. `returnTo` is a
 * same-origin path; anything that would leave the origin (or loop on
 * `/login`) becomes `/`, exactly as `/login` itself would read it.
 */
export function signInHref(
  returnTo: string,
  opts: SignInLinkOptions = {}
): string {
  const params: string[] = [];
  if (opts.refresh) params.push("refresh=1");
  if (opts.credential) params.push(`credential=${opts.credential}`);
  params.push(`return=${encodeURIComponent(safeReturnTo(returnTo))}`);
  return `/login?${params.join("&")}`;
}

/**
 * The page the browser is on now: path, query and hash, so a sign-in comes
 * back to the same place on it. `fallback` answers during server rendering,
 * where there is no address to read.
 */
export function hereNow(fallback = "/"): string {
  if (typeof window === "undefined") return fallback;
  const { pathname, search, hash } = window.location;
  return `${pathname}${search}${hash}`;
}

/**
 * Where a Kratos login flow's own `return_to` leads, as a same-origin path,
 * or null when it names none this console may follow.
 *
 * Kratos sends the browser back to `/login?flow=<id>` with no `return` (an
 * error on a Synap Cloud round trip): the flow's `return_to` is the only
 * record of the destination. It holds one of two shapes
 * (`loginFlowReturnTo`, `lib/kratos-flow.ts`): the destination itself (a
 * re-authentication), or the `/login` page it was started on (a first
 * sign-in), whose own `return` is the destination.
 */
export function flowDestination(
  returnTo: string | undefined,
  origin: string
): string | null {
  if (!returnTo) return null;
  let url: URL;
  try {
    url = new URL(returnTo, origin);
  } catch {
    return null;
  }
  if (url.origin !== origin) return null;
  if (url.pathname === "/login") {
    const inner = url.searchParams.get("return");
    return inner ? safeReturnTo(inner) : null;
  }
  return safeReturnTo(`${url.pathname}${url.search}${url.hash}`);
}
