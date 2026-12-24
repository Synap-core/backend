/**
 * Spaces as an "app store" grid (founder, 6 Dec 2026, decision 8ec6b558):
 * each card says what the space is and what it is linked to. PURE: the
 * `workspaces.adminOverview` rows in, filtered cards and link chips out,
 * tested at the seam.
 *
 * The one filter ("Show") reads values FROM the data: a value is offered only
 * when at least one space has it, with its count. "All" is every space that
 * is not archived; archived ones are a value of their own, so the default
 * list never mixes them in.
 */

import { identityColor } from "../../../_lib/identity-mark/identity-mark-model";

export const ACTIVE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/** The fields of a `workspaces.adminOverview` row the grid reads. */
export interface SpaceOverviewLike {
  id: string;
  name: string;
  description: string | null;
  intentLabel: string | null;
  identity: { colorSlot?: number; icon?: string };
  systemSlug: string | null;
  archivedAt: string | null;
  memberCount: number;
  entityCount: number;
  kindCount: number;
  lastActivityAt: string | null;
  linkedProjects: ReadonlyArray<{
    id: string;
    name: string;
    colorSlot: number | null;
  }>;
  readsFrom: readonly string[];
  feeds: readonly string[];
}

export const SPACE_FILTERS = [
  "active",
  "inProject",
  "empty",
  "archived",
] as const;
export type SpaceFilter = (typeof SPACE_FILTERS)[number];

export function spaceFilterOf(raw: string | null): SpaceFilter | null {
  return (SPACE_FILTERS as readonly string[]).includes(raw ?? "")
    ? (raw as SpaceFilter)
    : null;
}

export function isArchivedSpace(s: Pick<SpaceOverviewLike, "archivedAt">) {
  return s.archivedAt !== null;
}

export function isActiveThisWeek(
  s: Pick<SpaceOverviewLike, "lastActivityAt">,
  now: number
): boolean {
  if (!s.lastActivityAt) return false;
  const at = Date.parse(s.lastActivityAt);
  return !Number.isNaN(at) && now - at < ACTIVE_WINDOW_MS;
}

/** Does this space carry the filter's value? `null` = All (not archived). */
export function spaceMatches(
  s: SpaceOverviewLike,
  filter: SpaceFilter | null,
  now: number
): boolean {
  if (filter === "archived") return isArchivedSpace(s);
  if (isArchivedSpace(s)) return false;
  switch (filter) {
    case null:
      return true;
    case "active":
      return isActiveThisWeek(s, now);
    case "inProject":
      return s.linkedProjects.length > 0;
    case "empty":
      return s.entityCount === 0;
  }
}

export function filterSpaces(
  spaces: readonly SpaceOverviewLike[],
  filter: SpaceFilter | null,
  now: number
): SpaceOverviewLike[] {
  return spaces.filter((s) => spaceMatches(s, filter, now));
}

/** How many spaces carry each value; "all" = not archived. */
export function spaceCounts(
  spaces: readonly SpaceOverviewLike[],
  now: number
): Record<SpaceFilter | "all", number> {
  const out = { all: 0, active: 0, inProject: 0, empty: 0, archived: 0 };
  for (const s of spaces) {
    if (spaceMatches(s, null, now)) out.all += 1;
    for (const f of SPACE_FILTERS) if (spaceMatches(s, f, now)) out[f] += 1;
  }
  return out;
}

/** The filter's values: only those some space has (values come from the data). */
export function spaceFilterValues(
  counts: Record<SpaceFilter | "all", number>
): SpaceFilter[] {
  return SPACE_FILTERS.filter((f) => counts[f] > 0);
}

export type SpaceLink =
  | { kind: "project"; id: string; name: string; color: string }
  | { kind: "reads" | "feeds"; id: string; name: string; color: string };

/**
 * What a space is linked to, each a door: the projects that use it first,
 * then the spaces it reads from and those it feeds. A space id the overview
 * does not hold (gone since) is left out, never drawn as a raw id.
 */
export function spaceLinks(
  space: SpaceOverviewLike,
  byId: ReadonlyMap<string, SpaceOverviewLike>
): SpaceLink[] {
  const links: SpaceLink[] = space.linkedProjects.map((p) => ({
    kind: "project",
    id: p.id,
    name: p.name,
    color: identityColor({ id: p.id, colorSlot: p.colorSlot }),
  }));
  for (const [kind, ids] of [
    ["reads", space.readsFrom],
    ["feeds", space.feeds],
  ] as const) {
    for (const id of ids) {
      const other = byId.get(id);
      if (!other) continue;
      links.push({
        kind,
        id,
        name: other.name,
        color: identityColor({
          id,
          colorSlot: other.identity.colorSlot ?? null,
        }),
      });
    }
  }
  return links;
}

/** The order of the grid: most entities first, then by name. */
export function sortSpaces(
  spaces: readonly SpaceOverviewLike[]
): SpaceOverviewLike[] {
  return [...spaces].sort(
    (a, b) => b.entityCount - a.entityCount || a.name.localeCompare(b.name)
  );
}
