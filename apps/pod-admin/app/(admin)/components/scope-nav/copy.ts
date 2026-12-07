/**
 * The words of a space's or a project's own sidebar (plan c3968cb8 §4), as
 * catalogs (`@synap-core/types/i18n`): English is the source and the type.
 * Kind names are NOT here: they come from the vocabulary door through
 * `spaceNav`. DRAFT French ("vous"), awaiting the founder's review.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "scope.back": "Your pod",
  "scope.back.aria": "Back to your pod",
  "scope.nav.workspace": "Space menu",
  "scope.nav.project": "Project menu",
  "scope.open.aria": "Open the menu",
  "scope.row.home": "Home",
  "scope.row.settings": "Settings",
  "scope.row.addKind": "Add a kind to this space",
  "scope.addKind.hint": "This space holds no kind yet.",
  "scope.group.processes": "Processes",
  "scope.group.views": "Views",
  "scope.group.goals": "Goals",
  "scope.group.spaces": "Spaces",
  "scope.group.chats": "Chats",
  "scope.showAll": "Show all",
  "scope.showMore": "{n, plural, one {Show # more} other {Show # more}}",
  "scope.showLess": "Show less",
  "scope.loading": "Loading the menu",
  "scope.failed.workspace": "This space’s menu could not load.",
  "scope.failed.project": "This project’s menu could not load.",
  "scope.notFound.workspace":
    "This space no longer exists, or you cannot see it.",
  "scope.notFound.project":
    "This project no longer exists, or you cannot see it.",
  "scope.partial": "Part of this menu could not load.",
  "scope.retry": "Retry",
} as const;

export const fr: Catalog<typeof en> = {
  "scope.back": "Votre pod",
  "scope.back.aria": "Revenir à votre pod",
  "scope.nav.workspace": "Menu de l’espace",
  "scope.nav.project": "Menu du projet",
  "scope.open.aria": "Ouvrir le menu",
  "scope.row.home": "Accueil",
  "scope.row.settings": "Réglages",
  "scope.row.addKind": "Ajoutez un type à cet espace",
  "scope.addKind.hint": "Cet espace ne contient encore aucun type.",
  "scope.group.processes": "Processus",
  "scope.group.views": "Vues",
  "scope.group.goals": "Objectifs",
  "scope.group.spaces": "Espaces",
  "scope.group.chats": "Discussions",
  "scope.showAll": "Tout afficher",
  "scope.showMore":
    "{n, plural, one {Afficher # de plus} other {Afficher # de plus}}",
  "scope.showLess": "Afficher moins",
  "scope.loading": "Chargement du menu",
  "scope.failed.workspace": "Le menu de cet espace n’a pas pu se charger.",
  "scope.failed.project": "Le menu de ce projet n’a pas pu se charger.",
  "scope.notFound.workspace":
    "Cet espace n’existe plus, ou vous ne pouvez pas le voir.",
  "scope.notFound.project":
    "Ce projet n’existe plus, ou vous ne pouvez pas le voir.",
  "scope.partial": "Une partie de ce menu n’a pas pu se charger.",
  "scope.retry": "Réessayer",
};

export const SCOPE_NAV_CATALOGS = { en, fr };
