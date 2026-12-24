/**
 * The words of `AdvancedPanel`, the "Details" disclosure every object page,
 * request and Home row ends with (`advanced-panel.tsx`), as catalogs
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
} as const;

export const fr: Catalog<typeof en> = {
  "details.title": "Détails",
  "details.copy": "Copier",
  "details.copyNamed": "Copier : {name}",
  "details.raw": "Enregistrement brut",
  "details.copyJson": "Copier le JSON",
  "details.copyJsonAria": "Copier l’enregistrement brut en JSON",
  "details.copied": "Copié",
};
