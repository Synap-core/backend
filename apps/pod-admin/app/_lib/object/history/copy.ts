/**
 * The words of an object's history line (`history-line.tsx`), as catalogs
 * (`@synap-core/types/i18n`): English is the source and the type. Verbs come
 * from the vocabulary door (`resolveActivityVerb`), names as the pod sent
 * them. Client words (audit 110dd4ab G1): a change, a request, never a
 * proposal. DRAFT French ("vous"), awaiting the founder's review.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "line.label": "Its history",
  "line.updated": "Updated {when} by {who}",
  "line.updatedByYou": "Updated {when} by you",
  "line.created": "Created {when} by {who}",
  "line.createdByYou": "Created {when} by you",
  "line.nothing": "No change recorded on it yet.",
  "line.loading": "Loading its history",
  "line.failed": "Couldn’t load its history.",
  "line.retry": "Try again",
  "line.open": "Show its history",
  "line.close": "Hide its history",
  "pending.count":
    "{n, plural, one {# proposed change} other {# proposed changes}}",
  "pending.countMore": "More than {n} proposed changes",
  "pending.failed": "Couldn’t check for proposed changes.",
  "pending.frame": "Proposed change, waiting on you",
  "pending.waiting": "waiting on you · {when}",
  "pending.review": "Review the change",
  "act.now": "Now",
  "act.line": "{verb} {object}",
  "act.repeat": "{line} · {n, plural, one {# time} other {# times}}",
  "act.directly": "directly",
  "act.by": "Who acted",
  "decided.approvedByYou": "Approved by you",
  "decided.approvedBy": "Approved by {who}",
  "decided.rejectedByYou": "Rejected by you",
  "decided.rejectedBy": "Rejected by {who}",
  "decided.revertedByYou": "Undone by you",
  "decided.revertedBy": "Undone by {who}",
  "decided.failed": "Couldn’t be applied",
  "decided.stopped": "Not applied",
  "fold.earlier":
    "{n, plural, one {# earlier change} other {# earlier changes}}",
  "fold.showAll":
    "{n, plural, one {Show the change} other {Show all # changes}}",
  "fold.showAllUnknown": "Show all changes",
  "created.line": "Created",
  "request.door": "Its request",
} as const;

export const fr: Catalog<typeof en> = {
  "line.label": "Son historique",
  "line.updated": "Modifié {when} par {who}",
  "line.updatedByYou": "Modifié {when} par vous",
  "line.created": "Créé {when} par {who}",
  "line.createdByYou": "Créé {when} par vous",
  "line.nothing": "Aucune modification enregistrée pour l’instant.",
  "line.loading": "Chargement de son historique",
  "line.failed": "Impossible de charger son historique.",
  "line.retry": "Réessayer",
  "line.open": "Afficher son historique",
  "line.close": "Masquer son historique",
  "pending.count":
    "{n, plural, one {# modification proposée} other {# modifications proposées}}",
  "pending.countMore": "Plus de {n} modifications proposées",
  "pending.failed": "Impossible de vérifier les modifications proposées.",
  "pending.frame": "Modification proposée, en attente de votre décision",
  "pending.waiting": "attend votre décision · {when}",
  "pending.review": "Examiner la modification",
  "act.now": "Maintenant",
  "act.line": "{verb} {object}",
  "act.repeat": "{line} · {n, plural, one {# fois} other {# fois}}",
  "act.directly": "directement",
  "act.by": "Qui a agi",
  "decided.approvedByYou": "Approuvé par vous",
  "decided.approvedBy": "Approuvé par {who}",
  "decided.rejectedByYou": "Rejeté par vous",
  "decided.rejectedBy": "Rejeté par {who}",
  "decided.revertedByYou": "Annulé par vous",
  "decided.revertedBy": "Annulé par {who}",
  "decided.failed": "N’a pas pu être appliqué",
  "decided.stopped": "Non appliqué",
  "fold.earlier":
    "{n, plural, one {# modification plus ancienne} other {# modifications plus anciennes}}",
  "fold.showAll":
    "{n, plural, one {Afficher la modification} other {Afficher les # modifications}}",
  "fold.showAllUnknown": "Afficher toutes les modifications",
  "created.line": "Créé",
  "request.door": "Sa demande",
};

export const HISTORY_LINE_CATALOGS = { en, fr };
