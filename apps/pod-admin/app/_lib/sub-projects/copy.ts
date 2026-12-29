/**
 * The words of a project's Sub-projects section (`@synap-core/types/i18n`
 * catalogs): English is the source and the type. DRAFT French ("vous"),
 * awaiting the founder's review. The project noun itself and the
 * "Retry" word come from the vocabulary and the shared row, not from here.
 */
import { type Catalog } from "@synap-core/types/i18n";

export const en = {
  "sub.title": "Sub-projects",
  "sub.open": "Open {name}",
  "sub.showAll": "Show all {n}",
  "sub.showLess": "Show fewer",
  "sub.add": "Add a sub-project",
  "sub.name": "Name",
  "sub.create": "Create",
  "sub.cancel": "Cancel",
  "sub.loadFailed": "The sub-projects couldn’t be loaded.",
  "sub.createFailed": "The sub-project couldn’t be created. Try again.",
  "sub.proposed": "Waiting for review: it will appear once approved.",
} as const;

export const fr: Catalog<typeof en> = {
  "sub.title": "Sous-projets",
  "sub.open": "Ouvrir {name}",
  "sub.showAll": "Tout afficher ({n})",
  "sub.showLess": "Afficher moins",
  "sub.add": "Ajouter un sous-projet",
  "sub.name": "Nom",
  "sub.create": "Créer",
  "sub.cancel": "Annuler",
  "sub.loadFailed": "Impossible de charger les sous-projets.",
  "sub.createFailed": "Impossible de créer le sous-projet. Réessayez.",
  "sub.proposed": "En attente de validation : il apparaîtra une fois approuvé.",
};

export const SUB_PROJECT_CATALOGS = { en, fr };
