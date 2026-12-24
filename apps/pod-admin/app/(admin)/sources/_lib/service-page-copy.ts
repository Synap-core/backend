/**
 * The words of a service's page (`/sources/service/<key>`) and of a feed's
 * page, as catalogs (`@synap-core/types/i18n`): English is the source and the
 * type. DRAFT French ("vous"), awaiting the founder's review. The service's
 * name and the kinds of data come from the service marks and the vocabulary,
 * never from here.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "summary.service":
    "{n, plural, one {# connection brings data in from here.} other {# connections bring data in from here.}}",
  add: "Add a connection",
  "list.label": "Connections",
  "kind.account": "Account",
  "kind.key": "Key",
  "kind.webhook": "Sent to an address",
  "kind.feed": "Feed",
  "kind.githubAccount": "GitHub account",
  "repos.n": "{n, plural, one {# repository} other {# repositories}}",
  "repos.all": "Every repository",
  "owner.mine": "Yours",
  "owner.other": "Another member’s",
  failed: "Couldn’t read this source.",
  "notFound.title": "This source isn’t here",
  "notFound.body": "It may have been removed, or it belongs to another member.",
  "notFound.back": "Back to Sources",
  "feed.summary": "A feed the pod follows and reads on a schedule.",
  "feed.more": "More actions",
  "feed.remove": "Remove this feed",
  "feed.removeTitle": "Remove {name}?",
  "feed.removeConsequence":
    "The pod stops following this feed. What it already brought in stays where it is.",
  "feed.removeConfirm": "Remove",
  "feed.removed": "Feed removed",
  "feed.removeFailed": "Couldn’t remove the feed",
  "feed.adminOnly": "Only a pod admin can read or remove a feed.",
} as const;

export const fr: Catalog<typeof en> = {
  "summary.service":
    "{n, plural, one {# connexion apporte des données d’ici.} other {# connexions apportent des données d’ici.}}",
  add: "Ajouter une connexion",
  "list.label": "Connexions",
  "kind.account": "Compte",
  "kind.key": "Clé",
  "kind.webhook": "Adresse d’envoi",
  "kind.feed": "Flux",
  "kind.githubAccount": "Compte GitHub",
  "repos.n": "{n, plural, one {# dépôt} other {# dépôts}}",
  "repos.all": "Tous les dépôts",
  "owner.mine": "À vous",
  "owner.other": "D’un autre membre",
  failed: "Impossible de lire cette source.",
  "notFound.title": "Cette source n’est pas ici",
  "notFound.body":
    "Elle a peut-être été retirée, ou elle appartient à un autre membre.",
  "notFound.back": "Retour aux sources",
  "feed.summary": "Un flux que le pod suit et lit à intervalles réguliers.",
  "feed.more": "Autres actions",
  "feed.remove": "Retirer ce flux",
  "feed.removeTitle": "Retirer {name} ?",
  "feed.removeConsequence":
    "Le pod cesse de suivre ce flux. Ce qu’il a déjà apporté reste en place.",
  "feed.removeConfirm": "Retirer",
  "feed.removed": "Flux retiré",
  "feed.removeFailed": "Impossible de retirer le flux",
  "feed.adminOnly": "Seul un admin du pod peut lire ou retirer un flux.",
};

export const SERVICE_PAGE_CATALOGS = { en, fr };
