/**
 * The words of `/login`, as catalogs (`@synap-core/types/i18n`): English is
 * the source and the type. DRAFT French ("vous"), awaiting the founder's
 * review. What Kratos sends as text (its labels and messages) is shown as it
 * comes, except the messages named in `kratos.*`.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "cloudAuto.title": "Signing you in with Synap Cloud…",
  "cloudAuto.body":
    "You picked this pod on Synap Cloud, so we’re using that account. You’ll be back here in a moment.",
  "cloudAuto.other": "Sign in another way",
  "header.signIn": "Sign in to this Pod",
  "header.confirm": "Confirm it's you",
  "header.scope": "Your session is scoped to this Pod and this device.",
  "reason.podOnly": "{reason} Use your password or passkey.",
  loading: "Loading sign-in…",
  "error.load": "Failed to load sign-in",
  "error.failed": "Sign-in failed",
  "error.again": "Please sign in again.",
  "error.unavailable": "Sign-in is unavailable.",
  "action.back": "Back to sign-in",
  "action.reload": "Reload",
  "noAccess.title": "You don't have access to this pod yet.",
  "noAccess.body":
    "The pod owner has to let you in. Ask the owner to invite you.",
  "noAccess.account": "Synap Cloud account: {email}",
  invitationOnly:
    "New accounts on this pod are created by invitation or with Synap Cloud.",
  help: "Can't sign in?",
  "link.known":
    "This pod already has an account for {email}. Enter that account's pod password once to connect your Synap Cloud sign-in. You won't need it again.",
  "link.yourEmail": "your email",
  "link.forgot":
    "Forgot your pod password? Ask the pod owner to reset it. On the pod's server, the operator runs",
  "provider.continue": "Continue with {name}",
  "field.email": "Email",
  "field.password": "Password",
  "submit.working": "Signing in…",
  "submit.link": "Connect and sign in",
  "submit.signIn": "Sign in",
  "kratos.invalidCredentials":
    "The provided credentials are invalid, check for spelling mistakes in your password or username, email address, or phone number.",
} as const;

export const fr: Catalog<typeof en> = {
  "cloudAuto.title": "Connexion avec Synap Cloud…",
  "cloudAuto.body":
    "Vous avez choisi cet espace sur Synap Cloud : nous utilisons ce compte. Vous serez de retour ici dans un instant.",
  "cloudAuto.other": "Se connecter autrement",
  "header.signIn": "Connexion à votre espace",
  "header.confirm": "Confirmez que c’est vous",
  "header.scope":
    "Cette connexion ne vaut que pour cet espace et cet appareil.",
  "reason.podOnly":
    "{reason} Utilisez votre mot de passe ou votre clé d’accès.",
  loading: "Chargement…",
  "error.load": "Impossible d’afficher la connexion",
  "error.failed": "La connexion a échoué",
  "error.again": "Reconnectez-vous.",
  "error.unavailable": "Connexion indisponible.",
  "action.back": "Retour à la connexion",
  "action.reload": "Recharger",
  "noAccess.title": "Vous n’avez pas encore accès à cet espace.",
  "noAccess.body":
    "Son propriétaire doit vous l’ouvrir : demandez-lui de vous inviter.",
  "noAccess.account": "Compte Synap Cloud : {email}",
  invitationOnly:
    "Un nouveau compte se crée sur invitation ou avec Synap Cloud.",
  help: "Connexion impossible ?",
  "link.known":
    "Cet espace a déjà un compte pour {email}. Saisissez une fois le mot de passe de ce compte pour y lier votre connexion Synap Cloud. Il ne vous sera plus demandé.",
  "link.yourEmail": "votre e-mail",
  "link.forgot":
    "Mot de passe oublié ? Son propriétaire peut le réinitialiser. Sur le serveur, l’administrateur lance",
  "provider.continue": "Continuer avec {name}",
  "field.email": "E-mail",
  "field.password": "Mot de passe",
  "submit.working": "Connexion…",
  "submit.link": "Associer et se connecter",
  "submit.signIn": "Se connecter",
  "kratos.invalidCredentials":
    "L’e-mail ou le mot de passe n’est pas correct. Vérifiez et réessayez.",
};
