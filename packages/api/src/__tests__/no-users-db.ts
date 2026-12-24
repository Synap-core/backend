/**
 * A fake database's users read that finds no row: `ownerAndActor` /
 * `personOfOwner` then read the writer as standing for itself (a person).
 * Spread into a fake `db` whose suite is not about ownership. A sorted read
 * (`.orderBy().limit()`, a pod class row such as the optimistic pod's
 * `@internal`) finds no row either: the switch reads off, as on a pod that
 * never switched it on.
 */
export const NO_USERS = {
  select: () => ({
    from: () => ({
      where: () => ({
        limit: async () => [],
        orderBy: () => ({ limit: async () => [] }),
      }),
    }),
  }),
};
