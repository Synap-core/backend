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
    "One object opened on its own surface. To add one, open the object and attach it there.",
  "row.opensOn": "opens on this {slot} instead of its kind's",
  "row.extra": "an extra screen on it",
  "row.by": "attached by {name}",
  "row.objectGone": "An object that is gone",
  "row.surfaceGone": "A surface that is gone",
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
    "Un objet ouvert sur sa propre surface. Pour en ajouter une, ouvrez l’objet et attachez-la là.",
  "row.opensOn": "s’ouvre sur ce {slot} au lieu de celui de son type",
  "row.extra": "un écran en plus",
  "row.by": "attachée par {name}",
  "row.objectGone": "Un objet qui n’existe plus",
  "row.surfaceGone": "Une surface qui n’existe plus",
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
