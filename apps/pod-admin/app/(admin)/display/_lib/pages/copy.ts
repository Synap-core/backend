/**
 * Display › Pages: its words, as catalogs (`@synap-core/types/i18n`).
 * English is the source and the type. DRAFT French ("vous"), awaiting the
 * founder's review.
 */
import {
  ambientCatalogLocale,
  createT,
  type Catalog,
} from "@synap-core/types/i18n";

export const en = {
  "tab.label": "Pages",
  search: "Search pages",
  "filter.type": "Type",
  "filter.type.all": "All types",
  "type.html": "HTML artifact",
  "type.document": "Document",
  "filter.space": "Space",
  "filter.space.all": "All spaces",
  "filter.space.podWide": "Pod-wide only",
  "filter.attached": "Attached",
  "filter.attached.all": "Attached or not",
  "attached.yes": "Attached",
  "attached.no": "Not attached",
  "list.title": "Pages",
  "list.hint":
    "HTML artifacts and documents shown as a surface. A page only reads what it declared.",
  "list.failed":
    "Couldn't read the pages. The pod did not answer. Your pages are not gone, and nothing was changed.",
  "list.empty":
    "No pages yet. An HTML artifact, or a document attached to an object as its surface, shows here.",
  "list.emptyFiltered": "No pages match these filters.",
  "row.untitled": "Untitled page",
  "row.podWide": "Pod-wide",
  "row.attachedTo":
    "{n, plural, one {attached to # object} other {attached to # objects}}",
  "row.notAttached": "not attached",
  "row.changed": "changed {when}",
  "mark.attached": "Attached",
  "action.open": "Open",
} as const;

export const fr: Catalog<typeof en> = {
  "tab.label": "Pages",
  search: "Rechercher des pages",
  "filter.type": "Type",
  "filter.type.all": "Tous les types",
  "type.html": "Artefact HTML",
  "type.document": "Document",
  "filter.space": "Espace",
  "filter.space.all": "Tous les espaces",
  "filter.space.podWide": "Tout le pod seulement",
  "filter.attached": "Attachée",
  "filter.attached.all": "Attachée ou non",
  "attached.yes": "Attachée",
  "attached.no": "Non attachée",
  "list.title": "Pages",
  "list.hint":
    "Les artefacts HTML et les documents affichés comme surface. Une page ne lit que ce qu’elle a déclaré.",
  "list.failed":
    "Impossible de lire les pages. Le pod n’a pas répondu. Vos pages ne sont pas perdues, et rien n’a été modifié.",
  "list.empty":
    "Aucune page pour l’instant. Un artefact HTML, ou un document attaché à un objet comme surface, s’affiche ici.",
  "list.emptyFiltered": "Aucune page ne correspond à ces filtres.",
  "row.untitled": "Page sans titre",
  "row.podWide": "Tout le pod",
  "row.attachedTo":
    "{n, plural, one {attachée à # objet} other {attachée à # objets}}",
  "row.notAttached": "non attachée",
  "row.changed": "modifiée {when}",
  "mark.attached": "Attachée",
  "action.open": "Ouvrir",
};

/** The pages tab's translator, in the ambient catalog locale. */
export function pagesT() {
  return createT(ambientCatalogLocale(), { en, fr });
}
