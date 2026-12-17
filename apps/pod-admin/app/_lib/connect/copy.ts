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
    "Its access to your {service} account expired or was revoked. Sign in again to use it.",
  "connected.line": "Your {service} account is connected.",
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
  "start.failed": "The {service} sign-in couldn’t be opened. Try again.",
  "noBroker.mark": "No broker",
  "noBroker.line": "No connection broker is configured on this pod.",
  "noBroker.why":
    "Connecting {service} needs one: the Synap control plane, or your own broker key (a Nango key, for example).",
  "noBroker.who": "A pod admin sets it up.",
  "notOffered.mark": "Not offered",
  "notOffered.line":
    "{service} isn’t set up on this pod’s connection service yet.",
  "notOffered.member": "Ask a pod admin to add it.",
  "notOffered.admin":
    "Add the {service} integration to this pod’s connection service (Nango), then come back.",
  "pending.mark": "Waiting for approval",
  "pending.line":
    "Your {service} account is connected. Its tools wait for an approval before they can be used.",
  "pending.door": "Review the approval",
  "failed.mark": "Couldn’t check",
  "failed.line": "The {service} connection couldn’t be checked.",
  retry: "Retry",
  disconnect: "Disconnect",
  "disconnect.title": "Disconnect {service}?",
  "disconnect.consequence":
    "Synap stops reaching your {service} account, and what uses it stops working until you connect it again. Nothing already saved in the pod is deleted.",
  "disconnect.failed": "It wasn’t disconnected. Try again.",
};

export const fr: Catalog<typeof en> = {
  title: "Compte",
  connect: "Connecter {service}",
  reconnect: "Reconnecter {service}",
  "notConnected.why":
    "Votre compte {service} n’est pas connecté. La connexion ouvre la page de connexion {service} dans un nouvel onglet.",
  "reconnect.why":
    "Son accès à votre compte {service} a expiré ou a été révoqué. Reconnectez-vous pour l’utiliser.",
  "connected.line": "Votre compte {service} est connecté.",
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
  "start.failed":
    "La page de connexion {service} n’a pas pu s’ouvrir. Réessayez.",
  "noBroker.mark": "Aucun intermédiaire",
  "noBroker.line":
    "Aucun intermédiaire de connexion n’est configuré sur ce pod.",
  "noBroker.why":
    "Connecter {service} en demande un : le control plane Synap, ou votre propre clé d’intermédiaire (une clé Nango, par exemple).",
  "noBroker.who": "Un admin du pod le configure.",
  "notOffered.mark": "Non proposé",
  "notOffered.line":
    "{service} n’est pas encore configuré sur le service de connexion de ce pod.",
  "notOffered.member": "Demandez à un admin du pod de l’ajouter.",
  "notOffered.admin":
    "Ajoutez l’intégration {service} au service de connexion de ce pod (Nango), puis revenez ici.",
  "pending.mark": "En attente d’approbation",
  "pending.line":
    "Votre compte {service} est connecté. Ses outils attendent une approbation avant de pouvoir servir.",
  "pending.door": "Voir l’approbation",
  "failed.mark": "Vérification impossible",
  "failed.line": "La connexion {service} n’a pas pu être vérifiée.",
  retry: "Réessayer",
  disconnect: "Déconnecter",
  "disconnect.title": "Déconnecter {service} ?",
  "disconnect.consequence":
    "Synap n’accède plus à votre compte {service}, et ce qui l’utilise ne fonctionne plus jusqu’à une nouvelle connexion. Rien de ce qui est déjà enregistré dans le pod n’est supprimé.",
  "disconnect.failed": "La déconnexion n’a pas eu lieu. Réessayez.",
};

/** The connect panel's translator, in the ambient catalog locale. */
export function connectT() {
  return createT(ambientCatalogLocale(), { en, fr });
}
