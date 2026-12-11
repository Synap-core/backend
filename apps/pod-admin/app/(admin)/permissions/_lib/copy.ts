/**
 * Permissions' words — its home (roles first), Roles and a role's page, as
 * catalogs (`@synap-core/types/i18n`): English is the source and the type.
 *
 * Not here, on purpose:
 *  - a role's name and line, and holder counts: `app/_lib/access/roles-copy.ts`
 *    (the same words wherever a role is drawn);
 *  - the area names: `app/_lib/access/copy.ts`; the level words and a
 *    person's role names: the vocabulary's;
 *  - the run modes (Asks first · Goes ahead · Never): the vocabulary's
 *    (`resolveActionRunModeLabel`);
 *  - the page names (Roles, Exceptions, Who can do what): the shell's nav
 *    catalog (`components/copy.ts`).
 *
 * DRAFT French ("vous"), awaiting the founder's review.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  // Home.
  "home.title": "Permissions",
  "home.whoCan": "Who can do what",
  "home.newRole": "New role",
  "home.agents": "Roles for agents",
  "home.people": "Roles for people",
  "home.people.inUse": "{n, plural, one {# in use} other {# in use}}",
  "home.allRoles": "All roles",
  "home.exceptions": "Exceptions",
  "home.allExceptions": "All exceptions",
  "home.limits": "Limits",
  "home.limits.count":
    "{n, plural, =0 {None set} one {# limit} other {# limits}}",
  "home.calibration": "Calibration",
  "home.rolesFailed": "Couldn’t read the roles.",
  "home.holdersFailed": "Couldn’t read who holds each role.",
  "home.peopleFailed": "Couldn’t read people’s roles.",
  "home.exceptionsFailed": "Couldn’t read the exceptions.",
  "home.limitsFailed": "Couldn’t read the limits",

  // The banner: the viewer's own Synap AI has no access yet.
  "banner.title": "Your Synap AI has no access yet",
  "banner.body": "Apps cannot act for you until it is connected.",
  "banner.connect": "Connect with Standard",
  "banner.customise": "Customise",
  "banner.connected": "Synap AI connected with Standard",
  "banner.failed": "Couldn’t connect Synap AI",

  // Roles.
  "roles.title": "Roles",
  "roles.filter.for": "For",
  "roles.filter.all": "All",
  "roles.filter.agents": "Agents",
  "roles.filter.people": "People",
  "roles.search": "Search roles",
  "roles.group.builtIn": "Built-in, for agents",
  "roles.group.custom": "Custom",
  "roles.group.people": "For people",
  "roles.col.role": "Role",
  "roles.col.heldBy": "Held by",
  "roles.aria": "Roles and what each allows in every area",
  "roles.noMatch": "No role matches.",
  "roles.customEmpty.title": "No custom role yet",
  "roles.customEmpty.body":
    "Start from a built-in role and change what it allows.",
  "roles.customEmpty.action": "Duplicate Standard",
  "roles.peopleReadOnly":
    "People’s roles come from their spaces. Change them in People.",

  // A role's page.
  "role.allows": "What it allows",
  "role.never": "Never",
  "role.holders": "Who holds it",
  "role.holders.empty": "No agent holds it yet. Give it from an agent’s page.",
  "role.holders.toAgents": "Open Agents",
  "role.holders.showAll": "Show all {n}",
  "role.duplicate": "Duplicate",
  "role.duplicated": "Duplicated as “{name}”",
  "role.copyName": "{name} (copy)",
  "role.archive": "Delete",
  "role.archived": "Role deleted",
  "role.archive.title": "Delete “{name}”?",
  "role.archive.body":
    "Agents and keys given this role keep what they were given: a role is copied when it is given.",
  "role.archive.confirm": "Delete",
  "role.cancel": "Cancel",
  "role.name": "Role name",
  "role.description": "What it is for",
  "role.description.placeholder": "One line, shown with the role",
  "role.saved": "Saved",
  "role.saveFailed": "Couldn’t save the role",
  "role.atLeastOne": "A role allows at least one thing.",
  "role.levelAria": "{area} for {role}",
  "role.exceptions": "Writes ask first unless an exception says otherwise",
  "role.exceptions.door": "Exceptions",
  "role.personalities":
    "Personalities change how an agent works, never what it may do",
  "role.personalities.door": "Personalities",
  "role.notFound.title": "No such role",
  "role.notFound.body": "It may have been deleted, or the link is wrong.",
  "role.failed": "Couldn’t read this role.",
  "role.createFailed": "Couldn’t create the role",
  "role.fixed": "Built-in roles are fixed: duplicate one to change it.",
  "role.capped": "Capped by {name}",
} as const;

export const fr: Catalog<typeof en> = {
  "home.title": "Autorisations",
  "home.whoCan": "Qui peut faire quoi",
  "home.newRole": "Nouveau rôle",
  "home.agents": "Rôles des agents",
  "home.people": "Rôles des personnes",
  "home.people.inUse": "{n, plural, one {# utilisé} other {# utilisés}}",
  "home.allRoles": "Tous les rôles",
  "home.exceptions": "Exceptions",
  "home.allExceptions": "Toutes les exceptions",
  "home.limits": "Limites",
  "home.limits.count":
    "{n, plural, =0 {Aucune} one {# limite} other {# limites}}",
  "home.calibration": "Calibrage",
  "home.rolesFailed": "Impossible de lire les rôles.",
  "home.holdersFailed": "Impossible de lire qui détient chaque rôle.",
  "home.peopleFailed": "Impossible de lire les rôles des personnes.",
  "home.exceptionsFailed": "Impossible de lire les exceptions.",
  "home.limitsFailed": "Impossible de lire les limites",

  "banner.title": "Votre Synap AI n’a encore aucun accès",
  "banner.body":
    "Les apps ne peuvent pas agir pour vous tant qu’il n’est pas connecté.",
  "banner.connect": "Connecter avec Standard",
  "banner.customise": "Personnaliser",
  "banner.connected": "Synap AI connecté avec Standard",
  "banner.failed": "Impossible de connecter Synap AI",

  "roles.title": "Rôles",
  "roles.filter.for": "Pour",
  "roles.filter.all": "Tous",
  "roles.filter.agents": "Agents",
  "roles.filter.people": "Personnes",
  "roles.search": "Rechercher un rôle",
  "roles.group.builtIn": "Intégrés, pour les agents",
  "roles.group.custom": "Personnalisés",
  "roles.group.people": "Pour les personnes",
  "roles.col.role": "Rôle",
  "roles.col.heldBy": "Détenu par",
  "roles.aria": "Les rôles et ce que chacun permet dans chaque domaine",
  "roles.noMatch": "Aucun rôle ne correspond.",
  "roles.customEmpty.title": "Aucun rôle personnalisé",
  "roles.customEmpty.body":
    "Partez d’un rôle intégré et changez ce qu’il permet.",
  "roles.customEmpty.action": "Dupliquer Standard",
  "roles.peopleReadOnly":
    "Les rôles des personnes viennent de leurs espaces. Modifiez-les dans Personnes.",

  "role.allows": "Ce qu’il permet",
  "role.never": "Jamais",
  "role.holders": "Qui le détient",
  "role.holders.empty":
    "Aucun agent ne le détient encore. Donnez-le depuis la page d’un agent.",
  "role.holders.toAgents": "Ouvrir Agents",
  "role.holders.showAll": "Afficher les {n}",
  "role.duplicate": "Dupliquer",
  "role.duplicated": "Dupliqué en « {name} »",
  "role.copyName": "{name} (copie)",
  "role.archive": "Supprimer",
  "role.archived": "Rôle supprimé",
  "role.archive.title": "Supprimer « {name} » ?",
  "role.archive.body":
    "Les agents et les clés qui ont reçu ce rôle gardent ce qu’ils ont reçu : un rôle est copié quand il est donné.",
  "role.archive.confirm": "Supprimer",
  "role.cancel": "Annuler",
  "role.name": "Nom du rôle",
  "role.description": "À quoi il sert",
  "role.description.placeholder": "Une ligne, affichée avec le rôle",
  "role.saved": "Enregistré",
  "role.saveFailed": "Impossible d’enregistrer le rôle",
  "role.atLeastOne": "Un rôle permet au moins une chose.",
  "role.levelAria": "{area} pour {role}",
  "role.exceptions":
    "Les écritures demandent d’abord, sauf si une exception dit autrement",
  "role.exceptions.door": "Exceptions",
  "role.personalities":
    "Les personnalités changent la façon dont un agent travaille, jamais ce qu’il peut faire",
  "role.personalities.door": "Personnalités",
  "role.notFound.title": "Rôle introuvable",
  "role.notFound.body": "Il a peut-être été supprimé, ou le lien est erroné.",
  "role.failed": "Impossible de lire ce rôle.",
  "role.createFailed": "Impossible de créer le rôle",
  "role.fixed":
    "Les rôles intégrés sont fixes : dupliquez-en un pour le changer.",
  "role.capped": "Limité par {name}",
};

export const PERMISSIONS_CATALOGS = { en, fr };
