/**
 * The words of a document's Look picker (Look picker slice 2, design
 * f9e96135): the picker "Change look…" opens and its receipts
 * (`@synap-core/types/i18n` catalogs): English is the source and the type.
 * DRAFT French ("vous"), awaiting the founder's review. What a look draws is
 * its own (a cell's), never these words. The header item and the plain look's
 * name ("Basic") are the renderer switch's (`renderer-switch-copy.ts`): one
 * look, one name, wherever it is shown.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "look.pick.title": "Choose the look of {title}",
  "look.pick.list.label": "Looks",
  "look.pick.group.have": "Looks you have",
  // The default look of a text document: the pack's editor, or the page's
  // own reader. The header's switch names that cell "Read" too.
  "look.pick.read.name": "Read",
  "look.pick.read.meta": "The document as written",
  "look.pick.cell.meta": "A look for documents",
  "look.pick.none": "No other look exists yet.",
  "look.pick.currentTag": "Current",
  "look.pick.live": "preview on your data, nothing is saved",
  "look.pick.loading": "Loading the looks…",
  "look.pick.failed": "The looks couldn’t be loaded.",
  "look.pick.retry": "Try again",
  "look.pick.hint": "Pick a look to see this document in it.",
  "look.pick.back": "← All looks",
  "look.pick.cancel": "Cancel",
  "look.pick.use": "Use for this document",
  "look.pick.close": "Close",
  "look.pick.readOnly":
    "Someone who can edit this document’s space can change its look.",
  // Where the choice is kept, and what comes before it (device > saved).
  "look.pick.saved.everyone":
    "The look you use here is saved for everyone who opens this document.",
  "look.pick.device.overrides":
    "On this device you see {name}: it comes before the saved look.",
  "look.pick.device.only":
    "On this device you see {name}. Everyone else sees {current}.",
  "look.pick.device.clear": "Show the saved look",
  // What the act does, for the selection.
  "look.pick.why.isCurrent": "{title} already uses this look.",
  "look.pick.why.set": "Everyone who opens {title} sees it in this look.",
  "look.pick.why.read": "Everyone who opens {title} sees it as written again.",
  "look.pick.why.clear":
    "A look this pod can’t show is still saved on {title}: this takes it off.",
  "look.pick.why.waiting": "Nothing changes until the request is approved.",
  // Receipts and states.
  "look.saved": "Look saved: {name}",
  "look.unchanged": "Nothing to change",
  "look.waiting": "Waiting for review",
  "look.waiting.open": "Open the request",
  "look.proposed": "Sent for review: the look changes once it is approved.",
  "look.refused": "You can’t change the look of this document.",
  "look.failed": "The look couldn’t be changed.",
} as const;

export const fr: Catalog<typeof en> = {
  "look.pick.title": "Choisir l’affichage de {title}",
  "look.pick.list.label": "Affichages",
  "look.pick.group.have": "Vos affichages",
  "look.pick.read.name": "Lecture",
  "look.pick.read.meta": "Le document tel qu’il est écrit",
  "look.pick.cell.meta": "Un affichage pour les documents",
  "look.pick.none": "Aucun autre affichage pour l’instant.",
  "look.pick.currentTag": "Actuel",
  "look.pick.live": "aperçu sur vos données, rien n’est enregistré",
  "look.pick.loading": "Chargement des affichages…",
  "look.pick.failed": "Les affichages n’ont pas pu être chargés.",
  "look.pick.retry": "Réessayer",
  "look.pick.hint": "Choisissez un affichage pour y voir ce document.",
  "look.pick.back": "← Tous les affichages",
  "look.pick.cancel": "Annuler",
  "look.pick.use": "Utiliser pour ce document",
  "look.pick.close": "Fermer",
  "look.pick.readOnly":
    "Une personne qui peut modifier l’espace de ce document peut changer son affichage.",
  "look.pick.saved.everyone":
    "L’affichage choisi ici est enregistré pour toutes les personnes qui ouvrent ce document.",
  "look.pick.device.overrides":
    "Sur cet appareil, vous voyez {name} : il passe avant l’affichage enregistré.",
  "look.pick.device.only":
    "Sur cet appareil, vous voyez {name}. Les autres personnes voient {current}.",
  "look.pick.device.clear": "Revenir à l’affichage enregistré",
  "look.pick.why.isCurrent": "{title} utilise déjà cet affichage.",
  "look.pick.why.set":
    "Toutes les personnes qui ouvrent {title} le voient dans cet affichage.",
  "look.pick.why.read":
    "Toutes les personnes qui ouvrent {title} le voient de nouveau tel qu’il est écrit.",
  "look.pick.why.clear":
    "Un affichage que ce pod ne peut pas montrer est encore enregistré sur {title} : ceci le retire.",
  "look.pick.why.waiting":
    "Rien ne change avant que la demande soit approuvée.",
  "look.saved": "Affichage enregistré : {name}",
  "look.unchanged": "Rien à changer",
  "look.waiting": "En attente de validation",
  "look.waiting.open": "Ouvrir la demande",
  "look.proposed":
    "Envoyé pour validation : l’affichage change une fois la demande approuvée.",
  "look.refused": "Vous ne pouvez pas changer l’affichage de ce document.",
  "look.failed": "L’affichage n’a pas pu être changé.",
};

export const LOOK_PICKER_CATALOGS = { en, fr };
