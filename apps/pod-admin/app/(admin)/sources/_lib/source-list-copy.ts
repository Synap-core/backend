/**
 * The words of the Sources list (`/sources`), as catalogs
 * (`@synap-core/types/i18n`): English is the source and the type. DRAFT
 * French ("vous"), awaiting the founder's review. Kinds, statuses and service
 * names come from the vocabulary and the service marks, never from here.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "page.summary":
    "{n, plural, one {# source brings data in} other {# sources bring data in}}",
  "page.needs": "{m, plural, one {# needs you} other {# need you}}",
  "page.add": "Add a source",
  "search.label": "Search sources",
  "filter.kind": "What comes in",
  "filter.kindAll": "Everything",
  "filter.state": "State",
  "filter.stateAll": "Any state",
  "filter.space": "Space",
  "filter.spaceAll": "Every space",
  "filter.whose": "Show",
  "filter.whoseMine": "Mine",
  "filter.whoseEveryone": "Everyone’s",
  "state.needs_you": "Needs you",
  "state.failing": "Failing",
  "state.needs_moving": "Older feed",
  "state.live": "Live",
  "state.paused": "Paused",
  "card.connections": "{n, plural, one {# connection} other {# connections}}",
  "card.lastArrival": "Last arrival {when}",
  "card.noArrival": "Nothing has arrived yet",
  "card.mine": "Yours",
  "card.notMine": "Another member’s",
  "card.members": "{n} members",
  showAll: "Show all {n}",
  "card.codeHost": "GitHub account",
  "card.codeHostRepos":
    "GitHub account · {n, plural, one {# repository} other {# repositories}}",
  "card.codeHostAll": "GitHub account · every repository",
  "kind.raw": "Anything sent",
  "store.connection": "connected accounts",
  "store.webhook_subscription": "webhook sources",
  "store.tool_webhook": "tool webhooks",
  "store.source_config": "older feeds",
  "store.code_host": "GitHub accounts",
  unavailable: "Some sources could not be read: {stores}.",
  "list.label": "Sources",
  failed: "Couldn’t read your sources.",
  failedEveryone: "Couldn’t read every member’s sources.",
  failedPollers: "Couldn’t read the older pod-level feeds.",
  retry: "Try again",
  "empty.title": "No source brings data in yet",
  "empty.body":
    "A source brings records into your pod, so Synap can work with them.",
  "empty.mine.title": "Nothing of yours yet",
  "empty.mine.body":
    "Connect your mail, calendar or a feed, so Synap can work with what comes in.",
  emptyFiltered: "No source matches. Clear a filter to see the others.",
  clearFilters: "Clear filters",
} as const;

export const fr: Catalog<typeof en> = {
  "page.summary":
    "{n, plural, one {# source apporte des données} other {# sources apportent des données}}",
  "page.needs": "{m, plural, one {# vous attend} other {# vous attendent}}",
  "page.add": "Ajouter une source",
  "search.label": "Rechercher une source",
  "filter.kind": "Ce qui arrive",
  "filter.kindAll": "Tout",
  "filter.state": "État",
  "filter.stateAll": "Tous les états",
  "filter.space": "Espace",
  "filter.spaceAll": "Tous les espaces",
  "filter.whose": "Afficher",
  "filter.whoseMine": "Les miennes",
  "filter.whoseEveryone": "Celles de tous",
  "state.needs_you": "Vous attend",
  "state.failing": "En échec",
  "state.needs_moving": "Ancien flux",
  "state.live": "En service",
  "state.paused": "En pause",
  "card.connections": "{n, plural, one {# connexion} other {# connexions}}",
  "card.lastArrival": "Dernière arrivée {when}",
  "card.noArrival": "Rien n’est encore arrivé",
  "card.mine": "À vous",
  "card.notMine": "D’un autre membre",
  "card.members": "{n} membres",
  showAll: "Tout voir ({n})",
  "card.codeHost": "Compte GitHub",
  "card.codeHostRepos":
    "Compte GitHub · {n, plural, one {# dépôt} other {# dépôts}}",
  "card.codeHostAll": "Compte GitHub · tous les dépôts",
  "kind.raw": "Tout ce qui est envoyé",
  "store.connection": "comptes connectés",
  "store.webhook_subscription": "sources par webhook",
  "store.tool_webhook": "webhooks d’outils",
  "store.source_config": "anciens flux",
  "store.code_host": "comptes GitHub",
  unavailable: "Certaines sources n’ont pas pu être lues : {stores}.",
  "list.label": "Sources",
  failed: "Impossible de lire vos sources.",
  failedEveryone: "Impossible de lire les sources de tous les membres.",
  failedPollers: "Impossible de lire les anciens flux du pod.",
  retry: "Réessayer",
  "empty.title": "Aucune source n’apporte encore de données",
  "empty.body":
    "Une source fait entrer des données dans votre pod, pour que Synap puisse travailler avec.",
  "empty.mine.title": "Rien à vous pour l’instant",
  "empty.mine.body":
    "Connectez votre messagerie, votre agenda ou un flux, pour que Synap puisse travailler avec ce qui arrive.",
  emptyFiltered:
    "Aucune source ne correspond. Retirez un filtre pour voir les autres.",
  clearFilters: "Effacer les filtres",
};

export const SOURCE_LIST_CATALOGS = { en, fr };
