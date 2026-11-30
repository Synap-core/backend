/**
 * Display › Attached surfaces: its words, as catalogs (`@synap-core/types/i18n`).
 * English is the source and the type. DRAFT French ("vous"), awaiting the
 * founder's review. Detach's own words are the object page's
 * (`app/open/copy.ts` `surfaces.detach.*`): one Detach, said one way.
 */
import {
  ambientCatalogLocale,
  createT,
  type Catalog,
} from "@synap-core/types/i18n";

export const en = {
  "filter.slot": "Slot",
  "filter.space": "Space",
  "slot.detail": "Detail",
  "slot.card": "Card",
  explain:
    "Objects in your spaces that open on their own surface. A space you are not a member of is not listed. To add one, open the object and attach it there.",
  "row.opensOn": "opens on this {slot} instead of its kind's",
  "row.extra": "an extra screen on it",
  "row.by": "attached by {name}",
  "row.objectGone": "An object that is gone or not in your spaces",
  "row.surfaceGone": "A surface that is gone or not in your spaces",
  "row.untitled": "Untitled",
  "action.open": "Open",
  "action.openObject": "Open {name}",
  "action.openRequest": "Open request",
  "state.sentForReview": "Sent for review",
  "list.title": "Attached surfaces",
  "list.failed": "Couldn't load the attached surfaces.",
  "list.empty":
    "No object opens on its own surface yet. Each one opens on its kind's look.",
  "list.noMatch": "No attached surface matches these filters.",
  "list.moreFailed": "Couldn't load more.",
  "list.retry": "Try again",
} as const;

export const fr: Catalog<typeof en> = {
  "filter.slot": "Emplacement",
  "filter.space": "Espace",
  "slot.detail": "Détail",
  "slot.card": "Carte",
  explain:
    "Les objets de vos espaces qui s’ouvrent sur leur propre surface. Un espace dont vous n’êtes pas membre n’est pas listé. Pour en ajouter une, ouvrez l’objet et attachez-la là.",
  "row.opensOn": "s’ouvre sur ce {slot} au lieu de celui de son type",
  "row.extra": "un écran en plus",
  "row.by": "attachée par {name}",
  "row.objectGone": "Un objet supprimé ou hors de vos espaces",
  "row.surfaceGone": "Une surface supprimée ou hors de vos espaces",
  "row.untitled": "Sans titre",
  "action.open": "Ouvrir",
  "action.openObject": "Ouvrir {name}",
  "action.openRequest": "Ouvrir la demande",
  "state.sentForReview": "Envoyé en relecture",
  "list.title": "Surfaces attachées",
  "list.failed": "Impossible de charger les surfaces attachées.",
  "list.empty":
    "Aucun objet ne s’ouvre encore sur sa propre surface. Chacun s’ouvre avec l’apparence de son type.",
  "list.noMatch": "Aucune surface attachée ne correspond à ces filtres.",
  "list.moreFailed": "Impossible d’en charger plus.",
  "list.retry": "Réessayer",
};

/** The tab's translator, in the ambient catalog locale. */
export function attachedT() {
  return createT(ambientCatalogLocale(), { en, fr });
}
