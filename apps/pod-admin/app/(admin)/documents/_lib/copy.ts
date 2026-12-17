/**
 * Data › Documents: its words, as catalogs (`@synap-core/types/i18n`).
 * English is the source and the type. DRAFT French ("vous"), awaiting the
 * founder's review. The page's title is the vocabulary's plural of
 * `document` (`resolveObjectNounPlural`), never a word of its own here.
 *
 * `type.*` names a document's format in a person's words. The vocabulary
 * has no resolver for document formats yet (it names `html` "HTML
 * artifact", the old word): these stay local until it does.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  description:
    "Every document you can read: briefs, notes, reports and web pages, across your spaces.",
  "new.label": "New document",
  "new.untitled": "Untitled document",
  "new.failed": "Couldn’t create the document",
  "search.label": "Search titles",
  "filter.space": "Space",
  "filter.space.all": "All spaces",
  "filter.type": "Type",
  "filter.type.all": "All types",
  "type.markdown": "Text",
  "type.text": "Plain text",
  "type.code": "Code",
  "type.html": "Web page",
  "type.pdf": "PDF",
  "type.docx": "Word file",
  "type.other": "File",
  "list.failed":
    "Couldn’t read your documents. The pod did not answer. Your documents are not gone, and nothing was changed.",
  "list.partial":
    "Couldn’t refresh the list: these are the documents read last time.",
  "list.retry": "Retry",
  "list.noMatch": "No documents match these filters.",
  "list.clear": "Clear filters",
  "list.empty":
    "No documents yet. A document is text you write and read: a brief, a memo, meeting notes.",
  "list.emptyAct": "Write the first one",
  "row.untitled": "Untitled document",
  "row.podWide": "Pod-wide",
  "row.spaceUnknown": "A space you cannot see",
  "row.spaceFailed": "Couldn’t read its space",
  "row.changed": "changed {when}",
  "col.title": "Title",
  "col.space": "Space",
  "col.type": "Type",
  "col.changed": "Changed",
} as const;

export const fr: Catalog<typeof en> = {
  description:
    "Tous les documents que vous pouvez lire : notes, comptes rendus, rapports et pages web, dans tous vos espaces.",
  "new.label": "Nouveau document",
  "new.untitled": "Document sans titre",
  "new.failed": "Impossible de créer le document",
  "search.label": "Rechercher dans les titres",
  "filter.space": "Espace",
  "filter.space.all": "Tous les espaces",
  "filter.type": "Type",
  "filter.type.all": "Tous les types",
  "type.markdown": "Texte",
  "type.text": "Texte brut",
  "type.code": "Code",
  "type.html": "Page web",
  "type.pdf": "PDF",
  "type.docx": "Fichier Word",
  "type.other": "Fichier",
  "list.failed":
    "Impossible de lire vos documents. Le pod n’a pas répondu. Vos documents ne sont pas perdus, et rien n’a été modifié.",
  "list.partial":
    "Impossible d’actualiser la liste : voici les documents lus la dernière fois.",
  "list.retry": "Réessayer",
  "list.noMatch": "Aucun document ne correspond à ces filtres.",
  "list.clear": "Effacer les filtres",
  "list.empty":
    "Aucun document pour l’instant. Un document est un texte que vous écrivez et lisez : une note, un mémo, un compte rendu de réunion.",
  "list.emptyAct": "Écrire le premier",
  "row.untitled": "Document sans titre",
  "row.podWide": "Tout le pod",
  "row.spaceUnknown": "Un espace que vous ne voyez pas",
  "row.spaceFailed": "Impossible de lire son espace",
  "row.changed": "modifié {when}",
  "col.title": "Titre",
  "col.space": "Espace",
  "col.type": "Type",
  "col.changed": "Modifié",
};

export const CATALOGS = { en, fr };
