/**
 * The Rules page's words, as catalogs (`@synap-core/types/i18n`): English is
 * the source and the type. The title is the vocabulary's plural of `rule`,
 * never written here. DRAFT French ("vous"), awaiting the founder's review.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  description:
    "Always or never, every time: every agent is held to them wherever they apply.",
  exceptionDoor: "When the pod itself must stop it: Exceptions",
  "filter.where": "Where",
  "filter.anywhere": "All",
  "list.title": "Every rule",
  "list.failed": "Couldn’t load the rules.",
  "list.emptyTitle": "No rules yet",
  "list.empty":
    "A rule is an always or a never every agent is held to wherever it applies.",
  "list.none": "No rule matches “{query}”.",
  "list.noneHere": "No rule applies here.",
  "list.partial":
    "Only the first {count} skills were read, so some rules may be missing.",
  "automation.one": "An automation",
  "automation.many": "{count} automations",
  "automation.failed": "Couldn’t read which rules came with an automation.",
  search: "Search rules",
} as const;

export const fr: Catalog<typeof en> = {
  description:
    "Toujours ou jamais, à chaque fois : chaque agent y est tenu là où elles s’appliquent.",
  exceptionDoor: "Quand le pod lui-même doit l’arrêter : Exceptions",
  "filter.where": "Où",
  "filter.anywhere": "Tous",
  "list.title": "Toutes les règles",
  "list.failed": "Impossible de charger les règles.",
  "list.emptyTitle": "Aucune règle pour l’instant",
  "list.empty":
    "Une règle est un toujours ou un jamais auquel chaque agent est tenu là où elle s’applique.",
  "list.none": "Aucune règle ne correspond à « {query} ».",
  "list.noneHere": "Aucune règle ne s’applique ici.",
  "list.partial":
    "Seules les {count} premières compétences ont été lues : des règles peuvent manquer.",
  "automation.one": "Une automatisation",
  "automation.many": "{count} automatisations",
  "automation.failed":
    "Impossible de lire quelles règles viennent avec une automatisation.",
  search: "Rechercher des règles",
};
