/**
 * Display › Views and boards: its words, as catalogs
 * (`@synap-core/types/i18n`). English is the source and the type. DRAFT
 * French ("vous"), awaiting the founder's review.
 */
import {
  ambientCatalogLocale,
  createT,
  type Catalog,
} from "@synap-core/types/i18n";

export const en = {
  "tab.label": "Views and boards",
  search: "Search views and boards",
  "filter.space": "Space",
  "filter.space.all": "All spaces",
  "filter.space.podWide": "Pod-wide only",
  "filter.type": "Type",
  "filter.type.all": "All types",
  "filter.drawn": "Drawn here",
  "filter.drawn.all": "Drawn or not",
  "filter.drawn.yes": "Drawn here",
  "filter.drawn.no": "Opens in the app",
  "list.title": "Views and boards",
  "list.failed":
    "Couldn't read the views. The pod did not answer. Your views are not gone, and nothing was changed.",
  "list.empty":
    "No views yet. Views are made in your apps: a board, a table, a bento. Each one shows here, to rename or delete.",
  "list.emptyFiltered": "No views match these filters.",
  "notice.undrawn":
    "{n, plural, one {# view opens} other {# views open}} in the app: this console does not draw its layout yet ({layouts}).",
  "notice.more": "{n} more",
  "notice.statusFailed":
    "Couldn't check which layouts this console draws, so no view is marked.",
  "notice.retry": "Try again",
  "attention.title":
    "{n, plural, one {# view opens} other {# views open}} only in the app",
  "attention.body": "This console does not draw their layout yet.",
  "attention.action": "See them",
  "row.untitled": "Untitled view",
  "row.podWide": "Pod-wide",
  "row.changed": "changed {when}",
  "mark.drawn": "Drawn here",
  "mark.app": "Opens in the app",
  "action.open": "Open",
  "action.more": "More for {name}",
  "action.rename": "Rename",
  "action.delete": "Delete",
  "rename.title": "Rename {name}",
  "rename.label": "Name",
  "rename.submit": "Rename",
  "rename.failed": "That view wasn't renamed",
  "rename.done": "Renamed to {name}",
  "delete.title": "Delete {name}?",
  "delete.consequence":
    "This deletes the view for everyone who uses it, with its saved layout. The records it shows are not deleted. This cannot be undone.",
  "delete.confirm": "Delete view",
  "delete.failed": "That view wasn't deleted",
  "delete.done": "{name} deleted",
} as const;

export const fr: Catalog<typeof en> = {
  "tab.label": "Vues et tableaux",
  search: "Rechercher des vues et tableaux",
  "filter.space": "Espace",
  "filter.space.all": "Tous les espaces",
  "filter.space.podWide": "Tout le pod seulement",
  "filter.type": "Type",
  "filter.type.all": "Tous les types",
  "filter.drawn": "Affichée ici",
  "filter.drawn.all": "Affichée ou non",
  "filter.drawn.yes": "Affichée ici",
  "filter.drawn.no": "S’ouvre dans l’app",
  "list.title": "Vues et tableaux",
  "list.failed":
    "Impossible de lire les vues. Le pod n’a pas répondu. Vos vues ne sont pas perdues, et rien n’a été modifié.",
  "list.empty":
    "Aucune vue pour l’instant. Les vues se créent dans vos apps : un tableau, une table, un bento. Chacune s’affiche ici, pour la renommer ou la supprimer.",
  "list.emptyFiltered": "Aucune vue ne correspond à ces filtres.",
  "notice.undrawn":
    "{n, plural, one {# vue s’ouvre} other {# vues s’ouvrent}} dans l’app : cette console n’affiche pas encore leur mise en page ({layouts}).",
  "notice.more": "{n} de plus",
  "notice.statusFailed":
    "Impossible de vérifier quelles mises en page cette console affiche : aucune vue n’est marquée.",
  "notice.retry": "Réessayer",
  "attention.title":
    "{n, plural, one {# vue ne s’ouvre} other {# vues ne s’ouvrent}} que dans l’app",
  "attention.body":
    "Cette console n’affiche pas encore leur mise en page.",
  "attention.action": "Les voir",
  "row.untitled": "Vue sans titre",
  "row.podWide": "Tout le pod",
  "row.changed": "modifiée {when}",
  "mark.drawn": "Affichée ici",
  "mark.app": "S’ouvre dans l’app",
  "action.open": "Ouvrir",
  "action.more": "Plus pour {name}",
  "action.rename": "Renommer",
  "action.delete": "Supprimer",
  "rename.title": "Renommer {name}",
  "rename.label": "Nom",
  "rename.submit": "Renommer",
  "rename.failed": "Cette vue n’a pas été renommée",
  "rename.done": "Renommée en {name}",
  "delete.title": "Supprimer {name} ?",
  "delete.consequence":
    "Cela supprime la vue pour tous ceux qui l’utilisent, avec sa mise en page enregistrée. Les fiches qu’elle montre ne sont pas supprimées. Action irréversible.",
  "delete.confirm": "Supprimer la vue",
  "delete.failed": "Cette vue n’a pas été supprimée",
  "delete.done": "{name} supprimée",
};

/** The views tab's translator, in the ambient catalog locale. */
export function viewsT() {
  return createT(ambientCatalogLocale(), { en, fr });
}
