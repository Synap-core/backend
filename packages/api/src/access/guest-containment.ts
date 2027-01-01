/**
 * GUEST CONTAINMENT — the one refusal for a signed-in GUEST (a `project_members`
 * role `guest` with no pod participation, `podGuestWhere`).
 *
 * A person who was sent ONE PAGE by name and holds no seat (0588,
 * `podPageRecipientWhere`) is a guest here too: `audience()` answers "guest" for
 * both, so every door below contains both.
 *
 * A guest was let in to READ what an owner shared with them. Every read floor
 * already narrows a guest to the exposure branch, but the write doors did not
 * know guests exist: `workspaces.create` wrote an owned workspace, which IS
 * participation (`podParticipantWhere`: "owns a workspace"), so one call turned
 * a guest into a pod reader. Refusing per router would leave the next door
 * open, so the refusal sits on the base procedures and on the two non-tRPC
 * authenticated doors:
 *
 *   - tRPC: `guestContainmentMiddleware` on `publicProcedure` (every procedure
 *     is built from it) and again after `apiKeyMiddleware` (which sets the
 *     principal later in the chain). Every MUTATION a guest sends over tRPC HTTP
 *     is refused unless its path is in `GUEST_MUTATION_ALLOWLIST`. Queries pass:
 *     they read through the access-layer floors, which are guest-correct on
 *     their own.
 *   - Hub REST (`hubAuthMiddleware`) and MCP (`POST /mcp`): a guest is refused
 *     on EVERY route. Those doors serve agents, the IS and tooling; a guest has
 *     no use for them, and their ~50 sub-routers were never audited for guests.
 *   - Every other Hono door that signs a person in with the session
 *     `authMiddleware` (`/api/chat`, `/api/files`, `/api/capture`, the WebSocket
 *     ticket, …): {@link refuseGuestSession} right after it. The chat and
 *     capture doors run agents as the caller and the upload door writes
 *     documents, none of which a guest may do. The set is derived by the
 *     `session-doors-refuse-guests` tripwire (apps/api).
 *
 * The audience comes from `AccessContext.audience()`, i.e. the SAME SQL
 * predicates the floors embed, never a JS re-statement. It is resolved only for
 * a mutation (tRPC) or once per request (REST / MCP), and memoized per tRPC
 * request so a batch of mutations costs one probe.
 *
 * A signed-in principal with NO SEAT (audience `unknown`: not a guest, not a
 * member of anything) is refused the same writes, tRPC mutations and session
 * doors, with its own words; the allowlist is how it gets in. This does not
 * depend on why they have none: a page share that ended, a space that was
 * deleted, a sign-up whose invite was gone.
 *
 * The same doors carry the POD-ACCESS floor (`access/pod-access.ts`): a
 * signed-in principal that is not a guest and holds no access to the pod at
 * all. Wave B1 REPORTS it (`reportNoPodAccess`) at every site that refuses a
 * guest, and on every served tRPC procedure that needs a signed-in caller
 * ({@link podAccessReportMiddleware}); wave B3 refuses it there.
 */

import { maskJsonResponse } from "./hidden-fields.js";
import { runWithPersonGrantOf } from "./person-grant.js";
import { TRPCError } from "@trpc/server";
import type { MiddlewareHandler } from "hono";
import { t } from "../init-trpc.js";
import { podAudienceOf, reportNoPodAccess } from "./pod-access.js";

/**
 * The tRPC mutations a guest may call. Each entry must name a registered
 * mutation (the containment tripwire fails on a stale entry).
 *
 *   - `shares.redeemLink`: joining a project through a link is how a person
 *     BECOMES a guest, and a guest may redeem a second link. It writes a guest
 *     `project_members` row only, never a workspace or `pod_members` row.
 *   - `workspaces.acceptInvite` / `rejectInvite`: answering an owner's invite
 *     is the one sanctioned way a guest becomes a participant. The invite is
 *     owner-issued and email-bound.
 */
export const GUEST_MUTATION_ALLOWLIST: readonly string[] = [
  "shares.redeemLink",
  "workspaces.acceptInvite",
  "workspaces.rejectInvite",
];

/** The one message every guest refusal carries, on every door. */
export const GUEST_REFUSED_MESSAGE =
  "Guests can view what was shared with them but cannot make changes or use this door.";

/** The tRPC shape of the refusal. */
export function guestRefusedError(): TRPCError {
  return new TRPCError({ code: "FORBIDDEN", message: GUEST_REFUSED_MESSAGE });
}

/** What a signed-in person with no place on the pod is told by a write door. */
export const NO_SEAT_REFUSED_MESSAGE =
  "You are signed in, but you have no place on this pod. Ask one of its people to invite you.";

/** The JSON body of that refusal on the session doors (sent with status 403). */
export const NO_SEAT_REFUSED_BODY = {
  error: NO_SEAT_REFUSED_MESSAGE,
  code: "FORBIDDEN",
} as const;

/** The JSON body of the refusal on the REST doors (sent with status 403). */
export const GUEST_REFUSED_BODY = {
  error: GUEST_REFUSED_MESSAGE,
  code: "FORBIDDEN",
} as const;

/**
 * Is `userId` a guest? `requestKey` (the incoming `Request`) memoizes the probe
 * for the rest of that request, per principal (`podAudienceOf`, shared with the
 * pod-access floor). A failed probe throws and is not memoized: it never reads
 * as "not a guest".
 */
export async function isGuestPrincipal(
  userId: string,
  requestKey?: object | null
): Promise<boolean> {
  return (await podAudienceOf(userId, requestKey)) === "guest";
}

/**
 * The requests that arrived over tRPC HTTP. `createContext` (the one context
 * factory both tRPC mounts use) marks each one; the guard judges exactly those.
 *
 * A context built INSIDE the server (`createCaller` from an approval, a form
 * submission, a hub REST handler) carries no marked request and is not probed:
 * its principal was already vetted by the door that built it (the hub and MCP
 * refuse guests themselves; approvals and form submissions run as the owner).
 * That also keeps the probe off unit tests that drive a router with a
 * hand-built context and a stubbed database.
 */
const servedRequests = new WeakSet<object>();

/** Mark `req` as an incoming tRPC request (called by `createContext`). */
export function markServedRequest(req: object): void {
  servedRequests.add(req);
}

/** Did `req` arrive over tRPC HTTP ({@link markServedRequest})? */
export function isServedRequest(req: object | null | undefined): boolean {
  return !!req && servedRequests.has(req);
}

/**
 * The tRPC doors' entry of the person's read grant (team roles, 0597;
 * `access/person-grant.ts`): only for a request that arrived over tRPC HTTP.
 * A caller built inside the server (MCP → Hub caller, a Hub REST handler, an
 * approval) already carries the person grant its own door entered; a unit
 * test driving a router with a hand-built context and a stubbed database is
 * not read (the rule of the guards above).
 */
export function runPersonGrantIfServed<T>(
  req: object | null | undefined,
  personId: string | null | undefined,
  fn: () => Promise<T>
): Promise<T> {
  return req && servedRequests.has(req)
    ? runWithPersonGrantOf(personId, fn, req)
    : fn();
}

/**
 * tRPC middleware: refuse a guest's mutation unless allowlisted. Runs before
 * input parsing, so a refused call never reaches the procedure body.
 */
export const guestContainmentMiddleware = t.middleware(
  async ({ ctx, type, path, next }) => {
    if (type !== "mutation") return next();
    if (ctx.authenticated !== true || !ctx.userId) return next();
    if (!ctx.req || !servedRequests.has(ctx.req)) return next();
    if (GUEST_MUTATION_ALLOWLIST.includes(path)) return next();
    // Memoized per request: the request object is shared by every call of a
    // tRPC batch.
    const audience = await podAudienceOf(ctx.userId, ctx.req);
    if (audience === "guest") throw guestRefusedError();
    // NO SEAT at all: a write needs a place on the pod, and some writes would
    // GIVE one (owning a space is participation). Unlike the read side of the
    // pod-access floor this is refused, not only reported.
    if (audience === "unknown") {
      await reportNoPodAccess(ctx.userId, ctx.req, `trpc:${path}`);
      throw new TRPCError({
        code: "FORBIDDEN",
        message: NO_SEAT_REFUSED_MESSAGE,
      });
    }
    return next();
  }
);

/**
 * tRPC middleware: the pod-access floor on every served procedure that needs a
 * signed-in caller (`protectedProcedure`, and `apiKeyProcedure` once the key
 * set the principal). REPORT mode (B1): it logs, never refuses. The admission
 * mutations a guest may call (`GUEST_MUTATION_ALLOWLIST`: accept an invite,
 * redeem a link) are how a person with no access gets in, so they are not
 * reported.
 */
export const podAccessReportMiddleware = t.middleware(
  async ({ ctx, path, next }) => {
    if (ctx.authenticated !== true || !ctx.userId) return next();
    if (!ctx.req || !servedRequests.has(ctx.req)) return next();
    if (GUEST_MUTATION_ALLOWLIST.includes(path)) return next();
    await reportNoPodAccess(ctx.userId, ctx.req, `trpc:${path}`);
    return next();
  }
);

/**
 * Hono middleware for a session-authenticated door: mount it right after
 * `authMiddleware` (which sets `userId`). A guest gets the one refusal, 403. A
 * failed audience probe throws (a 5xx), never a pass. A principal with no pod
 * access is REPORTED (B1, `access/pod-access.ts`).
 *
 * The rest of the request runs under the person's TEAM ROLES (0597), as a
 * tRPC or Hub REST request does, and its JSON answer leaves without the fields
 * hidden from them. Entered HERE because every session door must mount this
 * (tripwires `guest-containment-session-doors`, `session-doors-refuse-guests`),
 * so a new one cannot forget it. It is not a mask EXIT (`runMaskedExit`): the
 * chat door calls tRPC, whose own exit masks what it streams.
 */
export const refuseGuestSession: MiddlewareHandler = async (c, next) => {
  const userId = (c.get as (key: string) => unknown)("userId");
  if (typeof userId === "string" && userId) {
    if (await isGuestPrincipal(userId, c.req.raw)) {
      return c.json(GUEST_REFUSED_BODY, 403);
    }
    await reportNoPodAccess(userId, c.req.raw, `session:${c.req.path}`);
    // A write from somebody with no seat is refused, as on tRPC; a read is
    // reported only (B1).
    if (
      !["GET", "HEAD"].includes(c.req.method) &&
      (await podAudienceOf(userId, c.req.raw)) === "unknown"
    ) {
      return c.json(NO_SEAT_REFUSED_BODY, 403);
    }
    return runWithPersonGrantOf(userId, async () => {
      await next();
      await maskJsonResponse(c);
    });
  }
  return next();
};

/**
 * Hono middleware for a session-authenticated READ door that admits exactly
 * the principals a `podProcedure` QUERY admits (`trpc.ts`): mount it right
 * after `appSessionMiddleware()` (a Kratos session or a Synap app's device
 * token, never another bearer: the same gate as `/trpc`).
 *
 *   - no signed-in person → 401 (`protectedProcedure`);
 *   - a GUEST passes: a tRPC query is never refused to a guest
 *     ({@link guestContainmentMiddleware} judges mutations only), so a door
 *     that serves what a query serves does not refuse one either;
 *   - a principal with no pod access is REPORTED (B1), as
 *     {@link podAccessReportMiddleware} does; once B3 refuses it on tRPC,
 *     refuse it here too.
 *
 * First user: `GET /api/renderers/modules/:sha256` (decision a2e3315c), the
 * sha-addressed twin of `renderers.hostModules`.
 */
export const admitPodReadSession: MiddlewareHandler = async (c, next) => {
  const userId = (c.get as (key: string) => unknown)("userId");
  if (typeof userId !== "string" || !userId) {
    return c.json({ error: "Authentication required" }, 401);
  }
  await reportNoPodAccess(userId, c.req.raw, `session:${c.req.path}`);
  return next();
};
