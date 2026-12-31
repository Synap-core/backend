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
 *    session, an AI-service turn), MCP (the HTTP handler), the external API,
 *    and every session door beside them (`refuseGuestSession`: files, chat,
 *    captures, dictation);
 *  - a capability link that reads as its person (the calendar feed);
 *  - every run that acts for a person outside a request with a key's grant
 *    (`runForPerson`: a replayed write, an import, a PR observation, a turn's
 *    inputs, a published page's reads, the morning brief, a session's recall,
 *    each reader of a live push) and an automation run (jobs);
 *  - the access door (`door.ts`) for the principal it judges: realtime rooms.
 *
 * Imports only packages realtime ships: `door.ts` is vendored into it.
 */

import {
  db,
  getRequestPersonGrant,
  getRequestViewerMask,
  hiddenFieldsAt,
  namesSubject,
  personRoleProbes,
  runWithGrant,
  withPersonGrantOf,
  type KeyGrant,
  type PersonGrant,
  type ViewerMask,
} from "@synap/database";
import {
  allowedQualifiers,
  permits,
  type GrantScope,
} from "@synap/governance-policy/grants";
import { parsePlace, placeSpaceIds } from "@synap-core/types/grants";
import { maskJsonResponse, runMaskedExit } from "./hidden-fields.js";

/** The spaces a scope names, through the one parse of its reach. */
const spacesOf = (scope: GrantScope) => placeSpaceIds(parsePlace(scope, "key"));

/**
 * Run `fn` with the person's grant in force (see the head). `request`: the
 * request object, so the procedures of one batch read the roles once.
 */
export function runWithPersonGrantOf<T>(
  personId: string | null | undefined,
  fn: () => T | Promise<T>,
  request?: object | null
): Promise<T> {
  return withPersonGrantOf(db, personId, fn, { request });
}

/**
 * For ONE live message with many listeners: one statement asks whether any role
 * limits any of them, and each is then entered with that answer. Asked anew for
 * every message (a socket outlives role changes; the answer is never kept).
 */
export async function personGrantsForMessage(
  personIds: readonly string[]
): Promise<<T>(personId: string, fn: () => T | Promise<T>) => Promise<T>> {
  const probes = await personRoleProbes(db, personIds);
  return (personId, fn) =>
    withPersonGrantOf(db, personId, fn, { probe: probes.get(personId) });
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
  c: { get: (key: string) => unknown; res: Response },
  next: () => Promise<void>
): Promise<void> {
  // A key that may name another user and did (`actingPersonMiddleware`) reads
  // as the person it names: their team roles apply, never the key owner's.
  const userId = c.get("actingPersonId") ?? c.get("userId");
  await runWithPersonGrantOf(typeof userId === "string" ? userId : null, () =>
    // Hidden fields (step 5): the answer leaves masked (`hidden-fields.ts`).
    runMaskedExit(next, async () => {
      await maskJsonResponse(c);
    })
  );
}

/** A project role that names records, or events, reads them all. */
function readsAllOfProject({ permissions }: GrantScope): boolean {
  const names = (subject: string) => namesSubject(permissions, subject);
  return (
    (!names("entity") ||
      allowedQualifiers({ permissions }, "entity", "read") === "all") &&
    (!names("event") ||
      permits({ permissions }, { subject: "event", action: "read" }))
  );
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
      : person.grant.scopes.filter((s) => spacesOf(s).includes(spaceId));
  // A role on a project reads less of what is filed there, in whichever space
  // it sits: the room cannot leave those records out. In a space they own, no
  // role limits them.
  const inProjects = [
    ...person.grant.scopes.filter((s) => !!s.projectIds?.length),
    ...(person.guestScopes ?? []),
  ];
  if (
    !(spaceId && person.ownedSpaceIds?.includes(spaceId)) &&
    inProjects.some((s) => !readsAllOfProject(s))
  )
    return false;
  return scopes.some(
    (s) =>
      allowedQualifiers(s, "entity", "read") === "all" &&
      permits(s, { subject: "event", action: "read", workspaceId: spaceId })
  );
}

/**
 * May the person read records of `kind` (none: any kind at all) somewhere a
 * space's list draws from: the space, or a project they hold a role in? For an
 * answer that must say "not available" rather than look empty.
 */
export function personReadsKind(
  person: PersonGrant | undefined,
  kind: string | undefined,
  spaceId: string
): boolean {
  if (!person) return true;
  return person.grant.scopes.some((s) => {
    if (!s.projectIds && !spacesOf(s).includes(spaceId)) return false;
    // A role that names no record leaves reading them to its base.
    if (!namesSubject(s.permissions, "entity")) return true;
    const kinds = allowedQualifiers(s, "entity", "read");
    if (kinds === "all") return true;
    return kind ? kinds.includes(kind) : kinds.length > 0;
  });
}

/**
 * Does the person SEE everything a stream carries (hidden fields, step 5)? A
 * live room pushes records whole, which no exit masks in flight: a person
 * from whom a field is hidden where the stream's records sit is refused the
 * room, as a narrowed read is. `spaceId` null: their pod-wide stream, which
 * carries every place (refused when anything is hidden from them anywhere).
 */
export function personSeesWholeStream(
  mask: ViewerMask | undefined,
  spaceId: string | null
): boolean {
  if (!mask) return true;
  if (spaceId === null) return false;
  // The space's own seat (or the pod's), and any project seat filed there.
  return (
    hiddenFieldsAt(mask, { workspaceId: spaceId }).size === 0 &&
    [...mask.projects.values()].every((hidden) => hidden.size === 0)
  );
}

/** The person grant in force for the current context (re-exported). */
export { getRequestPersonGrant, getRequestViewerMask };
