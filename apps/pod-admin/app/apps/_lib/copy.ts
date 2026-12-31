/**
 * The app page's words for "where you are signed in to it", as catalogs
 * (`@synap-core/types/i18n`): English is the source and the type. DRAFT
 * French ("vous"), awaiting the founder's review. App names and domains are
 * content: passed in, never translated.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "signIns.title":
    "{n, plural, =0 {Signed in on no browser} one {Signed in on # browser} other {Signed in on # browsers}}",
  "signIns.titleUnknown": "Where you’re signed in",
  "signIns.hint":
    "Synap can’t tell which browser each one is. If one isn’t yours, sign it out: a browser that is yours can simply sign in again.",
  "signIns.empty":
    "{app} keeps the access you gave it. Open it to sign in again.",
  "signIns.failed": "Couldn’t load where you’re signed in.",
  "signIns.loading": "Loading where you’re signed in",
  "signIns.signedIn": "Signed in {when}",
  "signIns.signedInUnknown": "Signed in earlier",
  "signIns.lastActive": "Last active {when}",
  "signIns.signOut": "Sign out",
  "signIns.signOutOne": "Sign out the browser last active {when}",
  "signIns.signOutAll": "Sign out everywhere",
  "signIns.confirmOneTitle": "Sign this browser out of {app}?",
  "signIns.confirmOne":
    "It was last active {when}. It loses access at its next request. Your other browsers stay signed in, and {app} keeps the access you gave it.",
  "signIns.confirmAllTitle": "Sign out of {app} everywhere?",
  "signIns.confirmAll":
    "Every browser loses access at its next request, and nothing is sent to {app} until you sign in again. It keeps the access you gave it: to take that away, revoke the app.",
  "signIns.cancel": "Cancel",
  "signIns.doneOne": "Signed out",
  "signIns.doneAll": "Signed out everywhere",
  "signIns.signOutFailed": "Couldn’t sign out",
  "signIns.tryAgain": "Try again.",
} as const;

export const fr: Catalog<typeof en> = {
  "signIns.title":
    "{n, plural, =0 {Connecté sur aucun navigateur} one {Connecté sur # navigateur} other {Connecté sur # navigateurs}}",
  "signIns.titleUnknown": "Où vous êtes connecté",
  "signIns.hint":
    "Synap ne sait pas de quel navigateur il s’agit. Si l’un d’eux n’est pas le vôtre, déconnectez-le : un navigateur à vous pourra simplement se reconnecter.",
  "signIns.empty":
    "{app} garde l’accès que vous lui avez donné. Ouvrez l’application pour vous reconnecter.",
  "signIns.failed": "Impossible de charger où vous êtes connecté.",
  "signIns.loading": "Chargement des navigateurs connectés",
  "signIns.signedIn": "Connecté {when}",
  "signIns.signedInUnknown": "Connecté depuis un moment",
  "signIns.lastActive": "Dernière activité : {when}",
  "signIns.signOut": "Déconnecter",
  "signIns.signOutOne": "Déconnecter le navigateur actif {when}",
  "signIns.signOutAll": "Déconnecter partout",
  "signIns.confirmOneTitle": "Déconnecter ce navigateur de {app} ?",
  "signIns.confirmOne":
    "Dernière activité : {when}. Il perd l’accès à sa prochaine requête. Vos autres navigateurs restent connectés, et {app} garde l’accès que vous lui avez donné.",
  "signIns.confirmAllTitle": "Vous déconnecter de {app} partout ?",
  "signIns.confirmAll":
    "Chaque navigateur perd l’accès à sa prochaine requête, et rien n’est envoyé à {app} jusqu’à votre prochaine connexion. L’application garde l’accès que vous lui avez donné : pour le retirer, révoquez-la.",
  "signIns.cancel": "Annuler",
  "signIns.doneOne": "Navigateur déconnecté",
  "signIns.doneAll": "Déconnecté partout",
  "signIns.signOutFailed": "La déconnexion a échoué",
  "signIns.tryAgain": "Réessayez.",
};
