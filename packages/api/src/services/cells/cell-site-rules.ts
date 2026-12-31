/**
 * WHICH WEBSITES A CELL MAY EVER REACH, whoever allows them: the one check of a
 * list, a person's and a package's alike. `defineCell` holds every list it
 * writes to it, so no door can store one that did not pass.
 *
 * No I/O; the pod's own address is read from its configuration.
 */
import { isIP } from "node:net";
import { validateExternalUrl } from "@synap/shared-utils";
import { frameExternalOrigins } from "@synap-core/types/cell-bridge";
import {
  firstPartyBaseForPodHost,
  sharedCookieDomain,
} from "@synap-core/types/tenancy";
import { podAudience } from "../../utils/jwks-client.js";
import { toPodAdminOrigin } from "../../utils/pod-admin-origin.js";
import type { CellSitesAsk } from "./cell-sites-wire.js";

/** More than a person reads through before saying yes. */
export const MAX_CELL_SITES = 10;

export type CellSitesRefusalCode =
  /** A person has to say yes to `ask` first. */
  | "CELL_SITES_NEED_A_YES"
  /** The caller is not a person in their own browser session. */
  | "CELL_SITES_PERSON_ONLY"
  /** A site no cell may reach, whoever asks. */
  | "CELL_SITE_NOT_ALLOWED";

export class CellSitesError extends Error {
  constructor(
    readonly reasonCode: CellSitesRefusalCode,
    message: string,
    readonly ask?: CellSitesAsk
  ) {
    super(message);
    this.name = "CellSitesError";
  }
}

/** A website as a person reads it. */
export const nameOf = (site: string) => site.replace(/^\w+:\/\//, "");

/** This pod's own names: its address, its console, and the domain they share a sign-in on. */
function ownHosts(): string[] {
  const own = podAudience();
  if (!own) {
    throw new CellSitesError(
      "CELL_SITE_NOT_ALLOWED",
      "This pod does not know its own web address (PUBLIC_URL), so it cannot tell another website from itself. Nothing was saved."
    );
  }
  const { origin, hostname } = new URL(own);
  const consoleHost = new URL(toPodAdminOrigin(origin)).hostname;
  return [
    hostname,
    consoleHost,
    firstPartyBaseForPodHost(hostname),
    sharedCookieDomain(hostname, consoleHost),
  ].filter((h): h is string => !!h);
}

/**
 * Home and office network names, and the public services whose names are made
 * from any address (`10-0-0-1.nip.io`). A check of the text only: any other
 * public name can still be pointed at a private address.
 */
const PRIVATE_NAME =
  /(^|\.)(lan|home\.arpa|internal|local|nip\.io|sslip\.io|xip\.io|localtest\.me|lvh\.me)$/;

/** Why no cell may reach `site`, or null. `own`: this pod's names. */
function siteRefusal(site: string, own: readonly string[]): string | null {
  const [origin] = frameExternalOrigins([site]);
  if (!origin) {
    return "write a site as https:// and its name, with nothing after it and no *";
  }
  const { protocol, hostname } = new URL(origin);
  if (protocol !== "https:" && protocol !== "wss:") {
    return "only a secure address (https) can be allowed";
  }
  const host = hostname.replace(/^\[|\]$/g, "").replace(/(?<!\.)\.+$/, "");
  if (isIP(host)) return "a site has a name, not a number";
  if (PRIVATE_NAME.test(host)) {
    return "it is a name for a private or local machine";
  }
  if (
    own.some(
      (o) => host === o || host.endsWith(`.${o}`) || o.endsWith(`.${host}`)
    )
  ) {
    return "it is this pod's own address, or shares it: a cell reads the pod through Synap only";
  }
  // The one rule for a private or internal name (`localhost`, `.local`, …).
  return validateExternalUrl(origin.replace(/^wss:/, "https:")).valid
    ? null
    : "it is not a public website";
}

/** The sites as the frame's policy names them, or a refusal in plain words. */
export function readSites(raw: readonly string[]): string[] {
  const stated = raw.filter((s) => s.trim() !== "");
  if (stated.length === 0) return [];
  const own = ownHosts();
  const refused = stated.flatMap((s) => {
    const why = siteRefusal(s, own);
    return why ? [`${s.trim().slice(0, 200)}: ${why}.`] : [];
  });
  if (refused.length > 0) {
    throw new CellSitesError(
      "CELL_SITE_NOT_ALLOWED",
      `A cell cannot reach this, so nothing was saved. ${refused.slice(0, MAX_CELL_SITES).join(" ")}`
    );
  }
  const sites = frameExternalOrigins(stated);
  if (sites.length > MAX_CELL_SITES) {
    throw new CellSitesError(
      "CELL_SITE_NOT_ALLOWED",
      `This cell would reach ${sites.length} websites; ${MAX_CELL_SITES} is the most. Nothing was saved.`
    );
  }
  return sites;
}
