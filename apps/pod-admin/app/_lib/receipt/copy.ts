/**
 * The words of a decision's receipt, as catalogs (`@synap-core/types/i18n`):
 * English is the source and the type. Client words: a request,
 * never a proposal. DRAFT French, awaiting the founder's review.
 */
import {
  ambientCatalogLocale,
  createT,
  type Catalog,
} from "@synap-core/types/i18n";

export const en = {
  "approve.applied": "Request approved",
  "approve.noEffect": "Approved, but nothing changed",
  "approve.notNeeded": "Nothing was done",
  // Every part was declined, each for a reason of its own.
  "approve.noneApplied": "Approved, but none of it went through",
  "approve.partial": "Approved, but not all of it",
  "approve.partialHint":
    "{n, plural, one {# part wasn’t applied.} other {# parts weren’t applied.}}",
  "approve.already": "Already approved: nothing changed",
  // An approved share: what is known of the invitation's email.
  "approve.mail.no_mailer":
    "The person invited hasn’t been told: email can’t be sent from here.",
  "approve.mail.no_answer":
    "The invitation email may still arrive, but nothing confirmed it.",
  "approve.mail.not_sent":
    "The person invited hasn’t been told: the invitation email didn’t go.",
  // Where a link comes from. A project share has no stop here yet, and an open
  // invitation is never made twice: said as it is, no button is named.
  "approve.link.page":
    "For a link to send yourself, stop sharing the page with them, then invite them again.",
  "approve.link.project":
    "There is no link to copy for this invitation. It ends in 7 days; inviting them again after that gives a new link.",
  // A capture that filed part of itself: what landed and what needs the
  // person, never "nothing changed" (founder, 3 Dec 2026).
  "approve.partialApply": "{filed} of {total} filed",
  "approve.needsYou":
    "{n, plural, one {# needs you} other {# need you}}: open the request to fix it.",
  "approve.needsYouFix":
    "{n, plural, one {# needs you} other {# need you}}: {fix}",
  "fix.shareKind": "make {kind} usable in {space}",
  "fix.fileElsewhere": "file it in {space} instead",
  "fix.createKind": "create the kind {kind}",
  "fix.connect": "connect {service}",
  "approve.failed": "Couldn’t approve this request",
  // A proposal is rejected: the verb its decision bar said.
  "reject.applied": "Request rejected",
  "reject.failed": "Couldn’t reject this request",
  "approve.undoHint":
    "Undo takes the change back and returns the request to you. Anything already sent stays sent.",
  "reject.undoHint": "Undo returns the request to you.",
  "failed.hint": "Nothing changed. Try again.",
  undo: "Undo",
  "undo.done": "Decision undone",
  "undo.doneHint": "The request is waiting for you again.",
  "undo.partly": "Partly undone",
  "undo.partlyHint":
    "Some of it changed since it was approved, so it was kept.",
  "undo.nothing": "Nothing was undone",
  "undo.nothingHint": "It changed since it was approved, so it was kept.",
  "undo.permanentHint": "What was already sent stays sent.",
  "undo.failed": "Couldn’t undo this decision",
  "batchReject.all":
    "{n, plural, one {Rejected # request} other {Rejected # requests}}",
  "batchReject.some":
    "Rejected {rejected} of {picked, plural, one {# request} other {# requests}}",
  "batchReject.none": "Nothing rejected",
  "batchReject.notRejectedHint":
    "{n, plural, one {# was already decided or withdrawn.} other {# were already decided or withdrawn.}}",
  "batchReject.failed": "Couldn’t reject these requests",
  "batchApprove.failed": "Couldn’t approve these requests",
  "batchApprove.all":
    "{n, plural, one {Approved # request} other {Approved # requests}}",
  "batchApprove.some":
    "Approved {approved} of {picked, plural, one {# request} other {# requests}}",
  "batchApprove.none": "Nothing approved",
  "batchApprove.failedHint":
    "{n, plural, one {# couldn’t be approved: the reason is listed on the page.} other {# couldn’t be approved: the reasons are listed on the page.}}",
  "batchApprove.notNeededHint":
    "{n, plural, one {# was no longer needed, so nothing was done for it.} other {# were no longer needed, so nothing was done for them.}}",
  "batchApprove.needsInputHint":
    "{n, plural, one {# needs your input: it is listed on the page.} other {# need your input: they are listed on the page.}}",
  "batchApprove.unmailedHint":
    "{n, plural, one {# invitation may not have been emailed.} other {# invitations may not have been emailed.}}",
} as const;

export const fr: Catalog<typeof en> = {
  "approve.applied": "Demande approuvée",
  "approve.noEffect": "Approuvée, mais rien n’a changé",
  "approve.notNeeded": "Rien n’a été fait",
  "approve.noneApplied": "Approuvée, mais rien n’a pu être appliqué",
  "approve.partial": "Approuvée en partie",
  "approve.partialHint":
    "{n, plural, one {# élément n’a pas été appliqué.} other {# éléments n’ont pas été appliqués.}}",
  "approve.already": "Déjà approuvée : rien n’a changé",
  "approve.mail.no_mailer":
    "La personne invitée n’est pas prévenue : l’envoi d’e-mails n’est pas possible ici.",
  "approve.mail.no_answer":
    "L’e-mail d’invitation peut encore arriver, mais rien ne le confirme.",
  "approve.mail.not_sent":
    "La personne invitée n’est pas prévenue : l’e-mail d’invitation n’est pas parti.",
  "approve.link.page":
    "Pour un lien à envoyer vous-même, arrêtez le partage de la page avec cette personne, puis invitez-la à nouveau.",
  "approve.link.project":
    "Il n’y a pas de lien à copier pour cette invitation. Elle prend fin dans 7 jours ; inviter à nouveau la personne ensuite donne un nouveau lien.",
  "approve.partialApply": "{filed} sur {total} classés",
  "approve.needsYou":
    "{n, plural, one {# attend votre action} other {# attendent votre action}} : ouvrez la demande pour corriger.",
  "approve.needsYouFix":
    "{n, plural, one {# attend votre action} other {# attendent votre action}} : {fix}",
  "fix.shareKind": "rendre {kind} utilisable dans {space}",
  "fix.fileElsewhere": "le classer plutôt dans {space}",
  "fix.createKind": "créer le type {kind}",
  "fix.connect": "connecter {service}",
  "approve.failed": "Impossible d’approuver cette demande",
  "reject.applied": "Demande rejetée",
  "reject.failed": "Impossible de rejeter cette demande",
  "approve.undoHint":
    "Annuler retire la modification et vous rend la demande. Ce qui a déjà été envoyé le reste.",
  "reject.undoHint": "Annuler vous rend la demande.",
  "failed.hint": "Rien n’a changé. Réessayez.",
  undo: "Annuler",
  "undo.done": "Décision annulée",
  "undo.doneHint": "La demande vous attend de nouveau.",
  "undo.partly": "Annulée en partie",
  "undo.partlyHint":
    "Une partie a changé depuis l’approbation, elle a donc été gardée.",
  "undo.nothing": "Rien n’a été annulé",
  "undo.nothingHint":
    "Elle a changé depuis l’approbation, elle a donc été gardée.",
  "undo.permanentHint": "Ce qui a déjà été envoyé le reste.",
  "undo.failed": "Impossible d’annuler cette décision",
  "batchReject.all":
    "{n, plural, one {# demande rejetée} other {# demandes rejetées}}",
  "batchReject.some":
    "{rejected, plural, one {# demande rejetée} other {# demandes rejetées}} sur {picked}",
  "batchReject.none": "Aucune demande rejetée",
  "batchReject.notRejectedHint":
    "{n, plural, one {# était déjà décidée ou retirée.} other {# étaient déjà décidées ou retirées.}}",
  "batchReject.failed": "Impossible de rejeter ces demandes",
  "batchApprove.failed": "Impossible d’approuver ces demandes",
  "batchApprove.all":
    "{n, plural, one {# demande approuvée} other {# demandes approuvées}}",
  "batchApprove.some":
    "{approved, plural, one {# demande approuvée} other {# demandes approuvées}} sur {picked}",
  "batchApprove.none": "Aucune demande approuvée",
  "batchApprove.failedHint":
    "{n, plural, one {# n’a pas pu être approuvée : la raison est indiquée sur la page.} other {# n’ont pas pu être approuvées : les raisons sont indiquées sur la page.}}",
  "batchApprove.notNeededHint":
    "{n, plural, one {# n’était plus nécessaire : rien n’a été fait.} other {# n’étaient plus nécessaires : rien n’a été fait.}}",
  "batchApprove.needsInputHint":
    "{n, plural, one {# attend votre réponse : elle est indiquée sur la page.} other {# attendent votre réponse : elles sont indiquées sur la page.}}",
  "batchApprove.unmailedHint":
    "{n, plural, one {# invitation n’a peut-être pas été envoyée par e-mail.} other {# invitations n’ont peut-être pas été envoyées par e-mail.}}",
};

/** The receipt's translator, in the ambient catalog locale. */
export function receiptT() {
  return createT(ambientCatalogLocale(), { en, fr });
}
