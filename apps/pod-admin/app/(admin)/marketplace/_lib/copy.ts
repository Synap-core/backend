/**
 * The marketplace catalog tab's and the Marketplace modal's words, as catalogs (`@synap-core/types/i18n`):
 * English is the source and the type. DRAFT French ("vous"), awaiting the
 * founder's review.
 */
import {
  ambientCatalogLocale,
  createT,
  type Catalog,
} from "@synap-core/types/i18n";

export const en = {
  "search.aria": "Search the catalog",
  "search.placeholder": "Search the catalog…",
  "filter.source": "Catalog",
  "filter.sourceAll": "All sources",
  "filter.kind": "Kind",
  "filter.kindAll": "All kinds",
  loadMore: "Load more",
  loadingMore: "Loading…",
  "loadMore.failed": "Couldn’t load more.",
  failed: "Couldn’t read the catalog.",
  "noSource.body": "No catalog is on, so there is nothing to browse.",
  "noSource.link": "See the catalogs",
  "empty.filtered": "Nothing in the catalog matches this filter.",
  "empty.catalog": "The catalog is empty.",
  showing: "Showing {shown} of {total}.",
  from: "· from {source}",
  loading: "Loading the catalog",
  "filter.intent": "Use",
  "filter.intentAll": "Every use",
  "modal.title": "Marketplace",
  "modal.close": "Close the Marketplace",
  "modal.back": "Catalog",
  "modal.asPage": "Open as a page",
} as const;

export const fr: Catalog<typeof en> = {
  "search.aria": "Rechercher dans le catalogue",
  "search.placeholder": "Rechercher dans le catalogue…",
  "filter.source": "Catalogue",
  "filter.sourceAll": "Toutes les sources",
  "filter.kind": "Type",
  "filter.kindAll": "Tous les types",
  loadMore: "Charger plus",
  loadingMore: "Chargement…",
  "loadMore.failed": "Impossible d’en charger plus.",
  failed: "Impossible de lire le catalogue.",
  "noSource.body": "Aucun catalogue n’est actif : il n’y a rien à parcourir.",
  "noSource.link": "Voir les catalogues",
  "empty.filtered": "Rien dans le catalogue ne correspond à ce filtre.",
  "empty.catalog": "Le catalogue est vide.",
  showing: "{shown} affichés sur {total}.",
  from: "· depuis {source}",
  loading: "Chargement du catalogue",
  "filter.intent": "Usage",
  "filter.intentAll": "Tous les usages",
  "modal.title": "Marketplace",
  "modal.close": "Fermer la Marketplace",
  "modal.back": "Marketplace",
  "modal.asPage": "Ouvrir en page",
};

/** The catalog tab's translator, in the ambient catalog locale. */
export function marketplaceT() {
  return createT(ambientCatalogLocale(), { en, fr });
}
