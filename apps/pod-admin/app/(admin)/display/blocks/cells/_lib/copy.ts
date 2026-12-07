/**
 * Display › Cells words (`/display/cells`), as catalogs
 * (`@synap-core/types/i18n`): English is the source and the type. DRAFT
 * French ("vous"), awaiting the founder's review. "Retire" is the
 * vocabulary's (`resolveActionLabel`), not here.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "cells.title": "Cells",
  "cells.hint": "What draws each block of a board, a view or a page",
  "cells.noDescription": "No description.",
  "cells.filter.origin": "Origin",
  "cells.filter.anyOrigin": "Any origin",
  "cells.origin.built-in": "Built-in",
  "cells.origin.custom": "Custom",
  "cells.space.pod": "Every space",
  "cells.space.one": "One space",
  "cells.space.unread": "Space not read",
  "cells.used": "Used by {names}",
  "cells.used.more": "Used by {names} and {more} more",
  "cells.unused": "Not used",
  "cells.mark.used": "In use",
  "cells.unused.partial": "Not used where it could be checked",
  "cells.empty": "No cells on this pod.",
  "cells.noMatch": "No cell matches these filters.",
  "cells.custom.failed":
    "Couldn’t read this pod’s custom cells. Built-in cells are listed.",
  "cells.custom.failed.only": "Couldn’t read this pod’s custom cells.",
  "cells.usage.failed": "Couldn’t read where cells are used.",
  "cells.retire.title": "Retire {name}?",
  "cells.retire.consequence":
    "Boards, views and pages that use it say the cell is unavailable in its place. Nothing else changes, and it stays on the pod, retired.",
  "cells.retire.done": "{name} was retired.",
  "cells.retire.failed": "Couldn’t retire {name}. Nothing changed.",
  "cells.view.preview": "Preview",
  "cells.view.code": "Code",
  "cells.tab.settings": "Settings",
  "cells.tab.props": "Props & reads",
  "cells.tab.usedBy": "Used by",
  "cells.settings.about": "About",
  "cells.settings.origin": "Origin",
  "cells.settings.space": "Lives in",
  "cells.settings.key": "Key",
  "cells.props.reads": "What it may read",
  "cells.props.writes": "What it may change",
  "cells.props.props": "Settings it takes",
  "cells.props.none": "None",
  "cells.props.failed": "Couldn’t read this cell.",
  "cells.apply.title": "Apply to a kind",
  "cells.apply.open": "Apply to a kind…",
  "cells.apply.hint": "It will draw the {part} of the kind you choose.",
  "cells.apply.kindsFailed": "Couldn’t read the pod’s kinds.",
  "cells.code.none": "No source to show here: the app draws this cell.",
  "cells.menu.openPage": "Open its own page",
} as const;

export const fr: Catalog<typeof en> = {
  "cells.title": "Cellules",
  "cells.hint":
    "Ce qui dessine chaque bloc d’un tableau, d’une vue ou d’une page",
  "cells.noDescription": "Pas de description.",
  "cells.filter.origin": "Origine",
  "cells.filter.anyOrigin": "Toute origine",
  "cells.origin.built-in": "Intégrée",
  "cells.origin.custom": "Sur mesure",
  "cells.space.pod": "Tous les espaces",
  "cells.space.one": "Un espace",
  "cells.space.unread": "Espace non lu",
  "cells.used": "Utilisée par {names}",
  "cells.used.more": "Utilisée par {names} et {more} autres",
  "cells.unused": "Inutilisée",
  "cells.mark.used": "Utilisée",
  "cells.unused.partial": "Inutilisée là où on a pu vérifier",
  "cells.empty": "Aucune cellule sur ce pod.",
  "cells.noMatch": "Aucune cellule ne correspond à ces filtres.",
  "cells.custom.failed":
    "Impossible de lire les cellules sur mesure de ce pod. Les cellules intégrées sont listées.",
  "cells.custom.failed.only":
    "Impossible de lire les cellules sur mesure de ce pod.",
  "cells.usage.failed": "Impossible de lire où les cellules sont utilisées.",
  "cells.retire.title": "Retirer {name} ?",
  "cells.retire.consequence":
    "Les tableaux, vues et pages qui l’utilisent indiquent à sa place que la cellule est indisponible. Rien d’autre ne change, et elle reste sur le pod, retirée.",
  "cells.retire.done": "{name} a été retirée.",
  "cells.retire.failed": "Impossible de retirer {name}. Rien n’a changé.",
  "cells.view.preview": "Aperçu",
  "cells.view.code": "Code",
  "cells.tab.settings": "Réglages",
  "cells.tab.props": "Propriétés et lectures",
  "cells.tab.usedBy": "Utilisée par",
  "cells.settings.about": "À propos",
  "cells.settings.origin": "Origine",
  "cells.settings.space": "Se trouve dans",
  "cells.settings.key": "Clé",
  "cells.props.reads": "Ce qu’elle peut lire",
  "cells.props.writes": "Ce qu’elle peut modifier",
  "cells.props.props": "Réglages qu’elle accepte",
  "cells.props.none": "Aucun",
  "cells.props.failed": "Impossible de lire cette cellule.",
  "cells.apply.title": "Appliquer à un type",
  "cells.apply.open": "Appliquer à un type…",
  "cells.apply.hint": "Elle dessinera la partie {part} du type choisi.",
  "cells.apply.kindsFailed": "Impossible de lire les types du pod.",
  "cells.code.none":
    "Aucune source à montrer ici : l’app dessine cette cellule.",
  "cells.menu.openPage": "Ouvrir sa propre page",
};

export const CATALOGS = { en, fr };
