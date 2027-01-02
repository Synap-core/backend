/**
 * The words of the ONE access chooser (`AgentAccessChooser`), as catalogs
 * (`@synap-core/types/i18n`): English is the source and the type. The
 * presets' names (the connect-time screens) are the product's words (founder,
 * 19 Dec 2026, decision 1): Normal, Asks first, Read & suggest. The
 * chooser's role names and lines are `roles-copy.ts`.
 *
 * Not here, on purpose: the area names and level words (`copy.ts`), the
 * write modes' names and lines (`AGENT_WRITE_MODE_CHOICES`), the pod mode's
 * name (`podModeWords`).
 *
 * DRAFT French ("vous"), awaiting the founder's review.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "chooser.title": "What {name} may do",
  "chooser.who": "Acts for {person}",
  "chooser.who.you": "Acts for you",

  "chooser.howMuch": "How much",
  "chooser.role": "Role",
  "chooser.role.drifted":
    "{role}. Pick a role to replace those changes, or keep it as it is.",
  "chooser.writes": "How its writes land",
  "chooser.recommended": "Recommended",
  "chooser.preset.normal.name": "Normal",
  "chooser.preset.ask-first.name": "Asks first",
  "chooser.preset.read-suggest.name": "Read & suggest",
  "chooser.custom":
    "No role gives exactly this. Pick a role to replace it, or keep it as it is.",

  "chooser.where": "Where",
  "chooser.where.all": "All spaces",
  "chooser.where.only": "{spaces} only",
  "chooser.where.count": "{n, plural, one {# space} other {# spaces}}",
  "chooser.where.menu": "Where it may act",
  "chooser.where.failed": "Couldn’t load your spaces.",
  "chooser.where.locked": "This role works only in its spaces.",
  "chooser.where.needsRole": "Pick a role to change where it acts.",

  "chooser.asks": "Always asks you",
  "chooser.asks.connect": "Connecting accounts and apps",
  "chooser.asks.sharing": "Sharing records and kinds",
  "chooser.asks.members": "Adding, removing or changing members",
  "chooser.asks.personalities":
    "{noun}: creating or changing how an agent behaves",
  "chooser.asks.credentials":
    "Giving a tool one of your secrets, or taking it away",
  "chooser.asks.every-change": "Every change it makes",
  "chooser.asks.structure":
    "Kinds, automations, processes, rules and archiving (your pod is {mode})",
  "chooser.asks.mode": "Your pod’s mode: {mode} · Change in Settings",
  "chooser.asks.modeIs": "Your pod’s mode: {mode}",
  "chooser.asks.modeUnread": "Your pod’s mode · Change in Settings",

  "chooser.change.none": "Nothing changes yet.",
  "chooser.change.role": "After saving: {role}, in {where}.",
  "chooser.change.posture": "{name}’s changes will land as: {mode}.",
  "chooser.change.allSpaces": "all spaces",

  "chooser.customise": "Customise",
  "chooser.customise.hide": "Hide Customise",
  "chooser.customise.areas": "By area…",
  "chooser.customise.areas.line":
    "None, See, Change or Full for each area. Has its own Save.",
  "chooser.customise.byKind": "By kind…",
  "chooser.customise.byKind.line":
    "Read, create and edit, kind by kind. Has its own Save.",

  "chooser.save": "Save",
  "chooser.connect": "Connect",
  "chooser.cancel": "Cancel",
  "chooser.saved": "{name} now has the access you chose.",
  "chooser.connected": "{name} is connected.",
  "chooser.back": "Back",
  "chooser.failed": "Couldn’t change what {name} may do. Nothing was changed.",
  "chooser.postureFailed":
    "Its access was saved, but how its changes land was not. Try again.",
  "chooser.loading": "Reading what it may do",
  "chooser.loadFailed": "Couldn’t read what it may do now.",

  "chooser.proposed": "Sent for approval. Nothing has changed yet.",
  "chooser.proposedWrites":
    "The role was sent for approval. How its writes land is saved now.",
  "chooser.proposedWritesFailed":
    "The role was sent for approval, but how its writes land was not saved. Try again.",

  "preset.label": "Access",
  "preset.menu": "Access for {agent}",
  "preset.custom": "{mode} (set by hand)",
  "preset.duty": "Its duty suggests this.",
  "preset.keeps": "Keeps its access: {preset}.",

  "preset.asks.name": "What it asks for",
  "preset.asks.line":
    "Everything below, as the app asked. You can narrow any line.",
  "preset.allowLess.asks.line": "What Allow gives, area by area.",
  "preset.allowLess.read-suggest.line":
    "Its reads, creates and edits, never more than Allow gives.",
  "preset.startFrom": "Start from",

  "keyCard.presets":
    "Starts on {normal}. {others} are one choice away on its page.",
} as const;

export const fr: Catalog<typeof en> = {
  "chooser.title": "Ce que {name} peut faire",
  "chooser.who": "Agit pour {person}",
  "chooser.who.you": "Agit pour vous",

  "chooser.howMuch": "Niveau d’accès",
  "chooser.role": "Rôle",
  "chooser.role.drifted":
    "{role}. Choisissez un rôle pour remplacer ces changements, ou gardez-le tel quel.",
  "chooser.writes": "Comment ses modifications s’appliquent",
  "chooser.recommended": "Recommandé",
  "chooser.preset.normal.name": "Normal",
  "chooser.preset.ask-first.name": "Demande d’abord",
  "chooser.preset.read-suggest.name": "Lecture et suggestions",
  "chooser.custom":
    "Aucun rôle ne donne exactement cela. Choisissez-en un pour le remplacer, ou gardez-le tel quel.",

  "chooser.where": "Où",
  "chooser.where.all": "Tous les espaces",
  "chooser.where.only": "{spaces} seulement",
  "chooser.where.count": "{n, plural, one {# espace} other {# espaces}}",
  "chooser.where.menu": "Où elle peut agir",
  "chooser.where.failed": "Impossible de charger vos espaces.",
  "chooser.where.locked": "Ce rôle n’agit que dans ses espaces.",
  "chooser.where.needsRole": "Choisissez un rôle pour changer où elle agit.",

  "chooser.asks": "Vous est toujours demandé",
  "chooser.asks.connect": "Connecter des comptes et des applications",
  "chooser.asks.sharing": "Partager des éléments et des types",
  "chooser.asks.members": "Ajouter, retirer ou modifier des membres",
  "chooser.asks.personalities":
    "{noun} : créer ou modifier la façon dont un agent se comporte",
  "chooser.asks.credentials":
    "Confier un de vos secrets à un outil, ou le lui retirer",
  "chooser.asks.every-change": "Chaque modification qu’elle fait",
  "chooser.asks.structure":
    "Types, automatisations, processus, règles et archivage (votre compte est en mode {mode})",
  "chooser.asks.mode": "Mode de votre compte : {mode} · Modifier dans Réglages",
  "chooser.asks.modeIs": "Mode de votre compte : {mode}",
  "chooser.asks.modeUnread": "Mode de votre compte · Modifier dans Réglages",

  "chooser.change.none": "Rien ne change pour l’instant.",
  "chooser.change.role": "Après enregistrement : {role}, dans {where}.",
  "chooser.change.posture":
    "Les modifications de {name} s’appliqueront ainsi : {mode}.",
  "chooser.change.allSpaces": "tous les espaces",

  "chooser.customise": "Personnaliser",
  "chooser.customise.hide": "Masquer Personnaliser",
  "chooser.customise.areas": "Par domaine…",
  "chooser.customise.areas.line":
    "Aucun, Voir, Modifier ou Total pour chaque domaine. Avec son propre bouton Enregistrer.",
  "chooser.customise.byKind": "Par type…",
  "chooser.customise.byKind.line":
    "Lire, créer et modifier, type par type. Avec son propre bouton Enregistrer.",

  "chooser.save": "Enregistrer",
  "chooser.connect": "Connecter",
  "chooser.cancel": "Annuler",
  "chooser.saved": "{name} a maintenant l’accès que vous avez choisi.",
  "chooser.connected": "{name} est connectée.",
  "chooser.back": "Retour",
  "chooser.failed":
    "Impossible de modifier ce que {name} peut faire. Rien n’a été modifié.",
  "chooser.postureFailed":
    "Son accès a été enregistré, mais pas la façon dont ses modifications s’appliquent. Réessayez.",
  "chooser.loading": "Lecture de ce qu’elle peut faire",
  "chooser.loadFailed": "Impossible de lire ce qu’elle peut faire.",

  "chooser.proposed": "Envoyé pour approbation. Rien n’a encore changé.",
  "chooser.proposedWrites":
    "Le rôle a été envoyé pour approbation. La façon dont ses modifications s’appliquent est déjà enregistrée.",
  "chooser.proposedWritesFailed":
    "Le rôle a été envoyé pour approbation, mais la façon dont ses modifications s’appliquent n’a pas été enregistrée. Réessayez.",

  "preset.label": "Accès",
  "preset.menu": "Accès de {agent}",
  "preset.custom": "{mode} (réglé à la main)",
  "preset.duty": "Sa fonction le suggère.",
  "preset.keeps": "Garde son accès : {preset}.",

  "preset.asks.name": "Ce qu’elle demande",
  "preset.asks.line":
    "Tout ce qui suit, tel que l’application l’a demandé. Vous pouvez restreindre chaque ligne.",
  "preset.allowLess.asks.line": "Ce que Autoriser donne, domaine par domaine.",
  "preset.allowLess.read-suggest.line":
    "Ses lectures, créations et modifications, jamais plus que ce que Autoriser donne.",
  "preset.startFrom": "Partir de",

  "keyCard.presets":
    "Commence en {normal}. {others} se choisissent ensuite sur sa page.",
};

export const AGENT_ACCESS_CATALOGS = { en, fr };
