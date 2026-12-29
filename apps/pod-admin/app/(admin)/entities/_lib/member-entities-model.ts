/**
 * A member's records, the pure half: which kinds are offered, what the list
 * asks, and how many type tiles show.
 */

/** How many type tiles show before "Show all types". */
export const KIND_TILE_CAP = 10;

export const MEMBER_PAGE_SIZE = 50;

/** The scope chip's id for "no space"; a space id is a UUID, so no clash. */
export const POD_WIDE = "pod-wide";

export interface MemberKind {
  slug: string;
  /** How many the overview counted: the ORDER only, never a shown number. */
  weight: number;
}

/**
 * The kinds a member is offered: those they can see records of, among the
 * kinds `profiles.list({ creatableOnly })` keeps (the pod's own rule for
 * leaving plumbing kinds and roles out), the fullest first.
 */
export function memberKinds(
  profiles: readonly { slug: string }[],
  clusters: readonly { kind: string; count: number }[]
): MemberKind[] {
  const offered = new Set(profiles.map((p) => p.slug));
  return clusters
    .filter((c) => c.count > 0 && offered.has(c.kind))
    .map((c) => ({ slug: c.kind, weight: c.count }))
    .sort((a, b) => b.weight - a.weight || a.slug.localeCompare(b.slug));
}

/** The first tiles, or all; the chosen one is never folded away. */
export function shownKinds(
  kinds: readonly MemberKind[],
  showAll: boolean,
  selected: string
): MemberKind[] {
  if (showAll) return [...kinds];
  const head = kinds.slice(0, KIND_TILE_CAP);
  const chosen = kinds.find((k) => k.slug === selected);
  return chosen && !head.includes(chosen) ? [...head, chosen] : head;
}

/** What `entities.list` is asked for the filters on screen. */
export function memberListInput({
  search,
  kind,
  space,
  offset,
}: {
  search: string;
  kind: string;
  space: string | null;
  offset: number;
}) {
  const q = search.trim();
  return {
    profileSlug: kind || undefined,
    workspaceId: space === null ? undefined : space === POD_WIDE ? null : space,
    filters: q
      ? [{ field: "title", operator: "contains" as const, value: q }]
      : undefined,
    // The list's last column is "Changed": newest change first.
    orderBy: { field: "updatedAt" as const, dir: "desc" as const },
    limit: MEMBER_PAGE_SIZE,
    offset,
  };
}
