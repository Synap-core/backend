/**
 * The words of `AdvancedPanel`, the "Details" disclosure every object page,
 * request and Home row ends with (`advanced-panel.tsx`), and of the "Details"
 * sheet of an object with its own page (`views/own-page.tsx`), as catalogs
 * (`@synap-core/types/i18n`): English is the source and the type. DRAFT
 * French ("vous"), awaiting the founder's review. Member-read (Home, Requests):
 * listed in `lib/member-console-catalogs.ts`.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "details.title": "Details",
  "details.copy": "Copy",
  "details.copyNamed": "Copy {name}",
  "details.raw": "Raw record",
  "details.copyJson": "Copy JSON",
  "details.copyJsonAria": "Copy the raw record as JSON",
  "details.copied": "Copied",
  "details.technical": "Technical details",
  // An object whose own page could not be drawn (`views/own-page.tsx`).
  "ownPage.failed": "Its own page couldn’t be shown. This is the basic one.",
  "ownPage.retry": "Try again",
} as const;

export const fr: Catalog<typeof en> = {
  "details.title": "Détails",
  "details.copy": "Copier",
  "details.copyNamed": "Copier : {name}",
  "details.raw": "Enregistrement brut",
  "details.copyJson": "Copier le JSON",
  "details.copyJsonAria": "Copier l’enregistrement brut en JSON",
  "details.copied": "Copié",
  "details.technical": "Détails techniques",
  "ownPage.failed":
    "Sa propre page n’a pas pu s’afficher. Voici la page de base.",
  "ownPage.retry": "Réessayer",
};
