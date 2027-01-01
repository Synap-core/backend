/**
 * Lock tools with their ways to connect, in the ONE order every writer of
 * several rows takes: the tools, then the ways, each by id. Two writers that
 * take them in different orders would wait for each other.
 */
import {
  and,
  asc,
  db,
  inArray,
  isNotNull,
  isNull,
  or,
  tools,
} from "@synap/database";

/** `ids`: tools, never only a way (pass its tool). Returns the locked rows. */
export async function lockTools(
  tx: Pick<typeof db, "select">,
  ids: readonly string[]
): Promise<(typeof tools.$inferSelect)[]> {
  if (ids.length === 0) return [];
  const lock = (which: ReturnType<typeof isNull>) =>
    tx
      .select()
      .from(tools)
      .where(
        and(
          or(inArray(tools.id, [...ids]), inArray(tools.methodOf, [...ids])),
          which
        )
      )
      .orderBy(asc(tools.id))
      .for("update");
  const own = await lock(isNull(tools.methodOf));
  const ways = await lock(isNotNull(tools.methodOf));
  return [...own, ...ways];
}
