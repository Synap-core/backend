/**
 * The words of moving a goal to another project (`goal-move/`). English is the
 * source and the type. DRAFT French ("vous"), awaiting the founder's review.
 */
import { type Catalog } from "@synap-core/types/i18n";

export const en = {
  "move.menu": "Move to another project",
  "move.title": "Move “{name}”",
  "move.body": "The goal and its work move together. You can undo it after.",
  "move.to": "Project",
  "move.to.none": "There is no other project you can edit.",
  "move.to.failed": "Your projects couldn’t be loaded.",
  "move.to.search": "Search your projects",
  "move.to.noMatch": "No project you can edit matches “{query}”.",
  "move.to.inside": "Inside {project}",
  "move.to.more": "The {n} newest are listed. Search to find another.",
  "move.to.back": "← All projects",
  "move.hint": "Choose a project to see what would move.",
  "move.close": "Close",
  "move.confirm": "Move goal",
  "move.cancel": "Cancel",
  "move.reading": "Looking at what would move…",
  "move.readFailed": "What would move couldn’t be read.",
  "move.retry": "Try again",
  "move.changed":
    "Something changed since you looked. This is what would move now.",
  "move.failed": "The goal couldn’t be moved. Nothing changed.",
  "move.proposed": "Sent for review.",
  "group.moves": "Moves",
  "group.stays": "Stays",
  "group.changes": "Changes",
  "group.unlisted": "Not listed here",
  "unlisted.blocks":
    "Blocks that read {project}, on this goal’s Home, on {project}’s Home or in a document. Check them after the move.",
  "group.stops": "In the way",
  unseen: "{n} you cannot see",
  "moves.jobs":
    "{n, plural, one {# job} other {# jobs}}, with {n, plural, one {its room} other {their rooms}}",
  "moves.open": "{n} still open",
  "moves.subJobs":
    "{n, plural, one {# smaller job} other {# smaller jobs}} started from {jobs, plural, one {it} other {them}}",
  "moves.goalOnly": "The goal alone: it has no job yet",
  "moves.subGoals":
    "{n, plural, one {Smaller goal} other {Smaller goals}}: {names}",
  "moves.requests":
    "{n, plural, one {# request} other {# requests}} waiting for a yes",
  "moves.workers":
    "{n, plural, one {# worker} other {# workers}}, stopped for a moment and started again there",
  "stays.records":
    "{n, plural, one {# record its jobs made stays} other {# records its jobs made stay}} in {project}",
  "stays.checks":
    "{n, plural, one {# check still counts} other {# checks still count}} in {project}",
  "changes.parents": "It no longer serves {names}",
  "changes.spaces": "It no longer counts for {names}",
  "changes.spaces.unseen":
    "{n, plural, one {# space} other {# spaces}} you cannot see",
  "changes.main": "{project} has no main goal any more",
  "changes.lose": "{who} will no longer see it",
  "changes.lose.unseen":
    "{n, plural, one {# person} other {# people}} you cannot see",
  "list.and": "{head} and {last}",
  "changes.empty":
    "Nothing is left in {project}: archive it if you no longer need it",
  "stops.name":
    "{project} already has a goal named “{name}”. Rename one first.",
  "stops.seats":
    "{n, plural, one {# person} other {# people}} on this goal cannot see {project}. Give them access first.",
  "stops.owners":
    "{n, plural, one {# person} other {# people}} whose jobs would move cannot see {project}. Give them access first.",
  "done.line": "Moved to {project}.",
  undo: "Undo",
  "undo.until": "until {date}",
  "undo.menu.until": "Undo the move (until {date})",
  "undo.menu.gone": "The move is too old to undo",
  "undo.gone":
    "It can no longer be undone: this pod has cleaned up its record.",
  "state.failed":
    "Whether the move can be undone, and whether a worker is paused, couldn’t be read.",
  "undo.menu": "Undo the move",
  "undo.title": "Move “{name}” back to {project}",
  "undo.body": "What was started since goes back with it.",
  "undo.confirm": "Move back",
  "undo.done": "Moved back to {project}.",
  "undo.failed": "The move couldn’t be undone. Nothing changed.",
  "undo.newJobs": "{n} of them started since",
  "undo.newGoals":
    "{n, plural, one {# smaller goal} other {# smaller goals}} added since",
  "undo.staying":
    "{n, plural, one {# job stays} other {# jobs stay}} in {project}, filed in another goal since",
  "paused.line":
    "{n, plural, one {{names} is paused} other {{names} are paused}} since the goal moved.",
  "paused.unseen":
    "{n, plural, one {A worker} other {# workers}} you cannot see",
  "paused.retry": "Try again",
  "paused.still": "Still paused: {why}.",
  "paused.done": "Running again.",
  "paused.failed": "It couldn’t be tried again. Nothing changed.",
  "ask.changed":
    "Something changed since this was asked: a yes moves nothing. Ask for it again.",
  "ask.unread": "What it would move couldn’t be shown to you.",
};

export const fr: Catalog<typeof en> = {
  "move.menu": "Déplacer vers un autre projet",
  "move.title": "Déplacer « {name} »",
  "move.body":
    "L’objectif et son travail partent ensemble. Vous pourrez annuler ensuite.",
  "move.to": "Projet",
  "move.to.none": "Vous ne pouvez modifier aucun autre projet.",
  "move.to.failed": "Vos projets n’ont pas pu être chargés.",
  "move.to.search": "Chercher dans vos projets",
  "move.to.noMatch":
    "Aucun projet que vous pouvez modifier ne correspond à « {query} ».",
  "move.to.inside": "Dans {project}",
  "move.to.more":
    "Les {n} plus récents sont affichés. Cherchez pour en trouver un autre.",
  "move.to.back": "← Tous les projets",
  "move.hint": "Choisissez un projet pour voir ce qui partirait.",
  "move.close": "Fermer",
  "move.confirm": "Déplacer l’objectif",
  "move.cancel": "Annuler",
  "move.reading": "Lecture de ce qui partirait…",
  "move.readFailed": "Ce qui partirait n’a pas pu être lu.",
  "move.retry": "Réessayer",
  "move.changed":
    "Quelque chose a changé depuis. Voici ce qui partirait maintenant.",
  "move.failed": "L’objectif n’a pas pu être déplacé. Rien n’a changé.",
  "move.proposed": "Envoyé pour validation.",
  "group.moves": "Part avec lui",
  "group.stays": "Reste",
  "group.changes": "Change",
  "group.unlisted": "Non listé ici",
  "unlisted.blocks":
    "Les blocs qui lisent {project}, sur l’accueil de cet objectif, sur celui de {project} ou dans un document. Vérifiez-les après le déplacement.",
  "group.stops": "Ce qui bloque",
  unseen: "{n} que vous ne pouvez pas voir",
  "moves.jobs":
    "{n, plural, one {# travail, avec son espace d’échange} other {# travaux, avec leurs espaces d’échange}}",
  "moves.open": "{n} en cours",
  "moves.subJobs":
    "{n, plural, one {# petit travail} other {# petits travaux}} {jobs, plural, one {qu’il a lancé} other {qu’ils ont lancés}}",
  "moves.goalOnly": "L’objectif seul : il n’a pas encore de travail",
  "moves.subGoals":
    "{n, plural, one {Sous-objectif} other {Sous-objectifs}} : {names}",
  "moves.requests":
    "{n, plural, one {# demande} other {# demandes}} en attente d’un accord",
  "moves.workers":
    "{n, plural, one {# automatisme, arrêté un instant puis relancé} other {# automatismes, arrêtés un instant puis relancés}} là-bas",
  "stays.records":
    "{n, plural, one {# fiche créée par ses travaux reste} other {# fiches créées par ses travaux restent}} dans {project}",
  "stays.checks":
    "{n, plural, one {# vérification compte} other {# vérifications comptent}} toujours dans {project}",
  "changes.parents": "Il ne sert plus {names}",
  "changes.spaces": "Il ne compte plus pour {names}",
  "changes.spaces.unseen":
    "{n, plural, one {# espace} other {# espaces}} que vous ne pouvez pas voir",
  "changes.main": "{project} n’a plus d’objectif principal",
  "changes.lose":
    "{n, plural, one {{who} ne le verra} other {{who} ne le verront}} plus",
  "changes.lose.unseen":
    "{n, plural, one {# personne} other {# personnes}} que vous ne pouvez pas voir",
  "list.and": "{head} et {last}",
  "changes.empty":
    "Il ne reste rien dans {project} : archivez-le si vous n’en avez plus besoin",
  "stops.name":
    "{project} a déjà un objectif nommé « {name} ». Renommez l’un des deux.",
  "stops.seats":
    "{n, plural, one {# personne de cet objectif ne voit} other {# personnes de cet objectif ne voient}} pas {project}. Donnez-leur accès d’abord.",
  "stops.owners":
    "{n, plural, one {# personne dont un travail partirait ne voit} other {# personnes dont des travaux partiraient ne voient}} pas {project}. Donnez-leur accès d’abord.",
  "done.line": "Déplacé vers {project}.",
  undo: "Annuler",
  "undo.until": "jusqu’au {date}",
  "undo.menu.until": "Annuler le déplacement (jusqu’au {date})",
  "undo.menu.gone": "Le déplacement est trop ancien pour être annulé",
  "undo.gone": "Il ne peut plus être annulé : ce pod a nettoyé sa trace.",
  "state.failed":
    "Impossible de lire si le déplacement peut être annulé et si un automatisme est en pause.",
  "undo.menu": "Annuler le déplacement",
  "undo.title": "Ramener « {name} » dans {project}",
  "undo.body": "Ce qui a commencé depuis revient avec lui.",
  "undo.confirm": "Ramener",
  "undo.done": "Ramené dans {project}.",
  "undo.failed": "Le déplacement n’a pas pu être annulé. Rien n’a changé.",
  "undo.newJobs": "dont {n} depuis le déplacement",
  "undo.newGoals":
    "{n, plural, one {# sous-objectif ajouté} other {# sous-objectifs ajoutés}} depuis",
  "undo.staying":
    "{n, plural, one {# travail reste} other {# travaux restent}} dans {project}, classé dans un autre objectif depuis",
  "paused.line":
    "{n, plural, one {{names} est en pause} other {{names} sont en pause}} depuis le déplacement.",
  "paused.unseen":
    "{n, plural, one {Un automatisme} other {# automatismes}} que vous ne pouvez pas voir",
  "paused.retry": "Réessayer",
  "paused.still": "Toujours en pause : {why}.",
  "paused.done": "De nouveau en marche.",
  "paused.failed": "Le nouvel essai n’a pas abouti. Rien n’a changé.",
  "ask.changed":
    "Quelque chose a changé depuis la demande : un oui ne déplacerait rien. Demandez-la de nouveau.",
  "ask.unread": "Ce qui partirait n’a pas pu vous être montré.",
};

export const GOAL_MOVE_CATALOGS = { en, fr };
