/**
 * A member's records, the pure half: what the reads are asked and how many
 * type tiles show.
 */

/** How many type tiles show before "Show all types". */
export const KIND_TILE_CAP = 10;

export const MEMBER_PAGE_SIZE = 50;

/** The scope chip's id for "no space"; a space id is a UUID, so no clash. */
export const POD_WIDE = "pod-wide";

export interface MemberKind {
  slug: string;
  /** `entities.countByKind`: the list's total for this kind. */
  count: number;
}

/** The first tiles, or all; the chosen one is never folded away. */
export function shownKinds(
  kinds: readonly MemberKind[],
  showAll: boolean,
  selected: string
): MemberKind[] {
  if (showAll) return [...kinds];
  const head = kinds.slice(0, KIND_TILE_CAP);
  if (!selected || head.some((k) => k.slug === selected)) return head;
  // Chosen and holding nothing here: its tile stays, at zero.
  return [
    ...head,
    kinds.find((k) => k.slug === selected) ?? { slug: selected, count: 0 },
  ];
}

/** The Space chip's value as the pod's `workspaceId`: absent, null or an id. */
export function workspaceOf(space: string | null): string | null | undefined {
  return space === null ? undefined : space === POD_WIDE ? null : space;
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
