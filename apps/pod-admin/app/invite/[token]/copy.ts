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
  "join.passkeyCancelled":
    "No passkey was created, so you haven’t joined yet. Press the button again. If no prompt appeared, open this page in Safari or Chrome: an app’s built-in browser can’t create passkeys.",
  "done.open": "Open in the Synap mobile app",
  "done.home": "Manage your account on the web",
  "done.signIn": "Sign in on the web",
  "done.finish": "Finish setting up",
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
  // Synap Cloud is not offered, and the admin meant it to be (or it broke).
  "cloud.off.turned_off":
    "Synap Cloud sign-in is turned off on this pod by its admin. Use {passkey, select, yes {a passkey or a password} other {a password}} instead.",
  "cloud.off.sign_in_unavailable":
    "Synap Cloud sign-in isn’t working on this pod right now. Use {passkey, select, yes {a passkey or a password} other {a password}} instead.",
} as const;

export const fr: Catalog<typeof en> = {
  "join.passkeyCancelled":
    "Aucune clé d’accès n’a été créée, vous n’avez donc pas encore rejoint. Appuyez de nouveau sur le bouton. Si aucune fenêtre ne s’est ouverte, ouvrez cette page dans Safari ou Chrome : le navigateur intégré d’une app ne peut pas créer de clé d’accès.",
  "done.open": "Ouvrir dans l’application mobile Synap",
  "done.home": "Gérer votre compte sur le web",
  "done.signIn": "Se connecter sur le web",
  "done.finish": "Terminer la configuration",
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
  "cloud.off.turned_off":
    "La connexion Synap Cloud est désactivée sur ce pod par son administrateur. Utilisez à la place {passkey, select, yes {une clé d’accès ou un mot de passe} other {un mot de passe}}.",
  "cloud.off.sign_in_unavailable":
    "La connexion Synap Cloud ne fonctionne pas sur ce pod pour le moment. Utilisez à la place {passkey, select, yes {une clé d’accès ou un mot de passe} other {un mot de passe}}.",
};

/** The invite page's translator, in the ambient catalog locale. */
export function inviteT() {
  return createT(ambientCatalogLocale(), { en, fr });
}
