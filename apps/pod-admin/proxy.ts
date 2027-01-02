/**
 * Pod Console auth gate.
 *
 * Next.js 16 renamed the `middleware` file convention to `proxy` — same
 * request-interception semantics, new filename + export name.
 *
 * Two checks for every page request below `(admin)/`:
 *
 *   1. Kratos session — `${POD_URL}/.ory/kratos/public/sessions/whoami`.
 *      No session → redirect to same-origin `/login?return=<current>`.
 *      Pod-admin owns its sign-in surface natively (`app/login/page.tsx`)
 *      so we never bounce through the legacy admin-ui SPA. That earlier
 *      redirect chain (`pod.X/admin/kratos?return=…`) had a known reload
 *      loop on `session_already_available`.
 *
 *   2. pod_admin role — uses `trpc.sync.getStatus` as a "may I admin?"
 *      probe (it's wrapped in `podAdminProcedure`, returning 403 for
 *      non-admins). Not admin → 307 to `/forbidden`, except on the
 *      self-service receivers and the member console (`lib/route-policy.ts`).
 *
 * When the pod cannot ANSWER either question (unreachable, 5xx, 429 from its
 * rate limiter) the request gets a 503 "try again" page — never /login and
 * never /forbidden. Those two are verdicts about the person; a busy pod is
 * not one (`lib/kratos.ts` `SessionCheck`).
 *
 * Public exemptions: `/login`, `/forbidden`, `/api/*`, `/_next/*`,
 * static files, and the published copy page `/d/<token>` (matched, then let
 * through: `lib/public-copy.ts`).
 *
 * Runtime: explicitly Node.js so we can do server-to-server fetches
 * against the pod's private Kratos host without Edge runtime quirks.
 */

import { NextResponse, type NextRequest } from "next/server";
import {
  FRAME_ANCESTORS_ENV,
  FRAME_CSP_ENV,
  frameAncestorsRule,
  frameCspHeaders,
  frameCspMode,
  isSheetRequest,
} from "./lib/frame-csp";
import {
  connectFramePolicy,
  connectFrameTrust,
  isConnectFrameRequest,
} from "./lib/connect-frame";
import { gateAnswers } from "./lib/gate-cache";
import {
  PUBLIC_COPY_RESPONSE_HEADERS,
  PUBLIC_PAGE_COPY,
  PUBLIC_PAGE_HEADER,
  READER_LOCALE_HEADER,
  isPublicCopyPath,
  speaksReaderLocale,
  withoutPodHeaders,
} from "./lib/public-copy";
import {
  CONSOLE_POD_ROLE_HEADER,
  CONSOLE_ROLE_HEADER,
  CONSOLE_UNSETTLED_HEADER,
  CONSOLE_VIEW_AS_HEADER,
  isMatcherExcluded,
  isMemberConsolePath,
  isSelfService,
  showsConsoleRole,
} from "./lib/route-policy";
import { signInHref } from "./lib/sign-in-href";

export const config = {
  // Match every page request EXCEPT the public exemptions. Must stay a
  // literal (Next reads it statically); `lib/route-policy.test.ts` proves it
  // equals `MATCHER_EXCLUDED_PREFIXES`.
  matcher: [
    /*
     * Match all request paths except for:
     * - api routes (we exempt /api/* — the only API route is /api/health)
     * - _next/static / _next/image
     * - favicon, robots, etc.
     * - the /login and /forbidden pages themselves (otherwise the
     *   redirect target would loop through the auth check)
     * - /recovery — "Can't sign in?" is read by someone who is signed out
     */
    "/((?!api|_next/static|_next/image|favicon.ico|robots.txt|login|recovery|forbidden|setup|invite).*)",
    // The public PAGES above, matched again for the frame policy only: they
    // pass through ungated (`proxy` below). A document loaded without the
    // policy keeps it missing on every page the reader then reaches by a
    // client-side move (sign-in ends with `router.replace(returnTo)`), so
    // every page document carries it. `lib/frame-csp.test.ts` pins this list.
    "/((?:login|recovery|forbidden|setup|invite).*)",
  ],
};

export async function proxy(req: NextRequest) {
  // A public page: never gated, only given the frame policy, and none of
  // the headers only the proxy sets (identity, role, the public-page mark)
  // reaches it from a client.
  if (isMatcherExcluded(req.nextUrl.pathname)) {
    const headers = withoutPodHeaders(req.headers);
    if (speaksReaderLocale(req.nextUrl.pathname)) {
      headers.set(READER_LOCALE_HEADER, "1");
    }
    return withFrameCsp(NextResponse.next({ request: { headers } }), req);
  }
  // A published copy (`/d/<token>`): never gated, never indexed, and its
  // layout told to mount nothing that reads the pod (`lib/public-copy.ts`).
  if (isPublicCopyPath(req.nextUrl.pathname)) {
    return withFrameCsp(publicCopyPage(req), req);
  }
  return withFrameCsp(await gate(req), req);
}

/**
 * The public copy page passes ungated. Its request carries the public-page
 * mark (set here) and no other header only the proxy sets (every `x-pod-*`
 * a client sent is deleted, derived from the prefix: identity, role, and any
 * header the gate sets later); its response carries noindex, no-referrer,
 * no-store.
 */
function publicCopyPage(req: NextRequest): NextResponse {
  const requestHeaders = withoutPodHeaders(req.headers);
  requestHeaders.set(PUBLIC_PAGE_HEADER, PUBLIC_PAGE_COPY);
  const res = NextResponse.next({ request: { headers: requestHeaders } });
  for (const [name, value] of Object.entries(PUBLIC_COPY_RESPONSE_HEADERS)) {
    res.headers.set(name, value);
  }
  return res;
}

/**
 * The console's frame policy on every response the proxy answers
 * (`lib/frame-csp.ts`: what it stops, who may frame a page, the settings).
 * Read per request, so `POD_ADMIN_FRAME_CSP` and `POD_ADMIN_FRAME_ANCESTORS`
 * apply on a restart, never a rebuild.
 */
function withFrameCsp(res: NextResponse, req: NextRequest): NextResponse {
  const sheet = isSheetRequest(req.nextUrl.pathname, req.nextUrl.searchParams);
  for (const header of frameCspHeaders(
    frameCspMode(process.env[FRAME_CSP_ENV]),
    sheet,
    frameAncestorsRule(process.env[FRAME_ANCESTORS_ENV]),
    // The one route that may frame the broker's Connect UI (an app's person
    // connecting a tool): its origin only. Every other page: `'none'`.
    isConnectFrameRequest(req.nextUrl.pathname, req.nextUrl.searchParams)
      ? connectFramePolicy(connectFrameTrust(process.env))
      : undefined
  )) {
    res.headers.set(header.name, header.value);
  }
  return res;
}

async function gate(req: NextRequest): Promise<NextResponse> {
  const currentUrl = req.nextUrl.pathname + req.nextUrl.search;
  const path = req.nextUrl.pathname;

  // Collapse /open/proposal/:id → /proposal/:id before auth so login's
  // return URL is the final review surface (no post-login extra hop).
  // Id charset matches open-params SAFE_ID_RE. Other /open/* paths unchanged.
  const openProposalMatch = path.match(
    /^\/open\/proposal\/([A-Za-z0-9_-]{1,64})$/
  );
  if (openProposalMatch) {
    const target = req.nextUrl.clone();
    target.pathname = `/proposal/${openProposalMatch[1]}`;
    return NextResponse.redirect(target, 307);
  }

  // This is a deliberately data-free bootstrap page. A browser can read and
  // scrub its fragment before native sign-in, preserving the requester-held
  // redemption proof across a Kratos redirect. It cannot inspect, redeem, or
  // review a connection request without a local Pod session.
  if (
    path === "/connection-requests/new" ||
    path === "/connection-requests/error"
  ) {
    return NextResponse.next({
      request: { headers: withoutPodHeaders(req.headers) },
    });
  }

  // Self-service receivers need only the session (each one's reason lives
  // in `lib/route-policy.ts`). The member console (`/home`, `/review`)
  // opens for any member but still asks the role, because the nav it
  // renders depends on it; so do the few self-service pages that show
  // something by role (`showsConsoleRole`), where the answer gates nothing.
  // Everything else is pod_admin or /forbidden.
  // Both questions go out together and a positive answer is reused for 30 s
  // (`lib/gate-cache.ts`); the verdicts below are read in the same order as
  // before: the session first, then the role.
  const needsRole = isMemberConsolePath(path) || !isSelfService(path);
  const answers = await gateAnswers(
    req.headers,
    needsRole || showsConsoleRole(path),
    needsRole
  );

  // ── 1. Kratos session ─────────────────────────────────────────────
  const { session } = answers;
  if (session.state === "unavailable") return podUnavailable();
  if (session.state === "none") {
    const loginUrl = new URL(signInHref(currentUrl), req.url);
    return NextResponse.redirect(loginUrl);
  }
  const { identity } = session;

  // ── 2. pod_admin role ─────────────────────────────────────────────
  // The probe's answer is the GATE (may they open admin pages?). The console
  // they are SHOWN can be smaller: an owner or admin who views as a member
  // sees the member console, yet keeps the admin gate, so a link to an admin
  // page still opens for them.
  if (needsRole) {
    const answer = answers.role;
    if (answer === null || answer === "unavailable") return podUnavailable();
    if (answer === "member" && !isMemberConsolePath(path)) {
      return NextResponse.redirect(new URL("/forbidden", req.url));
    }
  }
  const { shown } = answers;

  // Pass identity to downstream pages via request headers — useful for
  // server components that want to render the operator's name without
  // re-doing the whoami call. Every header only the proxy sets is dropped
  // first, so none is ever the client's; the public-page mark stays off.
  const requestHeaders = withoutPodHeaders(req.headers);
  requestHeaders.set("x-pod-admin-id", identity.id);
  requestHeaders.set("x-pod-admin-email", identity.email);
  if (identity.name) requestHeaders.set("x-pod-admin-name", identity.name);
  // The role, their pod role and the level they view as shape what the
  // console shows (data stays gated server-side): set only where the pod
  // answered.
  if (shown) {
    requestHeaders.set(CONSOLE_ROLE_HEADER, shown.role);
    if (shown.podRole) {
      requestHeaders.set(CONSOLE_POD_ROLE_HEADER, shown.podRole);
    }
    requestHeaders.set(CONSOLE_VIEW_AS_HEADER, shown.viewAs);
  }
  // Asked, and an answer is missing (`role` is null where it was not asked).
  if (answers.role !== null && !shown?.settled) {
    requestHeaders.set(CONSOLE_UNSETTLED_HEADER, "1");
  }
  if (speaksReaderLocale(path)) requestHeaders.set(READER_LOCALE_HEADER, "1");

  return NextResponse.next({ request: { headers: requestHeaders } });
}

/**
 * The pod did not answer "who is this?". Self-contained HTML (no app chrome:
 * the layout would need the very answers we lack), and a 503 so a prefetch
 * never caches it as the page. Its colours are the console theme's own
 * (`tailwind.config.ts`: dark by default, the light theme when the browser
 * asks for it), and Refresh is a plain link to this same address — no script.
 */
function podUnavailable(): NextResponse {
  return new NextResponse(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="dark light"><title>Pod Console</title><style>body{font-family:ui-sans-serif,system-ui,sans-serif;max-width:32rem;margin:0 auto;padding:4rem 1rem;line-height:1.5;color:#ECECEA;background:#0B0C0A}h1{font-size:1.25rem;font-weight:500;margin:0 0 .5rem}p{margin:0 0 1rem;color:rgba(236,236,234,.75)}.btn{display:inline-block;padding:.5rem 1rem;border-radius:12px;background:#047857;color:#fff;text-decoration:none;font-weight:500}.btn:hover{opacity:.9}.btn:focus-visible{outline:2px solid #34D399;outline-offset:2px}@media (prefers-color-scheme:light){body{color:#1A1A19;background:#FAF9F6}p{color:rgba(26,26,25,.75)}.btn:focus-visible{outline-color:#10B981}}</style></head><body><main><h1>Your pod didn’t answer just now</h1><p>The pod is busy or restarting, so the console couldn’t check your sign-in. Nothing was signed out.</p><p>Try again in a few seconds.</p><a class="btn" href="">Refresh</a></main></body></html>`,
    {
      status: 503,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Retry-After": "10",
      },
    }
  );
}
