/**
 * What a space template's heading is called: the ONE source of the words the
 * catalog and pod admin use to group space templates ("Get clients", "Make",
 * "Deliver", "Run", "Learn", "For you", "Crafts"). Before it, a surface would
 * keep its own list.
 *
 * The id is what a template's `meta.domain` carries (kebab-case); an id this
 * door does not know reads humanized, never the raw token.
 *
 * Pure + dependency-free (the vocabulary contract).
 */

import type { Locale } from "../i18n/locale.js";
import { humanizeToken } from "./index.js";
import { catalogLocaleOf, sentences } from "./translate.js";

/** The headings a space template can sit under, in the order they are shown. */
export const SPACE_HEADINGS = [
  "get-clients",
  "make",
  "deliver",
  "run",
  "learn",
  "for-you",
  "crafts",
] as const;
export type SpaceHeading = (typeof SPACE_HEADINGS)[number];

export function isSpaceHeading(value: unknown): value is SpaceHeading {
  return (
    typeof value === "string" &&
    (SPACE_HEADINGS as readonly string[]).includes(value)
  );
}

/** A heading in words: "Get clients", "Make", ...; unknown ids humanize. */
export function resolveSpaceHeadingLabel(
  heading: string,
  locale?: Locale
): string {
  const t = sentences(catalogLocaleOf(locale));
  switch (heading) {
    case "get-clients":
      return t("vocabulary.spaceHeading.getClients");
    case "make":
      return t("vocabulary.spaceHeading.make");
    case "deliver":
      return t("vocabulary.spaceHeading.deliver");
    case "run":
      return t("vocabulary.spaceHeading.run");
    case "learn":
      return t("vocabulary.spaceHeading.learn");
    case "for-you":
      return t("vocabulary.spaceHeading.forYou");
    case "crafts":
      return t("vocabulary.spaceHeading.crafts");
    default:
      return humanizeToken(heading);
  }
}
