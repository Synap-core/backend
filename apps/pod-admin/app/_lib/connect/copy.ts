/**
 * Words of the provider connect panel, as catalogs (`@synap-core/types/i18n`):
 * English is the source and the type. DRAFT French, awaiting the founder's
 * review. Status labels come from the vocabulary (`resolveStatusLabel`), the
 * service's name from the service-marks door (`resolveServiceName`).
 */
import {
  ambientCatalogLocale,
  createT,
  type Catalog,
} from "@synap-core/types/i18n";

export const en = {
  title: "Account",
  connect: "Connect {service}",
  reconnect: "Reconnect {service}",
  "notConnected.why":
    "Your {service} account isn’t connected. Connecting opens the {service} sign-in in a new tab.",
  "reconnect.why":
    "Synap’s access to your {service} account expired or was turned off. Sign in again to use it.",
  "connected.line": "Your {service} account is connected.",
  "connected.manage": "Manage your {service} account",
  "connect.another": "Connect another {service} account",
  "accounts.one": "1 account connected",
  "accounts.many": "{n} accounts connected",
  "waiting.lineNew": "Waiting for the new account…",
  "waiting.mark": "Signing in",
  "waiting.line": "Waiting for your {service} sign-in…",
  "waiting.why":
    "Finish signing in to {service} in the other tab. This page updates by itself.",
  "waiting.open": "Open the {service} sign-in",
  "waiting.stop": "Stop waiting",
  "waiting.whyReconnect":
    "Sign in to {service} again in the other tab. This page can’t always tell when a reconnect is done: press Done once you have signed in.",
  "waiting.done": "Done",
  "note.connected": "{service} is connected.",
  "note.expired": "The {service} sign-in didn’t finish in time. Try again.",
  "note.closed":
    "The {service} sign-in was closed before it finished. Try again.",
  "start.failed": "The {service} sign-in couldn’t be opened. Try again.",
  "start.refused.limit":
    "{service} can’t be connected: this pod already connects as many accounts as its plan allows. Ask a pod admin.",
  "start.refused.unavailable":
    "{service} can’t be connected on this pod right now. Ask a pod admin to check it.",
  "start.refused.ask":
    "This link no longer matches what Synap AI asked for. Ask Synap AI again.",
  "noBroker.mark": "Not set up",
  "noBroker.line": "Accounts can’t be connected here yet.",
  "noBroker.why":
    "Connecting {service} needs this pod’s account connections set up first.",
  "noBroker.who": "Ask a pod admin to set it up.",
  "codeHost.notConnected.why":
    "Your {service} account is not connected. You sign in to {service} on its own page, then come back here.",
  "start.refused.codeHostNotConfigured":
    "Connecting {service} isn’t set up on this pod yet. A pod admin sets it up.",
  "notOffered.mark": "Not offered",
  "notOffered.line": "{service} can’t be connected on this pod yet.",
  "notOffered.member": "Ask a pod admin to add it.",
  "notOffered.admin":
    "Add {service} to the accounts this pod can connect, then come back.",
  "pending.mark": "Waiting for approval",
  "pending.line":
    "Your {service} account is connected. Its tools wait for an approval before they can be used.",
  "pending.door": "Review the approval",
  "failed.mark": "Couldn’t check",
  "failed.line": "Your {service} account couldn’t be checked.",
  disconnect: "Disconnect",
  "disconnect.title": "Disconnect {service}?",
  "disconnect.consequence":
    "Synap stops reaching your {service} account, and what uses it stops working until you connect it again. Nothing already saved in the pod is deleted.",
  "disconnect.failed": "It wasn’t disconnected. Try again.",
  "disconnect.gone": "{service} was already disconnected.",
  "frame.title": "{service} sign-in",
  "frame.loading": "Opening the {service} sign-in…",
  "frame.why":
    "Sign in to {service} below. You go back to your app by yourself once it is done.",
  "frame.fallback":
    "The {service} sign-in didn’t open here. Open it in a new tab instead.",
  "frame.error": "The {service} sign-in didn’t work. Try again.",
  "frame.closed": "The {service} sign-in was closed before it finished.",
  "frame.unconfirmed":
    "{service} says you signed in, but this pod doesn’t see the account yet.",
  "frame.check": "Check again",
  "frame.back": "Back to the app",
  "frame.backFailed": "The app couldn’t be reached from here. Try again.",
};

export const fr: Catalog<typeof en> = {
  title: "Compte",
  connect: "Connecter {service}",
  reconnect: "Reconnecter {service}",
  "notConnected.why":
    "Votre compte {service} n’est pas connecté. La connexion ouvre la page de connexion {service} dans un nouvel onglet.",
  "reconnect.why":
    "L’accès de Synap à votre compte {service} a expiré ou a été coupé. Reconnectez-vous pour l’utiliser.",
  "connected.line": "Votre compte {service} est connecté.",
  "connected.manage": "Gérer votre compte {service}",
  "connect.another": "Connecter un autre compte {service}",
  "accounts.one": "1 compte connecté",
  "accounts.many": "{n} comptes connectés",
  "waiting.lineNew": "En attente du nouveau compte…",
  "waiting.mark": "Connexion en cours",
  "waiting.line": "En attente de votre connexion à {service}…",
  "waiting.why":
    "Terminez la connexion à {service} dans l’autre onglet. Cette page se met à jour toute seule.",
  "waiting.open": "Ouvrir la connexion {service}",
  "waiting.stop": "Arrêter d’attendre",
  "waiting.whyReconnect":
    "Reconnectez-vous à {service} dans l’autre onglet. Cette page ne voit pas toujours la fin d’une reconnexion : appuyez sur Terminé une fois connecté.",
  "waiting.done": "Terminé",
  "note.connected": "{service} est connecté.",
  "note.expired":
    "La connexion à {service} ne s’est pas terminée à temps. Réessayez.",
  "note.closed":
    "La connexion à {service} a été fermée avant la fin. Réessayez.",
  "start.failed":
    "La page de connexion {service} n’a pas pu s’ouvrir. Réessayez.",
  "start.refused.limit":
    "{service} ne peut pas être connecté : ce pod connecte déjà autant de comptes que son offre le permet. Demandez à un administrateur du pod.",
  "start.refused.unavailable":
    "{service} ne peut pas être connecté sur ce pod pour le moment. Demandez à un administrateur du pod de vérifier.",
  "start.refused.ask":
    "Ce lien ne correspond plus à la demande de Synap AI. Redemandez à Synap AI.",
  "noBroker.mark": "Pas configuré",
  "noBroker.line": "Les comptes ne peuvent pas encore être connectés ici.",
  "noBroker.why":
    "Connecter {service} demande d’abord de configurer les connexions de comptes de ce pod.",
  "noBroker.who": "Demandez à un administrateur du pod de le configurer.",
  "codeHost.notConnected.why":
    "Votre compte {service} n’est pas connecté. Vous vous connectez à {service} sur sa propre page, puis vous revenez ici.",
  "start.refused.codeHostNotConfigured":
    "{service} n’est pas encore configuré sur ce pod. Un administrateur du pod le configure.",
  "notOffered.mark": "Non proposé",
  "notOffered.line": "{service} ne peut pas encore être connecté sur ce pod.",
  "notOffered.member": "Demandez à un administrateur du pod de l’ajouter.",
  "notOffered.admin":
    "Ajoutez {service} aux comptes que ce pod peut connecter, puis revenez ici.",
  "pending.mark": "En attente d’approbation",
  "pending.line":
    "Votre compte {service} est connecté. Ses outils attendent une approbation avant de pouvoir servir.",
  "pending.door": "Voir l’approbation",
  "failed.mark": "Vérification impossible",
  "failed.line": "Votre compte {service} n’a pas pu être vérifié.",
  disconnect: "Déconnecter",
  "disconnect.title": "Déconnecter {service} ?",
  "disconnect.consequence":
    "Synap n’accède plus à votre compte {service}, et ce qui l’utilise ne fonctionne plus jusqu’à une nouvelle connexion. Rien de ce qui est déjà enregistré dans le pod n’est supprimé.",
  "disconnect.failed": "La déconnexion n’a pas eu lieu. Réessayez.",
  "disconnect.gone": "{service} était déjà déconnecté.",
  "frame.title": "Connexion à {service}",
  "frame.loading": "Ouverture de la connexion {service}…",
  "frame.why":
    "Connectez-vous à {service} ci-dessous. Vous retournez à votre app tout seul une fois terminé.",
  "frame.fallback":
    "La connexion {service} ne s’est pas ouverte ici. Ouvrez-la plutôt dans un nouvel onglet.",
  "frame.error": "La connexion à {service} n’a pas abouti. Réessayez.",
  "frame.closed": "La connexion à {service} a été fermée avant la fin.",
  "frame.unconfirmed":
    "{service} indique que vous êtes connecté, mais ce pod ne voit pas encore le compte.",
  "frame.check": "Vérifier à nouveau",
  "frame.back": "Retour à l’app",
  "frame.backFailed": "L’app n’a pas pu être jointe d’ici. Réessayez.",
};

/** The connect panel's translator, in the ambient catalog locale. */
export function connectT() {
  return createT(ambientCatalogLocale(), { en, fr });
}
