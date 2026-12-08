/**
 * The kinds pages' words (`/kinds` and a kind's page, `/kinds/[slug]`), as
 * catalogs (`@synap-core/types/i18n`): English is the source and the type.
 * DRAFT French ("vous"), awaiting the founder's review. Status, field and
 * type words come from the vocabulary, never from here.
 */
import {
  ambientCatalogLocale,
  createT,
  type Catalog,
} from "@synap-core/types/i18n";

export const en = {
  "exit.edit": "Edit kinds in app",
  "tidy.title": "Needs tidying",
  "tidy.failed": "Couldn't check what needs tidying.",
  "tidy.hint":
    "{n, plural, one {# thing worth a look} other {# things worth a look}}",
  "tidy.showAll": "Show all {n}",
  "action.openApp": "Open in app",
  "action.openReview": "Open in Review",
  "action.retire": "Retire",
  // The grid
  "search.aria": "Search kinds",
  "search.placeholder": "Search kinds",
  "filter.scope": "Where",
  "filter.all": "All",
  "view.aria": "Show kinds as",
  "view.gallery": "Cards",
  "view.map": "Map",
  "card.records": "{n, plural, one {# record} other {# records}}",
  "card.role": "Role",
  "card.noLifecycle": "No lifecycle",
  "card.notLinked": "Linked to no other kind",
  "card.spaces":
    "{n, plural, =0 {In no space yet} one {Used in # space} other {Used in # spaces}}",
  "card.processes": "{n, plural, one {# process} other {# processes}}",
  "card.more": "+{n} more",
  "grid.failed": "Couldn’t load the pod’s kinds.",
  "grid.none": "This pod has no kinds yet.",
  "grid.noneHere": "No kind matches.",
  "grid.overviewFailed":
    "Lifecycles, links and spaces couldn’t be read; the cards show names and counts only.",
  // A kind's page
  "page.notFound": "This kind isn’t on this pod.",
  "page.notFoundHint": "It may have been retired or renamed.",
  "page.failed": "Couldn’t load this kind.",
  "page.records": "{n, plural, one {# record} other {# records}}",
  "page.spaces":
    "{n, plural, =0 {in no space yet} one {used in # space} other {used in # spaces}}",
  "section.records": "Records",
  "records.showAll": "Show all {n}",
  "records.none":
    "No record is of this kind yet. Records are made in the app or by agents.",
  "records.failed": "Couldn’t load its records.",
  "records.untitled": "Untitled",
  "records.where": "{space} · added {when}",
  "records.podWide": "Pod-wide",
  "records.role":
    "A role is worn by records of other kinds; they are listed on those kinds.",
  "section.fields": "Fields",
  "fields.none": "This kind declares no fields.",
  "fields.required": "Required",
  "fields.lifecycle": "Lifecycle",
  "section.lifecycle": "Lifecycle",
  "lifecycle.none":
    "No lifecycle declared: records of this kind have no status to move through.",
  "lifecycle.failed": "Couldn’t read its lifecycle.",
  "section.links": "Links",
  "links.none": "Not linked to another kind.",
  "links.failed": "Couldn’t read its links, spaces and processes.",
  "link.out": "points to",
  "link.in": "pointed to from",
  "section.processes": "Processes that work it",
  "processes.none": "No process works this kind yet.",
  "section.spaces": "Spaces",
  "spaces.none": "No space holds a record of this kind yet.",
} as const;

export const fr: Catalog<typeof en> = {
  "exit.edit": "Modifier les types dans l’app",
  "tidy.title": "À ranger",
  "tidy.failed": "Impossible de vérifier ce qui est à ranger.",
  "tidy.hint":
    "{n, plural, one {# élément à regarder} other {# éléments à regarder}}",
  "tidy.showAll": "Tout afficher ({n})",
  "action.openApp": "Ouvrir dans l’app",
  "action.openReview": "Ouvrir dans Demandes",
  "action.retire": "Retirer",
  "search.aria": "Rechercher un type",
  "search.placeholder": "Rechercher un type",
  "filter.scope": "Où",
  "filter.all": "Tous",
  "view.aria": "Afficher les types en",
  "view.gallery": "Cartes",
  "view.map": "Carte",
  "card.records": "{n, plural, one {# fiche} other {# fiches}}",
  "card.role": "Rôle",
  "card.noLifecycle": "Sans cycle de vie",
  "card.notLinked": "Relié à aucun autre type",
  "card.spaces":
    "{n, plural, =0 {Dans aucun espace pour l’instant} one {Utilisé dans # espace} other {Utilisé dans # espaces}}",
  "card.processes": "{n, plural, one {# processus} other {# processus}}",
  "card.more": "+{n} de plus",
  "grid.failed": "Impossible de charger les types du pod.",
  "grid.none": "Ce pod n’a encore aucun type.",
  "grid.noneHere": "Aucun type ne correspond.",
  "grid.overviewFailed":
    "Impossible de lire les cycles de vie, les liens et les espaces ; les cartes n’affichent que les noms et les nombres.",
  "page.notFound": "Ce type n’est pas sur ce pod.",
  "page.notFoundHint": "Il a peut-être été retiré ou renommé.",
  "page.failed": "Impossible de charger ce type.",
  "page.records": "{n, plural, one {# fiche} other {# fiches}}",
  "page.spaces":
    "{n, plural, =0 {dans aucun espace pour l’instant} one {utilisé dans # espace} other {utilisé dans # espaces}}",
  "section.records": "Fiches",
  "records.showAll": "Tout afficher ({n})",
  "records.none":
    "Aucune fiche de ce type pour l’instant. Les fiches se créent dans l’app ou par des agents.",
  "records.failed": "Impossible de charger ses fiches.",
  "records.untitled": "Sans titre",
  "records.where": "{space} · ajoutée {when}",
  "records.podWide": "Tout le pod",
  "records.role":
    "Un rôle est porté par des fiches d’autres types ; elles figurent sur ces types.",
  "section.fields": "Champs",
  "fields.none": "Ce type ne déclare aucun champ.",
  "fields.required": "Obligatoire",
  "fields.lifecycle": "Cycle de vie",
  "section.lifecycle": "Cycle de vie",
  "lifecycle.none":
    "Aucun cycle de vie déclaré : les fiches de ce type n’ont pas de statut à parcourir.",
  "lifecycle.failed": "Impossible de lire son cycle de vie.",
  "section.links": "Liens",
  "links.none": "Relié à aucun autre type.",
  "links.failed": "Impossible de lire ses liens, ses espaces et ses processus.",
  "link.out": "pointe vers",
  "link.in": "pointé depuis",
  "section.processes": "Processus qui le font avancer",
  "processes.none": "Aucun processus ne fait encore avancer ce type.",
  "section.spaces": "Espaces",
  "spaces.none": "Aucun espace ne contient encore de fiche de ce type.",
};

export const KINDS_CATALOGS = { en, fr };

/** The kinds page's translator, in the ambient catalog locale. */
export function kindsT() {
  return createT(ambientCatalogLocale(), KINDS_CATALOGS);
}
