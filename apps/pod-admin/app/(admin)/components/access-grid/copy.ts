/**
 * "Who can do what" — the words of the global Access page (Access in pod
 * admin P4, design 8a6437cb §4, variant 4A), as catalogs
 * (`@synap-core/types/i18n`): English is the source and the type.
 *
 * Not here, on purpose:
 *  - the area names and the access state chips: `app/_lib/access/copy.ts`
 *    (one set with the panel and the dialog);
 *  - the level words (None · See · Change · Full): the vocabulary's
 *    (`resolveAccessLevelLabel`), one set everywhere;
 *  - the People and Connected apps group words: the vocabulary's nouns (`kindWord`);
 *  - holder, key, app and space names: content, shown as written.
 *
 * DRAFT French ("vous"), awaiting the founder's review.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "page.title": "Who can do what",
  "page.description":
    "Every agent, computer, device, key, app and person, and what each can see and change in your pod.",

  // The view switch and the one filter row.
  "view.label": "View",
  "view.grid": "Grid",
  "view.whoCan": "Who can…",
  "filter.type": "Type",
  "filter.anyType": "All",
  "filter.space": "Space",
  "filter.anySpace": "All",

  "group.label": "Group by",
  "group.role": "Role",

  // Grouped by role.
  "role.none": "No role",
  "role.podMember": "Member",
  "role.ofPod": "{role} of the pod",

  // Holder types: the groups and the Type chip's values.
  "kind.computer": "Computers",
  "kind.agent": "Agents",
  "kind.device": "Devices",
  "kind.key": "Keys",

  // The grid.
  "grid.aria": "Who can do what: every holder against every area",
  "grid.corner": "Who",
  "grid.cell": "{holder}, {area}: {level}",
  "grid.cell.partial": "{holder}, {area}: {level}, only some",
  "grid.cell.held": "{holder}, {area}: {level}, held by {source}",
  "grid.cell.unread": "{holder}, {area}: couldn’t read",
  "grid.ended": "Ended",
  "grid.role.aria": "Roles and what each allows in every area",
  "grid.differs.customised": "customised",
  "grid.differs.narrowed": "narrowed",
  "grid.cell.differs": "{cell}, {state} from its role",
  "grid.hosted": "on {computer}",
  "grid.capped": "Capped by {name}",

  // States.
  "state.loading": "Reading who can do what",
  "state.failed": "Couldn’t read who can do what.",
  "state.retry": "Try again",
  "state.noMatch": "No one matches this filter.",
  "state.clear": "Show everyone",

  // The Why drawer (a cell).
  "why.inSpace": "{area}, in {space}",
  "why.level": "Level",
  "why.where": "Where",
  "why.from": "From",
  "why.heldBy": "Held by",
  "why.wanted": "Its own allows {level}.",
  "why.partial":
    "Only some of {area}: some kinds or families are below this level.",
  "why.nothing": "Nothing gives it any of {area}.",
  "why.ended": "Its access ended: it can do nothing.",
  "why.unread": "Couldn’t read this area for it.",
  "why.change": "Change",
  "why.open": "Open {name}",
  "why.app": "An app’s access is changed on its page.",
  "why.whoMay": "Only its owner or a pod admin can change this.",

  // Who can … ?
  "who.label": "Who can",
  "who.level": "Level",
  "who.area": "Area",
  "who.count": "{n, plural, =0 {No one can} one {# can} other {# can}}",
  "who.none": "No one reaches {level} in {area}.",
  "who.partial": "only some",
  "who.from": "from",
} as const;

export const fr: Catalog<typeof en> = {
  "page.title": "Qui peut faire quoi",
  "page.description":
    "Chaque agent, ordinateur, appareil, clé, app et personne, et ce que chacun peut voir et modifier dans votre pod.",

  "view.label": "Vue",
  "view.grid": "Grille",
  "view.whoCan": "Qui peut…",
  "filter.type": "Type",
  "filter.anyType": "Tous",
  "filter.space": "Espace",
  "filter.anySpace": "Tous",

  "group.label": "Grouper par",
  "group.role": "Rôle",

  "role.none": "Sans rôle",
  "role.podMember": "Membre",
  "role.ofPod": "{role} du pod",

  "kind.computer": "Ordinateurs",
  "kind.agent": "Agents",
  "kind.device": "Appareils",
  "kind.key": "Clés",

  "grid.aria": "Qui peut faire quoi : chaque détenteur face à chaque domaine",
  "grid.corner": "Qui",
  "grid.cell": "{holder}, {area} : {level}",
  "grid.cell.partial": "{holder}, {area} : {level}, en partie",
  "grid.cell.held": "{holder}, {area} : {level}, retenu par {source}",
  "grid.cell.unread": "{holder}, {area} : lecture impossible",
  "grid.ended": "Terminé",
  "grid.role.aria": "Les rôles et ce que chacun permet dans chaque domaine",
  "grid.differs.customised": "personnalisé",
  "grid.differs.narrowed": "restreint",
  "grid.cell.differs": "{cell}, {state} par rapport à son rôle",
  "grid.hosted": "sur {computer}",
  "grid.capped": "Limité par {name}",

  "state.loading": "Lecture de qui peut faire quoi",
  "state.failed": "Impossible de lire qui peut faire quoi.",
  "state.retry": "Réessayer",
  "state.noMatch": "Personne ne correspond à ce filtre.",
  "state.clear": "Afficher tout le monde",

  "why.inSpace": "{area}, dans {space}",
  "why.level": "Niveau",
  "why.where": "Où",
  "why.from": "Via",
  "why.heldBy": "Retenu par",
  "why.wanted": "Le sien permet {level}.",
  "why.partial":
    "Seulement une partie de {area} : certains types ou familles sont en dessous de ce niveau.",
  "why.nothing": "Rien ne lui donne accès à {area}.",
  "why.ended": "Son accès a pris fin : il ne peut rien faire.",
  "why.unread": "Impossible de lire ce domaine pour lui.",
  "why.change": "Modifier",
  "why.open": "Ouvrir {name}",
  "why.app": "L’accès d’une app se modifie sur sa page.",
  "why.whoMay": "Seul son propriétaire ou un admin du pod peut modifier cela.",

  "who.label": "Qui peut",
  "who.level": "Niveau",
  "who.area": "Domaine",
  "who.count":
    "{n, plural, =0 {Personne ne peut} one {# peut} other {# peuvent}}",
  "who.none": "Personne n’atteint {level} dans {area}.",
  "who.partial": "en partie",
  "who.from": "via",
};

export const WHO_CAN_CATALOGS = { en, fr };
