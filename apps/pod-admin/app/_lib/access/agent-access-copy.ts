/**
 * The words of the ONE access chooser (`AgentAccessChooser`), as catalogs
 * (`@synap-core/types/i18n`): English is the source and the type. The
 * presets' names are the product's words (founder, 19 Dec 2026, decision 1):
 * Normal, Ask first, Read & suggest; Full access for a person's own key.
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
  "chooser.recommended": "Recommended",
  "chooser.preset.normal.name": "Normal",
  "chooser.preset.normal.line":
    "Does the work inside your pod, each change listed with Undo. It asks you before it shares, changes members or connects an account; your pod’s mode decides what else asks first.",
  "chooser.preset.ask-first.name": "Asks first",
  "chooser.preset.ask-first.line":
    "Can do everything Normal can, but asks you before each change.",
  "chooser.preset.read-suggest.name": "Read & suggest",
  "chooser.preset.read-suggest.line":
    "Only adds and edits. Never deletes, archives or runs anything. Each suggestion waits for your approval.",
  "chooser.preset.full-access.name": "Full access",
  "chooser.preset.full-access.line":
    "Everything you can do yourself, deleting and approving included.",
  "chooser.custom":
    "Set under Customise. Pick one above to replace it, or keep it as it is.",

  "chooser.where": "Where",
  "chooser.where.all": "All spaces",
  "chooser.where.only": "{spaces} only",
  "chooser.where.count": "{n, plural, one {# space} other {# spaces}}",
  "chooser.where.menu": "Where it may act",
  "chooser.where.failed": "Couldn’t load your spaces.",

  "chooser.asks": "Always asks you",
  "chooser.asks.connect": "Connecting accounts and apps",
  "chooser.asks.sharing": "Sharing records and kinds",
  "chooser.asks.members": "Adding, removing or changing members",
  "chooser.asks.personalities":
    "{noun}: creating or changing how an agent behaves",
  "chooser.asks.every-change": "Every change it makes",
  "chooser.asks.structure":
    "Kinds, automations, playbooks, rules and archiving (your pod is {mode})",
  "chooser.asks.mode": "Your pod’s mode: {mode} · Change in Settings",
  "chooser.asks.modeUnread": "Your pod’s mode · Change in Settings",

  "chooser.change.none": "Nothing changes yet.",
  "chooser.change.preset": "After saving: {preset}, in {where}.",
  "chooser.change.custom": "{name} will have the access you set, in {where}.",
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
  "chooser.customise.posture": "How its changes land",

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

  "chooser.agent.byArea":
    "This pod can’t set an AI’s access by preset yet. Set it by area instead.",
  "chooser.proposed": "Sent for approval. Nothing has changed yet.",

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
  "chooser.recommended": "Recommandé",
  "chooser.preset.normal.name": "Normal",
  "chooser.preset.normal.line":
    "Fait le travail dans votre pod, chaque modification peut être annulée. Elle vous demande avant de partager, de changer les membres ou de connecter un compte ; le mode de votre pod décide du reste.",
  "chooser.preset.ask-first.name": "Demande d’abord",
  "chooser.preset.ask-first.line":
    "Peut tout ce que fait Normal, mais vous demande avant chaque modification.",
  "chooser.preset.read-suggest.name": "Lecture et suggestions",
  "chooser.preset.read-suggest.line":
    "Ajoute et modifie seulement. Ne supprime, n’archive et ne lance rien. Chaque suggestion attend votre approbation.",
  "chooser.preset.full-access.name": "Accès total",
  "chooser.preset.full-access.line":
    "Tout ce que vous pouvez faire vous-même, suppression et approbation comprises.",
  "chooser.custom":
    "Réglé dans Personnaliser. Choisissez-en un ci-dessus pour le remplacer, ou gardez-le tel quel.",

  "chooser.where": "Où",
  "chooser.where.all": "Tous les espaces",
  "chooser.where.only": "{spaces} seulement",
  "chooser.where.count": "{n, plural, one {# espace} other {# espaces}}",
  "chooser.where.menu": "Où elle peut agir",
  "chooser.where.failed": "Impossible de charger vos espaces.",

  "chooser.asks": "Vous est toujours demandé",
  "chooser.asks.connect": "Connecter des comptes et des apps",
  "chooser.asks.sharing": "Partager des éléments et des types",
  "chooser.asks.members": "Ajouter, retirer ou modifier des membres",
  "chooser.asks.personalities":
    "{noun} : créer ou modifier la façon dont un agent se comporte",
  "chooser.asks.every-change": "Chaque modification qu’elle fait",
  "chooser.asks.structure":
    "Types, automatisations, playbooks, règles et archivage (votre pod est en mode {mode})",
  "chooser.asks.mode": "Mode de votre pod : {mode} · Modifier dans Réglages",
  "chooser.asks.modeUnread": "Mode de votre pod · Modifier dans Réglages",

  "chooser.change.none": "Rien ne change pour l’instant.",
  "chooser.change.preset": "Après enregistrement : {preset}, dans {where}.",
  "chooser.change.custom":
    "{name} aura l’accès que vous avez réglé, dans {where}.",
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
  "chooser.customise.posture": "Comment ses modifications s’appliquent",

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

  "chooser.agent.byArea":
    "Ce pod ne peut pas encore régler l’accès d’une IA par préréglage. Réglez-le par domaine.",
  "chooser.proposed": "Envoyé pour approbation. Rien n’a encore changé.",

  "preset.label": "Accès",
  "preset.menu": "Accès de {agent}",
  "preset.custom": "{mode} (réglé à la main)",
  "preset.duty": "Sa fonction le suggère.",
  "preset.keeps": "Garde son accès : {preset}.",

  "preset.asks.name": "Ce qu’elle demande",
  "preset.asks.line":
    "Tout ce qui suit, tel que l’app l’a demandé. Vous pouvez restreindre chaque ligne.",
  "preset.allowLess.asks.line": "Ce que Autoriser donne, domaine par domaine.",
  "preset.allowLess.read-suggest.line":
    "Ses lectures, créations et modifications, jamais plus que ce que Autoriser donne.",
  "preset.startFrom": "Partir de",

  "keyCard.presets":
    "Commence en {normal}. {others} se choisissent ensuite sur sa page.",
};

export const AGENT_ACCESS_CATALOGS = { en, fr };
