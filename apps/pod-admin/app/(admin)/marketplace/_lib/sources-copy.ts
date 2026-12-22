/**
 * The words of the Marketplace's Catalogs tab that name WHAT it holds: a
 * catalog is where packages come from (the word "source" is the Sources page's:
 * a connection that brings data in). Catalogs (`@synap-core/types/i18n`):
 * English is the source and the type. DRAFT French ("vous"), awaiting the
 * founder's review.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "tab.label": "Catalogs",
  "section.title": "Catalogs",
  "section.hint": "Where the Catalog comes from",
  "add.button": "Add a catalog",
  "add.title": "Add a catalog",
  "add.address": "Catalog address",
  "add.submit": "Add catalog",
  "add.submitSigned": "Trust key and add catalog",
  "add.done": "Catalog added",
  "list.failed": "Couldn't load the catalogs.",
} as const;

export const fr: Catalog<typeof en> = {
  "tab.label": "Catalogues",
  "section.title": "Catalogues",
  "section.hint": "D’où vient le Catalogue",
  "add.button": "Ajouter un catalogue",
  "add.title": "Ajouter un catalogue",
  "add.address": "Adresse du catalogue",
  "add.submit": "Ajouter le catalogue",
  "add.submitSigned": "Faire confiance à la clé et ajouter le catalogue",
  "add.done": "Catalogue ajouté",
  "list.failed": "Impossible de charger les catalogues.",
};

export const CATALOGS_TAB_CATALOGS = { en, fr };
