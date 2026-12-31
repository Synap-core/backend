/**
 * A record's OWN website: what its `url` / `website` property says, and the one
 * reading of a typed domain. Pure. Shared by the indexer (which makes the host
 * findable) and the palette (which ranks and offers it), so both read an
 * address the same way.
 *
 * Only the ROOT of a site is a record's own host: a bookmark of
 * `github.com/a/b` is not "github.com", and typing that must not lift it.
 */
const OWN_ADDRESS_PROPERTIES = ["url", "website"] as const;

/** An http(s) address out of what a person wrote, scheme optional. */
export function ownAddress(value: unknown): URL | null {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text || /\s/.test(text)) return null;
  const whole = /^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`;
  try {
    const url = new URL(whole);
    const web = url.protocol === "https:" || url.protocol === "http:";
    return web && url.hostname.includes(".") && !url.username && !url.password
      ? url
      : null;
  } catch {
    return null;
  }
}

/** The addresses a record says are its own, `url` before `website`. */
export function ownAddresses(
  properties: Record<string, unknown> | null | undefined
): URL[] {
  return OWN_ADDRESS_PROPERTIES.flatMap(
    (slug) => ownAddress(properties?.[slug]) ?? []
  );
}

const bare = (url: URL) => url.hostname.replace(/^www\./, "");
const isRoot = (url: URL) => url.pathname === "/" && !url.search && !url.hash;

/** The host a typed word names (`mysite.com`, `www.mysite.com`), else null. */
export function typedHost(query: string): string | null {
  const url = ownAddress(query);
  return url && isRoot(url) ? bare(url) : null;
}

/** The hosts a record IS, each with and without `www.` so either is typed. */
export function ownHosts(
  properties: Record<string, unknown> | null | undefined
): string[] {
  const hosts = ownAddresses(properties).filter(isRoot).map(bare);
  return [...new Set(hosts.flatMap((host) => [host, `www.${host}`]))];
}
