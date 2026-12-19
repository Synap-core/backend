/**
 * The words of an automation's Overview (`automation-overview.tsx`): its
 * sentence and how its runs are doing. A step's field labels come from the
 * vocabulary (`resolveStepFieldLabel`), a schedule's words from `cronWords`,
 * a When's and a Then's from the rule wording (`ruleWhenWords`,
 * `ruleThenWords`), never from here. English is the source and the type;
 * DRAFT French ("vous"), awaiting the founder's review.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "tab.overview": "Overview",
  "tab.map": "Map",
  "sentence.label": "What it does",
  "sentence.when": "When",
  "sentence.if": "If",
  "sentence.then": "Then",
  "sentence.thenNone": "Nothing the sentence can show.",
  "sentence.change": "Change: {what}",
  "partial.deeper": "It goes further than the sentence shows.",
  "partial.steps": "Has steps the sentence can’t show.",
  "outline.if": "If {condition}",
  "outline.ifUnnamed": "If its condition holds",
  "outline.otherwise": "Otherwise",
  "outline.switchUnnamed": "Depending on what came in",
  "outline.case": "When {case}",
  "outline.nothing": "Nothing",
  "outline.again": "Goes on to “{step}”",
  "step.processGone":
    "{verb} a process that no longer exists or that you can’t open",
  "step.processUnread": "{verb} a process (its name couldn’t be read)",
  "step.processLoading": "{verb} a process",
  "partial.open": "Open the map",
  "edit.save": "Save",
  "edit.cancel": "Cancel",
  "edit.removeStep": "Remove this step",
  "edit.frequency": "How often",
  "edit.time": "At",
  "edit.days": "On",
  "edit.dayOfMonth": "Day of the month",
  "edit.invalid": "Pick a time, and at least one day for a weekly schedule.",
  "edit.noFields":
    "This step has no text to change here. Its other settings are on the map.",
  "saved.when": "Saved: {words}.",
  "saved.step": "Saved. “{step}” changed.",
  "saved.removed": "Saved. “{step}” was removed.",
  "saved.proposed": "Sent for review. It keeps running as it was until then.",
  "save.refused":
    "You can’t change this automation. Only the person who made it, or an admin of its space, can. What you changed is kept here.",
  "save.signedOut":
    "You are signed out, so nothing was saved. What you changed is kept here.",
  "save.invalid": "The pod refused this change: {detail}",
  "save.failed":
    "The change couldn’t be saved. What you changed is kept here: try again.",
  "save.notSentence":
    "This change needs the map: the sentence can’t make it without losing a step.",
  "runs.label": "How it’s doing",
  "runs.failed": "Its runs couldn’t be loaded.",
  "runs.tryAgain": "Try again",
  "runs.tally": "{ok} of the latest {n} went through",
  "runs.lastRun": "Last run {when}",
  "runs.nextRun": "Next run {when}",
  "focus.stopped": "Turned off after failing",
  "focus.stoppedHint": "Fix what made it fail, then turn it back on.",
  "focus.latestFailed": "The latest run failed",
  "focus.noReason": "The run left no reason.",
  "reason.childCause": "The process it started failed: {cause}",
  "reason.childNoCause":
    "The process it started failed without saying why. Open the run to see what it did.",
  "reason.childrenCause":
    "{failed} of the {total} processes it started failed. The first: {cause}",
  "reason.childrenNoCause":
    "{failed} of the {total} processes it started failed without saying why.",
  "reason.budgetCause": "The process it started stopped at its budget: {cause}",
  "reason.budgetNoCause":
    "The process it started stopped at its budget before finishing.",
  "focus.failsOften": "Fails often",
  "focus.failsOftenHint":
    "{failed} of the latest {n} runs failed. Look at the failures below to see why.",
  "focus.silent": "Quiet for longer than usual",
  "focus.silentHint":
    "No run since {when}. What sets it off may have stopped: check its trigger.",
  "focus.clear": "Running well",
  "focus.neverRan": "It hasn’t run yet",
  "focus.neverRanHint": "It runs the first time its trigger happens.",
  "focus.openRun": "Open the run",
  "failures.label": "Latest failures",
  "failures.row": "Failed {when}",
  "runs.openAll": "All runs",
} as const;

export const fr: Catalog<typeof en> = {
  "tab.overview": "Vue d’ensemble",
  "tab.map": "Carte",
  "sentence.label": "Ce qu’elle fait",
  "sentence.when": "Quand",
  "sentence.if": "Si",
  "sentence.then": "Alors",
  "sentence.thenNone": "Rien que la phrase puisse montrer.",
  "sentence.change": "Modifier : {what}",
  "partial.deeper": "Elle va plus loin que ce que la phrase montre.",
  "partial.steps": "A des étapes que la phrase ne peut pas montrer.",
  "outline.if": "Si {condition}",
  "outline.ifUnnamed": "Si sa condition est remplie",
  "outline.otherwise": "Sinon",
  "outline.switchUnnamed": "Selon ce qui arrive",
  "outline.case": "Quand {case}",
  "outline.nothing": "Rien",
  "outline.again": "Continue avec « {step} »",
  "step.processGone":
    "{verb} un processus qui n’existe plus ou que vous ne pouvez pas ouvrir",
  "step.processUnread": "{verb} un processus (son nom n’a pas pu être lu)",
  "step.processLoading": "{verb} un processus",
  "partial.open": "Ouvrir la carte",
  "edit.save": "Enregistrer",
  "edit.cancel": "Annuler",
  "edit.removeStep": "Retirer cette étape",
  "edit.frequency": "À quelle fréquence",
  "edit.time": "À",
  "edit.days": "Le",
  "edit.dayOfMonth": "Jour du mois",
  "edit.invalid":
    "Choisissez une heure, et au moins un jour pour un rythme hebdomadaire.",
  "edit.noFields":
    "Cette étape n’a pas de texte à modifier ici. Ses autres réglages sont sur la carte.",
  "saved.when": "Enregistré : {words}.",
  "saved.step": "Enregistré. « {step} » a changé.",
  "saved.removed": "Enregistré. « {step} » a été retirée.",
  "saved.proposed":
    "Envoyé en revue. Elle continue comme avant jusqu’à l’approbation.",
  "save.refused":
    "Vous ne pouvez pas modifier cette automatisation. Seule la personne qui l’a créée, ou un admin de son espace, le peut. Vos changements sont conservés ici.",
  "save.signedOut":
    "Vous êtes déconnecté : rien n’a été enregistré. Vos changements sont conservés ici.",
  "save.invalid": "Le pod a refusé ce changement : {detail}",
  "save.failed":
    "Le changement n’a pas pu être enregistré. Vos changements sont conservés ici : réessayez.",
  "save.notSentence":
    "Ce changement demande la carte : la phrase ne peut pas le faire sans perdre une étape.",
  "runs.label": "Comment elle se porte",
  "runs.failed": "Ses exécutions n’ont pas pu être chargées.",
  "runs.tryAgain": "Réessayer",
  "runs.tally": "{ok} des {n} dernières ont abouti",
  "runs.lastRun": "Dernière exécution {when}",
  "runs.nextRun": "Prochaine exécution {when}",
  "focus.stopped": "Arrêtée après des échecs",
  "focus.stoppedHint": "Corrigez ce qui l’a fait échouer, puis réactivez-la.",
  "focus.latestFailed": "La dernière exécution a échoué",
  "focus.noReason": "L’exécution n’a laissé aucune raison.",
  "reason.childCause": "Le processus qu’elle a lancé a échoué : {cause}",
  "reason.childNoCause":
    "Le processus qu’elle a lancé a échoué sans dire pourquoi. Ouvrez l’exécution pour voir ce qu’il a fait.",
  "reason.childrenCause":
    "{failed} des {total} processus qu’elle a lancés ont échoué. Le premier : {cause}",
  "reason.childrenNoCause":
    "{failed} des {total} processus qu’elle a lancés ont échoué sans dire pourquoi.",
  "reason.budgetCause":
    "Le processus qu’elle a lancé s’est arrêté à son budget : {cause}",
  "reason.budgetNoCause":
    "Le processus qu’elle a lancé s’est arrêté à son budget avant de finir.",
  "focus.failsOften": "Échoue souvent",
  "focus.failsOftenHint":
    "{failed} des {n} dernières exécutions ont échoué. Les échecs ci-dessous disent pourquoi.",
  "focus.silent": "Silencieuse plus longtemps que d’habitude",
  "focus.silentHint":
    "Aucune exécution depuis {when}. Ce qui la déclenche s’est peut-être arrêté : vérifiez son déclencheur.",
  "focus.clear": "Tout va bien",
  "focus.neverRan": "Elle ne s’est pas encore exécutée",
  "focus.neverRanHint":
    "Elle s’exécute la première fois que son déclencheur se produit.",
  "focus.openRun": "Ouvrir l’exécution",
  "failures.label": "Derniers échecs",
  "failures.row": "Échec {when}",
  "runs.openAll": "Toutes les exécutions",
};

export const CATALOGS = { en, fr };
