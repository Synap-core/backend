/**
 * "Made on your pod" (pod admin › Apps, design 490b7334): the apps made ON
 * this pod, as cards. Pure: the section reads `apps.madeOnPod` and draws what
 * this returns.
 *
 * Two sources, one list: the app RECORDS (system kind `app`), then the
 * published sites no record names yet ("Site, not recorded yet"). Each source
 * fails on its own; the list says which one is missing instead of looking
 * empty.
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
import type { StatusKind } from "../../components/status-pill";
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
        }>;
      }
    | { status: "error" };
}

export interface MadeCard {
  key: string;
  /** The record's or the project's name; null = the page names it. */
  name: string | null;
  /** What it is, in a word ("Site", "Private app"). */
  typeLabel: string | null;
  status: { kind: StatusKind; label: string } | null;
  /** Where it is reached; null = not published. */
  address: string | null;
  /** The kinds it reads, as nouns ("Deals, Projects"); null = none recorded. */
  reads: string | null;
  /** A site with no app record yet. */
  unrecorded: boolean;
  /** Its own page: the record's object page, or the site's project. */
  href: string | null;
}

export interface MadeOnPodModel {
  cards: MadeCard[];
  /** Which sources failed (their cards are missing, never shown as empty). */
  failed: Array<"records" | "sites">;
  /** Every source failed: the section is an error, not a list. */
  allFailed: boolean;
}

const CATEGORIES: ReadonlySet<string> = new Set(LIFECYCLE_CATEGORIES);

/** A record's mark: its status word, toned by its lifecycle category. */
export function recordStatus(
  status: string | null,
  category: string | null
): { kind: StatusKind; label: string } | null {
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

export function madeOnPodModel(data: MadeOnPodWire): MadeOnPodModel {
  const cards: MadeCard[] = [];
  const failed: MadeOnPodModel["failed"] = [];
  if (data.records.status === "ok") {
    for (const r of data.records.rows) {
      cards.push({
        key: `record:${r.id}`,
        name: r.title.trim() || null,
        typeLabel: r.appType ? humanizeToken(r.appType) : null,
        status: recordStatus(r.status, r.statusCategory),
        address: r.address,
        reads:
          r.reads.length > 0
            ? [...new Set(r.reads.map((x) => x.kind))]
                .map((k) => resolveObjectNounPlural(k))
                .join(", ")
            : null,
        unrecorded: false,
        href: objectPage("entity", r.id),
      });
    }
  } else {
    failed.push("records");
  }
  if (data.sites.status === "ok") {
    for (const s of data.sites.rows) {
      cards.push({
        key: `site:${s.siteId}`,
        name: s.name,
        typeLabel: humanizeToken("site"),
        status: statusPillFor(s.state),
        address: null,
        reads: null,
        unrecorded: true,
        href: `/projects/${encodeURIComponent(s.projectId)}`,
      });
    }
  } else {
    failed.push("sites");
  }
  return { cards, failed, allFailed: failed.length === 2 };
}
