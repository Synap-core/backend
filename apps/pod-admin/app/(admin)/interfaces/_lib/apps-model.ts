/**
 * The apps a person can open, from the two reads the console already makes:
 * the app records made on the pod (`apps.madeOnPod`) and the launcher feed
 * of the ⌘K bar (`preferences.yourApps` `externalApps`). Pure.
 *
 * A tile is something that opens: a record with no web address (not
 * published) is none. An app both made here and connected is ONE tile, the
 * made one, matched by host as the pod matches a connection to its record
 * (`services/made-on-pod.ts` `claimableApps`).
 */

export interface AppTileModel {
  key: string;
  name: string;
  from: "made" | "connected";
  url: string;
}

/** The host an address opens, `www.` aside; null when it is not a web one. */
function hostOf(address: string | null): string | null {
  if (!address) return null;
  try {
    const u = new URL(address);
    return u.protocol === "https:" || u.protocol === "http:"
      ? u.host.replace(/^www\./, "")
      : null;
  } catch {
    return null;
  }
}

export function appTiles(input: {
  made: ReadonlyArray<{ id: string; title: string; address: string | null }>;
  connected: ReadonlyArray<{ key: string; name: string; url: string }>;
}): AppTileModel[] {
  const tiles: AppTileModel[] = [];
  const madeHosts = new Set<string>();
  for (const r of input.made) {
    const host = hostOf(r.address);
    if (!host) continue;
    madeHosts.add(host);
    tiles.push({
      key: r.id,
      name: r.title.trim() || host,
      from: "made",
      url: r.address!,
    });
  }
  for (const a of input.connected) {
    const host = hostOf(a.url);
    if (!host || madeHosts.has(host)) continue;
    tiles.push({ key: a.key, name: a.name, from: "connected", url: a.url });
  }
  return tiles.sort((a, b) => a.name.localeCompare(b.name));
}
