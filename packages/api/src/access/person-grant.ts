/**
 * TEAM ROLES, step 3: a person's team roles narrow what they READ, the way a
 * key's grant narrows what the key reads (design: pod document 0c7c93e2).
 *
 * The person's grant is built ONCE per async context (`withPersonGrantOf`,
 * @synap/database team-roles.ts) and entered beside the key grant. The read
 * clause (`grantReadPredicate`, access/grant-read.ts) ANDs the two, so every
 * scoped read narrows by both: an agent reads its key grant ∩ its person's
 * person grant ∩ the floor.
 *
 * When every role the person holds is a system row, no person grant is
 * entered: no behaviour change.
 *
 * WHO ENTERS IT (pinned by `person-grant-read-coverage.tripwire.test.ts`):
 *  - the request doors: tRPC (`protectedProcedure`, `scopedProcedure`, a
 *    request served over HTTP: `runPersonGrantIfServed`), Hub REST
 *    (`personGrantHubMiddleware`, after auth: a key, an app's person token, a
 *    session, an AI-service turn), MCP (the HTTP handler), the external API;
 *  - every run that acts for a person outside a request with a key's grant
 *    (`runForPerson`: a replayed write, an import, a PR observation, a turn's
 *    inputs, a published page's reads) and an automation run (jobs);
 *  - the access door (`door.ts`) for the principal it judges: realtime rooms.
 *
 * Imports only packages realtime ships: `door.ts` is vendored into it.
 */

import {
  db,
  getRequestPersonGrant,
  runWithGrant,
  withPersonGrantOf,
  type KeyGrant,
  type PersonGrant,
} from "@synap/database";
import { allowedQualifiers, permits } from "@synap/governance-policy/grants";

/** Run `fn` with the person's grant in force (see the head). */
export function runWithPersonGrantOf<T>(
  personId: string | null | undefined,
  fn: () => T | Promise<T>
): Promise<T> {
  return withPersonGrantOf(db, personId, fn);
}

/**
 * A run that acts for a person outside a request, under a key's grant (or
 * none): the key's grant AND the person's. Never `runWithGrant` alone there.
 */
export function runForPerson<T>(
  personId: string | null | undefined,
  grant: KeyGrant | null | undefined,
  fn: () => T | Promise<T>
): Promise<T> {
  return runWithGrant(grant, () => runWithPersonGrantOf(personId, fn));
}

/**
 * Hub REST: right after auth (it needs the resolved person, `userId`: the
 * person a key, an app token or an AI turn acts for).
 */
export async function personGrantHubMiddleware(
  c: { get: (key: "userId") => unknown },
  next: () => Promise<void>
): Promise<void> {
  const userId = c.get("userId");
  await runWithPersonGrantOf(typeof userId === "string" ? userId : null, next);
}

/**
 * Does the person read EVERYTHING a space streams (every kind and its
 * events)? A live room carries every record of its space, which no per-row
 * clause can narrow in flight: a role that reads less is refused the room.
 * `spaceId` null: the person's own pod-wide stream (`user:` room).
 */
export function personReadsWholeStream(
  person: PersonGrant | undefined,
  spaceId: string | null
): boolean {
  if (!person) return true;
  const scopes =
    spaceId === null
      ? [{ permissions: person.podPermissions }]
      : person.grant.scopes.filter((s) => s.workspaceIds?.includes(spaceId));
  return scopes.some(
    (s) =>
      allowedQualifiers(s, "entity", "read") === "all" &&
      permits(s, { subject: "event", action: "read", workspaceId: spaceId })
  );
}

/** The person grant in force for the current context (re-exported). */
export { getRequestPersonGrant };
