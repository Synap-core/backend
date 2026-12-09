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
  "change.noCells":
    "No cell is made for this part yet. Make one in the app, then choose it here.",
  "change.cellsFailed": "Couldn't read the pod's cells.",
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
  "use.title.cell": "Use {name} for",
  "use.title.kind": "Change how {kind} looks",
  "use.open.kind": "Change its look…",
  "use.where.part": "Which part",
  "use.where.cellFor":
    "{part, select, card {Which cell draws its card} other {Which cell draws its detail page}}",
  "use.search.kind": "Find a kind",
  "use.search.cell": "Find a cell",
  "use.mark.replaces": "Replaces",
  "use.mark.adds": "Adds",
  "use.mark.reading": "Reading…",
  "use.mark.failed": "Couldn’t read",
  "use.mark.pending": "Sent for review",
  "use.blocked.pending":
    "A change of its look waits for review: open the request.",
  "use.blocked.failed":
    "Couldn’t read its look, so what it replaces can’t be said.",
  "use.blocked.reading": "Reading its look…",
  "use.retry": "Try again",
  "use.showAll": "Show all {n}",
  "use.none.kinds":
    "{part, select, card {This cell already draws the card of every kind.} other {This cell already draws the detail page of every kind.}}",
  "use.none.match": "No kind matches.",
  "use.none.cellMatch": "No cell matches.",
  "use.kindsFailed": "Couldn’t read the pod’s kinds.",
  "use.looksFailed": "Couldn’t read how some kinds look.",
  "use.answer.where":
    "{kind} · {part, select, card {card} other {detail page}}",
  "use.who": "Who sees it",
  "use.who.user": "Just me",
  "use.who.workspace": "Everyone in a space",
  "use.who.pod": "The whole pod",
  "use.who.space": "Which space",
  "use.who.spacePlaceholder": "Choose a space",
  "use.who.noSpace": "You are in no space where {kind} shows.",
  "use.who.spacesFailed": "Couldn’t read your spaces.",
  "use.who.spacesLoading": "Reading your spaces…",
  "use.chain.new": "{name} · {who} (new)",
  "use.chain.you": "You",
  "use.chain.pod": "The pod",
  "use.chain.aSpace": "A space",
  "use.chain.line": "{name} · {who}",
  "use.adds": "Synap’s default draws it now: nothing is replaced.",
  "use.keeps":
    "{who, select, you {Your own choice is nearer: you keep seeing {name}.} space {A space’s own choice is nearer: people there keep seeing {name}.} other {{name} is nearer and keeps drawing.}}",
  "use.nearer.workspace":
    "Anyone in {space} who chose their own look keeps it.",
  "use.nearer.pod": "Any space or person that chose its own look keeps it.",
  "use.reading":
    "{scope, select, user {Reading what you see now…} pod {Reading what the whole pod shows now…} other {Reading what {space} shows now…}}",
  "use.readFailed":
    "{scope, select, user {Couldn’t read what you see now, so what it replaces can’t be said yet.} pod {Couldn’t read what the whole pod shows now, so what it replaces can’t be said yet.} other {Couldn’t read what {space} shows now, so what it replaces can’t be said yet.}}",
  "use.applies":
    "It applies now when this change is yours to make; otherwise it is sent for review.",
  "use.submit":
    "{part, select, card {Use for {kind} cards} other {Use for {kind} detail pages}}",
  "use.where.fits": "Places this cell fits",
  "use.now.chosen":
    "Now: {name}, chosen by {who, select, you {you} space {a space} pod {the pod} other {nobody}}",
  "use.now.default": "Now: Synap’s default",
  "use.back": "Back",
  "use.who.everyoneIn": "Everyone in {space}",
  "use.mark.replacesFor":
    "{scope, select, user {Replaces, for you} pod {Replaces, for the whole pod} other {Replaces, for {space}}}",
  "use.mark.addsFor":
    "{scope, select, user {Adds, for you} pod {Adds, for the whole pod} other {Adds, for {space}}}",
  "use.mark.keeps": "A nearer choice stays",
  "use.cancel": "Cancel",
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
  "change.noCells":
    "Aucune cellule n’est faite pour cette partie. Créez-en une dans l’app, puis choisissez-la ici.",
  "change.cellsFailed": "Impossible de lire les cellules du pod.",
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
  "use.title.cell": "Utiliser {name} pour",
  "use.title.kind": "Changer l’apparence de {kind}",
  "use.open.kind": "Changer son apparence…",
  "use.where.part": "Quelle partie",
  "use.where.cellFor":
    "{part, select, card {Quelle cellule dessine sa carte} other {Quelle cellule dessine sa page détail}}",
  "use.search.kind": "Trouver un type",
  "use.search.cell": "Trouver une cellule",
  "use.mark.replaces": "Remplace",
  "use.mark.adds": "Ajoute",
  "use.mark.reading": "Lecture…",
  "use.mark.failed": "Lecture impossible",
  "use.mark.pending": "Envoyé en relecture",
  "use.blocked.pending":
    "Un changement de son apparence attend une relecture : ouvrez la demande.",
  "use.blocked.failed":
    "Impossible de lire son apparence : ce qu’elle remplacerait ne peut pas être dit.",
  "use.blocked.reading": "Lecture de son apparence…",
  "use.retry": "Réessayer",
  "use.showAll": "Tout afficher ({n})",
  "use.none.kinds":
    "{part, select, card {Cette cellule dessine déjà la carte de chaque type.} other {Cette cellule dessine déjà la page détail de chaque type.}}",
  "use.none.match": "Aucun type ne correspond.",
  "use.none.cellMatch": "Aucune cellule ne correspond.",
  "use.kindsFailed": "Impossible de lire les types du pod.",
  "use.looksFailed": "Impossible de lire l’apparence de certains types.",
  "use.answer.where":
    "{kind} · {part, select, card {carte} other {page détail}}",
  "use.who": "Qui le voit",
  "use.who.user": "Moi seulement",
  "use.who.workspace": "Tout le monde dans un espace",
  "use.who.pod": "Tout le pod",
  "use.who.space": "Quel espace",
  "use.who.spacePlaceholder": "Choisir un espace",
  "use.who.noSpace": "Vous n’êtes dans aucun espace où {kind} s’affiche.",
  "use.who.spacesFailed": "Impossible de lire vos espaces.",
  "use.who.spacesLoading": "Lecture de vos espaces…",
  "use.chain.new": "{name} · {who} (nouveau)",
  "use.chain.you": "Vous",
  "use.chain.pod": "Le pod",
  "use.chain.aSpace": "Un espace",
  "use.chain.line": "{name} · {who}",
  "use.adds":
    "L’apparence par défaut de Synap le dessine aujourd’hui : rien n’est remplacé.",
  "use.keeps":
    "{who, select, you {Votre propre choix est plus proche : vous continuez à voir {name}.} space {Le choix propre d’un espace est plus proche : ses membres continuent à voir {name}.} other {{name} est plus proche et continue à s’afficher.}}",
  "use.nearer.workspace":
    "Les membres de {space} qui ont choisi leur propre apparence la gardent.",
  "use.nearer.pod":
    "Les espaces et les personnes qui ont choisi leur propre apparence la gardent.",
  "use.reading":
    "{scope, select, user {Lecture de ce que vous voyez aujourd’hui…} pod {Lecture de ce que tout le pod affiche aujourd’hui…} other {Lecture de ce que {space} affiche aujourd’hui…}}",
  "use.readFailed":
    "{scope, select, user {Impossible de lire ce que vous voyez aujourd’hui : ce qui sera remplacé ne peut pas encore être dit.} pod {Impossible de lire ce que tout le pod affiche aujourd’hui : ce qui sera remplacé ne peut pas encore être dit.} other {Impossible de lire ce que {space} affiche aujourd’hui : ce qui sera remplacé ne peut pas encore être dit.}}",
  "use.applies":
    "Le changement s’applique tout de suite quand il vous revient ; sinon, il part en relecture.",
  "use.submit":
    "{part, select, card {Utiliser pour les cartes {kind}} other {Utiliser pour les pages détail {kind}}}",
  "use.where.fits": "Où cette cellule peut servir",
  "use.now.chosen":
    "Aujourd’hui : {name}, choisi par {who, select, you {vous} space {un espace} pod {le pod} other {personne}}",
  "use.now.default": "Aujourd’hui : l’apparence par défaut de Synap",
  "use.back": "Retour",
  "use.who.everyoneIn": "Tout le monde dans {space}",
  "use.mark.replacesFor":
    "{scope, select, user {Remplace, pour vous} pod {Remplace, pour tout le pod} other {Remplace, pour {space}}}",
  "use.mark.addsFor":
    "{scope, select, user {Ajoute, pour vous} pod {Ajoute, pour tout le pod} other {Ajoute, pour {space}}}",
  "use.mark.keeps": "Un choix plus proche reste",
  "use.cancel": "Annuler",
};

/** The section's translator, in the ambient catalog locale. */
export function kindLooksT() {
  return createT(ambientCatalogLocale(), { en, fr });
}
