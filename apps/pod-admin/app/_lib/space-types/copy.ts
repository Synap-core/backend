/**
 * The words of the types fold (`all-types-fold.tsx`), as catalogs
 * (`@synap-core/types/i18n`): English is the source and the type. DRAFT
 * French, awaiting the founder's review.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "fold.all": "All types ({n})",
  "fold.failed":
    "Couldn’t read which types this space uses, so every type is shown.",
} as const;

export const fr: Catalog<typeof en> = {
  "fold.all": "Tous les types ({n})",
  "fold.failed":
    "Impossible de lire les types utilisés par cet espace : tous les types sont affichés.",
};

export const SPACE_TYPES_CATALOGS = { en, fr };
