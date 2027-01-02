/**
 * The words of a member's Data page. The admin's Data page is the map
 * section (`components/map-section`), with its own words.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  title: "Data",
  description: "Everything you can see, by type.",
  types: "Types",
  "types.all": "Show all types",
  "types.fewer": "Show fewer",
  "types.failed": "Couldn’t load the types.",
  records: "Entities",
} as const;

export const fr: Catalog<typeof en> = {
  title: "Données",
  description: "Tout ce que vous pouvez voir, par type.",
  types: "Types",
  "types.all": "Afficher tous les types",
  "types.fewer": "Afficher moins",
  "types.failed": "Impossible de charger les types.",
  records: "Entités",
};

export const DATA_CATALOGS = { en, fr };
