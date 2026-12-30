/**
 * The words of starting a goal from a template (`goal-start/`). English is the
 * source and the type. DRAFT French ("vous"), awaiting the founder's review.
 * The nouns ("sub-project", "project") and the verb of the filled button
 * come from the vocabulary door, never from here.
 */
import { type Catalog } from "@synap-core/types/i18n";

export const en = {
  "start.open": "New goal",
  "start.hint": "Choose how to start. A template brings its checks ready.",
  "start.list": "Ways to start",
  "start.scratch": "Start from scratch",
  "start.scratch.meta": "Name it and set its checks yourself",
  "start.scratch.body": "Name the goal. You add its checks on its page.",
  "start.name": "Goal name",
  "start.templates.failed": "The templates couldn’t be loaded.",
  "start.back": "← Ways to start",
  "start.more": "Show all {n}",
  "start.counts": "What it checks",
  "start.counts.none": "It has no check to count.",
  "start.home": "It opens its own {noun}.",
  "start.home.where": "Where it goes",
  "start.home.into": "Put it in “{name}”",
  "start.home.reopens": "Ended: putting it in opens it again.",
  "start.home.onlyReopenedBy": "Ended: only {who} can open it again.",
  "start.home.new": "Open a new {noun}: “{name}”",
  "start.home.opens": "It opens the {noun} “{name}” inside {inside}.",
  "start.home.here": "The goal goes in this {noun}.",
  "start.home.name": "Name of the new {noun}",
  "start.home.taken": "“{name}” is taken. Give the new {noun} another name.",
  "start.home.spaces": "It needs spaces you cannot use: {spaces}.",
  "start.home.withoutSpaces": "Start without them",
  "start.home.failed": "Where it goes couldn’t be read.",
  "start.home.changed":
    "What is there changed meanwhile. Check where it goes, then start again.",
  "start.optional": "optional",
  "start.yes": "Yes",
  "start.no": "No",
  "start.cancel": "Cancel",
  "start.close": "Close",
  "start.needs": "Answer {names} to start.",
  "start.failed": "The goal couldn’t be started. Nothing changed.",
  "start.proposed": "Sent for review.",
  "start.review": "See the request",
};

export const fr: Catalog<typeof en> = {
  "start.open": "Nouvel objectif",
  "start.hint":
    "Choisissez comment démarrer. Un modèle apporte ses vérifications toutes prêtes.",
  "start.list": "Façons de démarrer",
  "start.scratch": "Partir de zéro",
  "start.scratch.meta": "Nommez-le et fixez ses vérifications vous-même",
  "start.scratch.body":
    "Nommez l’objectif. Vous ajoutez ses vérifications sur sa page.",
  "start.name": "Nom de l’objectif",
  "start.templates.failed": "Les modèles n’ont pas pu être chargés.",
  "start.back": "← Façons de démarrer",
  "start.more": "Tout afficher ({n})",
  "start.counts": "Ce qu’il vérifie",
  "start.counts.none": "Il n’a aucune vérification à compter.",
  "start.home": "Il ouvre son propre {noun}.",
  "start.home.where": "Où il va",
  "start.home.into": "Le mettre dans « {name} »",
  "start.home.reopens": "Terminé : l’y mettre le rouvre.",
  "start.home.onlyReopenedBy": "Terminé : seul {who} peut le rouvrir.",
  "start.home.new": "Ouvrir un nouveau {noun} : « {name} »",
  "start.home.opens": "Il ouvre le {noun} « {name} » dans {inside}.",
  "start.home.here": "L’objectif va dans ce {noun}.",
  "start.home.name": "Nom du nouveau {noun}",
  "start.home.taken":
    "« {name} » est déjà pris. Donnez un autre nom au nouveau {noun}.",
  "start.home.spaces":
    "Il a besoin d’espaces que vous ne pouvez pas utiliser : {spaces}.",
  "start.home.withoutSpaces": "Démarrer sans eux",
  "start.home.failed": "Impossible de lire où il va.",
  "start.home.changed":
    "Ce qui est là a changé entre-temps. Vérifiez où il va, puis relancez.",
  "start.optional": "facultatif",
  "start.yes": "Oui",
  "start.no": "Non",
  "start.cancel": "Annuler",
  "start.close": "Fermer",
  "start.needs": "Répondez à {names} pour démarrer.",
  "start.failed": "L’objectif n’a pas pu démarrer. Rien n’a changé.",
  "start.proposed": "Envoyé pour validation.",
  "start.review": "Voir la demande",
};

export const GOAL_START_CATALOGS = { en, fr };
