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
import { GOAL_FIELD_LABELS } from "../vocabulary/goal-fields.js";
import { DECLARE_DONE_LABEL } from "../vocabulary/index.js";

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

  // The goal VIEW's words (`goalViewCopy`, `./view.ts`): one set for desk and
  // phone. The two goal words are the vocabulary's, in English.
  "goal.view.declareDone": DECLARE_DONE_LABEL,
  "goal.view.dropIf": GOAL_FIELD_LABELS.dropConditions,
  /** A lasting goal the viewer may edit: one sentence, the act beside it. */
  "goal.view.lastingInvite":
    "No criteria yet: this goal stays open as long as it matters.",
  "goal.view.addCriteria": "Add criteria",
  /** A lasting goal the viewer may not edit. */
  "goal.view.lastingTitle": "No criteria",
  "goal.view.lastingExplain":
    "This goal stays open as long as it matters; its owner can add criteria.",
  /** A criterion row's words (the web row and its relay twin). */
  "goal.view.aboutMethod": "About the method",
  "goal.view.optional": "Optional",
  /** Send back asks in the row what should change: the pod requires the note. */
  "goal.view.sendBackAsk": "What should change?",
  /** Accept an outside / certified criterion nobody claimed, naming the source. */
  "goal.view.acceptWithSource": "Accept with source…",
  "goal.view.sourceAsk": "Who or what decided it?",
  /** Accept a check that is the judge's own to answer; the note is theirs to give. */
  "goal.view.acceptOwn": "Accept…",
  "goal.view.acceptOwnAsk": "How do you know? (optional)",
  /** Take that answer back; the pod asks why. */
  "goal.view.takeBackOwn": "Take back…",
  "goal.view.takeBackOwnAsk": "Why is it not so?",
  /** An operation's period (R6): the pod reads it Monday to Monday. */
  "goal.view.period": "This week",

  // The Declare done bar's words (`verdictBarCopy`, `./verdict-choice.ts`).
  "goal.verdict.closeLegend": "Your verdict",
  "goal.verdict.dropLegend": "Why drop it?",
  "goal.verdict.dropInstead": "Drop it instead",
  "goal.verdict.closeInstead": "Close it instead",
  "goal.verdict.notYet": "Not yet",
  "goal.verdict.tryAgain": "Try again",
  "goal.verdict.impossibleAsk": "What makes it impossible?",
  "goal.verdict.replacedAsk": "Which goal replaces it?",
  /** Why the confirm is disabled. */
  "goal.verdict.pickOne": "Pick how it ended.",
  "goal.verdict.sayWhy": "Say what makes it impossible.",
  "goal.verdict.pickReplacement": "Pick the goal that replaces it.",
  /** The confirm once a verdict is picked: "Close as met", "Drop as impossible". */
  "goal.verdict.confirm": "{act} as {verdict}",

  // A goal write that did not land (`goalWriteFailure`): never the pod's words.
  "goal.write.failed":
    "Couldn't {verb} the {noun}. Nothing changed; try again.",
  /** Both answers to a counter-offer are one act for the reader: answering it. */
  "goal.write.failed.counterOffer":
    "Couldn't answer the counter-offer. Nothing changed; try again.",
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

  "goal.view.declareDone": "Déclarer terminé",
  "goal.view.dropIf": "L’abandonner si",
  "goal.view.lastingInvite":
    "Pas encore de critères : cet objectif reste ouvert tant qu’il compte.",
  "goal.view.addCriteria": "Ajouter des critères",
  "goal.view.lastingTitle": "Aucun critère",
  "goal.view.lastingExplain":
    "Cet objectif reste ouvert tant qu’il compte ; son responsable peut ajouter des critères.",
  "goal.view.aboutMethod": "Sur la méthode",
  "goal.view.optional": "Facultatif",
  "goal.view.sendBackAsk": "Que faut-il changer ?",
  "goal.view.acceptWithSource": "Accepter avec la source…",
  "goal.view.sourceAsk": "Qui ou quoi l’a décidé ?",
  "goal.view.acceptOwn": "Accepter…",
  "goal.view.acceptOwnAsk": "Comment le savez-vous ? (facultatif)",
  "goal.view.takeBackOwn": "Retirer ma réponse…",
  "goal.view.takeBackOwnAsk": "Pourquoi n’est-ce pas le cas ?",
  "goal.view.period": "Cette semaine",

  "goal.verdict.closeLegend": "Votre verdict",
  "goal.verdict.dropLegend": "Pourquoi l’abandonner ?",
  "goal.verdict.dropInstead": "L’abandonner plutôt",
  "goal.verdict.closeInstead": "Le clore plutôt",
  "goal.verdict.notYet": "Pas encore",
  "goal.verdict.tryAgain": "Réessayer",
  "goal.verdict.impossibleAsk": "Qu’est-ce qui le rend impossible ?",
  "goal.verdict.replacedAsk": "Quel objectif le remplace ?",
  "goal.verdict.pickOne": "Choisissez comment il s’est terminé.",
  "goal.verdict.sayWhy": "Dites ce qui le rend impossible.",
  "goal.verdict.pickReplacement": "Choisissez l’objectif qui le remplace.",
  "goal.verdict.confirm": "{act} : {verdict}",

  "goal.write.failed":
    "Impossible de {verb} ({noun}). Rien n’a changé ; réessayez.",
  "goal.write.failed.counterOffer":
    "Impossible de répondre à la contre-proposition. Rien n’a changé ; réessayez.",
};

/** The goal model's catalogs, for a surface that composes its own translator. */
export const goalCopy = { en, fr } as const;

/** The goal model's translator, in `locale` (else the ambient catalog locale). */
export function goalT(locale?: Locale) {
  return createT(locale ?? ambientCatalogLocale(), goalCopy);
}
