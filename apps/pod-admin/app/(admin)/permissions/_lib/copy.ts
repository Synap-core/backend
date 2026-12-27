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
  "home.calibration": "To review",
  "home.rolesFailed": "Couldn’t read the roles.",
  "home.holdersFailed": "Couldn’t read who holds each role.",
  "home.peopleFailed": "Couldn’t read people’s roles.",
  "home.exceptionsFailed": "Couldn’t read the exceptions.",
  "home.limitsFailed": "Couldn’t read the limits",

  // The banner: the viewer's own Synap AI has no access yet.
  "banner.title": "Your Synap AI has no access yet",
  "banner.body": "Apps cannot act for you until it is connected.",
  "banner.connect": "Connect with Normal",
  "banner.customise": "Customise",
  "banner.connected": "Synap AI connected with Normal",
  "banner.failed": "Couldn’t connect Synap AI",

  // Roles.
  "roles.title": "Roles",
  "roles.filter.for": "For",
  "roles.filter.all": "People and agents",
  "roles.filter.agents": "Agents",
  "roles.filter.people": "People",
  "roles.search": "Search roles",
  "roles.group.builtIn": "Built-in, for agents",
  "roles.group.custom": "Custom",
  "roles.group.people": "For people",
  "roles.group.space": "In a space",
  "roles.noMatch": "No role matches.",
  "roles.customEmpty.title": "No custom role yet",
  "roles.customEmpty.body":
    "Start from a built-in role and change what it allows.",
  "roles.customEmpty.action": "Duplicate Normal",
  "roles.peopleReadOnly": "Change a person’s role in People.",

  // A role in a space: what it may do, changeable (the one table for answers).
  "people.title": "{role}, in a space",
  "people.line":
    "What a person with this seat may do in a space. AIs have their own roles:",
  "people.aiDoor": "Roles for agents",
  "people.where": "Where",
  "people.everySpace": "Every space",
  "people.records": "Records",
  "people.default": "Default",
  "people.changedBy": "Changed by {name}, {date}",
  "people.changedOn": "Changed on {date}",
  "people.backToDefault": "Back to default",
  "people.ownAnswer": "This space’s own answer",
  "people.backToEvery": "Back to what every space says",
  "people.asEvery": "As every space: {answer}",
  "people.locked": "Locked",
  "people.lockedBy": "Locked for every space by {name}. Ask them.",
  "people.lockedNoName":
    "Locked for every space. Ask the pod’s owner or an admin.",
  "people.lock": "Lock for every space",
  "people.unlock": "Unlock",
  "people.more": "More",
  "people.history": "History of changes",
  "people.history.empty": "Nothing has been changed yet.",
  "people.history.failed": "Couldn’t read the history.",
  "people.history.everySpace": "every space",
  "people.history.default": "the default",
  "people.history.row": "{place}: {before} → {after}",
  "people.history.lockedRow": "{place}: locked at {after}",
  "people.history.unlockedRow": "{place}: unlocked",
  "people.history.by": "{name}, {date}",
  "people.failed": "Couldn’t read what this role may do.",
  "people.changeFailed": "Not changed",
  "people.confirm.title": "{action}: {answer}, in every space?",
  "people.confirm.holds": "It holds in {names}.",
  "people.confirm.holdsNone": "It holds in no space you can open.",
  "people.confirm.notOpened":
    "{n, plural, one {And # more space you cannot open.} other {And # more spaces you cannot open.}}",
  "people.confirm.keeps": "{name} keeps its own answer: {answer}.",
  "people.confirm.change": "Change",
  "people.confirm.failed": "Couldn’t read where it would hold.",
  "people.ownerNeverLimited": "Never limited",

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
  "role.reapply":
    "{n, plural, one {Also update the agent that holds it} other {Also update the # agents that hold it}}",
  "role.reapplied":
    "{n, plural, one {Updated # agent} other {Updated # agents}}",
  "role.reapply.proposed":
    "{n, plural, one {# change sent for approval} other {# changes sent for approval}}",
  "role.reapply.notUpdated": "Not updated: {names}",
  "role.reapply.failed": "The role is saved, but its agents weren’t updated.",
  "role.atLeastOne": "A role allows at least one thing.",
  "role.levelAria": "{area} for {role}",
  "role.exceptions": "Writes",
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
  "home.calibration": "À revoir",
  "home.rolesFailed": "Impossible de lire les rôles.",
  "home.holdersFailed": "Impossible de lire qui détient chaque rôle.",
  "home.peopleFailed": "Impossible de lire les rôles des personnes.",
  "home.exceptionsFailed": "Impossible de lire les exceptions.",
  "home.limitsFailed": "Impossible de lire les limites",

  "banner.title": "Votre Synap AI n’a encore aucun accès",
  "banner.body":
    "Les apps ne peuvent pas agir pour vous tant qu’il n’est pas connecté.",
  "banner.connect": "Connecter avec Normal",
  "banner.customise": "Personnaliser",
  "banner.connected": "Synap AI connecté avec Normal",
  "banner.failed": "Impossible de connecter Synap AI",

  "roles.title": "Rôles",
  "roles.filter.for": "Pour",
  "roles.filter.all": "Personnes et agents",
  "roles.filter.agents": "Agents",
  "roles.filter.people": "Personnes",
  "roles.search": "Rechercher un rôle",
  "roles.group.builtIn": "Intégrés, pour les agents",
  "roles.group.custom": "Personnalisés",
  "roles.group.people": "Pour les personnes",
  "roles.group.space": "Dans un espace",
  "roles.noMatch": "Aucun rôle ne correspond.",
  "roles.customEmpty.title": "Aucun rôle personnalisé",
  "roles.customEmpty.body":
    "Partez d’un rôle intégré et changez ce qu’il permet.",
  "roles.customEmpty.action": "Dupliquer Normal",
  "roles.peopleReadOnly": "Modifiez le rôle d’une personne dans Personnes.",

  "people.title": "{role}, dans un espace",
  "people.line":
    "Ce qu’une personne avec ce siège peut faire dans un espace. Les IA ont leurs propres rôles :",
  "people.aiDoor": "Rôles des agents",
  "people.where": "Où",
  "people.everySpace": "Tous les espaces",
  "people.records": "Fiches",
  "people.default": "Par défaut",
  "people.changedBy": "Modifié par {name}, le {date}",
  "people.changedOn": "Modifié le {date}",
  "people.backToDefault": "Revenir au réglage par défaut",
  "people.ownAnswer": "Réponse propre à cet espace",
  "people.backToEvery": "Revenir à la réponse de tous les espaces",
  "people.asEvery": "Comme tous les espaces : {answer}",
  "people.locked": "Verrouillé",
  "people.lockedBy":
    "Verrouillé pour tous les espaces par {name}. Demandez-lui.",
  "people.lockedNoName":
    "Verrouillé pour tous les espaces. Demandez au propriétaire du pod ou à un administrateur.",
  "people.lock": "Verrouiller pour tous les espaces",
  "people.unlock": "Déverrouiller",
  "people.more": "Plus",
  "people.history": "Historique des modifications",
  "people.history.empty": "Rien n’a encore été modifié.",
  "people.history.failed": "Impossible de lire l’historique.",
  "people.history.everySpace": "tous les espaces",
  "people.history.default": "le réglage par défaut",
  "people.history.row": "{place} : {before} → {after}",
  "people.history.lockedRow": "{place} : verrouillé sur {after}",
  "people.history.unlockedRow": "{place} : déverrouillé",
  "people.history.by": "{name}, le {date}",
  "people.failed": "Impossible de lire ce que ce rôle peut faire.",
  "people.changeFailed": "Non modifié",
  "people.confirm.title": "{action} : {answer}, dans tous les espaces ?",
  "people.confirm.holds": "Cela s’applique dans {names}.",
  "people.confirm.holdsNone":
    "Cela ne s’applique dans aucun espace que vous pouvez ouvrir.",
  "people.confirm.notOpened":
    "{n, plural, one {Et # autre espace que vous ne pouvez pas ouvrir.} other {Et # autres espaces que vous ne pouvez pas ouvrir.}}",
  "people.confirm.keeps": "{name} garde sa propre réponse : {answer}.",
  "people.confirm.change": "Modifier",
  "people.confirm.failed": "Impossible de lire où cela s’appliquerait.",
  "people.ownerNeverLimited": "Jamais limité",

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
  "role.reapply":
    "{n, plural, one {Mettre aussi à jour l’agent qui le détient} other {Mettre aussi à jour les # agents qui le détiennent}}",
  "role.reapplied":
    "{n, plural, one {# agent mis à jour} other {# agents mis à jour}}",
  "role.reapply.proposed":
    "{n, plural, one {# changement envoyé pour approbation} other {# changements envoyés pour approbation}}",
  "role.reapply.notUpdated": "Non mis à jour : {names}",
  "role.reapply.failed":
    "Le rôle est enregistré, mais ses agents n’ont pas été mis à jour.",
  "role.atLeastOne": "Un rôle permet au moins une chose.",
  "role.levelAria": "{area} pour {role}",
  "role.exceptions": "Écritures",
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
