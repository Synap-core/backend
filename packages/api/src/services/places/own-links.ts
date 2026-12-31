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
import {
  and,
  connectionSyncState,
  DIRECT_IMPORT_CONNECTION_ID,
  drizzleSql,
  eq,
  getDb,
  inArray,
  personOfOwner,
  secrets,
} from "@synap/database";

import { chosenSpaceOf } from "../event-sync/declared-record-kinds.js";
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

/**
 * The link rows of a record a reader may be shown. A reader sees the links of:
 *  - their own connections (an agent reads as the person it works for);
 *  - a connection that is not personal: pod-wide, or one whose owner chose the
 *    record's space for it (`intake.space`), so a record imported on purpose
 *    into a space keeps its source mark for everyone who reads that space.
 * Another person's personal link has no row at all. A link whose connection
 * cannot be read, or a direct import (no connection), is shown only to the
 * person who owns the record. One batched read per call; a failed read throws.
 *
 * The caller has already authorized the read of the record itself.
 */
export async function linksVisibleTo<L extends { nangoConnectionId: string }>(
  links: readonly L[],
  reader: string,
  record: { userId: string | null; workspaceId: string | null }
): Promise<L[]> {
  if (links.length === 0) return [];
  const database = await getDb();
  const readerPerson = (await personOfOwner(database, reader)) ?? reader;
  const isReader = async (owner: string | null): Promise<boolean> =>
    !!owner &&
    (owner === readerPerson ||
      (await personOfOwner(database, owner)) === readerPerson);
  const recordOwnerIsReader = await isReader(record.userId);

  const ids = [
    ...new Set(
      links
        .map((l) => l.nangoConnectionId)
        .filter((id) => id !== DIRECT_IMPORT_CONNECTION_ID)
    ),
  ];
  // `secrets.id` is uuid, the link's connection id is text (it also holds
  // sentinels): compare as text, so a sentinel matches nothing.
  const idText = drizzleSql<string>`${secrets.id}::text`;
  const connections =
    ids.length === 0
      ? []
      : await database
          .select({
            id: idText,
            owner: secrets.userId,
            podWide: secrets.isPodWide,
          })
          .from(secrets)
          .where(inArray(idText, ids));
  const chosenText = drizzleSql<string>`${connectionSyncState.connectionId}::text`;
  const intakes =
    connections.length === 0
      ? []
      : await database
          .select({ id: chosenText, intake: connectionSyncState.intake })
          .from(connectionSyncState)
          .where(
            inArray(
              chosenText,
              connections.map((c) => c.id)
            )
          );
  const chosen = new Map<string, Set<string>>();
  for (const row of intakes) {
    const space = chosenSpaceOf(row.intake);
    if (space) chosen.set(row.id, (chosen.get(row.id) ?? new Set()).add(space));
  }
  const byId = new Map(connections.map((c) => [c.id, c]));
  const ownerOk = new Map<string, boolean>();
  for (const c of connections) {
    if (!ownerOk.has(c.owner)) ownerOk.set(c.owner, await isReader(c.owner));
  }
  return links.filter((l) => {
    const c = byId.get(l.nangoConnectionId);
    if (!c) return recordOwnerIsReader;
    if (ownerOk.get(c.owner) || c.podWide) return true;
    return (
      record.workspaceId !== null && !!chosen.get(c.id)?.has(record.workspaceId)
    );
  });
}

/** A door as `entities.get` sends it: `host` only when the door must name it. */
export function doorFields(door: LinkDoor | undefined) {
  if (!door) return {};
  return door.pinned ? { url: door.url } : { url: door.url, host: door.host };
}
