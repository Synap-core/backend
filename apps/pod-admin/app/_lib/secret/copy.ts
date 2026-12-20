/**
 * Words of the new-secret field (`new-secret-field.tsx`), as catalogs
 * (`@synap-core/types/i18n`): English is the source and the type. DRAFT
 * French, awaiting the founder's review.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "new.open": "Add a new secret",
  "new.name": "Name",
  "new.namePlaceholder": "What it is, e.g. GitHub key",
  "new.value": "Secret",
  "new.valueHint":
    "Saved encrypted in your vault. Nobody else on this pod can see or use it unless you give it.",
  "new.save": "Save secret",
  "new.cancel": "Cancel",
  "new.saved": "{name} is saved in your vault.",
  "new.failed": "It wasn’t saved. Try again.",
};

export const fr: Catalog<typeof en> = {
  "new.open": "Ajouter un nouveau secret",
  "new.name": "Nom",
  "new.namePlaceholder": "Ce que c’est, par ex. clé GitHub",
  "new.value": "Secret",
  "new.valueHint":
    "Enregistré chiffré dans votre coffre. Personne d’autre sur ce pod ne peut le voir ni l’utiliser, sauf si vous le donnez.",
  "new.save": "Enregistrer le secret",
  "new.cancel": "Annuler",
  "new.saved": "{name} est enregistré dans votre coffre.",
  "new.failed": "Il n’a pas été enregistré. Réessayez.",
};

export const NEW_SECRET_CATALOGS = { en, fr };
