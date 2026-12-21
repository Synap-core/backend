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
  "run.onPod": "Running on the pod",
  "run.filesRead":
    "{n} of {total, plural, one {# file read} other {# files read}}",
  "run.part": "Part {chunk} of {chunks}",
  "run.reading":
    "{total, plural, one {Reading # file} other {Reading # files}}",
  "run.readFailed": "The background read stopped before the end.",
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
  // A part of what was brought in (records drawn out of staged files), never
  // a part of the source beside it: "of them".
  "items.alreadyInPod":
    "{n, plural, one {# of them already in your pod, linked} other {# of them already in your pod, linked}}",
  "items.emptySkipped":
    "{n, plural, one {# empty, nothing to import} other {# empty, nothing to import}}",
  "items.unaccounted":
    "{n, plural, one {# never reached the pod.} other {# never reached the pod.}}",
  "items.unaccountedWhat": "Run the same import again: only these are sent.",
  "items.surplus":
    "{n, plural, one {# more than the source listed} other {# more than the source listed}}",
  "items.structureFailed":
    "{n, plural, one {# file couldn’t be read} other {# files couldn’t be read}}",
  "items.notStructured":
    "{n, plural, one {# file imported as a plain note: nothing was drawn out of it} other {# files imported as plain notes: nothing was drawn out of them}}",
  "items.truncated":
    "A very large run: these counts cover only the part the pod could read at once.",
  "items.failedWhat":
    "Fix what each one names, then import those again. Nothing else is affected.",
  "items.reviewDoor": "Review them",
  "items.reviewButton":
    "{n, plural, one {Review # item} other {Review # items}}",
  "items.showAll": "Show all {n}",
  "items.showAllOf": "Show all {n}: {group}",
  "items.loadingMore": "Loading the rest",
  "items.loadMore": "Load more",
  "items.showing": "Showing {shown} of {n}",
  "items.restFailed": "The rest couldn’t be read.",
  "items.untitled": "Untitled",
  "items.sourceRemoved": "An item whose source was removed",
  "home.why":
    "The pod found no space to put these in. Choose a space for them, then import them again.",
  "reimport.title": "Changed since the last import",
  "reimport.changed": "{n, plural, one {# changed} other {# changed}}",
  "reimport.conflicts": "{n, plural, one {# conflict} other {# conflicts}}",
  "reimport.missing":
    "{n, plural, one {# missing from the source} other {# missing from the source}}",
  "reimport.conflictWhat":
    "Changed in the pod and in the file: your pod version was kept.",
  "reimport.missingWhat":
    "Kept in your pod. Delete it if you removed the file on purpose.",
  "folders.door":
    "{n, plural, one {How its folder was handled} other {How its # folders were handled}}",
  "folders.summary":
    "{notes, plural, one {# folder has a folder note} other {# folders have a folder note}}; the other folders became tags on their notes.",
  "folders.items": "{n, plural, one {# item} other {# items}}",
  // What the run made (its result page, decision 99b638b1).
  "made.title": "What it made",
  "made.total": "{n, plural, one {# record} other {# records}}",
  "made.kind": "{n} {noun}",
  "made.reused": "Already in your pod",
  "made.home": "Create this vault’s home",
  "made.home.opened": "Its home is being made",
  "made.home.proposed": "Making its home waits for review before it runs",
  "made.home.draft": "Making its home is a draft until you accept it",
  "made.home.blocked": "Its home can’t be made yet",
  "made.home.blockedSkills": "Enable {skills} in Tools, then try again.",
  "made.home.notStarted": "Making its home didn’t start",
  "made.home.failed": "Making its home wasn’t started. Try again.",
  "made.home.open": "Open",
} as const;

export const fr: Catalog<typeof en> = {
  "run.onPod": "En cours sur le pod",
  "run.filesRead":
    "{n} sur {total, plural, one {# fichier lu} other {# fichiers lus}}",
  "run.part": "Partie {chunk} sur {chunks}",
  "run.reading":
    "{total, plural, one {Lecture de # fichier} other {Lecture de # fichiers}}",
  "run.readFailed": "La lecture en arrière-plan s’est arrêtée avant la fin.",
  "items.title": "Éléments",
  "items.loading": "Chargement de ses éléments",
  "items.failed": "Impossible de lire les éléments de cet import.",
  "items.empty":
    "Rien n’a encore été reçu. Les éléments apparaissent ici dès que l’import les envoie au pod.",
  "items.source":
    "{n, plural, one {# élément dans la source} other {# éléments dans la source}}",
  "items.staged": "{n, plural, one {# reçu} other {# reçus}}",
  "items.unchanged":
    "{n, plural, one {# inchangé depuis le dernier import} other {# inchangés depuis le dernier import}}",
  "items.needsAHome": "{n, plural, one {# à ranger} other {# à ranger}}",
  "items.alreadyInPod":
    "{n, plural, one {dont # déjà dans votre pod, relié} other {dont # déjà dans votre pod, reliés}}",
  "items.emptySkipped":
    "{n, plural, one {# vide, rien à importer} other {# vides, rien à importer}}",
  "items.unaccounted":
    "{n, plural, one {# n’est jamais arrivé dans le pod.} other {# ne sont jamais arrivés dans le pod.}}",
  "items.unaccountedWhat":
    "Relancez le même import : seuls ceux-ci seront envoyés.",
  "items.surplus":
    "{n, plural, one {# de plus que la source} other {# de plus que la source}}",
  "items.structureFailed":
    "{n, plural, one {# fichier n’a pas pu être lu} other {# fichiers n’ont pas pu être lus}}",
  "items.notStructured":
    "{n, plural, one {# fichier importé comme simple note : rien n’en a été tiré} other {# fichiers importés comme simples notes : rien n’en a été tiré}}",
  "items.truncated":
    "Un très gros import : ces chiffres ne couvrent que la part que le pod a pu lire d’un coup.",
  "items.failedWhat":
    "Corrigez ce que chacun indique, puis importez-les à nouveau. Le reste n’est pas touché.",
  "items.reviewDoor": "Les examiner",
  "items.reviewButton":
    "{n, plural, one {Examiner # élément} other {Examiner # éléments}}",
  "items.showAll": "Tout afficher ({n})",
  "items.showAllOf": "Tout afficher ({n}) : {group}",
  "items.loadingMore": "Chargement de la suite",
  "items.loadMore": "Afficher plus",
  "items.showing": "{shown} sur {n}",
  "items.restFailed": "Impossible de lire la suite.",
  "items.untitled": "Sans titre",
  "items.sourceRemoved": "Un élément dont la source a été supprimée",
  "home.why":
    "Le pod n’a trouvé aucun espace où les ranger. Choisissez-leur un espace, puis importez-les à nouveau.",
  "reimport.title": "Modifications depuis le dernier import",
  "reimport.changed": "{n, plural, one {# modifié} other {# modifiés}}",
  "reimport.conflicts": "{n, plural, one {# conflit} other {# conflits}}",
  "reimport.missing":
    "{n, plural, one {# absent de la source} other {# absents de la source}}",
  "reimport.conflictWhat":
    "Modifié dans le pod et dans le fichier : votre version du pod a été conservée.",
  "reimport.missingWhat":
    "Conservé dans votre pod. Supprimez-le si vous avez retiré le fichier exprès.",
  "folders.door":
    "{n, plural, one {Comment son dossier a été traité} other {Comment ses # dossiers ont été traités}}",
  "folders.summary":
    "{notes, plural, one {# dossier a une note de dossier} other {# dossiers ont une note de dossier}} ; les autres dossiers sont devenus des étiquettes sur leurs notes.",
  "folders.items": "{n, plural, one {# élément} other {# éléments}}",
  "made.title": "Ce qu’il a créé",
  "made.total": "{n, plural, one {# fiche} other {# fiches}}",
  "made.kind": "{n} {noun}",
  "made.reused": "Déjà dans votre pod",
  "made.home": "Créer l’accueil de ce coffre",
  "made.home.opened": "Son accueil est en cours de création",
  "made.home.proposed":
    "La création de son accueil attend d’être examinée avant de démarrer",
  "made.home.draft":
    "La création de son accueil est un brouillon jusqu’à ce que vous l’acceptiez",
  "made.home.blocked": "Son accueil ne peut pas encore être créé",
  "made.home.blockedSkills": "Activez {skills} dans Outils, puis réessayez.",
  "made.home.notStarted": "La création de son accueil n’a pas démarré",
  "made.home.failed":
    "La création de son accueil n’a pas été lancée. Réessayez.",
  "made.home.open": "Ouvrir",
};

/** The Items section's translator, in the ambient catalog locale. */
export function importRunT() {
  return createT(ambientCatalogLocale(), { en, fr });
}
