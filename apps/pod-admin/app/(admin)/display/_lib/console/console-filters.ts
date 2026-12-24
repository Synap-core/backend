/**
 * The console's address, PURE: which item is open (`?open=`), where the
 * items live (`?space=`, shared by In use, Cells and Views: the space chip
 * keeps its value when the person moves between them), and the section's own
 * second filter. Everything is in the address, so the gallery, the item
 * pages' sibling menu and the open item read the same filters, and a link
 * carries them.
 */
import { OPEN_PARAM, SPACE_PARAM } from "../display-tabs";
import { SCOPE_PARAM } from "../../../components/scope-nav/scope";

/** The Space chip's value for things that live in no one space. */
export const POD_WIDE_SPACE = "pod";

/**
 * Whether an item living in `itemSpace` (null = pod-wide, or a built-in)
 * passes the Space filter: no filter, the pod-wide value, or that space.
 */
export function spaceMatches(
  itemSpace: string | null,
  space: string | null
): boolean {
  if (!space) return true;
  if (space === POD_WIDE_SPACE) return itemSpace === null;
  return itemSpace === space;
}

/** The address's query as plain pairs (first value of each key). */
export function queryOf(params: {
  forEach: URLSearchParams["forEach"];
}): Record<string, string> {
  const out: Record<string, string> = {};
  params.forEach((value, key) => {
    if (!(key in out)) out[key] = value;
  });
  return out;
}

/** The filters to keep on a link from this place: every one but the open item. */
export function filtersOf(
  query: Record<string, string>
): Record<string, string> {
  const out = { ...query };
  delete out[OPEN_PARAM];
  return out;
}

/**
 * The query a link to ANOTHER section keeps: the shared Space, and the
 * scope a space's or a project's page opened it in (`?scope=`,
 * decision 573c6a88), so that scope stays.
 */
export function sharedFilters(
  query: Record<string, string>
): Record<string, string> {
  return {
    ...(query[SPACE_PARAM] ? { [SPACE_PARAM]: query[SPACE_PARAM] } : {}),
    ...(query[SCOPE_PARAM] ? { [SCOPE_PARAM]: query[SCOPE_PARAM] } : {}),
  };
}
