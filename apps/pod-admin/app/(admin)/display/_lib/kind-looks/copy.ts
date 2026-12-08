/**
 * Display › Looks: its words, as catalogs (`@synap-core/types/i18n`).
 * English is the source and the type. DRAFT French ("vous"), awaiting the
 * founder's review.
 */
import {
  ambientCatalogLocale,
  createT,
  type Catalog,
} from "@synap-core/types/i18n";

export const en = {
  "section.hint": "How each kind of record is drawn, everywhere it shows.",
  "filter.chosenBy": "Chosen by",
  "chosen.you": "You",
  "chosen.space": "Space",
  "chosen.pod": "Pod",
  "chosen.builtIn": "Not chosen",
  explain:
    "The nearest choice wins: yours, then the space's, then the pod's. A change you make here is sent for review when it is not yours to make.",
  "row.parts": "Card: {card} · Detail: {detail}",
  "row.card": "Card: {name}",
  "row.detail": "Detail: {name}",
  "row.failed": "Couldn't read how this kind looks.",
  "row.loading": "Reading its look…",
  "builtIn.card": "Synap default",
  "builtIn.page": "Synap default",
  "action.change": "Change",
  "action.more": "More for {name}",
  "action.resetCard": "Reset card to default",
  "action.resetDetail": "Reset detail to default",
  "action.openRequest": "Open request",
  "state.sentForReview": "Sent for review",
  "state.custom": "Custom look",
  "state.default": "Synap default",
  "state.failed": "Couldn’t read",
  "list.failed": "Couldn't load the pod's kinds.",
  "list.looksFailed": "Couldn't read how some kinds look.",
  "list.empty": "This pod has no kinds yet.",
  "list.noMatch": "No kind matches these filters.",
  "list.retry": "Try again",
  "view.preview": "Preview",
  "view.real": "Real data",
  "tab.draws": "What it draws",
  "tab.applies": "Applies to",
  "draws.cells": "Cells that draw it",
  "draws.chosen": "Who chose it",
  "preview.part": "{part} · {name}",
  "preview.default": "Drawn by Synap’s default look",
  "preview.appDraws":
    "Drawn by {name} in the Synap app. Pod admin can’t draw this cell here.",
  "default.title": "Drawn by Synap’s default look",
  "default.body":
    "{parts, select, both {The Synap app draws its card and its detail with its default look.} card {The Synap app draws its card with its default look.} other {The Synap app draws its detail with its default look.}} Pod admin can’t draw it here: choose a cell to give it a look of its own.",
  "default.choose": "Choose a cell",
  "defaults.line":
    "{n, plural, one {# kind uses Synap’s default look} other {# kinds use Synap’s default look}}",
  "list.noneChosen":
    "No kind has a look of its own yet: open one below to choose a cell for it.",
  "real.caption": "On {name}, the latest {kind}",
  "real.none": "No {kind} record yet. Its look shows here once there is one.",
  "real.failed": "Couldn’t read a record to draw.",
  "real.untitled": "Untitled",
  "applies.records": "Records",
  "applies.count":
    "{n, plural, =0 {No record yet} one {# record} other {# records}}",
  "applies.latest": "Latest",
  "applies.home": "Lives in",
  "applies.podWide": "Whole pod",
  "applies.failed": "Couldn’t read this kind’s records.",
  "change.part.card": "Card",
  "change.part.detail": "Detail",
  "change.cell": "Drawn by",
  "change.cellPlaceholder": "Choose a cell",
  "change.kind": "Kind",
  "change.kindPlaceholder": "Choose a kind",
  "change.noCells":
    "No cell is made for this part yet. Make one in the app, then choose it here.",
  "change.cellsFailed": "Couldn't read the pod's cells.",
  "change.for": "For",
  "change.for.user": "Only me",
  "change.for.pod": "Everyone in the pod",
  "change.submit": "Apply",
  "change.cancel": "Cancel",
  "change.noSpace":
    "You are not in any space, so the change cannot be sent. Join a space first.",
  "change.failed": "That change wasn't made: {reason}",
  "reset.title": "Reset the {part} of {name}?",
  "reset.consequence":
    "{name} goes back to the look the next choice gives it ({who}). Nothing else changes.",
  "reset.confirm": "Reset",
  "reset.who.user": "the space's or the pod's",
  "reset.who.workspace": "the pod's",
  "reset.who.pod": "the built-in look",
  "toast.applied": "{name} now looks the new way.",
  "toast.proposed": "Sent for review: {name}",
  "toast.reset": "{name} is back to its default.",
} as const;

export const fr: Catalog<typeof en> = {
  "section.hint":
    "Comment chaque type d’enregistrement est dessiné, partout où il s’affiche.",
  "filter.chosenBy": "Choisi par",
  "chosen.you": "Vous",
  "chosen.space": "Espace",
  "chosen.pod": "Pod",
  "chosen.builtIn": "Non choisi",
  explain:
    "Le choix le plus proche l’emporte : le vôtre, puis celui de l’espace, puis celui du pod. Un changement fait ici part en relecture quand il ne vous revient pas.",
  "row.parts": "Carte : {card} · Détail : {detail}",
  "row.card": "Carte : {name}",
  "row.detail": "Détail : {name}",
  "row.failed": "Impossible de lire l’apparence de ce type.",
  "row.loading": "Lecture de son apparence…",
  "builtIn.card": "Par défaut de Synap",
  "builtIn.page": "Par défaut de Synap",
  "action.change": "Changer",
  "action.more": "Plus pour {name}",
  "action.resetCard": "Remettre la carte par défaut",
  "action.resetDetail": "Remettre le détail par défaut",
  "action.openRequest": "Ouvrir la demande",
  "state.sentForReview": "Envoyé en relecture",
  "state.custom": "Apparence personnalisée",
  "state.default": "Par défaut de Synap",
  "state.failed": "Lecture impossible",
  "list.failed": "Impossible de charger les types du pod.",
  "list.looksFailed": "Impossible de lire l’apparence de certains types.",
  "list.empty": "Ce pod n’a encore aucun type.",
  "list.noMatch": "Aucun type ne correspond à ces filtres.",
  "list.retry": "Réessayer",
  "view.preview": "Aperçu",
  "view.real": "Données réelles",
  "tab.draws": "Ce qu’il dessine",
  "tab.applies": "S’applique à",
  "draws.cells": "Cellules qui le dessinent",
  "draws.chosen": "Qui l’a choisi",
  "preview.part": "{part} · {name}",
  "preview.default": "Dessiné par l’apparence par défaut de Synap",
  "preview.appDraws":
    "Dessiné par {name} dans l’app Synap. Pod admin ne peut pas dessiner cette cellule ici.",
  "default.title": "Dessiné par l’apparence par défaut de Synap",
  "default.body":
    "{parts, select, both {L’app Synap dessine sa carte et son détail avec son apparence par défaut.} card {L’app Synap dessine sa carte avec son apparence par défaut.} other {L’app Synap dessine son détail avec son apparence par défaut.}} Pod admin ne peut pas la dessiner ici : choisissez une cellule pour lui donner sa propre apparence.",
  "default.choose": "Choisir une cellule",
  "defaults.line":
    "{n, plural, one {# type utilise l’apparence par défaut de Synap} other {# types utilisent l’apparence par défaut de Synap}}",
  "list.noneChosen":
    "Aucun type n’a encore sa propre apparence : ouvrez-en un ci-dessous pour lui choisir une cellule.",
  "real.caption": "Sur {name}, le dernier enregistrement {kind}",
  "real.none":
    "Aucun enregistrement {kind} pour l’instant. Son apparence s’affiche ici dès qu’il y en a un.",
  "real.failed": "Impossible de lire un enregistrement à dessiner.",
  "real.untitled": "Sans titre",
  "applies.records": "Enregistrements",
  "applies.count":
    "{n, plural, =0 {Aucun enregistrement} one {# enregistrement} other {# enregistrements}}",
  "applies.latest": "Le plus récent",
  "applies.home": "Se trouve dans",
  "applies.podWide": "Tout le pod",
  "applies.failed": "Impossible de lire les enregistrements de ce type.",
  "change.part.card": "Carte",
  "change.part.detail": "Détail",
  "change.cell": "Dessiné par",
  "change.cellPlaceholder": "Choisir une cellule",
  "change.kind": "Type",
  "change.kindPlaceholder": "Choisir un type",
  "change.noCells":
    "Aucune cellule n’est faite pour cette partie. Créez-en une dans l’app, puis choisissez-la ici.",
  "change.cellsFailed": "Impossible de lire les cellules du pod.",
  "change.for": "Pour",
  "change.for.user": "Moi seulement",
  "change.for.pod": "Tout le pod",
  "change.submit": "Appliquer",
  "change.cancel": "Annuler",
  "change.noSpace":
    "Vous n’êtes dans aucun espace : le changement ne peut pas être envoyé. Rejoignez d’abord un espace.",
  "change.failed": "Ce changement n’a pas été fait : {reason}",
  "reset.title": "Remettre la partie {part} de {name} par défaut ?",
  "reset.consequence":
    "{name} reprend l’apparence que donne le choix suivant ({who}). Rien d’autre ne change.",
  "reset.confirm": "Remettre par défaut",
  "reset.who.user": "celui de l’espace ou du pod",
  "reset.who.workspace": "celui du pod",
  "reset.who.pod": "l’apparence intégrée",
  "toast.applied": "{name} a sa nouvelle apparence.",
  "toast.proposed": "Envoyé en relecture : {name}",
  "toast.reset": "{name} a retrouvé son apparence par défaut.",
};

/** The section's translator, in the ambient catalog locale. */
export function kindLooksT() {
  return createT(ambientCatalogLocale(), { en, fr });
}
