/**
 * The waiting state of an automatic Synap Cloud sign-in (`/login`), as
 * catalogs (`@synap-core/types/i18n`): English is the source and the type.
 * DRAFT French ("vous"), awaiting the founder's review.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "cloudAuto.title": "Signing you in with Synap Cloud…",
  "cloudAuto.body":
    "You picked this pod on Synap Cloud, so we’re using that account. You’ll be back here in a moment.",
  "cloudAuto.other": "Sign in another way",
} as const;

export const fr: Catalog<typeof en> = {
  "cloudAuto.title": "Connexion avec Synap Cloud…",
  "cloudAuto.body":
    "Vous avez choisi ce pod sur Synap Cloud : nous utilisons ce compte. Vous serez de retour ici dans un instant.",
  "cloudAuto.other": "Se connecter autrement",
};
