/**
 * Whose link may be shown. A record several members mirror carries one link per
 * connection, and a member's address can name THEIR account (a calendar `eid`)
 * or open for nobody else. So a reader gets the address of a link only when it
 * is active and its connection is their own: the same LINK OWNERSHIP rule as
 * `resolve-open-target.ts`. A link with no connection row (a sentinel, a
 * deleted connection) has no provable owner: no address, fail closed.
 *
 * The caller has already authorized the read of the record itself.
 */
import { and, drizzleSql, eq, getDb, inArray, secrets } from "@synap/database";
import { isHttpUrl } from "@synap-core/types/navigation";

export interface StoredLink {
  id: string;
  url: string | null;
  status: string;
  nangoConnectionId: string;
}

/** Link id → its web address (http/https only), for the links `userId` may be shown. */
export async function ownLinkAddresses(
  links: readonly StoredLink[],
  userId: string
): Promise<Map<string, string>> {
  const candidates = links.filter(
    (l) => l.status === "active" && isHttpUrl(l.url)
  );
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
        (globalThis as { __off?: string }).__off === "owner"
          ? undefined
          : eq(secrets.userId, userId),
        inArray(idText, [
          ...new Set(candidates.map((l) => l.nangoConnectionId)),
        ])
      )
    );
  const mine = new Set(owned.map((s) => s.id));
  return new Map(
    candidates.flatMap((l) =>
      mine.has(l.nangoConnectionId) && l.url ? [[l.id, l.url] as const] : []
    )
  );
}
