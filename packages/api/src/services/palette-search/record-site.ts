/**
 * Where ONE record lives, for the palette's pinned row. One query: the record,
 * its active external links and who owns each link's connection.
 *
 * The caller has already read the record through the access door. A link counts
 * only from the reader's OWN connection (`places/own-links.ts`); without one,
 * the record's own `url` / `website`. Both go through `linkDoorFor`, and the
 * host is never sent as text: the reader computes it from the address.
 */
import {
  and,
  desc,
  drizzleSql,
  entities,
  entityExternalLinks,
  eq,
  getDb,
  isNull,
  secrets,
} from "@synap/database";
import { ownAddresses } from "@synap/search";

import { linkDoorFor } from "../places/external-target.js";
import type { PaletteSite } from "./palette-search.js";

export async function readRecordSite(
  userId: string,
  entityId: string
): Promise<PaletteSite | null> {
  const db = await getDb();
  const rows = await db
    .select({
      properties: entities.properties,
      provider: entityExternalLinks.provider,
      url: entityExternalLinks.url,
      ownerUserId: secrets.userId,
    })
    .from(entities)
    .leftJoin(
      entityExternalLinks,
      and(
        eq(entityExternalLinks.entityId, entities.id),
        eq(entityExternalLinks.status, "active")
      )
    )
    // `nango_connection_id` is text (it also holds sentinels): compare as text.
    .leftJoin(
      secrets,
      drizzleSql`${secrets.id}::text = ${entityExternalLinks.nangoConnectionId}`
    )
    .where(and(eq(entities.id, entityId), isNull(entities.deletedAt)))
    .orderBy(desc(entityExternalLinks.lastSyncedAt));

  for (const row of rows) {
    if (row.ownerUserId !== userId || !row.provider) continue;
    const door = linkDoorFor(row.provider, row.url);
    if (door) return { url: door.url, provider: row.provider };
  }
  const own = ownAddresses(
    rows[0]?.properties as Record<string, unknown> | null | undefined
  )[0];
  const door = own ? linkDoorFor(null, own.toString()) : null;
  return door ? { url: door.url } : null;
}
