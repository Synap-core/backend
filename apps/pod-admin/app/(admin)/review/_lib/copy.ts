/**
 * Review's page words (its header, views, the layout offer and the list's
 * states), as catalogs (`@synap-core/types/i18n`): English is the source and
 * the type. Client words (audit 110dd4ab G1): requests ("Demandes"), never
 * proposals. The groups, rows, batch bar and drawer keep their English words
 * for now. DRAFT French ("vous"), awaiting the founder's review.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  title: "Requests",
  description: "Everything waiting on your decision, in one place.",
  "list.showAll": "Show all {n}",
  "list.showFewer": "Show fewer",
  "view.waiting": "Waiting",
  "view.history": "History",
  groupBy: "Group by",
  settings: "Review settings",
  failed: "Couldn’t load what is waiting for you.",
  "partial.title": "Some requests couldn’t be loaded",
  "partial.description":
    "Part of what waits for you couldn’t be read, so this list may be missing some. What loaded is below.",
  "partial.retry": "Try again",
  "empty.session": "Nothing from this job waits for you.",
  "empty.all": "Nothing is waiting on you.",
  "empty.filtered": "Nothing waiting here.",
  "layout.note":
    "Grouped by kind of decision. You can lay requests out another way.",
  "layout.choose": "Choose a layout",
  "layout.keep": "Keep this",
  "prefs.notSaved": "Your review settings weren’t saved",
  "always.done": "{name} may hand work to another AI without asking",
  "always.thisAgent": "This AI",
  "always.doneHint": "Take it back in Review settings.",
  "always.failed": "The rule wasn’t saved",
  // What each package asks of the person: the line under its name.
  "package.ask.questions": "an AI waits on your answer",
  "package.ask.access": "who may act or see · one at a time",
  "package.ask.releases": "go or no-go on a deploy",
  "package.ask.how-things-work":
    "rules and processes your AIs follow · read each",
  "package.ask.data-changes": "changes to your records",
  "package.ask.hand-offs": "work handed to an AI",
  "package.ask.knowledge":
    "what your AIs learned · skim, keep, reject the odd one",
  "package.ask.bookkeeping": "your AIs’ notes on their own jobs",
  "package.ask.heads-up":
    "status news and notices from your automations · nothing to decide",
  // A set of decisions handed over as one link (`decision-set.tsx`).
  "guides.title": "Guides to read",
  "guides.description":
    "{pack} brought these guides. They are off: your AIs do not follow them. Read one, then turn it on from its page.",
  "guides.heading":
    "{n, plural, one {# guide is off} other {# guides are off}}",
  "guides.leave": "{n, plural, one {Leave it off} other {Leave them off}}",
  "guides.leaveHint":
    "Leaving them off ends this reminder for everyone who could decide. Each one can still be turned on from its page. A new or changed guide asks again.",
  "guides.left": "Left off.",
  "guides.leaveFailed": "Couldn’t save that.",
  "guides.clear": "No guide of this package waits for you.",
  "guides.failedRead": "These guides couldn’t be read.",
  "decisions.title": "Decisions to accept",
  "decisions.description":
    "An AI wrote these down and gathered them for you. Accept them together, or open one to reject it first.",
  "decisions.heading":
    "{n, plural, one {# decision waiting} other {# decisions waiting}}",
  "decisions.accept": "{n, plural, one {Accept} other {Accept all #}}",
  "decisions.done":
    "{n, plural, one {Accepted # decision} other {Accepted # decisions}}",
  "decisions.some": "Accepted {n} of {sent} decisions",
  "decisions.confirm":
    "{n, plural, one {# decision will be marked accepted.} other {# decisions will be marked accepted.}} This page has no undo: open a decision to change it afterwards.",
  "decisions.unseen": "{n} more not shown.",
  "decisions.confirmYes": "Accept {n}",
  "decisions.cancel": "Cancel",
  "decisions.noAccept":
    "These can’t be accepted in one press: this kind’s lifecycle has no accepted step reserved for a person. Open one to decide it.",
  "decisions.receipt":
    "{n, plural, one {# decision accepted.} other {# decisions accepted.}}",
  "decisions.back": "Back to Review",
  "decisions.none": "Nothing accepted",
  "decisions.failed": "Couldn’t accept these decisions",
  "decisions.failedHint": "What still waits is listed on the page. Try again.",
  "decisions.notAccepted": "Not accepted",
  "decisions.clear": "Nothing in this set waits for you.",
  "decisions.gone":
    "{n, plural, one {# of this set no longer waits for you} other {# of this set no longer wait for you}}",
  "decisions.ignored":
    "{n, plural, one {# part of the link was left out} other {# parts of the link were left out}}",
  "decisions.noIds": "This link names no decision.",
  "decisions.failedRead":
    "Some of these decisions couldn’t be read, so Accept all is off until they can. Try again, or open one to decide it.",
  "decisions.untitled": "Untitled decision",
  // Group by Project, and the one "approve everything" confirm.
  "project.none": "No project",
  "project.another": "Another project",
  "project.open": "Open project",
  "project.waiting": "{n} waiting · oldest {age}",
  "project.waitingNoAge": "{n} waiting",
  "project.namesUnread":
    "Project names couldn’t be read, so projects show without a name.",
  "sweep.everything": "Approve everything",
  "sweep.everythingN": "Approve everything ({n})",
  "sweep.confirm.title":
    "{n, plural, one {Approve # request?} other {Approve # requests?}}",
  "sweep.confirm.label": "Approve {n}",
  "sweep.confirm.scope.all":
    "Everything this page lists, across every group, as filtered now.",
  "sweep.confirm.scope.project": "Everything listed under {name}.",
  "sweep.confirm.scope.another": "Everything listed under another project.",
  "sweep.confirm.scope.none": "Everything listed under No project.",
  "sweep.confirm.byType": "By type",
  "sweep.confirm.type": "{label}: {n}",
  "sweep.confirm.pushes":
    "{n, plural, one {# push to a branch} other {# pushes to a branch}}",
  "sweep.confirm.publishes":
    "{n, plural, one {# package publish} other {# package publishes}}",
  "sweep.confirm.deploys": "{n, plural, one {# deploy} other {# deploys}}",
  "sweep.confirm.ships": "{n, plural, one {# release} other {# releases}}",
  "sweep.confirm.irreversible":
    "{n, plural, one {# change that can’t be undone} other {# changes that can’t be undone}}",
  "sweep.confirm.highRisk":
    "{n, plural, one {# change that removes something or changes access} other {# changes that remove something or change access}}",
  "sweep.confirm.recordsOnly":
    "Approving a release only records your yes. It does not run the push, the publish or the deploy.",
  "sweep.confirm.each":
    "Each one is applied on its own. One that fails, or changed since you saw it, is refused alone and stays on this page.",
  "sweep.confirm.stays":
    "{n, plural, one {# stays here: it needs your answer or a look from you.} other {# stay here: they need your answer or a look from you.}}",
  "sweep.confirm.unread":
    "{n, plural, one {# could not be read, so it is left out. Reload the page to try again.} other {# could not be read, so they are left out. Reload the page to try again.}}",
  "sweep.confirm.nothing": "Nothing here can be approved in one press.",
  "release.records": "Records your yes; nothing runs.",
  "release.gatePassed": "Gate passed",
  "release.gateFailed": "Gate failed",
  "release.step.push": "Push",
  "release.step.publish": "Publish",
  "release.step.deploy": "Deploy",
  "release.step.ship": "Release",
  "release.commit": "Commit {commit}",
} as const;

export const fr: Catalog<typeof en> = {
  title: "Demandes",
  description: "Tout ce qui attend votre décision, au même endroit.",
  "list.showAll": "Tout afficher ({n})",
  "list.showFewer": "Afficher moins",
  "view.waiting": "En attente",
  "view.history": "Historique",
  groupBy: "Regrouper par",
  settings: "Réglages des demandes",
  failed: "Impossible de charger ce qui vous attend.",
  "partial.title": "Certaines demandes n’ont pas pu être chargées",
  "partial.description":
    "Une partie de ce qui vous attend n’a pas pu être lue : cette liste peut être incomplète. Ce qui a été chargé est ci-dessous.",
  "partial.retry": "Réessayer",
  "empty.session": "Rien de ce travail ne vous attend.",
  "empty.all": "Rien ne vous attend.",
  "empty.filtered": "Rien n’attend ici.",
  "layout.note":
    "Regroupées par type de décision. Vous pouvez présenter les demandes autrement.",
  "layout.choose": "Choisir une présentation",
  "layout.keep": "Garder ainsi",
  "prefs.notSaved": "Vos réglages des demandes n’ont pas été enregistrés",
  "always.done": "{name} peut confier du travail sans vous demander",
  "always.thisAgent": "Cette IA",
  "always.doneHint": "Vous pouvez le retirer dans les réglages des demandes.",
  "always.failed": "La règle n’a pas été enregistrée",
  "package.ask.questions": "une IA attend votre réponse",
  "package.ask.access": "qui peut agir ou voir · une par une",
  "package.ask.releases": "feu vert ou non pour un déploiement",
  "package.ask.how-things-work":
    "les règles et procédures que suivent vos IA · à lire une par une",
  "package.ask.data-changes": "des changements dans vos fiches",
  "package.ask.hand-offs": "du travail confié à une IA",
  "package.ask.knowledge":
    "ce que vos IA ont appris · parcourez, gardez, rejetez l’intrus",
  "package.ask.bookkeeping": "les notes de vos IA sur leurs propres travaux",
  "package.ask.heads-up":
    "des nouvelles d’état et des avis de vos automatisations · rien à décider",
  "guides.title": "Guides à lire",
  "guides.description":
    "{pack} a apporté ces guides. Ils sont désactivés : vos IA ne les suivent pas. Lisez-en un, puis activez-le depuis sa page.",
  "guides.heading":
    "{n, plural, one {# guide désactivé} other {# guides désactivés}}",
  "guides.leave":
    "{n, plural, one {Le laisser désactivé} other {Les laisser désactivés}}",
  "guides.leaveHint":
    "Les laisser désactivés met fin à ce rappel pour toutes les personnes qui pouvaient décider. Chacun peut toujours être activé depuis sa page. Un guide nouveau ou modifié redemande.",
  "guides.left": "Laissés désactivés.",
  "guides.leaveFailed": "L’enregistrement a échoué.",
  "guides.clear": "Aucun guide de ce paquet ne vous attend.",
  "guides.failedRead": "Ces guides n’ont pas pu être lus.",
  "decisions.title": "Décisions à accepter",
  "decisions.description":
    "Une IA les a notées et réunies pour vous. Acceptez-les ensemble, ou ouvrez-en une pour la rejeter d’abord.",
  "decisions.heading":
    "{n, plural, one {# décision en attente} other {# décisions en attente}}",
  "decisions.accept": "{n, plural, one {Accepter} other {Tout accepter (#)}}",
  "decisions.done":
    "{n, plural, one {# décision acceptée} other {# décisions acceptées}}",
  "decisions.some": "{n} décisions acceptées sur {sent}",
  "decisions.confirm":
    "{n, plural, one {# décision sera marquée acceptée.} other {# décisions seront marquées acceptées.}} Cette page n’a pas d’annulation : ouvrez une décision pour la modifier ensuite.",
  "decisions.unseen": "{n} de plus non affichées.",
  "decisions.confirmYes": "Accepter {n}",
  "decisions.cancel": "Annuler",
  "decisions.noAccept":
    "Impossible de les accepter d’une seule pression : le cycle de vie de ce type n’a pas d’étape « acceptée » réservée à une personne. Ouvrez-en une pour la décider.",
  "decisions.receipt":
    "{n, plural, one {# décision acceptée.} other {# décisions acceptées.}}",
  "decisions.back": "Retour à la revue",
  "decisions.none": "Aucune décision acceptée",
  "decisions.failed": "Impossible d’accepter ces décisions",
  "decisions.failedHint":
    "Ce qui attend encore est affiché sur la page. Réessayez.",
  "decisions.notAccepted": "Non acceptées",
  "decisions.clear": "Rien dans cet ensemble ne vous attend.",
  "decisions.gone":
    "{n, plural, one {# élément de cet ensemble ne vous attend plus} other {# éléments de cet ensemble ne vous attendent plus}}",
  "decisions.ignored":
    "{n, plural, one {# élément du lien a été écarté} other {# éléments du lien ont été écartés}}",
  "decisions.noIds": "Ce lien ne nomme aucune décision.",
  "decisions.failedRead":
    "Certaines de ces décisions n’ont pas pu être lues : Tout accepter est désactivé tant qu’elles ne le sont pas. Réessayez, ou ouvrez-en une pour la décider.",
  "decisions.untitled": "Décision sans titre",
  "project.none": "Sans projet",
  "project.another": "Un autre projet",
  "project.open": "Ouvrir le projet",
  "project.waiting": "{n} en attente · la plus ancienne {age}",
  "project.waitingNoAge": "{n} en attente",
  "project.namesUnread":
    "Les noms des projets n’ont pas pu être lus : les projets s’affichent sans nom.",
  "sweep.everything": "Tout approuver",
  "sweep.everythingN": "Tout approuver ({n})",
  "sweep.confirm.title":
    "{n, plural, one {Approuver # demande ?} other {Approuver # demandes ?}}",
  "sweep.confirm.label": "Approuver {n}",
  "sweep.confirm.scope.all":
    "Tout ce que cette page liste, dans tous les groupes, avec le filtre actuel.",
  "sweep.confirm.scope.project": "Tout ce qui est listé sous {name}.",
  "sweep.confirm.scope.another": "Tout ce qui est listé sous un autre projet.",
  "sweep.confirm.scope.none": "Tout ce qui est listé sous Sans projet.",
  "sweep.confirm.byType": "Par type",
  "sweep.confirm.type": "{label} : {n}",
  "sweep.confirm.pushes":
    "{n, plural, one {# envoi vers une branche} other {# envois vers une branche}}",
  "sweep.confirm.publishes":
    "{n, plural, one {# publication de paquet} other {# publications de paquet}}",
  "sweep.confirm.deploys":
    "{n, plural, one {# déploiement} other {# déploiements}}",
  "sweep.confirm.ships":
    "{n, plural, one {# mise en production} other {# mises en production}}",
  "sweep.confirm.irreversible":
    "{n, plural, one {# changement irréversible} other {# changements irréversibles}}",
  "sweep.confirm.highRisk":
    "{n, plural, one {# changement qui supprime quelque chose ou modifie un accès} other {# changements qui suppriment quelque chose ou modifient un accès}}",
  "sweep.confirm.recordsOnly":
    "Approuver une mise en production enregistre seulement votre accord. Cela ne lance ni l’envoi, ni la publication, ni le déploiement.",
  "sweep.confirm.each":
    "Chacune est appliquée séparément. Une qui échoue, ou qui a changé depuis que vous l’avez vue, est refusée seule et reste sur cette page.",
  "sweep.confirm.stays":
    "{n, plural, one {# reste ici : elle attend votre réponse ou un regard de votre part.} other {# restent ici : elles attendent votre réponse ou un regard de votre part.}}",
  "sweep.confirm.unread":
    "{n, plural, one {# n’a pas pu être lue et n’est donc pas comprise. Rechargez la page pour réessayer.} other {# n’ont pas pu être lues et ne sont donc pas comprises. Rechargez la page pour réessayer.}}",
  "sweep.confirm.nothing": "Rien ici ne peut être approuvé d’un seul geste.",
  "release.records": "Enregistre votre accord ; rien ne se lance.",
  "release.gatePassed": "Contrôle réussi",
  "release.gateFailed": "Contrôle échoué",
  "release.step.push": "Envoi",
  "release.step.publish": "Publication",
  "release.step.deploy": "Déploiement",
  "release.step.ship": "Mise en production",
  "release.commit": "Commit {commit}",
};
