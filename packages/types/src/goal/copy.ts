/**
 * The words of the goal model's rows, as catalogs (`@synap-core/types/i18n`):
 * English is the source and the type, French translates it ("vous"). Read by
 * the row model (`goalCriterionRows`), so the desk's CriterionRow and relay's
 * twin draw the same words and neither keeps a local catalog. A `{title}`
 * param is a session's title: content, shown as written, never translated.
 * DRAFT French, awaiting the founder's review with the vocabulary's.
 *
 * Not the vocabulary: "Nobody on it" is a sentence about a criterion, not the
 * name of a stored value. The wait kind `nobody` ("Nobody",
 * `WAIT_KIND_LABELS`) names who a goal waits on, a different thing.
 */
import { ambientCatalogLocale } from "../i18n/ambient.js";
import { createT, type Catalog, type Locale } from "../i18n/index.js";

export const en = {
  /** The judge took their own answer back: it does not hold yet. */
  "goal.criterion.notYet": "Not yet",
  /** Who works a criterion (`servedBy`), read and empty: no open session serves it. */
  "goal.criterion.servedBy.nobody": "Nobody on it",
  /** Who works a criterion, more than one session: the first one's title and how many more. */
  "goal.criterion.servedBy.more": "{title} +{more}",
  /** A claim that passed another check than the criterion asks now: only what differs, on each side. */
  "goal.criterion.claim.otherCheck":
    "Passed “{checked}”, but this asks “{asked}”. Accept it only if it also meets this one.",
  /** The same, when what the run checked is not known or not shown. */
  "goal.criterion.claim.otherCheckUnknown":
    "Passed another check than the one asked here.",
  /** A yes stands, and the last count could not be made: the viewer's own yes, or someone's. The reason follows a colon. */
  "goal.criterion.uncounted.yours":
    "You accepted this; it could not be counted on {day}",
  "goal.criterion.uncounted.accepted":
    "Accepted; it could not be counted on {day}",
} as const;

export const fr: Catalog<typeof en> = {
  "goal.criterion.notYet": "Pas encore",
  "goal.criterion.servedBy.nobody": "Personne dessus",
  "goal.criterion.servedBy.more": "{title} +{more}",
  "goal.criterion.claim.otherCheck":
    "A réussi « {checked} », mais ce critère demande « {asked} ». N'acceptez que s'il y répond aussi.",
  "goal.criterion.claim.otherCheckUnknown":
    "Une autre vérification que celle demandée ici a réussi.",
  "goal.criterion.uncounted.yours":
    "Vous l'avez accepté ; il n'a pas pu être compté le {day}",
  "goal.criterion.uncounted.accepted":
    "Accepté ; il n'a pas pu être compté le {day}",
};

/** The goal model's catalogs, for a surface that composes its own translator. */
export const goalCopy = { en, fr } as const;

/** The goal model's translator, in `locale` (else the ambient catalog locale). */
export function goalT(locale?: Locale) {
  return createT(locale ?? ambientCatalogLocale(), goalCopy);
}
