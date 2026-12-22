/**
 * The session gate in front of the main `/trpc` mount.
 *
 * Every `/trpc/*` request needs a Kratos session, except calls to the public
 * procedures below (the two health probes, first-admin setup, invite preview, the console theme read).
 *
 * The skip is decided on the procedure list tRPC will EXECUTE, parsed the way
 * `@trpc/server` 11's fetch adapter parses it (`fetchRequestHandler`: the raw,
 * undecoded `URL.pathname`, endpoint and slashes trimmed; `resolveResponse`:
 * a batch path is split on ","), and only when EVERY procedure is public,
 * matched by exact name or namespace prefix. It used to test the raw path for
 * a substring, so `/trpc/health.x,n8nActions.createEntity?batch=1` (batching
 * is on by default) skipped the session and reached a session-only procedure.
 * We split on "," even without `?batch=1`: a comma path is then one unknown
 * procedure (404), so asking for a session there costs nothing.
 *
 * Tests: `trpc-session-gate.test.ts` (real session middleware + real adapter).
 */

import type { MiddlewareHandler } from "hono";
import { trpcPath } from "@synap/api/trpc-refusal";

/** Router namespaces whose every procedure is public. */
export const PUBLIC_TRPC_NAMESPACES = ["setup"] as const;

/**
 * Single public procedures inside otherwise session-only routers. `health` is
 * NOT a public namespace: only its two probes are public; `health.metrics`,
 * `health.readyDetails` and `health.migrations` need a session (audit
 * pod-routers F12: they disclosed the pod's activity and internals to anyone).
 */
export const PUBLIC_TRPC_PROCEDURES: ReadonlySet<string> = new Set([
  "health.alive",
  "health.ready",
  "workspaces.previewInvite",
  // The Pod Console's theme file: design tokens only, never a secret. pod-admin
  // reads it WITHOUT a cookie so the sign-in page is themed too; `set` and
  // `clear` stay session-only (pod admins), and the text is re-validated by
  // pod-admin on every read before a byte reaches a page.
  "consoleTheme.get",
]);

/** The procedure paths tRPC will run for this URL (batch paths split on ","). */
export function trpcProcedurePaths(url: string): string[] {
  return trpcPath(url).split(",");
}

function isPublicProcedure(procedurePath: string): boolean {
  if (PUBLIC_TRPC_PROCEDURES.has(procedurePath)) return true;
  return PUBLIC_TRPC_NAMESPACES.some((ns) =>
    procedurePath.startsWith(`${ns}.`)
  );
}

/** True only when EVERY procedure the request runs is public. */
export function isPublicTrpcRequest(url: string): boolean {
  const paths = trpcProcedurePaths(url);
  return paths.length > 0 && paths.every(isPublicProcedure);
}

/** `app.use("/trpc/*", trpcSessionGate(authMiddleware))`. */
export function trpcSessionGate(auth: MiddlewareHandler): MiddlewareHandler {
  return async (c, next) => {
    if (isPublicTrpcRequest(c.req.url)) return next();
    return auth(c, next);
  };
}
