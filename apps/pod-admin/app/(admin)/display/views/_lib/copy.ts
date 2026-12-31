/**
 * Views and boards: its words, as catalogs
 * (`@synap-core/types/i18n`). English is the source and the type. DRAFT
 * French ("vous"), awaiting the founder's review.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "filter.type": "Type",
  "filter.type.all": "All types",
  "filter.drawn": "Shown here",
  "filter.drawn.all": "Shown or not",
  "filter.drawn.yes": "Shown here",
  "filter.drawn.no": "Can't show here",
  "list.title": "Views",
  "list.failed":
    "Couldn't read the views. No answer came back. Your views are not gone, and nothing was changed.",
  "list.empty":
    "No views yet. Views are made in your apps: a board, a table, a calendar, a whiteboard. Each one shows here, to rename or delete.",
  "list.emptyFiltered": "No views match these filters.",
  "list.empty.member":
    "No views yet. Views are made in your apps: a board, a table, a calendar, a whiteboard. The ones you can open show here.",
  "list.capped": "Only the {n} views changed most recently are listed here.",
  "notice.undrawn":
    "{n, plural, one {# view can't} other {# views can't}} be shown here yet.",
  "notice.statusFailed":
    "Couldn't check which layouts this console draws, so no view is marked.",
  "notice.retry": "Try again",
  "row.untitled": "Untitled view",
  "row.podWide": "Everywhere",
  "row.changed": "changed {when}",
  "mark.app": "Can't show here",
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
  "filter.type": "Type",
  "filter.type.all": "Tous les types",
  "filter.drawn": "Affichage",
  "filter.drawn.all": "Affichée ou non",
  "filter.drawn.yes": "Affichée ici",
  "filter.drawn.no": "Non affichable ici",
  "list.title": "Vues",
  "list.failed":
    "Impossible de lire les vues. Aucune réponse. Vos vues ne sont pas perdues, et rien n’a été modifié.",
  "list.empty":
    "Aucune vue pour l’instant. Les vues se créent dans vos applications : un tableau, une table, un calendrier, un tableau blanc. Chacune s’affiche ici, pour la renommer ou la supprimer.",
  "list.emptyFiltered": "Aucune vue ne correspond à ces filtres.",
  "list.empty.member":
    "Aucune vue pour l’instant. Les vues se créent dans vos applications : un tableau, une table, un calendrier, un tableau blanc. Celles que vous pouvez ouvrir s’affichent ici.",
  "list.capped":
    "Seules les {n} vues modifiées le plus récemment sont listées ici.",
  "notice.undrawn":
    "{n, plural, one {# vue ne peut pas être affichée} other {# vues ne peuvent pas être affichées}} ici pour l’instant.",
  "notice.statusFailed":
    "Impossible de vérifier quelles mises en page cette console affiche : aucune vue n’est marquée.",
  "notice.retry": "Réessayer",
  "row.untitled": "Vue sans titre",
  "row.podWide": "Partout",
  "row.changed": "modifiée {when}",
  "mark.app": "Non affichable ici",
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

export const CATALOGS = { en, fr };
