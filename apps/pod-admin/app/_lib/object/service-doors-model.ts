/**
 * The service doors of one record: each external link that carries a web
 * address is a door to the record where it lives (Spotify, SoundCloud…). The
 * pod decides which address is a door (`places/external-target.ts`) and sends
 * `host` when the door must name where it goes. Pure. A link with no address is not a door; a list that was not read (the
 * field absent) is not "none": it returns `null`, and the page draws nothing
 * either way, never a sentence that says there is nothing.
 */
import { isHttpUrl } from "@synap-core/types/navigation";
import { resolveServiceName } from "@synap-core/types/service-marks";

/** The slice of `entities.get`'s `externalLinks` this reads. */
export interface WireExternalLink {
  provider?: string;
  externalId?: string;
  url?: string | null;
  host?: string;
}

export interface ServiceDoor {
  provider: string;
  service: string;
  href: string;
  host?: string;
}

export function serviceDoorsOf(
  links: readonly WireExternalLink[] | null | undefined
): ServiceDoor[] | null {
  if (!Array.isArray(links)) return null;
  const doors: ServiceDoor[] = [];
  const seen = new Set<string>();
  for (const link of links) {
    const provider = link.provider?.trim();
    if (!provider || !isHttpUrl(link.url) || seen.has(link.url)) continue;
    seen.add(link.url);
    doors.push({
      provider,
      service: resolveServiceName(provider),
      href: link.url,
      ...(link.host ? { host: link.host } : {}),
    });
  }
  return doors;
}
