/**
 * The words for a cell only the full Synap renderer carries
 * (`@synap-core/types/i18n` catalogs): English is the source and the type.
 * DRAFT French ("vous"), awaiting the founder's review.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "plan.title": "This needs the full Synap renderer, which comes with a plan.",
  "plan.door": "Open renderers",
  "plan.member": "An admin of this pod can add it.",
} as const;

export const fr: Catalog<typeof en> = {
  "plan.title":
    "Il faut le moteur de rendu complet de Synap, inclus dans un abonnement.",
  "plan.door": "Ouvrir les moteurs de rendu",
  "plan.member": "Un administrateur de ce pod peut l’ajouter.",
};

export const BUNDLE_CELL_CATALOGS = { en, fr };
