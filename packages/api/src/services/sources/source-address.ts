/**
 * The address of a feed, as its reader may see it. A private feed carries its
 * key in the path of its address, and a source is named after its address
 * unless its owner renamed it: the path of both is the owner's alone, anyone
 * else reads the site.
 */

/** `https://user:pw@host/p?token=x#f` → `https://host/p`: never a credential. */
export function sourceBindingFor(raw: unknown, own: boolean): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const u = new URL(raw);
    return own && u.pathname !== "/" ? `${u.origin}${u.pathname}` : u.origin;
  } catch {
    return null;
  }
}

/** One word of a name: an address keeps its site, any other word is as it is. */
function siteOfWord(word: string): string {
  const scheme = word.indexOf("://");
  const start = scheme === -1 ? 0 : scheme + 3;
  const rest = word.slice(start);
  const end = rest.search(/[/?#\\]/);
  const site = end === -1 ? rest : rest.slice(0, end);
  // With no scheme, an address is a host (a dot or a port) and what follows it.
  if (scheme === -1 && (end === -1 || !/[.:]/.test(site))) return word;
  return word.slice(0, start) + site.slice(site.lastIndexOf("@") + 1);
}

/** A source's name; for anyone but its owner, an address in it is its site. */
export function sourceNameFor(name: string, own: boolean): string {
  return own ? name : name.split(/(\s+)/).map(siteOfWord).join("");
}
