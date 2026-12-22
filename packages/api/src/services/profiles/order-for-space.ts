/**
 * THE order of a kind list read through ONE space: the kinds homed in that
 * space first, then every other listed kind, by display name inside each group.
 *
 * Why: a pod-wide kind is listed in EVERY space (`kindVisibleWhere`) and the
 * read returns rows by id, so a space's own kinds could land on page 3 of a
 * paged list. ORDER only: it never adds or drops a row, so it says nothing
 * about which kinds the space may read or write.
 *
 * Call it BEFORE paging. Both listing doors (MCP `synap_list_profiles`, Hub
 * REST `GET /profiles`) come through here, so a richer rule replaces this body
 * and no caller. Not `rankProfilesByUsage` (discover, orient): that one reads
 * the usage aggregate and orders by use, not by home.
 */
export function orderProfilesForSpace<
  P extends { workspaceId?: unknown; displayName?: unknown; slug?: unknown },
>(profiles: readonly P[], workspaceId: string): P[] {
  const group = (p: P) => (p.workspaceId === workspaceId ? 0 : 1);
  const name = (p: P) => String(p.displayName ?? p.slug ?? "");
  // `sort` is stable: equal names keep the read's own (id) order.
  return [...profiles].sort(
    (a, b) => group(a) - group(b) || name(a).localeCompare(name(b))
  );
}
