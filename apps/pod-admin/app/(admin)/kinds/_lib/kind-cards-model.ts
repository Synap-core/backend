/**
 * Kinds as cards, and a kind's own page (founder, 6-7 Dec 2026, decision
 * 8ec6b558: the Kinds grid, and "a page per kind" at `/kinds/[slug]`). PURE:
 * the reads in, what each card and section draws out, tested at the seam.
 *
 * Nothing here is drawn by hand from a kind's slug: the lifecycle is the
 * kind's DECLARED one (`profiles.adminKindsOverview` for the cards,
 * `lifecycle.get` for the page), the links are the relations declared between
 * kinds, the processes are the playbooks whose subject is the kind, and every
 * word for a status, a field or a type comes from the vocabulary doors.
 */

import {
  humanizeToken,
  resolveStatusLabel,
  sentenceCaseLabel,
} from "@synap-core/types/vocabulary";
import { resolvePropertyLabel } from "@synap-core/types/property-render";
import type { KindRow } from "./kinds-model";

/** One row of `profiles.adminKindsOverview`, as the grid and the page read it. */
export interface KindOverviewLike {
  profileId: string;
  slug: string;
  lifecycle: ReadonlyArray<{
    key: string;
    label: string | null;
    category: string;
  }> | null;
  links: ReadonlyArray<{
    relationSlug: string;
    relationName: string;
    direction: "out" | "in";
    otherProfileId: string;
    otherSlug: string;
    otherName: string;
  }>;
  spaceIds: readonly string[];
  /** The processes whose subject is this kind. */
  processes: ReadonlyArray<{ id: string; name: string; status: string }>;
  /** The processes that declare this kind as an output. */
  madeBy: ReadonlyArray<{ id: string; name: string; status: string }>;
}

/** A kind's own page. The slug is its identity: twins on one slug share it. */
export function kindHref(slug: string): string {
  return `/kinds/${encodeURIComponent(slug)}`;
}

/**
 * The slug a `/kinds/[slug]` address names: decoded once, and a malformed
 * escape read as written (it then answers "not found", never a crash).
 */
export function slugFromParam(raw: string | undefined): string {
  if (!raw) return "";
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/** A declared step's word: its authored label, else the vocabulary's. */
export function lifecycleStepLabel(step: {
  key: string;
  label: string | null;
}): string {
  return step.label?.trim() || resolveStatusLabel(step.key);
}

/**
 * The other kinds a kind is linked to, each once, in declared order (a kind
 * linked to itself is not "another kind").
 */
export function linkedKinds(
  overview: Pick<KindOverviewLike, "slug" | "links">
): Array<{ slug: string; name: string }> {
  const seen = new Set<string>();
  const out: Array<{ slug: string; name: string }> = [];
  for (const l of overview.links) {
    if (l.otherSlug === overview.slug || seen.has(l.otherSlug)) continue;
    seen.add(l.otherSlug);
    out.push({ slug: l.otherSlug, name: l.otherName || l.otherSlug });
  }
  return out;
}

export interface KindCard {
  row: KindRow;
  /** `null` while the overview is loading or when it failed. */
  overview: KindOverviewLike | null;
}

/** The kinds list's rows, each with its overview (by profile id). */
export function kindCards(
  rows: readonly KindRow[],
  overview: readonly KindOverviewLike[] | null
): KindCard[] {
  const byId = new Map((overview ?? []).map((o) => [o.profileId, o]));
  return rows.map((row) => ({ row, overview: byId.get(row.id) ?? null }));
}

/** The scope filter's values: the scopes the kinds hold (from the data), with counts. */
export function kindScopeValues(
  cards: readonly KindCard[]
): Array<{ scope: string; count: number }> {
  const counts = new Map<string, number>();
  for (const c of cards)
    counts.set(c.row.scope, (counts.get(c.row.scope) ?? 0) + 1);
  return [...counts]
    .map(([scope, count]) => ({ scope, count }))
    .sort((a, b) => a.scope.localeCompare(b.scope));
}

/** Search (name or slug) and the scope filter, together. */
export function filterKindCards(
  cards: readonly KindCard[],
  { query, scope }: { query: string; scope: string | null }
): KindCard[] {
  const q = query.trim().toLowerCase();
  return cards.filter(
    (c) =>
      (scope === null || c.row.scope === scope) &&
      (!q ||
        c.row.name.toLowerCase().includes(q) ||
        c.row.slug.toLowerCase().includes(q))
  );
}

// ── A kind's page ────────────────────────────────────────────────────────────

/** A property definition on the wire (`profiles.get` `effectiveProperties`). */
export interface WireFieldLike {
  slug?: string | null;
  valueType?: string | null;
  /** Read through `resolvePropertyLabel`; anything not an object is none. */
  uiHints?: unknown;
  required?: boolean | null;
  displayOrder?: number | null;
  isLifecycle?: boolean | null;
}

export interface KindField {
  slug: string;
  label: string;
  type: string;
  required: boolean;
  isLifecycle: boolean;
}

/** The kind's fields, in display order, each named by the field-label door. */
export function kindFields(defs: readonly WireFieldLike[] | null): KindField[] {
  return (defs ?? [])
    .flatMap((d) =>
      d.slug
        ? [
            {
              order: d.displayOrder ?? 0,
              field: {
                slug: d.slug,
                label: resolvePropertyLabel({
                  slug: d.slug,
                  uiHints:
                    d.uiHints && typeof d.uiHints === "object"
                      ? (d.uiHints as Record<string, unknown>)
                      : null,
                }),
                type: humanizeToken(d.valueType || "string"),
                required: d.required === true,
                isLifecycle: d.isLifecycle === true,
              },
            },
          ]
        : []
    )
    .sort(
      (a, b) => a.order - b.order || a.field.slug.localeCompare(b.field.slug)
    )
    .map((x) => x.field);
}

/**
 * `lifecycle.get` refuses an undeclared lifecycle with PRECONDITION_FAILED:
 * that is a FACT about the kind (it has none), never a failed read. Any other
 * error is a failure, with Retry.
 */
export function lifecycleReadState(read: {
  isLoading: boolean;
  isError: boolean;
  errorCode: string | undefined;
}): "loading" | "declared" | "none" | "failed" {
  if (read.isLoading) return "loading";
  if (read.isError)
    return read.errorCode === "PRECONDITION_FAILED" ? "none" : "failed";
  return "declared";
}

export interface KindLinkRow {
  key: string;
  /** The relation's own name, as declared ("Works at"). */
  relation: string;
  direction: "out" | "in";
  other: { slug: string; name: string; href: string };
  /**
   * Another relation goes the same way to the same kind: its row names the
   * relation ("Manages: Deal"), so two rows never read alike.
   */
  shared: boolean;
}

/** The kind's links, each a door to the other kind's page. */
export function kindLinkRows(
  overview: Pick<KindOverviewLike, "links"> | null
): KindLinkRow[] {
  const seen = new Set<string>();
  const unique = (overview?.links ?? []).filter((l) => {
    const key = `${l.direction}:${l.relationSlug}:${l.otherProfileId}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const sameWay = (l: (typeof unique)[number]) =>
    `${l.direction}:${l.otherProfileId}`;
  const counts = new Map<string, number>();
  for (const l of unique) {
    counts.set(sameWay(l), (counts.get(sameWay(l)) ?? 0) + 1);
  }
  return unique.map((l) => ({
    key: `${l.direction}:${l.relationSlug}:${l.otherProfileId}`,
    shared: (counts.get(sameWay(l)) ?? 0) > 1,
    // A stored name reads like every other label ("Works At" → "Works at").
    relation: l.relationName.trim()
      ? sentenceCaseLabel(l.relationName)
      : humanizeToken(l.relationSlug),
    direction: l.direction,
    other: {
      slug: l.otherSlug,
      name: l.otherName || l.otherSlug,
      href: kindHref(l.otherSlug),
    },
  }));
}

/** The kind's row in the kinds list (twins: the first row on the slug). */
export function kindRowOf(
  rows: readonly KindRow[],
  slug: string
): KindRow | null {
  return rows.find((r) => r.slug === slug) ?? null;
}
