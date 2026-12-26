/**
 * Where a grant reaches, in words — the ONE source of the place words every
 * access sentence uses (access model B, founder decision of 2 Nov 2026, plan
 * 2c8fca91 §1). Before it, seven surfaces said the same place four ways
 * ("Anywhere", "Everywhere", "Everywhere in your pod", "Anywhere you can
 * reach").
 *
 * A place is the explicit `Place` the grants parse (`../grants/reach.ts`):
 * the holder's meaning of "no space" (an app's pod-wide read, a key's or an
 * AI's unbounded reach) is decided there, once, so the words here need only
 * the place.
 *
 * Every phrase takes a `locale` (Access in pod admin P4: the holder sentence
 * speaks French); without one it answers in the ambient catalog locale, as
 * every resolver of the door does. English is byte-identical to the
 * constants below (`place-words.test.ts`).
 *
 * Pure + dependency-free (the vocabulary contract).
 */

import type { Place } from "../grants/reach.js";
import type { Locale } from "../i18n/locale.js";
import { resolveObjectNoun, resolveObjectNounPlural } from "./index.js";
import { catalogLocaleOf, sentences } from "./translate.js";

/** Where a pod-wide read applies, after its verb ("reads decisions everywhere in your pod"). */
export const EVERYWHERE_IN_POD = "everywhere in your pod";

/** The same place as a heading, where a space's name would go. */
export const POD_WIDE_HEADING = "Everywhere in your pod";

/** Where an unbounded key or AI reaches, after its verb. */
export const ANYWHERE_YOU_CAN_REACH = "anywhere you can reach";

/** The same place as a heading. */
export const UNBOUNDED_HEADING = "Anywhere you can reach";

/**
 * "A", "A and B", "A, B and C" (« A et B » in French): the vocabulary's one
 * list of names joined by "and".
 */
export function resolveAndList(
  parts: readonly string[],
  locale?: Locale
): string {
  if (parts.length <= 1) return parts[0] ?? "";
  const t = sentences(catalogLocaleOf(locale));
  return t("vocabulary.list.and", {
    head: parts.slice(0, -1).join(t("vocabulary.list.comma")),
    last: parts[parts.length - 1]!,
  });
}

/**
 * Spaces by name: "Sales", "Sales and Finance", then a count ("3 spaces").
 * A space whose name the caller does not know reads as the noun ("Space"),
 * never as its raw id.
 */
export function resolveSpacesLabel(
  ids: readonly string[],
  names?: Readonly<Record<string, string>>,
  locale?: Locale
): string {
  const loc = catalogLocaleOf(locale);
  if (ids.length > 2)
    return sentences(loc)("vocabulary.place.count", {
      n: ids.length,
      nouns: resolveObjectNounPlural("workspace", loc).toLowerCase(),
    });
  return resolveAndList(
    ids.map((id) => names?.[id] ?? resolveObjectNoun("workspace", loc)),
    loc
  );
}

/**
 * Projects by name, after the noun: "project Acme", "projects Acme and
 * Beta", then a count ("3 projects"). A project whose name the caller does
 * not know is never shown as its raw id: one reads "a project", two "2
 * projects". Lower case, for a sentence; `resolvePlaceLabel` capitalizes it.
 */
export function resolveProjectsPhrase(
  ids: readonly string[],
  names?: Readonly<Record<string, string>>,
  locale?: Locale
): string {
  const loc = catalogLocaleOf(locale);
  const t = sentences(loc);
  const one = resolveObjectNoun("project", loc).toLowerCase();
  const many = resolveObjectNounPlural("project", loc).toLowerCase();
  const known = ids.map((id) => names?.[id]);
  if (ids.length > 2 || known.some((n) => !n))
    return ids.length === 1
      ? t("vocabulary.place.projects.someOne", { noun: one })
      : t("vocabulary.place.count", { n: ids.length, nouns: many });
  return t("vocabulary.place.projects.named", {
    noun: ids.length > 1 ? many : one,
    names: resolveAndList(known as string[], loc),
  });
}

/**
 * A place as a heading or a chip: "Everywhere in your pod", "Your pod
 * (outside any space)", "Anywhere you can reach", "Sales and Finance", "3
 * spaces", "Project Acme".
 */
export function resolvePlaceLabel(
  place: Place,
  names?: Readonly<Record<string, string>>,
  locale?: Locale
): string {
  const loc = catalogLocaleOf(locale);
  switch (place.kind) {
    case "pod":
      return sentences(loc)("vocabulary.place.pod.heading");
    case "podPlace":
      return sentences(loc)("vocabulary.place.podPlace.heading");
    case "unbounded":
      return sentences(loc)("vocabulary.place.unbounded.heading");
    case "spaces":
      return resolveSpacesLabel(place.ids, names, loc);
    case "projects": {
      const phrase = resolveProjectsPhrase(place.ids, names, loc);
      return phrase.charAt(0).toUpperCase() + phrase.slice(1);
    }
    default:
      return unreachablePlace(place);
  }
}

/**
 * A place after a verb, in a sentence: "everywhere in your pod", "in your
 * pod, outside any space", "anywhere you can reach", "in Sales and Finance",
 * "in project Acme".
 */
export function resolvePlacePhrase(
  place: Place,
  names?: Readonly<Record<string, string>>,
  locale?: Locale
): string {
  const loc = catalogLocaleOf(locale);
  const t = sentences(loc);
  switch (place.kind) {
    case "pod":
      return t("vocabulary.place.pod.phrase");
    case "podPlace":
      return t("vocabulary.place.podPlace.phrase");
    case "unbounded":
      return t("vocabulary.place.unbounded.phrase");
    case "spaces":
      return t("vocabulary.place.in", {
        where: resolveSpacesLabel(place.ids, names, loc),
      });
    case "projects":
      return t("vocabulary.place.in", {
        where: resolveProjectsPhrase(place.ids, names, loc),
      });
    default:
      return unreachablePlace(place);
  }
}

/** A new place kind fails to compile here, before it reads as a wrong place. */
function unreachablePlace(place: never): never {
  throw new Error(`Unknown place: ${JSON.stringify(place)}`);
}
