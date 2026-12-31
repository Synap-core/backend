/**
 * Whose link may be shown. A record several members mirror carries one link per
 * connection, and a member's address can name THEIR account (a calendar `eid`)
 * or open for nobody else. So a reader gets the address of a link only when it
 * is active and its connection is their own: the same LINK OWNERSHIP rule as
 * `resolve-open-target.ts`. A link with no connection row (a sentinel, a
 * deleted connection) has no provable owner: no address, fail closed.
 *
 * WHICH addresses are a door is `external-target.ts` (`linkDoorFor`).
 *
 * The caller has already authorized the read of the record itself.
 */
import { and, drizzleSql, eq, getDb, inArray, secrets } from "@synap/database";

import { linkDoorFor, type LinkDoor } from "./external-target.js";

export interface StoredLink {
  id: string;
  provider: string;
  url: string | null;
  status: string;
  nangoConnectionId: string;
}

/** Link id → its door, for the links `userId` may be shown. */
export async function ownLinkAddresses(
  links: readonly StoredLink[],
  userId: string
): Promise<Map<string, LinkDoor>> {
  const candidates = links.flatMap((l) => {
    const door = l.status === "active" ? linkDoorFor(l.provider, l.url) : null;
    return door ? [{ ...l, door }] : [];
  });
  if (candidates.length === 0) return new Map();
  // `secrets.id` is uuid, the link's connection id is text (it also holds
  // sentinels): compare as text, so a sentinel matches nothing.
  const idText = drizzleSql<string>`${secrets.id}::text`;
  const owned = await (
    await getDb()
  )
    .select({ id: idText })
    .from(secrets)
    .where(
      and(
        eq(secrets.userId, userId),
        inArray(idText, [
          ...new Set(candidates.map((l) => l.nangoConnectionId)),
        ])
      )
    );
  const mine = new Set(owned.map((s) => s.id));
  return new Map(
    candidates.flatMap((l) =>
      mine.has(l.nangoConnectionId) ? [[l.id, l.door] as const] : []
    )
  );
}

/** A door as `entities.get` sends it: `host` only when the door must name it. */
export function doorFields(door: LinkDoor | undefined) {
  if (!door) return {};
  return door.pinned ? { url: door.url } : { url: door.url, host: door.host };
}
