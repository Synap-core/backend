/**
 * TEAM ROLES, step 3: a person's team roles narrow what they READ, the way a
 * key's grant narrows what the key reads (design: pod document 0c7c93e2).
 *
 * At a request's entry door the person's grant is built ONCE
 * (`personGrantOf`, @synap/database team-roles.ts) and entered in the request
 * context beside the key grant. The read clause (`grantReadPredicate`,
 * access/grant-read.ts) ANDs the two, so every scoped read narrows by both:
 * an agent reads its key grant ∩ its person's person grant ∩ the floor.
 *
 * When every role the person holds is a system row, no person grant is
 * entered: no behaviour change. Cached for the request only: a door nested in
 * another (MCP → Hub caller → tRPC) for the same person reads it once.
 *
 * The entry doors: tRPC (`protectedProcedure`, `scopedProcedure`, for a
 * request served over HTTP), Hub REST (after `hubAuthMiddleware`), MCP (the
 * HTTP handler, around the tool call) and the external API middleware.
 */

import {
  db,
  personGrantBuiltFor,
  personGrantOf,
  runWithPersonGrant,
} from "@synap/database";
import { isServedRequest } from "./guest-containment.js";

/**
 * Run `fn` with the person's grant in force. No person (an unauthenticated
 * door), or one already entered for them: `fn` as is. A failed read THROWS:
 * a person whose roles could not be read is never read as unlimited.
 */
export async function runWithPersonGrantOf<T>(
  personId: string | null | undefined,
  fn: () => T | Promise<T>
): Promise<T> {
  if (!personId || personGrantBuiltFor() === personId) return fn();
  const personGrant = await personGrantOf(db, personId);
  return runWithPersonGrant(personId, personGrant, fn);
}

/**
 * The tRPC doors' entry: only for a request that arrived over tRPC HTTP
 * (`isServedRequest`). A caller built inside the server (MCP → Hub caller, a
 * Hub REST handler, an approval) already carries the person grant its own
 * door entered; a unit test driving a router with a hand-built context and a
 * stubbed database is not read (the guest containment's rule).
 */
export function runPersonGrantIfServed<T>(
  req: object | null | undefined,
  personId: string | null | undefined,
  fn: () => Promise<T>
): Promise<T> {
  return isServedRequest(req) ? runWithPersonGrantOf(personId, fn) : fn();
}
