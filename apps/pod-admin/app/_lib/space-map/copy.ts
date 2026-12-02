/**
 * The words around the space map on pod admin's space and project pages
 * (`@synap-core/types/i18n` catalogs): English is the source and the type.
 * DRAFT French ("vous"), awaiting the founder's review. The map's own words
 * are the cell's (`cell:synap-renderers:space-map`), never these.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "map.tab": "Map",
  "map.title": "Map of {name}",
  // Why the map is not drawn: never a blank page.
  "map.absent.noBundle":
    "Synap’s renderers aren’t on this pod, so the map can’t be drawn here.",
  "map.absent.noCell": "This pod’s renderers don’t have the space map yet.",
  "map.absent.unavailable": "The space map can’t be shown here.",
  "project.notFound": "This project couldn’t be found.",
  "project.notFoundHint": "It may have been deleted, or the link is stale.",
  "project.loadFailed": "This project couldn’t be loaded.",
  "project.openInApp": "Open in app",
} as const;

export const fr: Catalog<typeof en> = {
  "map.tab": "Carte",
  "map.title": "Carte de {name}",
  "map.absent.noBundle":
    "Les moteurs d’affichage de Synap ne sont pas sur ce pod : la carte ne peut pas être dessinée ici.",
  "map.absent.noCell":
    "Les moteurs d’affichage de ce pod n’ont pas encore la carte de l’espace.",
  "map.absent.unavailable":
    "La carte de l’espace ne peut pas être affichée ici.",
  "project.notFound": "Ce projet est introuvable.",
  "project.notFoundHint":
    "Il a peut-être été supprimé, ou le lien n’est plus valable.",
  "project.loadFailed": "Ce projet n’a pas pu être chargé.",
  "project.openInApp": "Ouvrir dans l’app",
};

export const SPACE_MAP_CATALOGS = { en, fr };
