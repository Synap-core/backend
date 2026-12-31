/**
 * THE WEBSITES A PERSON LETS A CELL REACH, when they save it themselves
 * (founder, 30 Dec 2026, decision 5085b77b: "a person may allow it when saving.
 * You see the list of sites the cell reads and accept it. Agents still cannot
 * grant it"). The other place a list is granted is a package install.
 *
 * TWO STEPS, so nobody grants what they were not shown:
 *   1. The save is refused with the full list and `contentSha256`, the
 *      fingerprint of exactly this source, what it reads and this list
 *      (`cellContentFingerprint`, the value approvals are already tied to).
 *   2. The client shows the list; on a yes it saves again with that list and
 *      that fingerprint. Another source or another list has another
 *      fingerprint, so a yes never carries over to something else.
 * The server cannot see the screen: that the client drew the list is the
 * client's part.
 *
 * No I/O; the pod's own address is read from its configuration.
 */
import { isIP } from "node:net";
import { validateExternalUrl } from "@synap/shared-utils";
import { frameExternalOrigins } from "@synap-core/types/cell-bridge";
import {
  cellOutsideOrigins,
  checkCellSource,
  isHtmlPageSource,
} from "@synap-core/types/renderables";
import {
  firstPartyBaseForPodHost,
  sharedCookieDomain,
} from "@synap-core/types/tenancy";
import { podAudience } from "../../utils/jwks-client.js";
import { toPodAdminOrigin } from "../../utils/pod-admin-origin.js";
import { cellContentFingerprint } from "./cell-content-fingerprint.js";
import type { CellSitesAsk } from "./cell-sites-wire.js";
import { CellSourceRefusedError } from "./define-cell.js";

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

const nameOf = (site: string) => site.replace(/^\w+:\/\//, "");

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
function readSites(raw: readonly string[]): string[] {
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

/**
 * The sites an AGENT says its cell needs (`sites` on the create doors), held to
 * the same rules as a person's list and granted to nobody: a person allows them
 * (`cell-sites-request.ts`). `[]` when it names none.
 */
export function readAskedSites(
  raw: readonly string[] | undefined,
  source: string
): string[] {
  const sites = readSites(raw ?? []);
  if (sites.length > 0 && isHtmlPageSource(source)) {
    throw new CellSitesError(
      "CELL_SITE_NOT_ALLOWED",
      "Only a React cell can reach a website; this one is a page, and a page reaches none. Nothing was saved."
    );
  }
  return sites;
}

/**
 * What a save may write to `external_hosts`: the list a person said yes to,
 * `[]` to take every site back, or undefined to leave the row as it is.
 * Throws {@link CellSitesError} when someone has to be asked, or may not be.
 *
 * Omitted `sites` means UNCHANGED: the stored list stays, and the answer of
 * the save says it. A source that needs more than the stored list is asked
 * about here, before `defineCell` would refuse it.
 */
export function resolveCellSites(input: {
  /** The list as sent; undefined = the save says nothing about it. */
  sites: readonly string[] | undefined;
  approvedContentSha256: string | undefined;
  /** What the row allows today. */
  stored: readonly string[];
  source: string;
  rendererType: string;
  deps: Record<string, string> | undefined;
  /** What the cell will read once written: the yes covers that and no more. */
  reads: unknown;
  /** A person in their own browser session: no key, agent, app token or hub call. */
  isPerson: boolean;
}): string[] | undefined {
  const { source, rendererType, stored, isPerson } = input;
  const stated = input.sites !== undefined;
  if (stated && !isPerson) {
    throw new CellSitesError(
      "CELL_SITES_PERSON_ONLY",
      "Only a person, signed in to their pod in a browser, can choose which websites a cell reaches. An agent, an app or a key cannot. Nothing was saved."
    );
  }
  if (rendererType !== "frame") {
    if (!stated || readSites(input.sites!).length === 0) {
      return stated ? [] : undefined;
    }
    throw new CellSitesError(
      "CELL_SITE_NOT_ALLOWED",
      "Only a React cell can reach a website; this one is a page, and a page reaches none. Nothing was saved."
    );
  }
  if (stated && input.sites!.every((s) => s.trim() === "")) return [];

  const base = stated ? readSites(input.sites!) : stored;
  const missing = cellOutsideOrigins(source, base);
  if (!stated && missing.length === 0) return undefined;

  const all = [...base, ...missing];
  // Refused for something a yes would not fix: say that, ask nothing.
  const { refusals } = checkCellSource({
    source,
    mechanism: "frame",
    deps: input.deps ?? null,
    externalHosts: all,
  });
  if (refusals.length > 0) throw new CellSourceRefusedError(refusals);

  const sites = readSites(all);
  const contentSha256 = cellContentFingerprint({
    rendererType,
    rendererSource: source,
    deps: input.deps,
    externalHosts: sites,
    reads: input.reads,
  });
  if (
    stated &&
    missing.length === 0 &&
    input.approvedContentSha256 === contentSha256
  ) {
    return sites;
  }

  const allowed = new Set(frameExternalOrigins(stored));
  const list = sites.map(nameOf).join(", ");
  throw new CellSitesError(
    isPerson ? "CELL_SITES_NEED_A_YES" : "CELL_SITES_PERSON_ONLY",
    isPerson
      ? `This cell would reach ${list}. Allow it to save the cell. Nothing was saved yet.`
      : `This cell would reach ${list}. Only a person can allow that, by saving it signed in to their pod in a browser. Nothing was saved.`,
    {
      sites,
      added: sites.filter((s) => !allowed.has(s)),
      contentSha256: isPerson ? contentSha256 : null,
    }
  );
}
