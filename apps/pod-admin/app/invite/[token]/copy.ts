/**
 * The words of the invite's Done screen, as catalogs
 * (`@synap-core/types/i18n`): English is the source and the type. DRAFT
 * French, awaiting the founder's review.
 */
import {
  ambientCatalogLocale,
  createT,
  type Catalog,
} from "@synap-core/types/i18n";

export const en = {
  "done.open": "Open in the Synap mobile app",
  "done.home": "Manage your account on the web",
  "done.signIn": "Sign in on the web",
  "done.apps": "Apps your company uses",
  "done.appsFailed": "Couldn’t load the apps your company uses.",
  "done.appsRetry": "Try again",
  "done.phoneGet": "Get the Synap mobile app",
  "done.phoneHint": "On your phone too: decide requests wherever you are.",
  "done.signInAs":
    "Sign in to {where} as {email}{way, select, passkey { with your passkey.} password { with your company’s Synap password.} synap_cloud { with Synap Cloud.} other {.}}",
  "done.yourSynap": "your company’s Synap",
  // An ownership invite ("Change the owner", founder 15 Dec 2026).
  "owner.title": "Become the owner",
  "owner.line":
    "{inviter} invited you to own this pod. You’ll become the owner of {where}, and {inviter} will stay as an admin.",
  "owner.joined": "You now own {where}",
  "owner.thisPod": "this pod",
} as const;

export const fr: Catalog<typeof en> = {
  "done.open": "Ouvrir dans l’application mobile Synap",
  "done.home": "Gérer votre compte sur le web",
  "done.signIn": "Se connecter sur le web",
  "done.apps": "Les apps qu’utilise votre entreprise",
  "done.appsFailed":
    "Impossible de charger les apps qu’utilise votre entreprise.",
  "done.appsRetry": "Réessayer",
  "done.phoneGet": "Installer l’application mobile Synap",
  "done.phoneHint":
    "Aussi sur votre téléphone : décidez des demandes où que vous soyez.",
  "done.signInAs":
    "Connectez-vous sur {where} avec l’adresse {email}{way, select, passkey { et votre clé d’accès.} password { et le mot de passe du Synap de votre entreprise.} synap_cloud { via Synap Cloud.} other {.}}",
  "done.yourSynap": "le Synap de votre entreprise",
  "owner.title": "Devenir propriétaire",
  "owner.line":
    "{inviter} vous invite à devenir propriétaire de ce pod. Vous deviendrez propriétaire de {where}, et {inviter} restera administrateur.",
  "owner.joined": "Vous êtes propriétaire de {where}",
  "owner.thisPod": "ce pod",
};

/** The invite page's translator, in the ambient catalog locale. */
export function inviteT() {
  return createT(ambientCatalogLocale(), { en, fr });
}
