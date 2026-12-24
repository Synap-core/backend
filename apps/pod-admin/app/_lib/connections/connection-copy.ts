/**
 * The words of the one connection page and card, as catalogs
 * (`@synap-core/types/i18n`). English is the source and the type. DRAFT
 * French ("vous"), awaiting the founder's review.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "kind.account": "Account",
  "kind.key": "Key",
  "kind.webhook": "Events hook",
  "kind.feed": "Feed",
  "card.open": "Open {name}",
  "action.reconnect": "Reconnect",
  "action.refresh": "Bring in again",
  "action.rotate": "Rotate secret",
  "action.pause": "Pause",
  "action.resume": "Resume",
  "action.disconnect": "Disconnect",
  "action.remove": "Remove",
  "action.adopt": "Adopt as GitHub events",
  "usedBy.title": "What uses it",
  "usedBy.empty": "Nothing uses it yet.",
  "usedBy.unavailable": "Couldn’t read what uses it.",
  "usedBy.retry": "Try again",
  "usedBy.kind.tool": "Tool",
  "usedBy.kind.capability": "Capability",
  "lastUsed.title": "Last used",
  "lastUsed.never": "Not used yet",
  "read.failed": "Couldn’t read this connection.",
  "read.retry": "Try again",
  "notFound.title": "This connection is not here",
  "notFound.body": "It was removed, or it belongs to another member.",
  "notFound.back": "Back to Sources",
  "more.label": "More actions",
} as const;

export const fr: Catalog<typeof en> = {
  "kind.account": "Compte",
  "kind.key": "Clé",
  "kind.webhook": "Adresse d’événements",
  "kind.feed": "Flux",
  "card.open": "Ouvrir {name}",
  "action.reconnect": "Reconnecter",
  "action.refresh": "Recharger",
  "action.rotate": "Renouveler le secret",
  "action.pause": "Mettre en pause",
  "action.resume": "Reprendre",
  "action.disconnect": "Déconnecter",
  "action.remove": "Retirer",
  "action.adopt": "Adopter comme événements GitHub",
  "usedBy.title": "Ce qui l’utilise",
  "usedBy.empty": "Rien ne l’utilise pour l’instant.",
  "usedBy.unavailable": "Impossible de lire ce qui l’utilise.",
  "usedBy.retry": "Réessayer",
  "usedBy.kind.tool": "Outil",
  "usedBy.kind.capability": "Capacité",
  "lastUsed.title": "Dernier usage",
  "lastUsed.never": "Pas encore utilisée",
  "read.failed": "Impossible de lire cette connexion.",
  "read.retry": "Réessayer",
  "notFound.title": "Cette connexion n’est pas ici",
  "notFound.body": "Elle a été retirée, ou elle appartient à un autre membre.",
  "notFound.back": "Retour aux sources",
  "more.label": "Autres actions",
};

export const CONNECTION_CATALOGS = { en, fr };
