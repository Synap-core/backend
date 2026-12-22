/**
 * The words of a goal page's Needs you and Moving sections
 * (`@synap-core/types/i18n` catalogs): English is the source and the type.
 * DRAFT French ("vous"), awaiting the founder's review. Wait kinds come from
 * the vocabulary, never from here.
 */
import { type Catalog } from "@synap-core/types/i18n";

export const en = {
  "goal.needs.title": "Needs you",
  "goal.moving.title": "Moving",
  "goal.moving.noWait": "Working, no wait named",
  "goal.work.showAll": "Show all {n}",
  "goal.work.showLess": "Show fewer",
  "goal.work.empty": "No open session is filed in this goal.",
  "goal.work.failed": "Its sessions couldn’t be loaded.",
  "goal.work.retry": "Try again",
  "goal.work.truncated":
    "This goal holds more open sessions than the {n} read here.",
  "goal.work.group": "{label} ({n})",
  "goal.produced.title": "Produced",
};

export const fr: Catalog<typeof en> = {
  "goal.needs.title": "Attend votre réponse",
  "goal.moving.title": "En cours",
  "goal.moving.noWait": "En cours, aucune attente nommée",
  "goal.work.showAll": "Tout afficher ({n})",
  "goal.work.showLess": "Afficher moins",
  "goal.work.empty": "Aucune session ouverte n’est rattachée à cet objectif.",
  "goal.work.failed": "Ses sessions n’ont pas pu être chargées.",
  "goal.work.retry": "Réessayer",
  "goal.work.truncated":
    "Cet objectif compte plus de sessions ouvertes que les {n} lues ici.",
  "goal.work.group": "{label} ({n})",
  "goal.produced.title": "Produit",
};

export const GOAL_WORK_CATALOGS = { en, fr };
