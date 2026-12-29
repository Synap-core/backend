/**
 * The words of a project's Sub-projects section (`@synap-core/types/i18n`
 * catalogs): English is the source and the type. DRAFT French ("vous"),
 * awaiting the founder's review. The noun ("sub-project") is never written
 * here: it comes from the vocabulary door (`resolveObjectNoun`) as a parameter.
 */
import { type Catalog } from "@synap-core/types/i18n";

export const en = {
  "sub.open": "Open {name}",
  "sub.showAll": "Show all {n}",
  "sub.showLess": "Show fewer",
  "sub.add": "Add a {noun}",
  "sub.name": "Name",
  "sub.create": "Create",
  "sub.cancel": "Cancel",
  "sub.loadFailed": "The {nouns} couldn’t be loaded.",
  "sub.createFailed": "The {noun} couldn’t be created. Try again.",
  "sub.proposed": "Waiting for review: it will appear once approved.",
} as const;

export const fr: Catalog<typeof en> = {
  "sub.open": "Ouvrir {name}",
  "sub.showAll": "Tout afficher ({n})",
  "sub.showLess": "Afficher moins",
  "sub.add": "Ajouter un {noun}",
  "sub.name": "Nom",
  "sub.create": "Créer",
  "sub.cancel": "Annuler",
  "sub.loadFailed": "Impossible de charger les {nouns}.",
  "sub.createFailed": "Impossible de créer le {noun}. Réessayez.",
  "sub.proposed": "En attente de validation : il apparaîtra une fois approuvé.",
};

export const SUB_PROJECT_CATALOGS = { en, fr };
