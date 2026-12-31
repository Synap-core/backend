/**
 * Data › Documents: its words, as catalogs (`@synap-core/types/i18n`).
 * English is the source and the type. DRAFT French ("vous"), awaiting the
 * founder's review.
 *
 * Words this page does NOT own: its title (the vocabulary's plural of
 * `document`, `resolveObjectNounPlural`), its one-line description (the
 * Data page's line for it, `section-hub-copy` `page.documents`) and a
 * document's format (`resolveDocumentFormatLabel`).
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "new.label": "New document",
  "new.failed": "Couldn’t create the document",
  "search.label": "Search titles",
  "filter.space": "Space",
  "filter.space.all": "All spaces",
  "filter.space.failed": "Couldn’t read your spaces",
  "filter.space.retry": "Try again",
  "filter.type": "Type",
  "filter.type.all": "All types",
  "list.failed": "Couldn’t read your documents. Nothing was changed.",
  "list.failedWhy":
    "Couldn’t read your documents ({why}). Nothing was changed.",
  "list.partial":
    "Couldn’t refresh the list: these are the documents read last time.",
  "list.moreFailed": "Couldn’t read more documents.",
  "list.noMatch": "No documents match these filters.",
  "list.clear": "Clear filters",
  "list.empty":
    "No documents yet. A document is text you write and read: a brief, a memo, meeting notes.",
  "list.emptyAct": "Write the first one",
  "row.untitled": "Untitled document",
  "row.noSpace": "Not in a space",
  "row.spaceUnknown": "A space you cannot see",
  "row.spaceFailed": "Couldn’t read its space",
  "row.changed": "changed {when}",
  "col.title": "Title",
  "col.space": "Space",
  "col.type": "Type",
  "col.changed": "Changed",
  // Pages: the same list with the html preset (its own words, never the
  // Documents ones with a find-and-replace).
  "pages.title": "Pages",
  "pages.type": "Page",
  "pages.description":
    "HTML pages you can open: slides, reports, any web page your AI built.",
  "pages.search.label": "Search page titles",
  "pages.list.failed": "Couldn’t read your pages. Nothing was changed.",
  "pages.list.failedWhy":
    "Couldn’t read your pages ({why}). Nothing was changed.",
  "pages.list.partial":
    "Couldn’t refresh the list: these are the pages read last time.",
  "pages.list.moreFailed": "Couldn’t read more pages.",
  "pages.list.noMatch": "No pages match these filters.",
  "pages.list.empty":
    "No pages yet. A page is a slide deck, a report or any web page. Ask your AI to build one.",
  "pages.row.untitled": "Untitled page",
  "pages.showAll": "Show all pages",
} as const;

export const fr: Catalog<typeof en> = {
  "new.label": "Nouveau document",
  "new.failed": "Impossible de créer le document",
  "search.label": "Rechercher dans les titres",
  "filter.space": "Espace",
  "filter.space.all": "Tous les espaces",
  "filter.space.failed": "Impossible de lire vos espaces",
  "filter.space.retry": "Réessayer",
  "filter.type": "Type",
  "filter.type.all": "Tous les types",
  "list.failed": "Impossible de lire vos documents. Rien n’a été modifié.",
  "list.failedWhy":
    "Impossible de lire vos documents ({why}). Rien n’a été modifié.",
  "list.partial":
    "Impossible d’actualiser la liste : voici les documents lus la dernière fois.",
  "list.moreFailed": "Impossible de lire plus de documents.",
  "list.noMatch": "Aucun document ne correspond à ces filtres.",
  "list.clear": "Effacer les filtres",
  "list.empty":
    "Aucun document pour l’instant. Un document est un texte que vous écrivez et lisez : un brief, un mémo, des notes de réunion.",
  "list.emptyAct": "Écrire le premier",
  "row.untitled": "Document sans titre",
  "row.noSpace": "Hors espace",
  "row.spaceUnknown": "Un espace que vous ne voyez pas",
  "row.spaceFailed": "Impossible de lire son espace",
  "row.changed": "modifié {when}",
  "col.title": "Titre",
  "col.space": "Espace",
  "col.type": "Type",
  "col.changed": "Modifié",
  "pages.title": "Pages",
  "pages.type": "Page",
  "pages.description":
    "Les pages HTML que vous pouvez ouvrir : présentations, rapports, toute page web construite par votre IA.",
  "pages.search.label": "Rechercher dans les titres des pages",
  "pages.list.failed": "Impossible de lire vos pages. Rien n’a été modifié.",
  "pages.list.failedWhy":
    "Impossible de lire vos pages ({why}). Rien n’a été modifié.",
  "pages.list.partial":
    "Impossible d’actualiser la liste : voici les pages lues la dernière fois.",
  "pages.list.moreFailed": "Impossible de lire plus de pages.",
  "pages.list.noMatch": "Aucune page ne correspond à ces filtres.",
  "pages.list.empty":
    "Aucune page pour l’instant. Une page est une présentation, un rapport ou toute page web. Demandez à votre IA d’en construire une.",
  "pages.row.untitled": "Page sans titre",
  "pages.showAll": "Afficher toutes les pages",
};

export const CATALOGS = { en, fr };
