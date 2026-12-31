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
  entities,
  isNull,
  ne,
  notAnAppAgent,
  runOutsideRequestContext,
  users,
  DIRECT_IMPORT_CONNECTION_ID,
  drizzleSql,
  eq,
  getDb,
  inArray,
  personOfOwner,
  secrets,
} from "@synap/database";

import { entityReadVisibleWhere } from "../../access/entity-read-floor.js";
import { chosenSpaceOf } from "../event-sync/declared-record-kinds.js";
import { othersReadSpace } from "../event-sync/private-landing.js";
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

/** The two facts of a record the link rule reads. */
export interface LinkedRecord {
  id: string;
  userId: string | null;
  workspaceId: string | null;
}

const READ_ASKS_AT_ONCE = 8;

/**
 * Does anybody but the record's owner (or an agent the owner created, an
 * app's agent excepted) read the record? A space the record is in, read by
 * another member, answers at once; else the entity read floor is asked for
 * each other account, outside the request that asks (a key grant never
 * narrows another reader). A failed read throws: it never reads as "nobody".
 */
async function othersReadRecord(record: LinkedRecord): Promise<boolean> {
  const owner = record.userId;
  if (!owner) return true;
  if (
    record.workspaceId &&
    (await othersReadSpace(record.workspaceId, owner))
  ) {
    return true;
  }
  return runOutsideRequestContext(async () => {
    const database = await getDb();
    const ownAgents = database
      .select({ id: users.id })
      .from(users)
      .where(
        and(
          eq(users.createdByUserId, owner),
          eq(users.userType, "agent"),
          notAnAppAgent(users.id)
        )
      );
    const others = await database
      .select({ id: users.id })
      .from(users)
      .where(
        and(ne(users.id, owner), drizzleSql`${users.id} NOT IN (${ownAgents})`)
      );
    for (let i = 0; i < others.length; i += READ_ASKS_AT_ONCE) {
      const asked = await Promise.all(
        others.slice(i, i + READ_ASKS_AT_ONCE).map(async ({ id }) => {
          const rows = await database
            .select({ id: entities.id })
            .from(entities)
            .where(
              and(
                eq(entities.id, record.id),
                isNull(entities.deletedAt),
                entityReadVisibleWhere(id)
              )
            )
            .limit(1);
          return rows.length > 0;
        })
      );
      if (asked.some(Boolean)) return true;
    }
    return false;
  });
}

/**
 * The link rows each record's reader may be shown, for many records in one
 * batched pass. A reader sees the links of:
 *  - their own connections (an agent reads as the person it works for);
 *  - a connection that is not personal: pod-wide, or one whose owner chose the
 *    record's space for it (`intake.space` equal to the record's space), so a
 *    record imported on purpose into a space keeps its source mark for
 *    everyone who reads that space.
 * Another person's personal link has no row at all. A link with no known
 * connection (a direct import, or a connection or intake that cannot be read)
 * is personal: it is shown only to the person who owns the record, and only
 * while nobody else reads the record. The link row carries no user of its own,
 * so the record's owner stands for it (a user on the link comes with a later
 * change). A failed read throws.
 *
 * The caller has already authorized the read of each record.
 */
export async function readableLinks<L extends { nangoConnectionId: string }>(
  rows: readonly { link: L; record: LinkedRecord }[],
  reader: string
): Promise<L[]> {
  if (rows.length === 0) return [];
  const database = await getDb();
  const readerPerson = (await personOfOwner(database, reader)) ?? reader;
  const persons = new Map<string, boolean>();
  const isReader = async (owner: string | null): Promise<boolean> => {
    if (!owner) return false;
    if (owner === readerPerson) return true;
    if (!persons.has(owner)) {
      persons.set(
        owner,
        (await personOfOwner(database, owner)) === readerPerson
      );
    }
    return persons.get(owner)!;
  };

  const ids = [
    ...new Set(
      rows
        .map((r) => r.link.nangoConnectionId)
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
  const stateConnection = drizzleSql<string>`${connectionSyncState.connectionId}::text`;
  const intakes =
    connections.length === 0
      ? []
      : await database
          .select({ id: stateConnection, intake: connectionSyncState.intake })
          .from(connectionSyncState)
          .where(
            inArray(
              stateConnection,
              connections.map((c) => c.id)
            )
          );
  const chosen = new Map<string, Set<string>>();
  for (const row of intakes) {
    const space = chosenSpaceOf(row.intake);
    if (space) chosen.set(row.id, (chosen.get(row.id) ?? new Set()).add(space));
  }
  const byId = new Map(connections.map((c) => [c.id, c]));
  const shared = new Map<string, Promise<boolean>>();
  const sharedRecord = (record: LinkedRecord) => {
    if (!shared.has(record.id)) shared.set(record.id, othersReadRecord(record));
    return shared.get(record.id)!;
  };

  const kept: L[] = [];
  for (const { link, record } of rows) {
    const c = byId.get(link.nangoConnectionId);
    let show: boolean;
    if (!c) {
      show = (await isReader(record.userId)) && !(await sharedRecord(record));
    } else {
      show =
        (await isReader(c.owner)) ||
        c.podWide ||
        (record.workspaceId !== null &&
          !!chosen.get(c.id)?.has(record.workspaceId));
    }
    if (show) kept.push(link);
  }
  return kept;
}

/** {@link readableLinks} for the links of ONE record. */
export function linksVisibleTo<L extends { nangoConnectionId: string }>(
  links: readonly L[],
  reader: string,
  record: LinkedRecord
): Promise<L[]> {
  return readableLinks(
    links.map((link) => ({ link, record })),
    reader
  );
}

/** A door as `entities.get` sends it: `host` only when the door must name it. */
export function doorFields(door: LinkDoor | undefined) {
  if (!door) return {};
  return door.pinned ? { url: door.url } : { url: door.url, host: door.host };
}
