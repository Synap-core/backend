/**
 * The words of the header's renderer switch (`renderer-switch.tsx`) and of
 * the failed draw's door to the basic look, as catalogs
 * (`@synap-core/types/i18n`): English is the source and the type. DRAFT
 * French ("vous"), awaiting the founder's review.
 */
import {
  ambientCatalogLocale,
  createT,
  type Catalog,
} from "@synap-core/types/i18n";

export const en = {
  "switch.aria": "Drawn by {name}. Choose how this is drawn",
  "switch.menu": "Draw this with",
  // The ⋯ button says what it is, never the renderer's name (review
  // 0d30741a: "More: drawn by Entity record").
  "menu.aria": "More",
  "menu.aria.notDefault": "More: not your default look",
  "switch.default": "Default",
  "switch.basic": "Basic",
  // What Basic is, for each subject: the page's own plain look.
  "switch.basic.desc":
    "{subject, select, view {A card that says what the view is} entity {Its fields} document {The text as written} other {The plain look}}",
  "mark.notDefault": "Not your default",
  "mark.sent": "Sent for review",
  "mark.sent.review": "See the request",
  save: "Save as default",
  "save.tip":
    "{door, select, kind {Make {name} the look of every record of this kind} view {Make {name} this view’s look for everyone who opens it} other {Make {name} the default}}",
  reset: "Reset",
  "reset.aria": "Go back to the default look",
  "toast.applied": "Saved: {name} is now the default",
  "toast.proposed": "Sent for review: {name} as the default",
  "toast.failed": "Couldn’t save the default: {reason}",
  "toast.noSpace": "Couldn’t save: you aren’t a member of any space.",
  "failed.basic": "Show the basic look",
  // The chip's last item: the document's Look picker (Look picker slice 2).
  "switch.changeLook": "Change look…",
} as const;

export const fr: Catalog<typeof en> = {
  "switch.aria": "Affiché avec {name}. Choisir comment l’afficher",
  "switch.menu": "Afficher avec",
  "menu.aria": "Plus",
  "menu.aria.notDefault": "Plus : pas votre affichage par défaut",
  "switch.default": "Par défaut",
  "switch.basic": "Basique",
  "switch.basic.desc":
    "{subject, select, view {Une carte qui dit ce qu’est la vue} entity {Ses champs} document {Le texte tel qu’il est écrit} other {L’affichage simple}}",
  "mark.notDefault": "Pas votre affichage par défaut",
  "mark.sent": "Envoyé pour validation",
  "mark.sent.review": "Voir la demande",
  save: "Définir par défaut",
  "save.tip":
    "{door, select, kind {Faire de {name} l’affichage de tous les éléments de ce type} view {Faire de {name} l’affichage de cette vue pour toutes les personnes qui l’ouvrent} other {Faire de {name} l’affichage par défaut}}",
  reset: "Rétablir",
  "reset.aria": "Revenir à l’affichage par défaut",
  "toast.applied": "Enregistré : {name} est maintenant l’affichage par défaut",
  "toast.proposed": "Envoyé pour validation : {name} par défaut",
  "toast.failed": "Impossible d’enregistrer l’affichage par défaut : {reason}",
  "toast.noSpace":
    "Impossible d’enregistrer : vous n’êtes membre d’aucun espace.",
  "failed.basic": "Afficher la version basique",
  "switch.changeLook": "Changer l’affichage…",
};

/** The switch's translator, in the ambient catalog locale. */
export function rendererSwitchT() {
  return createT(ambientCatalogLocale(), { en, fr });
}
