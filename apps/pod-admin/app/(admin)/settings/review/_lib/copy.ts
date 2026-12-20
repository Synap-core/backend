/**
 * Réglages' words (the language, and how requests are laid out), as catalogs
 * (`@synap-core/types/i18n`): English is the source and the type. A language
 * is named in its own words in every catalog ("Français", "English").
 * Package, grouping and layout names come from the vocabulary. DRAFT French
 * ("vous"), awaiting the founder's review.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  title: "Settings",
  description:
    "Your language, how requests from your AIs are laid out, how your AIs act, and what you always or never allow.",
  "language.title": "Language",
  "language.hint":
    "The language this site speaks to you, wherever you sign in.",
  "language.en": "English",
  "language.fr": "Français",
  "language.failed": "Couldn’t change the language",
  "language.failedHint": "Nothing changed. Try again.",
  "groupBy.title": "Group requests by",
  "groupBy.unread":
    "Your saved choice couldn’t be read; requests are grouped by kind of decision until it can.",
  "groupBy.hint.package":
    "By the decision each request asks: questions first, then access, releases, rules, changes, hand-offs, knowledge, bookkeeping and heads-up.",
  "groupBy.hint.work":
    "Each piece of work shows its questions and its changes together.",
  "groupBy.hint.agent": "Each AI shows what it asks for.",
  "groupBy.hint.time": "One list, newest first.",
  "layout.title": "Layout of each kind of decision",
  "layout.hint":
    "Each kind of decision opens in its own shape. Switch any of them to a plain list.",
  "layout.aria": "{name}: layout",
  "podMode.notChanged": "Couldn’t change how your AIs work",
  "podMode.saved": "Your AIs now work: {mode}",
  "podMode.failed": "Couldn’t read how your AIs work.",
  "podMode.adminOnly": "Only an admin can change this.",
  "podMode.advanced": "Advanced: the switches below make up the mode.",
  "podDefaults.title": "How your AIs act",
  "podDefaults.hint":
    "Your company’s default for every AI. An AI’s own page can make it ask more, never less.",
  "podDefaults.failed": "Couldn’t read this setting.",
  "podDefaults.notChanged": "Couldn’t change this setting",
  "podDefaults.notChangedHint": "Nothing changed. Try again.",
  "podDefaults.on": "On",
  "podDefaults.off": "Off",
  "podDefaults.turnedOn": "On: {name}",
  "podDefaults.turnedOff": "Off: {name}",
  "podDefaults.adminOnly": "Only an admin can change these.",
  "podDefaults.floors": "These always ask",
  "podDefaults.rulesDoor": "Your approval rules",
  "podDefaults.switchesFailed": "Couldn’t read the other switches.",
  "podDefaults.floorsFailed": "Couldn’t read what always asks.",
  "podDefaults.change": "Change",
  "podDefaults.changeNamed": "Change: {name}",
  "podDefaults.save": "Save",
  "podDefaults.range": "From {min} to {max}",
  "podDefaults.saved": "Saved: {name}",
  retry: "Retry",
  "handOffs.title": "Hand-offs you always allow",
  "handOffs.hint":
    "An AI here may pass work to another AI without asking you. It never covers deletes or access.",
  "handOffs.failed": "Couldn’t load your AIs and their rules.",
  "handOffs.empty": "No AI works for you yet.",
  "handOffs.on": "Always allowed",
  "handOffs.off": "Asks you",
  "handOffs.aria": "{name}: always allow hand-offs",
  "handOffs.allowed": "{name} may hand work to another AI without asking",
  "handOffs.asksAgain": "{name} asks again before handing work on",
  "handOffs.notChanged": "Couldn’t change this rule",
  "handOffs.notChangedHint": "Nothing changed. Try again.",
  "githubPush.title": "GitHub pushes by your AIs",
  "githubPush.hint":
    "An AI’s code run can push branches and open pull requests, through a token handed to that one run.",
  "githubPush.failed": "Couldn’t read whether your AIs may push to GitHub.",
  "githubPush.on": "Allowed: {repositories}",
  "githubPush.off": "Not allowed",
  "githubPush.repositories": "Repositories",
  "githubPush.repositoriesHint": "owner/name, separated by commas, up to {max}",
  "githubPush.tooMany": "Name at most {max} repositories.",
  "githubPush.allowOpen": "Allow…",
  "githubPush.allow": "Allow",
  "githubPush.change": "Change repositories",
  "githubPush.save": "Save",
  "githubPush.cancel": "Cancel",
  "githubPush.withdraw": "Withdraw",
  "githubPush.allowed": "Your AIs may push to {repositories}",
  "githubPush.withdrawn": "Your AIs may no longer push to GitHub",
  "githubPush.notChanged": "Couldn’t change this",
  "requestRules.title": "Your approvals",
  "requestRules.hint":
    "What you answered “always” or “never” on a request. Take one back and that AI asks you again.",
  "requestRules.failed": "Couldn’t load your approvals.",
  "requestRules.empty":
    "Nothing yet. “Always” or “never” on a request adds a line here.",
  "requestRules.always": "Always, without asking: {what}",
  "requestRules.never": "Never: {what}",
  "requestRules.takeBack": "Take back",
  "requestRules.takeBack.aria": "Take back for {name}: {rule}",
  "requestRules.takenBack": "{name} asks you again",
  "requestRules.yourAIs": "Your AIs",
  "requestRules.takenBackAll": "Your AIs ask you again",
  "requestRules.notChanged": "Couldn’t take this approval back",
  "requestRules.notChangedHint": "Nothing changed. Try again.",
  "requestRules.all": "All approvals",
} as const;

export const fr: Catalog<typeof en> = {
  title: "Réglages",
  description:
    "Votre langue, la présentation des demandes de vos IA, la façon dont vos IA agissent, et ce que vous autorisez toujours ou jamais.",
  "language.title": "Langue",
  "language.hint": "La langue de ce site, partout où vous vous connectez.",
  "language.en": "English",
  "language.fr": "Français",
  "language.failed": "Impossible de changer la langue",
  "language.failedHint": "Rien n’a changé. Réessayez.",
  "groupBy.title": "Regrouper les demandes par",
  "groupBy.unread":
    "Votre choix n’a pas pu être lu ; les demandes sont regroupées par type de décision en attendant.",
  "groupBy.hint.package":
    "Selon la décision demandée : les questions d’abord, puis les accès, les mises en service, les règles, les modifications, les passations, les connaissances, le suivi et les nouvelles.",
  "groupBy.hint.work":
    "Chaque travail montre ses questions et ses modifications ensemble.",
  "groupBy.hint.agent": "Chaque IA montre ce qu’elle demande.",
  "groupBy.hint.time":
    "Une seule liste, de la plus récente à la plus ancienne.",
  "layout.title": "Présentation de chaque type de décision",
  "layout.hint":
    "Chaque type de décision s’ouvre dans sa propre forme. Passez-en n’importe lequel en simple liste.",
  "layout.aria": "{name} : présentation",
  "podMode.notChanged":
    "Impossible de changer la façon dont les IA travaillent",
  "podMode.saved": "Les IA travaillent désormais\u00a0: {mode}",
  "podMode.failed": "Impossible de lire la façon dont les IA travaillent.",
  "podMode.adminOnly": "Seul un administrateur peut le modifier.",
  "podMode.advanced":
    "Avancé\u00a0: les réglages ci-dessous composent le mode.",
  "podDefaults.title": "Comment vos IA agissent",
  "podDefaults.hint":
    "Le réglage par défaut de l’entreprise pour toutes les IA. La page d’une IA peut la faire demander davantage, jamais moins.",
  "podDefaults.failed": "Impossible de lire ce réglage.",
  "podDefaults.notChanged": "Impossible de modifier ce réglage",
  "podDefaults.notChangedHint": "Rien n’a changé. Réessayez.",
  "podDefaults.on": "Activé",
  "podDefaults.off": "Désactivé",
  "podDefaults.turnedOn": "Activé\u00a0: {name}",
  "podDefaults.turnedOff": "Désactivé\u00a0: {name}",
  "podDefaults.adminOnly": "Seul un administrateur peut les modifier.",
  "podDefaults.floors": "Ceci demande toujours",
  "podDefaults.rulesDoor": "Vos règles d’approbation",
  "podDefaults.switchesFailed": "Impossible de lire les autres réglages.",
  "podDefaults.floorsFailed": "Impossible de lire ce qui demande toujours.",
  "podDefaults.change": "Modifier",
  "podDefaults.changeNamed": "Modifier\u00a0: {name}",
  "podDefaults.save": "Enregistrer",
  "podDefaults.range": "De {min} à {max}",
  "podDefaults.saved": "Enregistré\u00a0: {name}",
  retry: "Réessayer",
  "handOffs.title": "Passations toujours autorisées",
  "handOffs.hint":
    "Une IA de cette liste peut confier du travail à une autre IA sans vous demander. Cela ne couvre jamais les suppressions ni les accès.",
  "handOffs.failed": "Impossible de charger vos IA et leurs règles.",
  "handOffs.empty": "Aucune IA ne travaille encore pour vous.",
  "handOffs.on": "Toujours autorisé",
  "handOffs.off": "Vous demande",
  "handOffs.aria": "{name} : toujours autoriser les passations",
  "handOffs.allowed": "{name} peut confier du travail sans vous demander",
  "handOffs.asksAgain":
    "{name} vous demandera de nouveau avant de confier du travail",
  "handOffs.notChanged": "Impossible de modifier cette règle",
  "handOffs.notChangedHint": "Rien n’a changé. Réessayez.",
  "githubPush.title": "Envois GitHub de vos IA",
  "githubPush.hint":
    "L’exécution de code d’une IA peut envoyer des branches et ouvrir des pull requests, avec un jeton remis à cette seule exécution.",
  "githubPush.failed":
    "Impossible de savoir si vos IA peuvent envoyer sur GitHub.",
  "githubPush.on": "Autorisé : {repositories}",
  "githubPush.off": "Non autorisé",
  "githubPush.repositories": "Dépôts",
  "githubPush.repositoriesHint":
    "propriétaire/nom, séparés par des virgules, jusqu’à {max}",
  "githubPush.tooMany": "Nommez au plus {max} dépôts.",
  "githubPush.allowOpen": "Autoriser…",
  "githubPush.allow": "Autoriser",
  "githubPush.change": "Modifier les dépôts",
  "githubPush.save": "Enregistrer",
  "githubPush.cancel": "Annuler",
  "githubPush.withdraw": "Retirer",
  "githubPush.allowed": "Vos IA peuvent envoyer sur {repositories}",
  "githubPush.withdrawn": "Vos IA ne peuvent plus envoyer sur GitHub",
  "githubPush.notChanged": "Impossible de modifier ce réglage",
  "requestRules.title": "Vos approbations",
  "requestRules.hint":
    "Ce que vous avez répondu «\u00a0toujours\u00a0» ou «\u00a0jamais\u00a0» sur une demande. Retirez-en un et cette IA vous demandera de nouveau.",
  "requestRules.failed": "Impossible de charger vos approbations.",
  "requestRules.empty":
    "Rien pour l’instant. «\u00a0Toujours\u00a0» ou «\u00a0jamais\u00a0» sur une demande ajoute une ligne ici.",
  "requestRules.always": "Toujours, sans vous demander\u00a0: {what}",
  "requestRules.never": "Jamais\u00a0: {what}",
  "requestRules.takeBack": "Retirer",
  "requestRules.takeBack.aria": "Retirer pour {name}\u00a0: {rule}",
  "requestRules.takenBack": "{name} vous demandera de nouveau",
  "requestRules.yourAIs": "Vos IA",
  "requestRules.takenBackAll": "Vos IA vous demanderont de nouveau",
  "requestRules.notChanged": "Impossible de retirer cette approbation",
  "requestRules.notChangedHint": "Rien n’a changé. Réessayez.",
  "requestRules.all": "Toutes les approbations",
};
