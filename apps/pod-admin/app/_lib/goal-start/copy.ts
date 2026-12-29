/**
 * The words of starting a goal from a template (`goal-start/`). English is the
 * source and the type. DRAFT French ("vous"), awaiting the founder's review.
 * The noun and the verb of the title and the filled button come from the
 * vocabulary door, never from here.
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
  "start.retry": "Try again",
  "start.more": "Show all {n}",
  "start.counts": "It counts",
  "start.counts.none": "It has no check to count.",
  "start.home": "It opens a project of its own.",
  "start.optional": "optional",
  "start.yes": "Yes",
  "start.no": "No",
  "start.cancel": "Cancel",
  "start.close": "Close",
  "start.needs": "Answer {names} to start.",
  "start.failed": "The goal couldn’t be started. Nothing changed.",
  "start.proposed": "Sent for review.",
  "start.project.failed": "This project couldn’t be read.",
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
  "start.retry": "Réessayer",
  "start.more": "Tout afficher ({n})",
  "start.counts": "Il compte",
  "start.counts.none": "Il n’a aucune vérification à compter.",
  "start.home": "Il ouvre un projet à lui.",
  "start.optional": "facultatif",
  "start.yes": "Oui",
  "start.no": "Non",
  "start.cancel": "Annuler",
  "start.close": "Fermer",
  "start.needs": "Répondez à {names} pour démarrer.",
  "start.failed": "L’objectif n’a pas pu démarrer. Rien n’a changé.",
  "start.proposed": "Envoyé pour validation.",
  "start.project.failed": "Ce projet n’a pas pu être lu.",
};

export const GOAL_START_CATALOGS = { en, fr };
