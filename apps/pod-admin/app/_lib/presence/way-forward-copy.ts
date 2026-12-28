/**
 * Words of `WayForward`: the one sentence and action after a pod refuses for
 * want of a credential presented at the pod. English is the source and the type.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "wf.signIn.passkey":
    "This needs a sign-in made on this pod, and signing in with Synap Cloud does not count. Sign in again with your passkey, then try again within 10 minutes.",
  "wf.signIn.password":
    "This needs a sign-in made on this pod, and signing in with Synap Cloud does not count. Sign in again with your password, then try again within 10 minutes.",
  "wf.signIn.either":
    "This needs a sign-in made on this pod, and signing in with Synap Cloud does not count. Sign in again with your password or a passkey, then try again within 10 minutes.",
  "wf.signIn.passwordOrCode":
    "Sign in again with your password or an email code, then finish within 10 minutes. Signing in with Synap Cloud does not count.",
  "wf.signIn.action": "Sign in again",
  "wf.addPasskey":
    "You signed in with Synap Cloud and have no password or passkey on this pod yet, so there is nothing to sign in again with. Add a passkey first, then come back here.",
  "wf.addPasskey.action": "Add a passkey",
  "wf.unreadable":
    "Not changed. We couldn’t check how you can sign in to this pod.",
  "wf.unreadable.retry": "Try again",
  "wf.unreadable.signIn": "Sign in with your pod password",
  "wf.loading": "Checking how you can sign in…",
} as const;

export const fr: Catalog<typeof en> = {
  "wf.signIn.passkey":
    "Il faut une connexion faite sur ce pod : une connexion avec Synap Cloud ne compte pas. Reconnectez-vous avec votre clé d’accès, puis réessayez dans les 10 minutes.",
  "wf.signIn.password":
    "Il faut une connexion faite sur ce pod : une connexion avec Synap Cloud ne compte pas. Reconnectez-vous avec votre mot de passe, puis réessayez dans les 10 minutes.",
  "wf.signIn.either":
    "Il faut une connexion faite sur ce pod : une connexion avec Synap Cloud ne compte pas. Reconnectez-vous avec votre mot de passe ou une clé d’accès, puis réessayez dans les 10 minutes.",
  "wf.signIn.passwordOrCode":
    "Reconnectez-vous avec votre mot de passe ou un code par e-mail, puis terminez dans les 10 minutes. Une connexion avec Synap Cloud ne compte pas.",
  "wf.signIn.action": "Se reconnecter",
  "wf.addPasskey":
    "Vous vous êtes connecté avec Synap Cloud et n’avez encore ni mot de passe ni clé d’accès sur ce pod : il n’y a donc rien avec quoi vous reconnecter. Ajoutez d’abord une clé d’accès, puis revenez ici.",
  "wf.addPasskey.action": "Ajouter une clé d’accès",
  "wf.unreadable":
    "Rien n’a changé. Impossible de vérifier comment vous pouvez vous connecter à ce pod.",
  "wf.unreadable.retry": "Réessayer",
  "wf.unreadable.signIn": "Se connecter avec le mot de passe du pod",
  "wf.loading": "Vérification de vos moyens de connexion…",
};
