/**
 * Display page words (`/display`: its header, tabs and "Needs attention"
 * strip), as catalogs (`@synap-core/types/i18n`): English is the source and
 * the type. DRAFT French ("vous"), awaiting the founder's review. Each tab
 * keeps its own words in its folder (`renderers/_lib/copy.ts`, …); a tab's
 * label is here, as `tab.<key>`, beside the tab list (`display-tabs.ts`).
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "page.description": "How your pod’s content is shown, here and in your apps.",
  "tabs.label": "Display sections",
  "tab.views": "Views and boards",
  "tab.pages": "Pages",
  "tab.kinds": "How kinds look",
  "tab.surfaces": "Attached surfaces",
  "tab.cells": "Cells",
  "tab.renderers": "Renderers",
  "attention.title": "Needs attention",
  "attention.open": "Open",
} as const;

export const fr: Catalog<typeof en> = {
  "page.description":
    "Comment le contenu de votre pod s’affiche, ici et dans vos apps.",
  "tabs.label": "Sections de l’apparence",
  "tab.views": "Vues et tableaux",
  "tab.pages": "Pages",
  "tab.kinds": "Apparence des types",
  "tab.surfaces": "Surfaces attachées",
  "tab.cells": "Cellules",
  "tab.renderers": "Affichages",
  "attention.title": "À traiter",
  "attention.open": "Ouvrir",
};

export const CATALOGS = { en, fr };

export type DisplayCopyKey = keyof typeof en;
