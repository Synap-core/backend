/**
 * Review's page words (its columns, jobs, result and the list's states), as
 * catalogs (`@synap-core/types/i18n`): English is the source and the type.
 * Client words (audit 110dd4ab G1): requests ("Demandes"), never
 * proposals. DRAFT French ("vous"), awaiting the founder's review.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  title: "Requests",
  "view.history": "History",
  "view.waiting": "Back to requests",
  "list.showMore": "Show {n} more",
  "list.showAll": "Show all {n}",
  "list.showFewer": "Show fewer",
  "partial.description":
    "What you see is real, but part of the list is missing. Approve covers only what is shown.",
  // The page by job (founder, 30 Dec 2026).
  "answer.title": "Answer first",
  "answer.hint": "These jobs are stopped until you answer.",
  "alone.title": "Decide one at a time",
  "later.title": "{n, plural, one {# more can wait} other {# more can wait}}",
  "later.titleFloor": "{n} or more can wait",
  "later.hint": "Those jobs went on without an answer.",
  "ready.title": "Ready for your yes",
  "ready.none": "Nothing to approve in one press.",
  "ready.failed": "The requests couldn’t be read.",
  "ready.capped": "Only the newest {n} requests are listed.",
  approveAll: "{n, plural, one {Approve 1} other {Approve all #}}",
  "by.label": "Group by",
  "by.job": "By job",
  "by.project": "By project",
  "by.kind": "By kind",
  "job.unnamed": "A job with no name",
  "job.askedBy": "Asked by {name}",
  "job.unfiled": "Not part of a job",
  "job.small": "{n, plural, one {# smaller job} other {# smaller jobs}}",
  "job.read": "{n, plural, one {Read it} other {Read the #}}",
  "job.readFrom":
    "{n, plural, one {Read the request from {name}} other {Read the # from {name}}}",
  "job.hide": "Hide them",
  "job.hideFrom": "Hide the requests from {name}",
  "job.approveFrom": "Approve {n} from {name}",
  "job.forever":
    "{n, plural, one {1 can’t be undone: {names}.} other {# can’t be undone: {names}.}}",
  "kind.create": "New {noun}",
  "kind.change": "Changes to {noun}",
  "kind.remove": "{noun} to remove",
  "kind.release": "Releases",
  "only.access": "Only access requests",
  "only.changes": "Only changes",
  "only.asks": "Only questions",
  "only.project": "Only {name}",
  "only.label": "Show",
  "only.all": "Everything",
  "picked.label": "Actions on the ticked requests",
  "picked.count": "{n, plural, one {# ticked} other {# ticked}}",
  "picked.clear": "Clear",
  "picked.reject": "Reject {n}",
  "picked.approve": "Approve {n}",
  "reject.title":
    "{n, plural, one {Reject # request?} other {Reject # requests?}}",
  "reject.consequence":
    "Each one is refused and nothing it asked is applied. Whoever asked sees your reason, if you give one.",
  "reject.reason": "Reason",
  "reject.reasonHint": "Optional. Say what would change your mind.",
  "empty.title": "Nothing waits for you",
  "empty.body":
    "If a job needs you, it shows up here and in the menu’s number.",
  "empty.session": "Nothing from this job waits for you.",
  "empty.filtered": "Nothing waiting here.",
  "result.running": "Approving {at} of {total}",
  "result.stayHere": "Stay on this page until it ends.",
  "result.all": "{n, plural, one {# approved} other {# approved}}",
  "result.some": "{approved} approved, {left} left out",
  "result.from": "From {name}",
  "result.fromAll": "From everything that waited",
  "result.leftTitle": "Not approved, still here",
  "result.noReason": "It could not be approved. Read it, then try again.",
  "result.read": "Read it",
  "result.readOne": "Read {title}",
  "result.notNeeded":
    "{n, plural, one {# was no longer needed, so nothing was done for it} other {# were no longer needed, so nothing was done for them}}",
  "result.unmailed":
    "{n, plural, one {# invitation may not have been emailed.} other {# invitations may not have been emailed.}}",
  "result.questions": "{n, plural, one {# question} other {# questions}}",
  "result.alone":
    "{n, plural, one {# request to decide alone} other {# requests to decide alone}}",
  "result.and": "{a} and {b}",
  "result.still": "Still for you: {what}.",
  "result.nothingLeft": "Nothing else waits for you.",
  "result.goOn": "Go on",
  "result.done": "Done",
  failed: "Couldn’t load what is waiting for you.",
  "partial.title": "Some requests couldn’t be loaded",
  "partial.retry": "Try again",
  "prefs.notSaved": "Your review settings weren’t saved",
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
  "project.namesUnread":
    "Project names couldn’t be read, so projects show without a name.",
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
  "view.history": "Historique",
  "view.waiting": "Retour aux demandes",
  "list.showMore": "En afficher {n} de plus",
  "list.showAll": "Tout afficher ({n})",
  "list.showFewer": "Afficher moins",
  "partial.description":
    "Ce que vous voyez est réel, mais une partie de la liste manque. Approuver ne porte que sur ce qui est affiché.",
  "answer.title": "À répondre d’abord",
  "answer.hint": "Ces travaux sont arrêtés tant que vous n’avez pas répondu.",
  "alone.title": "À décider une par une",
  "later.title":
    "{n, plural, one {# autre peut attendre} other {# autres peuvent attendre}}",
  "later.titleFloor": "{n} ou plus peuvent attendre",
  "later.hint": "Ces travaux ont continué sans réponse.",
  "ready.title": "Prêtes pour votre accord",
  "ready.none": "Rien à approuver d’un seul geste.",
  "ready.failed": "Les demandes n’ont pas pu être lues.",
  "ready.capped": "Seules les {n} demandes les plus récentes sont affichées.",
  approveAll: "{n, plural, one {Approuver 1} other {Tout approuver (#)}}",
  "by.label": "Regrouper par",
  "by.job": "Par travail",
  "by.project": "Par projet",
  "by.kind": "Par type",
  "job.unnamed": "Un travail sans nom",
  "job.askedBy": "Demandé par {name}",
  "job.unfiled": "Hors de tout travail",
  "job.small": "{n, plural, one {# petit travail} other {# petits travaux}}",
  "job.read": "{n, plural, one {La lire} other {Lire les #}}",
  "job.readFrom":
    "{n, plural, one {Lire la demande de {name}} other {Lire les # de {name}}}",
  "job.hide": "Les masquer",
  "job.hideFrom": "Masquer les demandes de {name}",
  "job.approveFrom": "En approuver {n} de {name}",
  "job.forever":
    "{n, plural, one {1 irréversible : {names}.} other {# irréversibles : {names}.}}",
  "kind.create": "{noun} à créer",
  "kind.change": "{noun} à modifier",
  "kind.remove": "{noun} à supprimer",
  "kind.release": "Mises en production",
  "only.access": "Demandes d’accès seulement",
  "only.changes": "Changements seulement",
  "only.asks": "Questions seulement",
  "only.project": "{name} seulement",
  "only.label": "Afficher",
  "only.all": "Tout",
  "picked.label": "Actions sur les demandes cochées",
  "picked.count": "{n, plural, one {# cochée} other {# cochées}}",
  "picked.clear": "Effacer",
  "picked.reject": "Rejeter {n}",
  "picked.approve": "Approuver {n}",
  "reject.title":
    "{n, plural, one {Rejeter # demande ?} other {Rejeter # demandes ?}}",
  "reject.consequence":
    "Chacune est refusée et rien de ce qu’elle demandait n’est appliqué. Qui l’a faite voit votre raison, si vous en donnez une.",
  "reject.reason": "Raison",
  "reject.reasonHint": "Facultatif. Dites ce qui vous ferait changer d’avis.",
  "empty.title": "Rien ne vous attend",
  "empty.body":
    "Si un travail a besoin de vous, il apparaît ici et dans le nombre du menu.",
  "empty.session": "Rien de ce travail ne vous attend.",
  "empty.filtered": "Rien n’attend ici.",
  "result.running": "Approbation : {at} sur {total}",
  "result.stayHere": "Restez sur cette page jusqu’à la fin.",
  "result.all": "{n, plural, one {# approuvée} other {# approuvées}}",
  "result.some":
    "{approved, plural, one {# approuvée} other {# approuvées}}, {left, plural, one {# laissée de côté} other {# laissées de côté}}",
  "result.from": "De {name}",
  "result.fromAll": "Parmi tout ce qui attendait",
  "result.leftTitle": "Non approuvées, toujours ici",
  "result.noReason":
    "Elle n’a pas pu être approuvée. Lisez-la, puis réessayez.",
  "result.read": "La lire",
  "result.readOne": "Lire {title}",
  "result.notNeeded":
    "{n, plural, one {# n’était plus nécessaire : rien n’a été fait} other {# n’étaient plus nécessaires : rien n’a été fait}}",
  "result.unmailed":
    "{n, plural, one {# invitation n’a peut-être pas été envoyée par e-mail.} other {# invitations n’ont peut-être pas été envoyées par e-mail.}}",
  "result.questions": "{n, plural, one {# question} other {# questions}}",
  "result.alone":
    "{n, plural, one {# demande à décider seule} other {# demandes à décider une par une}}",
  "result.and": "{a} et {b}",
  "result.still": "Encore pour vous : {what}.",
  "result.nothingLeft": "Rien d’autre ne vous attend.",
  "result.goOn": "Continuer",
  "result.done": "Terminé",
  failed: "Impossible de charger ce qui vous attend.",
  "partial.title": "Certaines demandes n’ont pas pu être chargées",
  "partial.retry": "Réessayer",
  "prefs.notSaved": "Vos réglages des demandes n’ont pas été enregistrés",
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
  "project.namesUnread":
    "Les noms des projets n’ont pas pu être lus : les projets s’affichent sans nom.",
  "release.records": "Enregistre votre accord ; rien ne se lance.",
  "release.gatePassed": "Contrôle réussi",
  "release.gateFailed": "Contrôle échoué",
  "release.step.push": "Envoi",
  "release.step.publish": "Publication",
  "release.step.deploy": "Déploiement",
  "release.step.ship": "Mise en production",
  "release.commit": "Commit {commit}",
};
