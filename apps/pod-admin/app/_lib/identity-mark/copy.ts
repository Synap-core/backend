/**
 * The words around the icon picker on a space's or a project's mark
 * (`@synap-core/types/i18n` catalogs): English is the source and the type.
 * DRAFT French ("vous"), awaiting the founder's review. The picker's own
 * words are the cell's (`cell:synap-renderers:icon-picker`), never these.
 */
import type { Catalog } from "@synap-core/types/i18n";
import { bundleCellAbsenceKind } from "../bundle-cell/absence";
import type { BundleCellAbsence } from "../bundle-cell/placement";

export const en = {
  "icon.change": "Change icon of {name}",
  "icon.plan.body": "Without it, a mark keeps its colour and initials.",
  "icon.unavailable": "The icon picker can’t be shown here.",
  "icon.old.title": "This pod’s renderers are older than the icon picker",
  "icon.old.body":
    "Update them to get the picker. Until then, a mark keeps its colour and initials.",
  "icon.old.door": "Open Building blocks > Renderers",
  "icon.old.door.admin": "Open Settings > Renderers",
} as const;

export const fr: Catalog<typeof en> = {
  "icon.change": "Changer l’icône de {name}",
  "icon.plan.body": "Sans lui, une pastille garde sa couleur et ses initiales.",
  "icon.unavailable": "Le sélecteur d’icône ne peut pas être affiché ici.",
  "icon.old.title":
    "Les moteurs de rendu de ce pod sont plus anciens que le sélecteur d’icône",
  "icon.old.body":
    "Mettez-les à jour pour l’obtenir. D’ici là, une pastille garde sa couleur et ses initiales.",
  "icon.old.door": "Ouvrir Briques > Moteurs de rendu",
  "icon.old.door.admin": "Ouvrir Réglages > Moteurs de rendu",
};

/**
 * What the popover says when the picker cannot be drawn
 * (`bundleCellPlacement`'s `absent` reason): a plan matter (`NeedsPlan` says
 * so, over `body`), or renderers older than the feature, with the door to
 * update them.
 */
export function iconPickerAbsentWords(reason: BundleCellAbsence):
  | { kind: "plan"; body: "icon.plan.body" }
  | {
      kind: "older";
      title: "icon.old.title";
      body: "icon.old.body";
      door: "icon.old.door";
    } {
  return bundleCellAbsenceKind(reason) === "older"
    ? {
        kind: "older",
        title: "icon.old.title",
        body: "icon.old.body",
        door: "icon.old.door",
      }
    : { kind: "plan", body: "icon.plan.body" };
}

export const ICON_PICKER_CATALOGS = { en, fr };
