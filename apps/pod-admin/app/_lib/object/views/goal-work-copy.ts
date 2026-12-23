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
  "goal.produced.group": "{label} ({n})",
  "goal.produced.more": "{n} more",
  "goal.produced.failed": "What its sessions made couldn’t be read.",
  "goal.produced.empty": "Nothing has been made for this goal yet.",
  "goal.invite.title": "Nothing is moving on this goal yet",
  "goal.invite.body": "Start work and its sessions show up here.",
  "goal.start": "Start work",
  "goal.start.failed": "Work couldn’t be started. Nothing was created.",
  "goal.nothingWaits": "Nothing waits on you",
  "goal.wait.label": "Waiting on",
  "goal.wait.all": "All",
  "goal.progress.title": "Progress by space",
  "goal.progress.open":
    "{n, plural, =0 {Nothing open} one {# open session} other {# open sessions}}",
  "goal.progress.asking": "{n} wait on you",
  "goal.progress.elsewhere":
    "{n, plural, one {# more open session is filed in another space} other {# more open sessions are filed in other spaces}}",
  "goal.drop.fold": "{label} · {n}",
  "goal.menu.aria": "More about this goal",
  "goal.menu.copy": "Copy goal summary",
  "goal.menu.copied": "Summary copied.",
  "goal.rail.aria": "About this goal",
  "goal.tabs.aria": "What this goal shows",
  "goal.tab.progress": "Progress",
  "goal.menu.giveHome": "Give it a Home",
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
  "goal.produced.group": "{label} ({n})",
  "goal.produced.more": "{n} de plus",
  "goal.produced.failed": "Ce que ses sessions ont produit n’a pas pu être lu.",
  "goal.produced.empty": "Rien n’a encore été produit pour cet objectif.",
  "goal.invite.title": "Rien n’avance encore sur cet objectif",
  "goal.invite.body": "Démarrez un travail et ses sessions apparaîtront ici.",
  "goal.start": "Démarrer le travail",
  "goal.start.failed": "Le travail n’a pas pu démarrer. Rien n’a été créé.",
  "goal.nothingWaits": "Rien n’attend votre réponse",
  "goal.wait.label": "En attente de",
  "goal.wait.all": "Tout",
  "goal.progress.title": "Avancement par espace",
  "goal.progress.open":
    "{n, plural, =0 {Rien d’ouvert} one {# session ouverte} other {# sessions ouvertes}}",
  "goal.progress.asking": "{n} attendent votre réponse",
  "goal.progress.elsewhere":
    "{n, plural, one {# autre session ouverte est rattachée à un autre espace} other {# autres sessions ouvertes sont rattachées à d’autres espaces}}",
  "goal.drop.fold": "{label} · {n}",
  "goal.menu.aria": "Plus d’actions sur cet objectif",
  "goal.menu.copy": "Copier le résumé de l’objectif",
  "goal.menu.copied": "Résumé copié.",
  "goal.rail.aria": "À propos de cet objectif",
  "goal.tabs.aria": "Ce que montre cet objectif",
  "goal.tab.progress": "Avancement",
  "goal.menu.giveHome": "Lui donner un accueil",
};

export const GOAL_WORK_CATALOGS = { en, fr };
