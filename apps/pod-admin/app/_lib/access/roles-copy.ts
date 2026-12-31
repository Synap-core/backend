/**
 * Roles' words — what a role is called and allows, wherever a role is drawn
 * (Permissions' home, Roles, a role's page, an agent's role chip), as catalogs
 * (`@synap-core/types/i18n`): English is the source and the type.
 *
 * The built-in roles are the pod's presets (`GRANT_PRESETS`); their names
 * here are the product's words for them, keyed by preset id (founder, 10–11
 * Dec 2026: "AI — read & propose" was called Standard; 19 Dec 2026: Normal). A custom role's name
 * is content, shown as written.
 *
 * Not here, on purpose: the area names (`copy.ts` `access.area.*`), the level
 * words (None · See · Change · Full, the vocabulary's) and a person's role
 * names (Owner · Admin · Editor · Viewer, `resolveMemberRoleLabel`).
 *
 * DRAFT French ("vous"), awaiting the founder's review.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  // Built-in roles: name and one line of what each allows.
  "role.preset.agent-read-propose.name": "Normal",
  "role.preset.agent-read-propose.line":
    "Reads everything and changes things, deletes with Undo. Never purges or approves.",
  "role.preset.agent-read-suggest.name": "Read & suggest",
  "role.preset.agent-read-suggest.line":
    "Reads everything and suggests changes, each one waiting for your approval.",
  "role.preset.read-only-site.name": "Read-only site",
  "role.preset.read-only-site.line":
    "Sees records, documents and views. Changes nothing.",
  "role.preset.full-access.name": "Full access",
  "role.preset.full-access.line":
    "Everything the person who added it can do, deleting and approving too.",

  // People's roles: one line each (the name is the vocabulary's).
  "role.member.owner.line": "Owns a space: everything in it.",
  "role.member.admin.line": "Runs a space: everything in it.",
  "role.member.editor.line": "Changes what is in their spaces.",
  "role.member.viewer.line": "Sees their spaces.",

  // Roles over the whole pod (Owner and Admin are the vocabulary's words).
  "role.pod.member.name": "Member",
  "role.pod.owner.line": "Owns the pod: everything in it.",
  "role.pod.admin.line": "Runs the pod: everything in it.",
  "role.pod.member.line": "Access comes from their spaces.",

  // A custom role with no description: what it allows, from its levels.
  "role.summary.full": "Everything in {areas}",
  "role.summary.change": "Changes {areas}",
  "role.summary.see": "Sees {areas}",
  "role.summary.everything": "Everything",
  "role.summary.nothing": "Allows nothing yet",
  "role.summary.join": "{head} · {tail}",

  // What a role never allows.
  "role.never.deleteApprove": "Delete or approve",
  "role.never.deleteApproveIn": "Delete or approve in {areas}",

  // Where a role is from.
  "role.origin.custom": "Custom",
  "role.newName": "New role",
  "role.newNameN": "New role {n}",

  // Holders.
  "role.holders.kind.agent": "{n, plural, one {# agent} other {# agents}}",
  "role.holders.kind.computer":
    "{n, plural, one {# computer} other {# computers}}",
  "role.holders.kind.app": "{n, plural, one {# app} other {# apps}}",
  "role.holders.kind.key": "{n, plural, one {# key} other {# keys}}",
  "role.holders.join": "{head} · {tail}",
  "role.holderKind.computer": "Computer",
  "role.holderKind.app": "App",
  "role.holderKind.key": "Key",
  "role.holders.people": "{n, plural, one {# person} other {# people}}",
  "role.holders.none": "No one yet",
  // A built-in role leaves no trace: its holders have the same access.
  "role.holders.sameAccess": "Same access as {role}",
  "role.holders.byAccess": "Matched by their access",
  // A holder given a role that no longer equals it: it keeps the role's name.
  "role.held.customised": "{role} · customised",
  "role.held.narrowed": "{role} · narrowed",
  "role.origin.mine": "Only you",
  "role.madeBy": "Made by {name}",
  "role.where": "Where",
  "role.where.spaces": "Spaces",
  "role.where.everywhere": "Everywhere",
  "role.where.only": "{spaces} only",
  "role.where.count": "{n, plural, one {# space} other {# spaces}}",
  "role.where.projects": "{n, plural, one {# project} other {# projects}}",

  // Roles for people (team roles). Column heads and answers are the
  // vocabulary's; kind names are the pod's.
  "team.new.title": "New role",
  "team.new.question": "What is it for?",
  "team.new.people": "People",
  "team.new.people.line":
    "Given to a person in the pod, a space or a project. Edits reach them at once.",
  "team.new.keys": "Agents and keys",
  "team.new.keys.line": "Copied to each agent or key it is given to.",
  "team.new.create": "Create role",
  "team.live":
    "People follow this role as you edit it. Keys keep the copy they were given.",
  "team.default.line":
    "A default role keeps its name. You can change what it allows and its answers.",
  "team.kinds.ownerFixed":
    "The Owner role is fixed: an owner is never limited.",
  "team.kinds.title": "What it does, by kind",
  "team.kinds.kind": "Kind",
  "team.kinds.cell": "{kind}: {action}",
  "team.kinds.cell.on": "{kind}: {action}, allowed",
  "team.kinds.cell.off": "{kind}: {action}, not allowed",
  "team.kinds.cell.locked":
    "{kind}: {action}, allowed by a wider line of this role",
  "team.kinds.locked": "Allowed by a wider line of this role",
  "team.kinds.failed": "Couldn’t read the kinds.",
  "team.kinds.none": "No kinds yet.",
  "team.kinds.showAll": "Show all {n} kinds",
  "team.kinds.allKinds": "All kinds",
  "team.kinds.same": "Same answer for every kind",
  "team.kinds.changeOne": "Change for one kind…",
  "team.kinds.noneNamed": "It names no kind yet.",
  "team.kinds.noLimit":
    "This role sets no limit on records. People with it see every kind.",
  "team.kinds.wider": "Allowed: this role sets no limit on records",
  "team.notLimited": "It does not limit: {areas}.",
  "team.notLimited.more": "It does not limit: {areas}, +{n}.",
  "team.acts.title": "What it may do without asking",
  "team.acts.summary": "Goes ahead on {n} of {total}",
  "team.hidden.title": "Hidden fields",
  "team.hidden.none": "Nothing is hidden from this role.",
  "team.hidden.owner": "An owner sees every field.",
  "team.hidden.add": "Hide a field",
  "team.hidden.addTitle": "Hide a field from {role}",
  "team.hidden.kind": "Kind",
  "team.hidden.field": "Field",
  "team.hidden.fieldsFailed": "Couldn’t read this kind’s fields.",
  "team.hidden.noFields": "This kind has no fields to hide.",
  "team.hidden.confirm": "Hide it",
  "team.hidden.cancel": "Cancel",
  "team.hidden.remove": "Show {field} ({kind}) again",
  "team.hidden.notRefreshed":
    "Saved, but search and AI recall were not refreshed: the old values may still appear there until the next refresh.",
  "team.act.record.change": "Adding and changing things",
  "team.act.record.delete": "Deleting a record",
  "team.act.message.post": "Posting a message",
  "team.act.comment.create": "Commenting",
  "team.act.session.start": "Starting a session",
  "team.act.ask.answer": "Answering a question",
  "team.act.proposal.approve": "Approving requests",
  "team.act.space.manage": "Managing the space: its agents, what goes live",
  "team.more": "More",
  "team.acts.owner": "An owner is never limited.",
  "team.acts.aria": "{act}, for {role}",
  "team.holders.title": "Who holds it",
  "team.holders.none": "No one yet.",
  "team.holders.failed": "Couldn’t read who holds this role.",
  "team.holders.showAll": "Show all {n} people",
  "team.holders.give": "Give it from a person’s page",
  "team.holders.unnamed": "A person",
  "team.holders.hiddenPlace": "A place you can’t see",
  "team.nameTaken": "A role named {name} already exists.",
  "team.delete.held": "People hold this role: give them another role first.",
  "team.delete": "Delete role",
  "team.delete.title": "Delete {name}?",
  "team.delete.body":
    "People who hold it keep their seat. A role people hold cannot be deleted: give them another role first.",
  "team.deleted": "Role deleted.",
  "team.saveFailed": "Couldn’t save the role.",
  "team.saved": "Saved",
  "team.widen.warning":
    "This gives {name} more than it did. Nothing changes until you save.",
  "team.widen.records":
    "This role would no longer limit records: its holders would see every kind.",
  "team.widen.save": "Save",
  "team.widen.cancel": "Cancel",

  // The role picker on a person.
  "pick.aria": "Role in {place}",
  "invite.role.label": "Role",
  "invite.role.hint":
    "What they may do in the spaces they join. Never more than your own role.",
  "invite.role.failed": "Couldn’t read the roles.",
  "pick.asSeat": "{role} (default)",
  "pick.placeholder": "Give a role",
  "pick.pod": "the pod",
  "pick.projects.title": "On projects",
  "pick.projects.showAll": "Show all {n} projects",
  "pick.project.hidden": "A project you can’t see",
  "pick.seatFailed": "Couldn’t read what this seat holds.",
  "pick.failed": "Couldn’t give the role.",
  "pick.saved": "Role given.",
  "pick.proposed": "Waiting for approval.",
  "pick.wider": "That role allows more than yours does, so you can’t give it.",
  "pick.viewsOnProject":
    "They only view this project: no messages, comments or sessions here, even if they may in the space.",
  "pick.wider.door": "See what it allows",
  "pick.listFailed": "Couldn’t read the roles.",
} as const;

export const fr: Catalog<typeof en> = {
  "role.preset.agent-read-propose.name": "Normal",
  "role.preset.agent-read-propose.line":
    "Lit tout et modifie, supprime avec annulation. Ne purge ni n’approuve jamais.",
  "role.preset.agent-read-suggest.name": "Lecture et suggestions",
  "role.preset.agent-read-suggest.line":
    "Lit tout et suggère des modifications, chacune en attente de votre approbation.",
  "role.preset.read-only-site.name": "Site en lecture seule",
  "role.preset.read-only-site.line":
    "Voit les fiches, les documents et les vues. Ne modifie rien.",
  "role.preset.full-access.name": "Accès total",
  "role.preset.full-access.line":
    "Tout ce que peut faire la personne qui l’a ajouté, suppression et approbation comprises.",

  "role.member.owner.line": "Possède un espace : tout ce qu’il contient.",
  "role.member.admin.line": "Gère un espace : tout ce qu’il contient.",
  "role.member.editor.line": "Modifie ce que contiennent ses espaces.",
  "role.member.viewer.line": "Voit ses espaces.",

  "role.pod.member.name": "Membre",
  "role.pod.owner.line": "Possède le pod : tout ce qu’il contient.",
  "role.pod.admin.line": "Gère le pod : tout ce qu’il contient.",
  "role.pod.member.line": "Son accès vient de ses espaces.",

  "role.summary.full": "Tout dans {areas}",
  "role.summary.change": "Modifie {areas}",
  "role.summary.see": "Voit {areas}",
  "role.summary.everything": "Tout",
  "role.summary.nothing": "Ne permet encore rien",
  "role.summary.join": "{head} · {tail}",

  "role.never.deleteApprove": "Supprimer ou approuver",
  "role.never.deleteApproveIn": "Supprimer ou approuver dans {areas}",

  "role.origin.custom": "Personnalisé",
  "role.newName": "Nouveau rôle",
  "role.newNameN": "Nouveau rôle {n}",

  "role.holders.kind.agent": "{n, plural, one {# agent} other {# agents}}",
  "role.holders.kind.computer":
    "{n, plural, one {# ordinateur} other {# ordinateurs}}",
  "role.holders.kind.app":
    "{n, plural, one {# application} other {# applications}}",
  "role.holders.kind.key": "{n, plural, one {# clé} other {# clés}}",
  "role.holders.join": "{head} · {tail}",
  "role.holderKind.computer": "Ordinateur",
  "role.holderKind.app": "Application",
  "role.holderKind.key": "Clé",
  "role.holders.people": "{n, plural, one {# personne} other {# personnes}}",
  "role.holders.none": "Personne pour l’instant",
  "role.holders.sameAccess": "Même accès que {role}",
  "role.holders.byAccess": "Reconnus à leur accès",
  "role.held.customised": "{role} · personnalisé",
  "role.held.narrowed": "{role} · restreint",
  "role.origin.mine": "Vous seul",
  "role.madeBy": "Créé par {name}",
  "role.where": "Où",
  "role.where.spaces": "Espaces",
  "role.where.everywhere": "Partout",
  "role.where.only": "{spaces} seulement",
  "role.where.count": "{n, plural, one {# espace} other {# espaces}}",
  "role.where.projects": "{n, plural, one {# projet} other {# projets}}",

  "team.new.title": "Nouveau rôle",
  "team.new.question": "À quoi sert-il ?",
  "team.new.people": "Personnes",
  "team.new.people.line":
    "Donné à une personne dans le pod, un espace ou un projet. Vos modifications les touchent aussitôt.",
  "team.new.keys": "Agents et clés",
  "team.new.keys.line": "Copié sur chaque agent ou clé à qui il est donné.",
  "team.new.create": "Créer le rôle",
  "team.live":
    "Les personnes suivent ce rôle au fil de vos modifications. Les clés gardent la copie reçue.",
  "team.default.line":
    "Un rôle par défaut garde son nom. Vous pouvez changer ce qu’il permet et ses réponses.",
  "team.kinds.ownerFixed":
    "Le rôle Propriétaire est fixe : un propriétaire n’est jamais limité.",
  "team.kinds.title": "Ce qu’il fait, par type",
  "team.kinds.kind": "Type",
  "team.kinds.cell": "{kind} : {action}",
  "team.kinds.cell.on": "{kind} : {action}, permis",
  "team.kinds.cell.off": "{kind} : {action}, non permis",
  "team.kinds.cell.locked":
    "{kind} : {action}, permis par une ligne plus large de ce rôle",
  "team.kinds.locked": "Permis par une ligne plus large de ce rôle",
  "team.kinds.failed": "Impossible de lire les types.",
  "team.kinds.none": "Aucun type pour l’instant.",
  "team.kinds.showAll": "Voir les {n} types",
  "team.kinds.allKinds": "Tous les types",
  "team.kinds.same": "Même réponse pour chaque type",
  "team.kinds.changeOne": "Changer pour un type…",
  "team.kinds.noneNamed": "Aucun type nommé pour l’instant.",
  "team.kinds.noLimit":
    "Ce rôle ne fixe aucune limite sur les fiches. Les personnes qui l’ont voient tous les types.",
  "team.kinds.wider": "Permis : ce rôle ne fixe aucune limite sur les fiches",
  "team.notLimited": "Il ne limite pas : {areas}.",
  "team.notLimited.more": "Il ne limite pas : {areas}, +{n}.",
  "team.acts.title": "Ce qu’il peut faire sans demander",
  "team.acts.summary": "Agit sans demander pour {n} sur {total}",
  "team.hidden.title": "Champs masqués",
  "team.hidden.none": "Rien n’est masqué pour ce rôle.",
  "team.hidden.owner": "Un propriétaire voit tous les champs.",
  "team.hidden.add": "Masquer un champ",
  "team.hidden.addTitle": "Masquer un champ pour {role}",
  "team.hidden.kind": "Type",
  "team.hidden.field": "Champ",
  "team.hidden.fieldsFailed": "Impossible de lire les champs de ce type.",
  "team.hidden.noFields": "Ce type n’a aucun champ à masquer.",
  "team.hidden.confirm": "Masquer",
  "team.hidden.cancel": "Annuler",
  "team.hidden.remove": "Afficher de nouveau {field} ({kind})",
  "team.hidden.notRefreshed":
    "Enregistré, mais la recherche et la mémoire de l’IA n’ont pas été actualisées : les anciennes valeurs peuvent encore y apparaître jusqu’à la prochaine actualisation.",
  "team.act.record.change": "Ajouter et modifier",
  "team.act.record.delete": "Supprimer une fiche",
  "team.act.message.post": "Publier un message",
  "team.act.comment.create": "Commenter",
  "team.act.session.start": "Lancer une session",
  "team.act.ask.answer": "Répondre à une question",
  "team.act.proposal.approve": "Approuver les demandes",
  "team.act.space.manage":
    "Gérer l’espace : ses agents, ce qui est mis en ligne",
  "team.more": "Plus",
  "team.acts.owner": "Un propriétaire n’est jamais limité.",
  "team.acts.aria": "{act}, pour {role}",
  "team.holders.title": "Qui a ce rôle",
  "team.holders.none": "Personne pour l’instant.",
  "team.holders.failed": "Impossible de lire qui a ce rôle.",
  "team.holders.showAll": "Voir les {n} personnes",
  "team.holders.give": "Le donner depuis la page d’une personne",
  "team.holders.unnamed": "Une personne",
  "team.holders.hiddenPlace": "Un lieu que vous ne voyez pas",
  "team.nameTaken": "Un rôle nommé {name} existe déjà.",
  "team.delete.held":
    "Des personnes ont ce rôle : donnez-leur d’abord un autre rôle.",
  "team.delete": "Supprimer le rôle",
  "team.delete.title": "Supprimer {name} ?",
  "team.delete.body":
    "Les personnes qui l’ont gardent leur place. Un rôle qu’une personne a ne peut pas être supprimé : donnez-leur d’abord un autre rôle.",
  "team.deleted": "Rôle supprimé.",
  "team.saveFailed": "Impossible d’enregistrer le rôle.",
  "team.saved": "Enregistré",
  "team.widen.warning":
    "Cela donne à {name} plus qu’avant. Rien ne change tant que vous n’enregistrez pas.",
  "team.widen.records":
    "Ce rôle ne limiterait plus les fiches : les personnes qui l’ont verraient tous les types.",
  "team.widen.save": "Enregistrer",
  "team.widen.cancel": "Annuler",

  "pick.aria": "Rôle dans {place}",
  "invite.role.label": "Rôle",
  "invite.role.hint":
    "Ce qu’ils peuvent faire dans les espaces qu’ils rejoignent. Jamais plus que votre propre rôle.",
  "invite.role.failed": "Impossible de lire les rôles.",
  "pick.asSeat": "{role} (par défaut)",
  "pick.placeholder": "Donner un rôle",
  "pick.pod": "le pod",
  "pick.projects.title": "Sur des projets",
  "pick.projects.showAll": "Voir les {n} projets",
  "pick.project.hidden": "Un projet que vous ne voyez pas",
  "pick.seatFailed": "Impossible de lire ce que cette place permet.",
  "pick.failed": "Impossible de donner le rôle.",
  "pick.saved": "Rôle donné.",
  "pick.proposed": "En attente d’approbation.",
  "pick.wider":
    "Ce rôle permet plus que le vôtre : vous ne pouvez pas le donner.",
  "pick.viewsOnProject":
    "Cette personne ne fait que lire ce projet : ni messages, ni commentaires, ni sessions ici, même si l’espace le lui permet.",
  "pick.wider.door": "Voir ce qu’il permet",
  "pick.listFailed": "Impossible de lire les rôles.",
};

export const ROLES_CATALOGS = { en, fr };
