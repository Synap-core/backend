/**
 * The words around the icon picker on a space's or a project's mark
 * (`@synap-core/types/i18n` catalogs): English is the source and the type.
 * DRAFT French ("vous"), awaiting the founder's review. The picker's own
 * words are the cell's (`cell:synap-renderers:icon-picker`), never these.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "icon.change": "Change icon of {name}",
  "icon.plan.title": "The icon picker comes with a Synap plan",
  "icon.plan.body": "Without it, a mark keeps its colour and initials.",
  "icon.unavailable": "The icon picker can’t be shown here.",
} as const;

export const fr: Catalog<typeof en> = {
  "icon.change": "Changer l’icône de {name}",
  "icon.plan.title": "Le sélecteur d’icône est inclus dans un abonnement Synap",
  "icon.plan.body": "Sans lui, une pastille garde sa couleur et ses initiales.",
  "icon.unavailable": "Le sélecteur d’icône ne peut pas être affiché ici.",
};

export const ICON_PICKER_CATALOGS = { en, fr };
