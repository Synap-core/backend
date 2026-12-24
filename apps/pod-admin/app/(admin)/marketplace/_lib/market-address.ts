/**
 * The Marketplace modal's address and filter (founder, 20 Dec 2026, plan
 * 7dfb32f0: the Marketplace opens as a modal anywhere the product proposes
 * adding a tool, and the open modal mirrors into the page's address so a
 * reload reopens it).
 *
 * The address: `?market=catalog` while the catalog shows, `?market=<kind>:
 * <slug>` while one package shows, and `?market-source=<id>` beside it for a
 * package from a source other than Synap's (the pod reads Synap's catalog
 * when no source is named). Written with `history.replaceState`, the beside
 * host's pattern (`beside-host.tsx`): no history entry, no server fetch.
 *
 * Pure of React and of `window`: the host hands it the address it has.
 */

import { OFFICIAL_SOURCE_ID } from "@synap-core/types/marketplace-source";
import type { CatalogEntry } from "./types";

export type MarketKind = CatalogEntry["kind"];

/** Every catalog kind (`marketplace.list`'s `kind`), checked against the pod's own. */
export const MARKET_KINDS = [
  "agent",
  "automation",
  "capability",
  "cell",
  "skill",
  "template",
  "view",
] as const satisfies readonly MarketKind[];

// A kind the pod adds and this list misses is a type error here.
type MissingKind = Exclude<MarketKind, (typeof MARKET_KINDS)[number]>;
const EVERY_KIND: [MissingKind] extends [never] ? true : never = true;
void EVERY_KIND;

export const MARKET_PARAM = "market";
export const MARKET_SOURCE_PARAM = "market-source";
const CATALOG_VALUE = "catalog";

/** One package of the catalog. No `source` = Synap's catalog. */
export interface MarketEntryRef {
  kind: MarketKind;
  slug: string;
  source?: string;
}

/** What the modal shows: the catalog, or one package. */
export type MarketView =
  { at: "catalog" } | { at: "entry"; entry: MarketEntryRef };

/** What a caller narrows the catalog to when it opens the modal. */
export interface MarketFilter {
  kind?: MarketKind;
  /** A source id (`synap`, `acme`). */
  source?: string;
  /** An intent slug (`transcribe_media`): what the tool must do. */
  intent?: string;
}

export function isMarketKind(value: string): value is MarketKind {
  return (MARKET_KINDS as readonly string[]).includes(value);
}

/** The pod's own bounds (`marketplace.list`): longer is refused there. */
const MAX_SLUG = 200;
const MAX_SOURCE = 500;
const MAX_INTENT = 100;

function bounded(value: string | null | undefined, max: number) {
  const trimmed = value?.trim() ?? "";
  return trimmed.length > 0 && trimmed.length <= max ? trimmed : undefined;
}

/**
 * A caller's filter, kept to what the pod accepts: values trimmed, an empty
 * or over-long one dropped, a kind the catalog does not have dropped. Never
 * throws: a filter that cannot apply widens to the whole catalog.
 */
export function marketFilterOf(
  raw:
    | {
        kind?: string | null;
        source?: string | null;
        intent?: string | null;
      }
    | null
    | undefined
): MarketFilter {
  const kind = bounded(raw?.kind, 50);
  const source = bounded(raw?.source, MAX_SOURCE);
  const intent = bounded(raw?.intent, MAX_INTENT);
  return {
    ...(kind && isMarketKind(kind) ? { kind } : {}),
    ...(source ? { source } : {}),
    ...(intent ? { intent } : {}),
  };
}

/** A catalog row as the modal names it (Synap's source left unnamed). */
export function marketEntryOf(entry: {
  kind: MarketKind;
  slug: string;
  source?: string | null;
}): MarketEntryRef {
  const source = bounded(entry.source, MAX_SOURCE);
  return {
    kind: entry.kind,
    slug: entry.slug,
    ...(source && source !== OFFICIAL_SOURCE_ID ? { source } : {}),
  };
}

/** The page's address → what the modal shows, or null (closed, or malformed). */
export function parseMarketParams(
  get: (name: string) => string | null
): MarketView | null {
  const value = get(MARKET_PARAM)?.trim();
  if (!value) return null;
  if (value === CATALOG_VALUE) return { at: "catalog" };
  const at = value.indexOf(":");
  if (at <= 0) return null;
  const kind = value.slice(0, at);
  const slug = bounded(value.slice(at + 1), MAX_SLUG);
  if (!isMarketKind(kind) || !slug) return null;
  return {
    at: "entry",
    entry: marketEntryOf({ kind, slug, source: get(MARKET_SOURCE_PARAM) }),
  };
}

/**
 * The page's address with the modal showing `view`, or closed (`null`).
 * Every other parameter, the path and the fragment are kept. `href` is a
 * path or an absolute address; the answer is the same form.
 */
export function withMarket(href: string, view: MarketView | null): string {
  const absolute = /^[a-z][a-z0-9+.-]*:/i.test(href);
  const url = new URL(href, "http://console.invalid");
  url.searchParams.delete(MARKET_SOURCE_PARAM);
  if (!view) url.searchParams.delete(MARKET_PARAM);
  else if (view.at === "catalog")
    url.searchParams.set(MARKET_PARAM, CATALOG_VALUE);
  else {
    url.searchParams.set(MARKET_PARAM, `${view.entry.kind}:${view.entry.slug}`);
    const source = marketEntryOf(view.entry).source;
    if (source) url.searchParams.set(MARKET_SOURCE_PARAM, source);
  }
  if (absolute) return url.toString();
  return `${url.pathname}${url.search}${url.hash}`;
}

/** Two views are the same screen (nothing to write, nothing to remount). */
export function sameMarketView(
  a: MarketView | null,
  b: MarketView | null
): boolean {
  if (a === null || b === null) return a === b;
  if (a.at !== b.at) return false;
  if (a.at === "catalog" || b.at === "catalog") return true;
  return (
    a.entry.kind === b.entry.kind &&
    a.entry.slug === b.entry.slug &&
    (marketEntryOf(a.entry).source ?? null) ===
      (marketEntryOf(b.entry).source ?? null)
  );
}

/** A stable key for one package (remount its detail when it changes). */
export function marketEntryKey(entry: MarketEntryRef): string {
  return `${marketEntryOf(entry).source ?? OFFICIAL_SOURCE_ID}|${entry.kind}|${entry.slug}`;
}
