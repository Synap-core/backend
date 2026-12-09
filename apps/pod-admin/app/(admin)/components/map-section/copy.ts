/**
 * The words of a section's map page (`map-section-page.tsx`, decision
 * 573c6a88): the panel beside the map at rest and for a selected node.
 * English is the source and the type; DRAFT French ("vous"), awaiting the
 * founder's review. A kind's and a page's NAME come from the vocabulary and
 * the nav, never repeated here.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "panel.label": "About this map",
  "map.label": "The map",
  "sheet.raise": "Raise the panel",
  "sheet.lower": "Lower the panel",
  "needs.more": "{n, plural, one {# more on Home} other {# more on Home}}",
  "unmapped.title": "Not on the map",
  "unmapped.kinds-unlinked":
    "{n, plural, one {# kind holds things linked to no other kind} other {# kinds hold things linked to no other kind}}",
  "unmapped.automations-alone":
    "{n, plural, one {# automation starts no process and uses no tool} other {# automations start no process and use no tool}}",
  "unmapped.playbooks-alone":
    "{n, plural, one {# process is started by nothing and uses no tool} other {# processes are started by nothing and use no tool}}",
  "unmapped.tools-alone":
    "{n, plural, one {# tool is used by nothing} other {# tools are used by nothing}}",
  "unmapped.show": "Show",
  "unmapped.failed": "Couldn’t read what the map leaves out.",
  "detail.close": "Back to {section}",
  "detail.reading": "Reading this part of the map…",
  "detail.failed": "Couldn’t read this part of the map.",
  "detail.missing": "This part is no longer on the map.",
  "untitled": "Untitled",
  "unnamed": "Unnamed",
  "kind.meta": "{n, plural, one {Kind · # record} other {Kind · # records}}",
  "kind.open": "Open {kind}",
  "kind.records": "See its records",
  "kind.linksTo": "Links to",
  "kind.linkedFrom": "Linked from",
  "kind.linksTo.none": "Links to no other kind",
  "kind.linkedFrom.none": "Nothing links to it",
  "kind.links": "{n, plural, one {# link} other {# links}}",
  "kind.latest": "Latest",
  "kind.latest.failed": "Couldn’t read its latest records.",
  "kind.latest.none": "No record yet",
  "kind.showAll": "{n, plural, one {Show the # record} other {Show all # records}}",
  "part.automation": "Automation",
  "part.playbook": "Process",
  "part.tool": "Tool",
  "part.open.automation": "Open automation",
  "part.open.playbook": "Open process",
  "part.open.tool": "Open tool",
  "group.starts": "Starts",
  "group.uses": "Uses",
  "group.startedBy": "Started by",
  "group.usedBy": "Used by",
  "group.starts.none": "Starts no process",
  "group.uses.none": "Uses no tool",
  "group.startedBy.none": "No automation starts it",
  "group.usedBy.none": "Nothing uses it",
  "group.more": "{n, plural, one {# more} other {# more}}",
  "runs.title": "Recent runs",
  "runs.failed": "Couldn’t read its runs.",
  "runs.none": "No run yet",
  "runs.showAll": "Show every run",
} as const;

export const fr: Catalog<typeof en> = {
  "panel.label": "À propos de cette carte",
  "map.label": "La carte",
  "sheet.raise": "Agrandir le panneau",
  "sheet.lower": "Réduire le panneau",
  "needs.more":
    "{n, plural, one {# de plus sur l’accueil} other {# de plus sur l’accueil}}",
  "unmapped.title": "Hors de la carte",
  "unmapped.kinds-unlinked":
    "{n, plural, one {# type contient des choses liées à aucun autre type} other {# types contiennent des choses liées à aucun autre type}}",
  "unmapped.automations-alone":
    "{n, plural, one {# automatisation ne lance aucun processus et n’utilise aucun outil} other {# automatisations ne lancent aucun processus et n’utilisent aucun outil}}",
  "unmapped.playbooks-alone":
    "{n, plural, one {# processus n’est lancé par rien et n’utilise aucun outil} other {# processus ne sont lancés par rien et n’utilisent aucun outil}}",
  "unmapped.tools-alone":
    "{n, plural, one {# outil n’est utilisé par rien} other {# outils ne sont utilisés par rien}}",
  "unmapped.show": "Voir",
  "unmapped.failed": "Impossible de lire ce que la carte laisse de côté.",
  "detail.close": "Retour à {section}",
  "detail.reading": "Lecture de cette partie de la carte…",
  "detail.failed": "Impossible de lire cette partie de la carte.",
  "detail.missing": "Cette partie n’est plus sur la carte.",
  "untitled": "Sans titre",
  "unnamed": "Sans nom",
  "kind.meta": "{n, plural, one {Type · # fiche} other {Type · # fiches}}",
  "kind.open": "Ouvrir {kind}",
  "kind.records": "Voir ses fiches",
  "kind.linksTo": "Lié à",
  "kind.linkedFrom": "Lié depuis",
  "kind.linksTo.none": "Lié à aucun autre type",
  "kind.linkedFrom.none": "Rien n’y est lié",
  "kind.links": "{n, plural, one {# lien} other {# liens}}",
  "kind.latest": "Les plus récentes",
  "kind.latest.failed": "Impossible de lire ses fiches récentes.",
  "kind.latest.none": "Aucune fiche pour l’instant",
  "kind.showAll":
    "{n, plural, one {Voir la fiche} other {Voir les # fiches}}",
  "part.automation": "Automatisation",
  "part.playbook": "Processus",
  "part.tool": "Outil",
  "part.open.automation": "Ouvrir l’automatisation",
  "part.open.playbook": "Ouvrir le processus",
  "part.open.tool": "Ouvrir l’outil",
  "group.starts": "Lance",
  "group.uses": "Utilise",
  "group.startedBy": "Lancé par",
  "group.usedBy": "Utilisé par",
  "group.starts.none": "Ne lance aucun processus",
  "group.uses.none": "N’utilise aucun outil",
  "group.startedBy.none": "Aucune automatisation ne le lance",
  "group.usedBy.none": "Rien ne l’utilise",
  "group.more": "{n, plural, one {# de plus} other {# de plus}}",
  "runs.title": "Exécutions récentes",
  "runs.failed": "Impossible de lire ses exécutions.",
  "runs.none": "Aucune exécution pour l’instant",
  "runs.showAll": "Voir toutes les exécutions",
};
