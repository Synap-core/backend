/**
 * "Made on your pod" (pod admin › Apps, design 490b7334): the apps made ON
 * this pod, as cards. Pure: the section reads `apps.madeOnPod` and draws what
 * this returns.
 *
 * Two sources, one list: the app RECORDS (system kind `app`), then the
 * published sites no record names yet ("Site, not recorded yet"). Each source
 * fails on its own; the list says which one is missing instead of looking
 * empty. `mine` marks what the reader made (a record they own, a site they
 * published); the member page draws only those (`onlyMine`).
 *
 * The third source, `claimable`, is the reader's own connections no record of
 * theirs names: the offers to "Record it as yours". A connection never says
 * who made the app, so it is an offer, never a card. The record a click writes
 * comes whole from the pod (`record`): the page holds no kind or status word.
 *
 * Words come from the doors: a type and a status through the vocabulary
 * (`humanizeToken`, `resolveStatusLabel`), the kinds an app reads through
 * `resolveObjectNounPlural`; a record's tone from its lifecycle CATEGORY (the
 * one tone table), never from its status word.
 */
import {
  LIFECYCLE_CATEGORIES,
  lifecycleOptionTone,
  type LifecycleCategory,
} from "@synap-core/types/lifecycle";
import { unitToneEnum } from "@synap-core/types/property-render";
import {
  humanizeToken,
  resolveObjectNounPlural,
  resolveStatusLabel,
} from "@synap-core/types/vocabulary";
import { objectPage } from "../../../_lib/object/content/markdown-model";
import type { StatusMark } from "../../components/status-pill";
import { statusKindForTone, statusPillFor } from "../../components/status-tone";

/** The wire shape of `apps.madeOnPod` this model reads. */
export interface MadeOnPodWire {
  records:
    | {
        status: "ok";
        rows: ReadonlyArray<{
          id: string;
          title: string;
          appType: string | null;
          status: string | null;
          statusCategory: string | null;
          address: string | null;
          reads: ReadonlyArray<{ kind: string; scope: string }>;
          mine: boolean;
        }>;
      }
    | { status: "error" };
  sites:
    | {
        status: "ok";
        rows: ReadonlyArray<{
          siteId: string;
          projectId: string;
          name: string | null;
          state: string | null;
          mine: boolean;
        }>;
      }
    | { status: "error" };
  claimable:
    { status: "ok"; rows: ReadonlyArray<ClaimOffer> } | { status: "error" };
}

/** One of the reader's own connections they may record as made by them. */
export interface ClaimOffer {
  publicId: string;
  name: string;
  address: string | null;
  via: "key" | "pod-app";
  /** The `entities.create` input the pod decided for it. */
  record: {
    profileSlug: string;
    title: string;
    properties: Record<string, unknown>;
  };
}

export interface MadeCard {
  key: string;
  /** The record's or the project's name; null = the page names it. */
  name: string | null;
  /** What it is, in a word ("Site", "Private app"). */
  typeLabel: string | null;
  status: StatusMark | null;
  /** Where it is reached; null = not published. */
  address: string | null;
  /** The kinds it reads, as nouns ("Deals, Projects"); null = none recorded. */
  reads: string | null;
  /** A site with no app record yet. */
  unrecorded: boolean;
  /** The reader made it. */
  mine: boolean;
  /** Its own page: the record's object page, or the site's project. */
  href: string | null;
}

export interface MadeOnPodModel {
  cards: MadeCard[];
  /** Which sources failed (their cards are missing, never shown as empty). */
  failed: Array<"records" | "sites">;
  /** Every source failed: the section is an error, not a list. */
  allFailed: boolean;
  /** The reader's connections they may record as theirs (capped by the page). */
  offers: ClaimOffer[];
  /** The offers could not be read: said, never shown as none. */
  offersFailed: boolean;
}

const CATEGORIES: ReadonlySet<string> = new Set(LIFECYCLE_CATEGORIES);

/** Healthy is quiet on a card: a dot, the word kept for assistive tech. */
function quietWhenHealthy(mark: StatusMark | null): StatusMark | null {
  return mark?.kind === "healthy" ? { ...mark, quiet: true } : mark;
}

/** A record's mark: its status word, toned by its lifecycle category. */
export function recordStatus(
  status: string | null,
  category: string | null
): StatusMark | null {
  if (!status) return null;
  if (!category || !CATEGORIES.has(category)) return statusPillFor(status);
  return {
    kind: statusKindForTone(
      unitToneEnum(
        lifecycleOptionTone({ category: category as LifecycleCategory })
      )
    ),
    label: resolveStatusLabel(status),
  };
}

/**
 * `onlyMine`: the member's own page (/my-connections) draws only what they
 * made; pod admin › Apps draws everything made on the pod.
 */
export function madeOnPodModel(
  data: MadeOnPodWire,
  opts: { onlyMine?: boolean } = {}
): MadeOnPodModel {
  const keep = (mine: boolean) => !opts.onlyMine || mine;
  const cards: MadeCard[] = [];
  const failed: MadeOnPodModel["failed"] = [];
  if (data.records.status === "ok") {
    for (const r of data.records.rows) {
      if (!keep(r.mine)) continue;
      cards.push({
        key: `record:${r.id}`,
        name: r.title.trim() || null,
        typeLabel: r.appType ? humanizeToken(r.appType) : null,
        status: quietWhenHealthy(recordStatus(r.status, r.statusCategory)),
        address: r.address,
        reads:
          r.reads.length > 0
            ? [...new Set(r.reads.map((x) => x.kind))]
                .map((k) => resolveObjectNounPlural(k))
                .join(", ")
            : null,
        unrecorded: false,
        mine: r.mine,
        href: objectPage("entity", r.id),
      });
    }
  } else {
    failed.push("records");
  }
  if (data.sites.status === "ok") {
    for (const s of data.sites.rows) {
      if (!keep(s.mine)) continue;
      cards.push({
        key: `site:${s.siteId}`,
        name: s.name,
        typeLabel: humanizeToken("site"),
        status: quietWhenHealthy(statusPillFor(s.state)),
        address: null,
        reads: null,
        unrecorded: true,
        mine: s.mine,
        href: `/projects/${encodeURIComponent(s.projectId)}`,
      });
    }
  } else {
    failed.push("sites");
  }
  const offersFailed = data.claimable.status !== "ok";
  return {
    cards,
    failed,
    allFailed: failed.length === 2,
    offers: data.claimable.status === "ok" ? [...data.claimable.rows] : [],
    offersFailed,
  };
}

/** How many claim offers show before "Show all" (rules/ui-composition: lists are capped). */
export const OFFER_CAP = 3;

/** The offers to draw: the first `OFFER_CAP`, or all once asked for. */
export function shownOffers<T>(offers: readonly T[], showAll: boolean): T[] {
  return showAll ? [...offers] : offers.slice(0, OFFER_CAP);
}
