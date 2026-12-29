/**
 * "How I review": how requests are laid out and what the person always or
 * never allows, as catalogs (`@synap-core/types/i18n`): English is the source
 * and the type. Package, grouping and layout names come from the vocabulary;
 * the page's name is the shell's (`settings.page.review`). DRAFT French
 * ("vous"), awaiting the founder's review.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  description:
    "How requests from your AIs are laid out for you, and what you always or never allow.",
  "defaults.title": "How AIs act for everyone",
  "defaults.line": "The mode and the defaults of every AI here.",
  "groupBy.title": "Group requests by",
  "groupBy.unread":
    "Your saved choice couldn’t be read; requests are grouped by kind of decision until it can.",
  "groupBy.hint.package":
    "By the decision each request asks: questions first, then access, releases, rules, changes, hand-offs, knowledge, bookkeeping and heads-up.",
  "groupBy.hint.work":
    "Each piece of work shows its questions and its changes together.",
  "groupBy.hint.agent": "Each AI shows what it asks for.",
  "groupBy.hint.time": "One list, newest first.",
  "groupBy.hint.project": "Each project shows what waits in it.",
  "layout.title": "Layout of each kind of decision",
  "layout.hint":
    "Each kind of decision opens in its own shape. Switch any of them to a plain list.",
  "layout.aria": "{name}: layout",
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
  "codeHost.needs": "A push by your AIs needs",
  "codeHost.link.connection.ok": "GitHub connected",
  "codeHost.link.connection.missing": "GitHub not connected",
  "codeHost.link.connection.unknown": "Connection unknown",
  "codeHost.link.grant.ok": "Repositories allowed",
  "codeHost.link.grant.missing": "No repositories allowed",
  "codeHost.link.grant.unknown": "Allowed repositories unknown",
  "codeHost.link.passes.ok": "Passes on",
  "codeHost.link.passes.missing": "Passes off",
  "codeHost.link.passes.unknown": "Passes unknown",
  "codeHost.failed": "Couldn’t read your GitHub connection.",
  "codeHost.noControlPlane":
    "This Synap isn’t linked to Synap Cloud, so GitHub can’t be connected here.",
  "codeHost.notConnected": "GitHub not connected",
  "codeHost.connect": "Connect GitHub in Sources",
  "codeHost.connectedAs": "@{login} on {account}",
  "codeHost.verifiedAs.account_owner": "your account",
  "codeHost.verifiedAs.org_admin": "an organization you administer",
  "codeHost.verifiedAt": "Verified {date}",
  "codeHost.manage": "Manage in Sources",
  "codeHost.coversAll": "Covers every repository of {account}",
  "codeHost.covers": "Covers {names}",
  "codeHost.coversMore": "Covers {names} and {count} more",
  "codeHost.coversAndMore": "Covers {names} and more",
  "codeHost.coversNone": "Covers no repository yet",
  "codeHost.passesOff": "Passes are switched off on Synap Cloud.",
  "codeHost.reposFailed":
    "Couldn’t read the repositories this connection covers.",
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
  description:
    "La présentation des demandes de vos IA, et ce que vous autorisez toujours ou jamais.",
  "defaults.title": "Comment les IA agissent pour tout le monde",
  "defaults.line": "Le mode et les réglages par défaut de toutes les IA.",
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
  "groupBy.hint.project": "Chaque projet montre ce qui l’attend.",
  "layout.title": "Présentation de chaque type de décision",
  "layout.hint":
    "Chaque type de décision s’ouvre dans sa propre forme. Passez-en n’importe lequel en simple liste.",
  "layout.aria": "{name} : présentation",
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
  "codeHost.needs": "Un envoi par une IA demande",
  "codeHost.link.connection.ok": "GitHub connecté",
  "codeHost.link.connection.missing": "GitHub non connecté",
  "codeHost.link.connection.unknown": "Connexion inconnue",
  "codeHost.link.grant.ok": "Dépôts autorisés",
  "codeHost.link.grant.missing": "Aucun dépôt autorisé",
  "codeHost.link.grant.unknown": "Dépôts autorisés inconnus",
  "codeHost.link.passes.ok": "Passes actifs",
  "codeHost.link.passes.missing": "Passes coupés",
  "codeHost.link.passes.unknown": "Passes inconnus",
  "codeHost.failed": "Impossible de lire votre connexion GitHub.",
  "codeHost.noControlPlane":
    "Ce Synap n’est pas relié à Synap Cloud : GitHub ne peut pas être connecté ici.",
  "codeHost.notConnected": "GitHub non connecté",
  "codeHost.connect": "Connecter GitHub dans Sources",
  "codeHost.connectedAs": "@{login} sur {account}",
  "codeHost.verifiedAs.account_owner": "votre compte",
  "codeHost.verifiedAs.org_admin": "une organisation que vous administrez",
  "codeHost.verifiedAt": "Vérifié le {date}",
  "codeHost.manage": "Gérer dans Sources",
  "codeHost.coversAll": "Couvre tous les dépôts de {account}",
  "codeHost.covers": "Couvre {names}",
  "codeHost.coversMore": "Couvre {names} et {count} de plus",
  "codeHost.coversAndMore": "Couvre {names} et d’autres",
  "codeHost.coversNone": "Ne couvre encore aucun dépôt",
  "codeHost.passesOff": "Les passes sont coupés sur Synap Cloud.",
  "codeHost.reposFailed":
    "Impossible de lire les dépôts que couvre cette connexion.",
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
