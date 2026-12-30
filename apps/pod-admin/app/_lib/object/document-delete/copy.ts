/**
 * The words of deleting a document (`document-delete/`). English is the source
 * and the type. DRAFT French ("vous"), awaiting the founder's review.
 */
import { type Catalog } from "@synap-core/types/i18n";

export const en = {
  more: "More for this document",
  deleted: "Document deleted",
  "deleted.hint": "It can be restored for 30 days.",
  proposed: "Sent for review",
  "proposed.hint": "Nothing is deleted until someone who may decide says yes.",
  restored: "Document restored",
  "delete.failed": "The document couldn’t be deleted.",
  "restore.failed": "The document couldn’t be restored.",
  "refused.record": "This text belongs to a record. Delete the record instead.",
  "refused.view": "This is the canvas of a view. Remove the view instead.",
  "refused.skill": "This text belongs to a skill. Change the skill instead.",
  "refused.published":
    "This document is shared. Stop sharing it, then delete it.",
  "refused.library": "This is kept in your Library. Remove it from there.",
} as const;

export const fr: Catalog<typeof en> = {
  more: "Plus d’actions pour ce document",
  deleted: "Document supprimé",
  "deleted.hint": "Vous pouvez le restaurer pendant 30 jours.",
  proposed: "Envoyé pour relecture",
  "proposed.hint":
    "Rien n’est supprimé tant qu’une personne habilitée n’a pas dit oui.",
  restored: "Document restauré",
  "delete.failed": "Le document n’a pas pu être supprimé.",
  "restore.failed": "Le document n’a pas pu être restauré.",
  "refused.record":
    "Ce texte appartient à une fiche. Supprimez plutôt la fiche.",
  "refused.view": "C’est le contenu d’une vue. Supprimez plutôt la vue.",
  "refused.skill":
    "Ce texte appartient à une compétence. Modifiez plutôt la compétence.",
  "refused.published":
    "Ce document est partagé. Arrêtez le partage, puis supprimez-le.",
  "refused.library":
    "Ce document est dans votre bibliothèque. Retirez-le depuis celle-ci.",
};

export const DOCUMENT_DELETE_CATALOGS = { en, fr };

/** The pod's refusal code (`DocumentDeleteRefusalCode`) → its sentence here. */
export const REFUSED_WORDS: Readonly<Record<string, keyof typeof en>> = {
  body_of_entity: "refused.record",
  body_of_view: "refused.view",
  body_of_skill: "refused.skill",
  published: "refused.published",
  library_item: "refused.library",
};
