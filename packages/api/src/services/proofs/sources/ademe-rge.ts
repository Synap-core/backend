/**
 * The French RGE label: the public list ADEME publishes and updates daily.
 * https://data.ademe.fr/datasets/liste-des-entreprises-rge-2 (its API is
 * documented at `<dataset>/api-docs.json`; no key, 600 requests a minute).
 *
 * One row per establishment (`siret`) and qualification, with its first and
 * last day (`lien_date_debut`, `lien_date_fin`, both always present). A SIREN
 * is therefore asked by prefix: any establishment of the company.
 */
import { safePublicFetch } from "@synap/shared-utils";
import {
  addCalendarDays,
  dayStartIn,
  todayInTimeZone,
} from "@synap-core/types/time";
import { z } from "zod";
import { fetchGuardedBytes } from "../../media-copy/remote-fetch.js";
import { isFrenchCompanyId } from "./french-company-id.js";
import type { FactSource, SourceAnswer } from "./types.js";

const HOST = "data.ademe.fr";
const LINES = `https://${HOST}/data-fair/api/v1/datasets/liste-des-entreprises-rge-2/lines`;
const TIME_ZONE = "Europe/Paris";
const TIMEOUT_MS = 5_000;
const MAX_BYTES = 64 * 1024;
/** Sorted by last day, latest first: the first rows hold the answer. */
const PAGE_SIZE = 20;

const linesSchema = z.object({
  total: z.int().nonnegative(),
  results: z
    .array(
      z.object({
        siret: z.string().regex(/^\d{14}$/),
        lien_date_debut: z.iso.date(),
        lien_date_fin: z.iso.date(),
      })
    )
    .max(PAGE_SIZE),
});

function parseLines(bytes: Buffer) {
  try {
    return linesSchema.safeParse(JSON.parse(bytes.toString("utf8"))).data;
  } catch {
    return undefined; // not JSON
  }
}

export const ademeRge: FactSource = {
  id: "ademe_rge",
  factType: "fr.rge_label",
  claimedBy: "ADEME",
  accepts: isFrenchCompanyId,
  async ask({ scheme, value }, at): Promise<SourceAnswer> {
    const today = todayInTimeZone(TIME_ZONE, at);
    const query = new URLSearchParams({
      [scheme === "siret" ? "siret_eq" : "siret_starts"]: value,
      lien_date_debut_lte: today,
      select: "siret,lien_date_debut,lien_date_fin",
      sort: "-lien_date_fin",
      size: String(PAGE_SIZE),
    });
    const got = await fetchGuardedBytes(`${LINES}?${query}`, {
      maxBytes: MAX_BYTES,
      timeoutMs: TIMEOUT_MS,
      accept: "application/json",
      // This host only, and no redirect.
      fetch: (url, init) =>
        safePublicFetch(url, init, 0, {
          httpsOnly: true,
          isAllowedHost: (host) => host === HOST,
        }),
    });
    if (!got.ok) return got;

    const lines = parseLines(got.bytes);
    // Rows that are not what was asked for mean a filter was not applied.
    if (
      !lines ||
      (lines.total === 0) !== (lines.results.length === 0) ||
      !lines.results.every(
        (r) => r.siret.startsWith(value) && r.lien_date_debut <= today
      )
    ) {
      return { ok: false, reason: "not_understood" };
    }

    const lastDay = lines.results
      .map((r) => r.lien_date_fin)
      .sort()
      .at(-1);
    if (!lastDay) {
      return {
        ok: true,
        verdict: "not_found",
        claim: { label: "RGE", found: false, on: today },
        validUntil: null,
      };
    }
    return {
      ok: true,
      verdict: "found",
      claim: { label: "RGE", found: true, on: today, lastDay },
      validUntil: dayStartIn(
        addCalendarDays(lastDay, 1),
        TIME_ZONE
      ).toISOString(),
    };
  },
};
