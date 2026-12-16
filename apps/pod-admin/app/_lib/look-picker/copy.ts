/**
 * The words of a document's Look picker (Look picker slice 2, design
 * f9e96135): "Change look…" in the document header, the picker it opens and
 * its receipts (`@synap-core/types/i18n` catalogs): English is the source and
 * the type. DRAFT French ("vous"), awaiting the founder's review. What a look
 * draws is its own (a cell's), never these words.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "look.pick.title": "Choose the look of {title}",
  "look.pick.list.label": "Looks",
  "look.pick.group.have": "Looks you have",
  "look.pick.group.new": "Something new",
  "look.pick.read.name": "Read",
  "look.pick.read.meta": "The document as written",
  "look.pick.cell.meta": "A look for documents",
  "look.pick.currentTag": "Current",
  "look.pick.live": "live preview",
  "look.pick.loading": "Loading the looks…",
  "look.pick.failed": "The looks couldn’t be loaded.",
  "look.pick.retry": "Try again",
  "look.pick.hint": "Pick a look to see this document in it.",
  "look.pick.back": "← All looks",
  "look.pick.cancel": "Cancel",
  "look.pick.use": "Use this look",
  "look.pick.close": "Close",
  // Where the choice is kept, and what comes before it (device > saved).
  "look.pick.saved.everyone":
    "The look you use here is saved for everyone who opens this document.",
  "look.pick.device.overrides":
    "On this device you see {name}: it comes before the saved look.",
  "look.pick.device.clear": "Show the saved look",
  "look.pick.device.basic": "the plain text",
  // What the act does, for the selection.
  "look.pick.why.isCurrent": "{title} already uses this look.",
  "look.pick.why.set": "Everyone who opens {title} sees it in this look.",
  "look.pick.why.read": "Everyone who opens {title} sees it as written again.",
  "look.pick.why.ai": "Nothing changes until you approve what the AI makes.",
  "look.pick.why.waiting": "Nothing changes until the request is approved.",
  // The invitation to make a new look: the doors an agent already has.
  "look.pick.ai.name": "Ask an AI to design a new look",
  "look.pick.ai.meta": "What it makes comes to you for review",
  "look.pick.ai.label": "The request you copy into your AI",
  "look.pick.ai.copy": "Copy the request",
  "look.pick.ai.copied": "Copied",
  "look.ai.request":
    "Design a new look for the document “{title}” (document {id}): make a cell for documents with synap_create_cell (contentKind document), then put it on this document with synap_create_surface (anchor: the document {id}; body cell; slot detail; spec.cellKey: the new cell). Do not change the document’s text.",
  // Receipts and states.
  "look.saving": "Saving the look…",
  "look.saved": "Look saved: {name}",
  "look.waiting": "Waiting for review",
  "look.proposed": "Sent for review: the look changes once it is approved.",
  "look.refused": "You can’t change the look of this document.",
  "look.failed": "The look couldn’t be changed.",
} as const;

export const fr: Catalog<typeof en> = {
  "look.pick.title": "Choisir l’affichage de {title}",
  "look.pick.list.label": "Affichages",
  "look.pick.group.have": "Vos affichages",
  "look.pick.group.new": "Quelque chose de nouveau",
  "look.pick.read.name": "Lecture",
  "look.pick.read.meta": "Le document tel qu’il est écrit",
  "look.pick.cell.meta": "Un affichage pour les documents",
  "look.pick.currentTag": "Actuel",
  "look.pick.live": "aperçu en direct",
  "look.pick.loading": "Chargement des affichages…",
  "look.pick.failed": "Les affichages n’ont pas pu être chargés.",
  "look.pick.retry": "Réessayer",
  "look.pick.hint": "Choisissez un affichage pour y voir ce document.",
  "look.pick.back": "← Tous les affichages",
  "look.pick.cancel": "Annuler",
  "look.pick.use": "Utiliser cet affichage",
  "look.pick.close": "Fermer",
  "look.pick.saved.everyone":
    "L’affichage choisi ici est enregistré pour toutes les personnes qui ouvrent ce document.",
  "look.pick.device.overrides":
    "Sur cet appareil, vous voyez {name} : il passe avant l’affichage enregistré.",
  "look.pick.device.clear": "Afficher l’affichage enregistré",
  "look.pick.device.basic": "le texte brut",
  "look.pick.why.isCurrent": "{title} utilise déjà cet affichage.",
  "look.pick.why.set":
    "Toutes les personnes qui ouvrent {title} le voient dans cet affichage.",
  "look.pick.why.read":
    "Toutes les personnes qui ouvrent {title} le voient de nouveau tel qu’il est écrit.",
  "look.pick.why.ai":
    "Rien ne change avant que vous approuviez ce que l’IA fabrique.",
  "look.pick.why.waiting":
    "Rien ne change avant que la demande soit approuvée.",
  "look.pick.ai.name": "Demander à une IA un nouvel affichage",
  "look.pick.ai.meta": "Ce qu’elle fabrique vous est soumis pour validation",
  "look.pick.ai.label": "La demande à copier dans votre IA",
  "look.pick.ai.copy": "Copier la demande",
  "look.pick.ai.copied": "Copié",
  "look.ai.request":
    "Concevez un nouvel affichage pour le document « {title} » (document {id}) : créez une cellule pour les documents avec synap_create_cell (contentKind document), puis placez-la sur ce document avec synap_create_surface (anchor : le document {id} ; body cell ; slot detail ; spec.cellKey : la nouvelle cellule). Ne modifiez pas le texte du document.",
  "look.saving": "Enregistrement de l’affichage…",
  "look.saved": "Affichage enregistré : {name}",
  "look.waiting": "En attente de validation",
  "look.proposed":
    "Envoyé pour validation : l’affichage change une fois la demande approuvée.",
  "look.refused": "Vous ne pouvez pas changer l’affichage de ce document.",
  "look.failed": "L’affichage n’a pas pu être changé.",
};

export const LOOK_PICKER_CATALOGS = { en, fr };
