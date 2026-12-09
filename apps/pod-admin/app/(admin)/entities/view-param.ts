/**
 * Which view of the Entities page a link opens (decision 2329f2e0): the
 * whole graph (`map`) or the table (`list`). `?view=` says it; without it, a
 * link that names a kind, a space or an entity to focus (a sidebar row, ⌘K)
 * opens the list it was made for, and every other link opens `fallback`:
 * the map when the pod's renderer bundle draws it, else the list (a pod
 * whose bundle has no `entity-graph` cell keeps its table as the page).
 */
export type EntitiesView = "map" | "list";

export function entitiesViewFrom(
  params: URLSearchParams | null,
  fallback: EntitiesView = "map"
): EntitiesView {
  const asked = params?.get("view");
  if (asked === "map" || asked === "list") return asked;
  const listed = ["kind", "space", "focus"].some(
    (key) => (params?.get(key) ?? "") !== ""
  );
  return listed ? "list" : fallback;
}
