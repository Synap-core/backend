/**
 * The words of the step panel (`step-panel.tsx`): its chrome only. A step's
 * field labels ("Instruction", "Worked by", "Looks at"…) come from the
 * vocabulary (`resolveStepFieldLabel`), never from here. English is the
 * source and the type; DRAFT French ("vous"), awaiting the founder's review.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "panel.label": "The selected step",
  "panel.stepOf": "Step {n} of {m}",
  "panel.close": "Close the step",
  "makes.failed": "What it makes couldn’t be read.",
  "value.hidden": "Set, not shown",
  "value.showAll": "Show all",
  "value.showLess": "Show less",
} as const;

export const fr: Catalog<typeof en> = {
  "panel.label": "L’étape sélectionnée",
  "panel.stepOf": "Étape {n} sur {m}",
  "panel.close": "Fermer l’étape",
  "makes.failed": "Ce qu’elle produit n’a pas pu être lu.",
  "value.hidden": "Défini, non affiché",
  "value.showAll": "Tout afficher",
  "value.showLess": "Réduire",
};

export const CATALOGS = { en, fr };
