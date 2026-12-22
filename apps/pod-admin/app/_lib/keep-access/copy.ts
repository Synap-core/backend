/**
 * "Keep your access" words, as catalogs (`@synap-core/types/i18n`). English
 * is the source and the type. DRAFT French ("vous"), awaiting the founder's
 * review.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "password.title": "A password as a backup",
  "password.reason":
    "So you can still reach your pod if Synap Cloud has a problem, or if we ever disappear.",
  "password.action": "Set a password",
  "password.failed": "Couldn’t check whether you have a password.",
} as const;

export const fr: Catalog<typeof en> = {
  "password.title": "Un mot de passe de secours",
  "password.reason":
    "Pour pouvoir accéder à votre pod si Synap Cloud a un problème, ou si nous disparaissons un jour.",
  "password.action": "Définir un mot de passe",
  "password.failed": "Impossible de vérifier si vous avez un mot de passe.",
};
