/**
 * Which view of the Entities page a link opens (decision 2329f2e0): the
 * whole graph (`map`) or the table (`list`). `?view=` says it; without it, a
 * link that names a kind, a space or an entity to focus (a sidebar row, ⌘K)
 * opens the list it was made for, and every other link opens the map.
 */
export type EntitiesView = "map" | "list";

export function entitiesViewFrom(params: URLSearchParams | null): EntitiesView {
  const asked = params?.get("view");
  if (asked === "map" || asked === "list") return asked;
  const listed = ["kind", "space", "focus"].some(
    (key) => (params?.get(key) ?? "") !== ""
  );
  return listed ? "list" : "map";
}
