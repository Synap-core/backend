/**
 * Words of an import run's Items section, as catalogs (`@synap-core/types/i18n`):
 * English is the source and the type. DRAFT French, awaiting the founder's
 * review. Status and reason words come from the vocabulary
 * (`resolveImportStatusLabel`, `resolveStatusLabel`), never from here.
 */
import {
  ambientCatalogLocale,
  createT,
  type Catalog,
} from "@synap-core/types/i18n";

export const en = {
  "items.title": "Items",
  "items.failed": "Its items couldn’t be read.",
  "items.empty":
    "Nothing staged yet. Items appear here once the import sends them to the pod.",
  "items.source": "{n} in the source",
  "items.staged": "{n} staged",
  "items.unchanged": "{n} unchanged since the last import",
  "items.unaccounted":
    "{n, plural, one {# the pod has no record of} other {# the pod has no record of}}",
  "items.structureFailed":
    "{n, plural, one {# file couldn’t be read by the structurer} other {# files couldn’t be read by the structurer}}",
  "items.truncated": "A very large run: the first {n} items are counted.",
  "items.showAll": "Show all {n}",
  "items.loadMore": "Load more",
  "items.showing": "Showing {shown} of {n}",
  "items.restFailed": "The rest couldn’t be read.",
  "items.untitled": "Untitled",
  "items.unreadable": "Source no longer readable",
  "home.title": "Needs a home",
  "home.why":
    "No space this import may file into was found for these. Give them a space, then import them again.",
  "reimport.title": "Changed since the last import",
  "reimport.counts":
    "{changed} changed · {conflicts} conflicts · {moved} moved · {deleted} deleted in the pod · {missing} missing from the source",
  "reimport.conflicts":
    "{n, plural, one {# field changed in the pod too} other {# fields changed in the pod too}}",
  "reimport.notApplied": "Not applied",
  "reimport.missing": "Missing from the source",
  "folders.title": "Folders",
  "folders.summary":
    "{notes, plural, one {# folder has a folder note} other {# folders have a folder note}}; the others are tags on their notes.",
  "folders.items": "{n, plural, one {# item} other {# items}}",
} as const;

export const fr: Catalog<typeof en> = {
  "items.title": "Éléments",
  "items.failed": "Impossible de lire ses éléments.",
  "items.empty":
    "Rien n’est encore préparé. Les éléments apparaissent ici dès que l’import les envoie au pod.",
  "items.source": "{n} dans la source",
  "items.staged": "{n} préparés",
  "items.unchanged": "{n} inchangés depuis le dernier import",
  "items.unaccounted":
    "{n, plural, one {# dont le pod n’a aucune trace} other {# dont le pod n’a aucune trace}}",
  "items.structureFailed":
    "{n, plural, one {# fichier n’a pas pu être lu par la structuration} other {# fichiers n’ont pas pu être lus par la structuration}}",
  "items.truncated":
    "Un très gros import : seuls les {n} premiers éléments sont comptés.",
  "items.showAll": "Tout afficher ({n})",
  "items.loadMore": "Afficher plus",
  "items.showing": "{shown} sur {n}",
  "items.restFailed": "Impossible de lire la suite.",
  "items.untitled": "Sans titre",
  "items.unreadable": "Source illisible",
  "home.title": "Sans espace",
  "home.why":
    "Aucun espace où cet import peut classer ces éléments n’a été trouvé. Donnez-leur un espace, puis importez-les à nouveau.",
  "reimport.title": "Modifié depuis le dernier import",
  "reimport.counts":
    "{changed} modifiés · {conflicts} conflits · {moved} déplacés · {deleted} supprimés dans le pod · {missing} absents de la source",
  "reimport.conflicts":
    "{n, plural, one {# champ modifié aussi dans le pod} other {# champs modifiés aussi dans le pod}}",
  "reimport.notApplied": "Non appliqué",
  "reimport.missing": "Absent de la source",
  "folders.title": "Dossiers",
  "folders.summary":
    "{notes, plural, one {# dossier a une note de dossier} other {# dossiers ont une note de dossier}} ; les autres sont des étiquettes sur leurs notes.",
  "folders.items": "{n, plural, one {# élément} other {# éléments}}",
};

/** The Items section's translator, in the ambient catalog locale. */
export function importRunT() {
  return createT(ambientCatalogLocale(), { en, fr });
}
