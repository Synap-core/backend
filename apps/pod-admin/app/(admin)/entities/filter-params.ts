/**
 * The filters a link may open the entities list on (plan c3968cb8 S2): a
 * kind's row in a space's sidebar links `?space=<id>&kind=<slug>`. Anything
 * that is not a plausible id or slug is ignored (the list opens unfiltered).
 */
const ID = /^[0-9a-f-]{8,64}$/i;
const SLUG = /^[a-z0-9][a-z0-9_-]{0,99}$/i;

export function entitiesFilterFrom(params: URLSearchParams | null): {
  space: string | null;
  kind: string;
} {
  const space = params?.get("space") ?? "";
  const kind = params?.get("kind") ?? "";
  return {
    space: ID.test(space) ? space : null,
    kind: SLUG.test(kind) ? kind : "",
  };
}

/** Write the filters back into the address, without a new page. */
export function keepEntitiesFilter(filter: {
  space: string | null;
  kind: string;
}): void {
  const url = new URL(window.location.href);
  for (const [key, value] of Object.entries(filter)) {
    if (value) url.searchParams.set(key, value);
    else url.searchParams.delete(key);
  }
  window.history.replaceState(window.history.state, "", url);
}
