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
import { frameExternalOrigins } from "@synap-core/types/cell-bridge";
import {
  cellOutsideOrigins,
  checkCellSource,
  isHtmlPageSource,
} from "@synap-core/types/renderables";
import { cellContentFingerprint } from "./cell-content-fingerprint.js";
import { CellSitesError, nameOf, readSites } from "./cell-site-rules.js";
import { CellSourceRefusedError } from "./define-cell.js";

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
 * Omitted `sites` says nothing: the same code keeps its list and other code
 * starts with none (`defineCell`), and the answer of the save says it. A source
 * that needs more than the stored list is asked about here, before
 * `defineCell` would refuse it.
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
