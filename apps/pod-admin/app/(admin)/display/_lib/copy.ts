/**
 * Display page words (`/display`: its header, sidebar, one search box and
 * "Needs attention" row), as catalogs (`@synap-core/types/i18n`): English is the source and
 * the type. DRAFT French ("vous"), awaiting the founder's review. Each tab
 * keeps its own words in its folder (`renderers/_lib/copy.ts`, …); a tab's
 * label is here, as `tab.<key>`, and a part's as `part.<key>`, beside the
 * tab list (`display-tabs.ts`); the gallery / list switch's words are
 * `layout.*`.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "page.description": "How your pod’s content is shown, here and in your apps.",
  "tabs.label": "Display sections",
  "tab.views": "Views and boards",
  "tab.pages": "Pages",
  "tab.looks": "Looks",
  "tab.blocks": "Building blocks",
  "parts.label": "Show",
  "part.kinds": "Each kind",
  "part.surfaces": "Single objects",
  "part.cells": "Cells",
  "part.renderers": "Renderers",
  "layout.label": "Show as",
  "layout.gallery": "Gallery",
  "layout.list": "List",
  "layout.notSaved":
    "Couldn’t keep your choice. It applies on this page until you leave.",
  "search.views": "Search views and boards",
  "search.pages": "Search pages",
  "search.kinds": "Search kinds",
  "search.cells": "Search cells",
  "count.failed": "Couldn’t count",
  "attention.title": "Needs attention",
  "attention.open": "Open",
  "attention.more": "{n} more",
} as const;

export const fr: Catalog<typeof en> = {
  "page.description":
    "Comment le contenu de votre pod s’affiche, ici et dans vos apps.",
  "tabs.label": "Sections de l’apparence",
  "tab.views": "Vues et tableaux",
  "tab.pages": "Pages",
  "tab.looks": "Apparences",
  "tab.blocks": "Briques",
  "parts.label": "Afficher",
  "part.kinds": "Chaque type",
  "part.surfaces": "Objets seuls",
  "part.cells": "Cellules",
  "part.renderers": "Affichages",
  "layout.label": "Afficher en",
  "layout.gallery": "Galerie",
  "layout.list": "Liste",
  "layout.notSaved":
    "Impossible de garder votre choix. Il vaut sur cette page jusqu’à ce que vous la quittiez.",
  "search.views": "Rechercher des vues et tableaux",
  "search.pages": "Rechercher des pages",
  "search.kinds": "Rechercher un type",
  "search.cells": "Rechercher une cellule",
  "count.failed": "Impossible de compter",
  "attention.title": "À traiter",
  "attention.open": "Ouvrir",
  "attention.more": "{n} de plus",
};

export const CATALOGS = { en, fr };

export type DisplayCopyKey = keyof typeof en;
