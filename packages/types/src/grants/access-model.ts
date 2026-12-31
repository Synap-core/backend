/**
 * The access model — per tier (read / change / approve), WHAT a holder may
 * touch and WHERE, and the ONE sentence that says it (access model B, founder
 * decision of 2 Nov 2026, plan 2c8fca91 §1).
 *
 * The question is always per verb: "for this verb, where?". A holder's access
 * is a set of PARTS, each a gate (what its permissions match) and a `Place`
 * (`./reach.ts`, parsed once). A tier's reach is computed from the parts that
 * reach it, so "create people in Sales + read notes in Finance" says it
 * changes people in Sales only, and "change notes in Sales + read decisions
 * pod-wide" says the pod-wide read: one `where` for the whole sentence
 * overstated the first and hid the second.
 *
 * `describeAccess` writes the sentence every surface shows: the holder header
 * (`resolveHolderAccess`), the connect card, an app's sign-in and its
 * consent. Place words come from the vocabulary door (`resolvePlacePhrase`).
 * Every word of it is a catalog message (`vocabulary.access.*`, Access in
 * pod admin P4), so it speaks the reader's language: `locale`, else the
 * ambient catalog locale (English byte-identical, `holder.test.ts`).
 *
 * Pure: no I/O.
 */

import type { Locale } from "../i18n/locale.js";
import {
  nounInSentence,
  resolveAndList,
  resolvePlaceLabel,
  resolvePlacePhrase,
  sentenceCaseLabel,
} from "../vocabulary/index.js";
// The door's sentence catalog (internal to the vocabulary folder; the access
// sentence is the vocabulary's own words, `vocabulary.access.*`).
import { catalogLocaleOf, sentences } from "../vocabulary/translate.js";
import { GRANT_SUBJECT_CATALOG, type GrantSubjectSpec } from "./catalog.js";
import { isFullAccess, type GrantDraft } from "./draft.js";
import { patternMatches, type GrantRequest } from "./grammar.js";
import {
  joinPlaces,
  parsePlace,
  placeCovers,
  placeKey,
  type Place,
  type PlaceHolder,
} from "./reach.js";
import {
  summarizeGrant,
  type GrantSummary,
  type GrantSummaryRow,
} from "./summary.js";

export type AccessTier = "read" | "change" | "approve";
export const ACCESS_TIERS: readonly AccessTier[] = [
  "read",
  "change",
  "approve",
];

/** What a tier reaches in one place: catalog labels ("Notes"), or "all". */
export interface TierReach {
  readonly labels: readonly string[] | "all";
  readonly place: Place;
}

/** One part of a holder's access: what it may do, and where. */
export interface AccessPart {
  readonly can: (req: GrantRequest) => boolean;
  /** A `*` part: every subject and every decision. */
  readonly full: boolean;
  readonly place: Place;
}

export interface AccessModel {
  /** `other` alone (patterns no catalog row names) still makes it limited. */
  readonly state: "nothing" | "limited" | "full";
  /** Where full access holds (state `full`); null otherwise. */
  readonly fullPlace: Place | null;
  /**
   * Each place full access holds in, a place a wider one covers left out.
   * One entry, except spaces beside projects: no single place is their
   * union (`joinPlaces` widens it to the pod), so the sentence names both.
   */
  readonly fullPlaces: readonly Place[];
  /**
   * Per tier, each place it reaches and what there — widest place first,
   * labels a wider place already covers left out. Empty = it cannot.
   */
  readonly tiers: Readonly<Record<AccessTier, readonly TierReach[]>>;
  /** Every place a part reaches, in part order (the holder's `where`). */
  readonly places: readonly Place[];
}

export const HOLDER_EVERYTHING = "Everything";
export const HOLDER_NOTHING = "Nothing";
export const HOLDER_NO_ACCESS_SENTENCE = "No access yet";

const CHANGE_ACTIONS = ["create", "update", "delete"] as const;

/** Does any of these patterns grant the request? A malformed one grants nothing. */
export function permissionsMatch(
  permissions: readonly string[],
  req: GrantRequest
): boolean {
  return permissions.some((p) => {
    try {
      return patternMatches(p, req);
    } catch {
      return false;
    }
  });
}

/** The request a summary row stands for, at one action. */
export const rowRequest = (
  row: GrantSummaryRow,
  action: string
): GrantRequest => ({
  subject: row.subject,
  qualifier: row.kind === null || row.kind === "*" ? null : row.kind,
  action,
});

const top = (subject: string, action: string): GrantRequest => ({
  subject,
  qualifier: null,
  action,
});

/** One tier's labels from the candidate rows: a kind row hides under its subject's every-kind row. */
export function tierLabels(
  rows: readonly GrantSummaryRow[],
  test: (row: GrantSummaryRow) => boolean
): string[] | null {
  const hit = rows.filter(test);
  const covered = new Set(
    hit.filter((r) => r.kind === "*").map((r) => r.subject)
  );
  const labels: string[] = [];
  for (const r of hit) {
    if (r.kind !== null && r.kind !== "*" && covered.has(r.subject)) continue;
    if (!labels.includes(r.label)) labels.push(r.label);
  }
  return labels.length > 0 ? labels : null;
}

/** What one gate reaches in each tier: "all", its labels, or null (nothing). */
export function tierReachOf(
  can: (req: GrantRequest) => boolean,
  full: boolean,
  rows: readonly GrantSummaryRow[],
  catalog: readonly GrantSubjectSpec[]
): Record<AccessTier, readonly string[] | "all" | null> {
  const readAll = catalog.every((s) => can(top(s.subject, "read")));
  const changeAll = catalog.every((s) =>
    s.actions.filter((a) => a !== "read").every((a) => can(top(s.subject, a)))
  );
  return {
    read: readAll ? "all" : tierLabels(rows, (r) => can(rowRequest(r, "read"))),
    change: changeAll
      ? "all"
      : tierLabels(rows, (r) =>
          CHANGE_ACTIONS.some((a) => can(rowRequest(r, a)))
        ),
    approve: full
      ? "all"
      : tierLabels(rows, (r) => can(rowRequest(r, "approve"))),
  };
}

/** The candidate rows of a set of summaries, each once, in order. */
export function candidateRows(
  summaries: readonly GrantSummary[]
): GrantSummaryRow[] {
  const out: GrantSummaryRow[] = [];
  for (const s of summaries)
    for (const r of s.rows) if (!out.some((c) => c.key === r.key)) out.push(r);
  return out;
}

/**
 * The model of a set of parts. Parts in the same place act as one (their
 * gates are joined), so a place's tier is "all" when its parts together cover
 * the catalog. A label a wider place already reaches is left out of the
 * narrower one ("reads decisions everywhere in your pod" covers decisions in
 * Sales); places with the same labels join ("notes in Sales and Finance").
 */
export function accessModelOfParts(
  parts: readonly AccessPart[],
  opts: {
    readonly summaries: readonly GrantSummary[];
    readonly catalog?: readonly GrantSubjectSpec[];
  }
): AccessModel {
  const catalog = opts.catalog ?? GRANT_SUBJECT_CATALOG;
  const rows = candidateRows(opts.summaries);
  const other = opts.summaries.some((s) => s.other.length > 0);

  // Parts by place, gates joined.
  const byPlace = new Map<string, { place: Place; parts: AccessPart[] }>();
  for (const p of parts) {
    const k = placeKey(p.place);
    const group = byPlace.get(k) ?? { place: p.place, parts: [] };
    group.parts.push(p);
    byPlace.set(k, group);
  }
  const groups = [...byPlace.values()].map((g) => ({
    place: g.place,
    full: g.parts.some((p) => p.full),
    reach: tierReachOf(
      (req) => g.parts.some((p) => p.can(req)),
      g.parts.some((p) => p.full),
      rows,
      catalog
    ),
  }));

  const fullGroups = groups.filter((g) => g.full);
  const fullPlace =
    fullGroups.length > 0
      ? fullGroups.map((g) => g.place).reduce(joinPlaces)
      : null;
  const fullPlaces = mergeNamedPlaces(
    fullGroups
      .map((g) => g.place)
      .filter(
        (p, _i, all) =>
          !all.some(
            (o) => o !== p && placeCovers(o, p) && placeKey(o) !== placeKey(p)
          )
      )
  );

  const tier = (t: AccessTier): TierReach[] => {
    const entries = groups
      .flatMap((g) => {
        const labels = g.reach[t];
        return labels === null ? [] : [{ place: g.place, labels }];
      })
      .map((e, _i, all) => {
        // Leave out what a strictly wider place already reaches.
        const wider = all.filter(
          (f) =>
            f !== e &&
            placeCovers(f.place, e.place) &&
            placeKey(f.place) !== placeKey(e.place)
        );
        if (wider.some((f) => f.labels === "all")) return null;
        if (e.labels === "all") return e;
        const kept = e.labels.filter(
          (l) => !wider.some((f) => f.labels !== "all" && f.labels.includes(l))
        );
        return kept.length > 0 ? { place: e.place, labels: kept } : null;
      })
      .filter((e): e is TierReach => e !== null);
    // Places that reach the same labels read as one place.
    const merged: TierReach[] = [];
    for (const e of entries) {
      const same = merged.findIndex(
        (m) =>
          (m.place.kind === "spaces" || m.place.kind === "projects") &&
          m.place.kind === e.place.kind &&
          sameLabels(m.labels, e.labels)
      );
      if (same >= 0)
        merged[same] = {
          place: joinPlaces(merged[same]!.place, e.place),
          labels: merged[same]!.labels,
        };
      else merged.push(e);
    }
    // The pod place (rows in no space) reads before the spaces, as the
    // consent lists it first among the places that change things.
    const width = {
      unbounded: 0,
      pod: 1,
      podPlace: 2,
      spaces: 3,
      projects: 4,
    } as const;
    return merged.sort((a, b) => width[a.place.kind] - width[b.place.kind]);
  };

  const tiers = {
    read: tier("read"),
    change: tier("change"),
    approve: tier("approve"),
  };
  const state: AccessModel["state"] =
    fullPlace !== null
      ? "full"
      : tiers.read.length + tiers.change.length + tiers.approve.length > 0 ||
          other
        ? "limited"
        : "nothing";
  return {
    state,
    fullPlace,
    fullPlaces,
    tiers,
    places: groups.map((g) => g.place),
  };
}

/** Named places of one kind join into one (two space lists, two project lists). */
function mergeNamedPlaces(places: readonly Place[]): Place[] {
  const out: Place[] = [];
  for (const p of places) {
    const same = out.findIndex(
      (o) => (o.kind === "spaces" || o.kind === "projects") && o.kind === p.kind
    );
    if (same >= 0) out[same] = joinPlaces(out[same]!, p);
    else if (!out.some((o) => placeKey(o) === placeKey(p))) out.push(p);
  }
  return out;
}

function sameLabels(
  a: readonly string[] | "all",
  b: readonly string[] | "all"
): boolean {
  if (a === "all" || b === "all") return a === b;
  return a.length === b.length && a.every((l) => b.includes(l));
}

/**
 * THE access model of a set of grants: one part per grant, its place parsed
 * for this holder (`parsePlace`). An AI's capability ceiling and a key's
 * narrowing compose parts the same way (`resolveHolderAccess`).
 */
export function accessModel(
  grants: readonly GrantDraft[],
  holder: PlaceHolder,
  opts: {
    readonly catalog?: readonly GrantSubjectSpec[];
    readonly kindNames?: Readonly<Record<string, string>>;
  } = {}
): AccessModel {
  return accessModelOfParts(
    grants.map((g) => ({
      can: (req) => permissionsMatch(g.permissions, req),
      full: isFullAccess(g),
      place: parsePlace(g, holder),
    })),
    {
      catalog: opts.catalog,
      summaries: grants.map((g) =>
        summarizeGrant(g, { kindNames: opts.kindNames, catalog: opts.catalog })
      ),
    }
  );
}

/**
 * A tier's labels inside a sentence: nouns mid-sentence ("notes and people"),
 * never the listed labels' capitals ("Notes, People").
 */
export function tierPhrase(
  labels: readonly string[] | "all",
  locale?: Locale
): string {
  const loc = catalogLocaleOf(locale);
  return labels === "all"
    ? sentences(loc)("vocabulary.access.everything")
    : resolveAndList(labels.map(nounInSentence), loc);
}

/**
 * A tier's value beside its label ("Can read  Notes and people"): one
 * phrase, nouns mid-sentence after the first word.
 */
export function tierValue(
  labels: readonly string[] | null,
  locale?: Locale
): string | null {
  return labels
    ? sentenceCaseLabel(
        resolveAndList(labels.map(nounInSentence), catalogLocaleOf(locale))
      )
    : null;
}

/** One place of a tier, in words. */
export interface TierPlace {
  /** "notes and people" / "everything". */
  readonly what: string;
  /** The place as a chip: "Everywhere in your pod", "Sales and Finance". */
  readonly where: string;
  readonly place: Place;
}

export interface AccessDescription {
  /**
   * The ONE access sentence, ending with a period: "Reads decisions
   * everywhere in your pod; changes notes in Sales." When every tier holds in
   * one place it is said once, at the end ("Reads notes, changes notes in
   * Sales."), and not at all when that place is anywhere you can reach.
   */
  readonly sentence: string;
  readonly tiers: Readonly<Record<AccessTier, readonly TierPlace[]>>;
}

/** The sentence and the tiers' places of a model, in the vocabulary's words. */
export function describeAccess(
  model: AccessModel,
  opts: {
    readonly names?: Readonly<Record<string, string>>;
    /** The reader's language; absent = the ambient catalog locale. */
    readonly locale?: Locale;
  } = {}
): AccessDescription {
  const names = opts.names;
  const loc = catalogLocaleOf(opts.locale);
  const t = sentences(loc);
  const tiers = {
    read: model.tiers.read.map((r) => tierPlace(r, names, loc)),
    change: model.tiers.change.map((r) => tierPlace(r, names, loc)),
    approve: model.tiers.approve.map((r) => tierPlace(r, names, loc)),
  };
  const out = (sentence: string): AccessDescription => ({
    sentence: t("vocabulary.access.sentence", { sentence }),
    tiers,
  });
  // "a and b and c": each place keeps its own "and", never a comma list.
  const joinAnd = (parts: readonly string[]) =>
    parts.reduce((head, last) => t("vocabulary.list.and", { head, last }));
  const phrase = (p: Place) => resolvePlacePhrase(p, names, loc);
  const verb = (tier: AccessTier, what: string) =>
    t(`vocabulary.access.tier.${tier}`, { what });
  const nothing = t("vocabulary.access.nothing");
  if (model.state === "nothing") return out(t("vocabulary.access.noAccess"));
  if (model.state === "full") {
    const said = model.fullPlaces.some((p) => p.kind === "unbounded")
      ? []
      : model.fullPlaces;
    return out(
      said.length > 0
        ? t("vocabulary.access.fullWhere", {
            where: joinAnd(said.map(phrase)),
          })
        : t("vocabulary.access.full")
    );
  }
  const said = ACCESS_TIERS.filter(
    (tier) => tier === "read" || model.tiers[tier].length > 0
  );
  const places = new Map<string, Place>();
  for (const tier of said)
    for (const r of model.tiers[tier]) places.set(placeKey(r.place), r.place);
  if (places.size <= 1) {
    const [place] = [...places.values()];
    const what = said
      .map((tier) => {
        const [r] = model.tiers[tier];
        return verb(tier, r ? tierPhrase(r.labels, loc) : nothing);
      })
      .join(t("vocabulary.list.comma"));
    return out(
      place && place.kind !== "unbounded"
        ? t("vocabulary.access.whatWhere", { what, where: phrase(place) })
        : what
    );
  }
  return out(
    said
      .map((tier) => {
        const reach = model.tiers[tier];
        if (reach.length === 0) return verb(tier, nothing);
        return verb(
          tier,
          joinAnd(
            reach.map((r) =>
              t("vocabulary.access.whatWhere", {
                what: tierPhrase(r.labels, loc),
                where: phrase(r.place),
              })
            )
          )
        );
      })
      .join(t("vocabulary.list.semicolon"))
  );
}

function tierPlace(
  r: TierReach,
  names: Readonly<Record<string, string>> | undefined,
  locale: Locale
): TierPlace {
  return {
    what: tierPhrase(r.labels, locale),
    where: resolvePlaceLabel(r.place, names, locale),
    place: r.place,
  };
}
