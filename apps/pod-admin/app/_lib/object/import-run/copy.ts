/**
 * Words of an import run's Items section, as catalogs (`@synap-core/types/i18n`):
 * English is the source and the type. DRAFT French, awaiting the founder's
 * review. Status and reason words come from the vocabulary
 * (`resolveImportStatusLabel`), never from here.
 */
import {
  ambientCatalogLocale,
  createT,
  type Catalog,
} from "@synap-core/types/i18n";

export const en = {
  "items.title": "Items",
  "items.loading": "Loading its items",
  "items.failed": "This import’s items couldn’t be read.",
  "items.empty":
    "Nothing brought in yet. Items appear here as the import sends them to the pod.",
  "items.source":
    "{n, plural, one {# item in the source} other {# items in the source}}",
  "items.staged": "{n, plural, one {# brought in} other {# brought in}}",
  "items.unchanged":
    "{n, plural, one {# unchanged since the last import} other {# unchanged since the last import}}",
  "items.needsAHome": "{n, plural, one {# needs a home} other {# need a home}}",
  "items.unaccounted":
    "{n, plural, one {# never reached the pod} other {# never reached the pod}}",
  "items.surplus":
    "{n, plural, one {# more than the source listed} other {# more than the source listed}}",
  "items.structureFailed":
    "{n, plural, one {# file couldn’t be read} other {# files couldn’t be read}}",
  "items.truncated":
    "A very large run: these counts cover only the part the pod could read at once.",
  "items.failedWhat":
    "Fix what each one names, then import those again. Nothing else is affected.",
  "items.review":
    "{n, plural, one {# item waiting for your review} other {# items waiting for your review}}",
  "items.reviewDoor": "Review them",
  "items.showAll": "Show all {n}",
  "items.loadingMore": "Loading the rest",
  "items.loadMore": "Load more",
  "items.showing": "Showing {shown} of {n}",
  "items.restFailed": "The rest couldn’t be read.",
  "items.untitled": "Untitled",
  "home.why":
    "The pod found no space to put these in. Choose a space for them, then import them again.",
  "reimport.title": "Changed since the last import",
  "reimport.changed": "{n, plural, one {# changed} other {# changed}}",
  "reimport.conflicts": "{n, plural, one {# conflict} other {# conflicts}}",
  "reimport.moved": "{n, plural, one {# moved} other {# moved}}",
  "reimport.deleted":
    "{n, plural, one {# deleted in the pod} other {# deleted in the pod}}",
  "reimport.missing":
    "{n, plural, one {# missing from the source} other {# missing from the source}}",
  "reimport.conflictWhat":
    "Changed in the pod and in the file: open it and choose what to keep.",
  "reimport.notApplied": "Not applied",
  "reimport.missingRow": "Missing from the source",
  "folders.door":
    "{n, plural, one {How its folder was handled} other {How its # folders were handled}}",
  "folders.summary":
    "{notes, plural, one {# folder has a folder note} other {# folders have a folder note}}; the other folders became tags on their notes.",
  "folders.items": "{n, plural, one {# item} other {# items}}",
} as const;

export const fr: Catalog<typeof en> = {
  "items.title": "Éléments",
  "items.loading": "Chargement de ses éléments",
  "items.failed": "Impossible de lire les éléments de cet import.",
  "items.empty":
    "Rien n’a encore été importé. Les éléments apparaissent ici dès que l’import les envoie au pod.",
  "items.source":
    "{n, plural, one {# élément dans la source} other {# éléments dans la source}}",
  "items.staged": "{n, plural, one {# importé} other {# importés}}",
  "items.unchanged":
    "{n, plural, one {# inchangé depuis le dernier import} other {# inchangés depuis le dernier import}}",
  "items.needsAHome": "{n, plural, one {# sans espace} other {# sans espace}}",
  "items.unaccounted":
    "{n, plural, one {# n’est jamais arrivé dans le pod} other {# ne sont jamais arrivés dans le pod}}",
  "items.surplus":
    "{n, plural, one {# de plus que la source} other {# de plus que la source}}",
  "items.structureFailed":
    "{n, plural, one {# fichier n’a pas pu être lu} other {# fichiers n’ont pas pu être lus}}",
  "items.truncated":
    "Un très gros import : ces chiffres ne couvrent que la part que le pod a pu lire d’un coup.",
  "items.failedWhat":
    "Corrigez ce que chacun indique, puis importez-les à nouveau. Le reste n’est pas touché.",
  "items.review":
    "{n, plural, one {# élément attend votre revue} other {# éléments attendent votre revue}}",
  "items.reviewDoor": "Les revoir",
  "items.showAll": "Tout afficher ({n})",
  "items.loadingMore": "Chargement de la suite",
  "items.loadMore": "Afficher plus",
  "items.showing": "{shown} sur {n}",
  "items.restFailed": "Impossible de lire la suite.",
  "items.untitled": "Sans titre",
  "home.why":
    "Le pod n’a trouvé aucun espace où les ranger. Choisissez-leur un espace, puis importez-les à nouveau.",
  "reimport.title": "Modifié depuis le dernier import",
  "reimport.changed": "{n, plural, one {# modifié} other {# modifiés}}",
  "reimport.conflicts": "{n, plural, one {# conflit} other {# conflits}}",
  "reimport.moved": "{n, plural, one {# déplacé} other {# déplacés}}",
  "reimport.deleted":
    "{n, plural, one {# supprimé dans le pod} other {# supprimés dans le pod}}",
  "reimport.missing":
    "{n, plural, one {# absent de la source} other {# absents de la source}}",
  "reimport.conflictWhat":
    "Modifié dans le pod et dans le fichier : ouvrez-le et choisissez quoi garder.",
  "reimport.notApplied": "Non appliqué",
  "reimport.missingRow": "Absent de la source",
  "folders.door":
    "{n, plural, one {Comment son dossier a été traité} other {Comment ses # dossiers ont été traités}}",
  "folders.summary":
    "{notes, plural, one {# dossier a une note de dossier} other {# dossiers ont une note de dossier}} ; les autres dossiers sont devenus des étiquettes sur leurs notes.",
  "folders.items": "{n, plural, one {# élément} other {# éléments}}",
};

/** The Items section's translator, in the ambient catalog locale. */
export function importRunT() {
  return createT(ambientCatalogLocale(), { en, fr });
}
