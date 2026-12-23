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
  // The next move of a criterion (concept 3adcbe61, slice 4).
  "goal.next.see": "Next: {what}",
  "goal.next.how": "How to move it",
  "goal.next.judge":
    "{named, select, yes {Waits on {name} to accept it.} other {Waits on the goal’s judge to accept it.}}",
  /** Followed by the session's title, a link. */
  "goal.next.workedIn": "Worked on in",
  "goal.next.working": "Someone works on it, in a session you can’t open.",
  "goal.next.declared": "This goal names it for this check",
  "goal.next.suggested": "Its words match this check",
  "goal.next.runs":
    "{n, plural, =0 {You have not finished a run of it yet} one {You finished one run of it} other {You finished # runs of it}}",
  "goal.next.checked":
    "{n, plural, =0 {nobody checked the result} one {one was checked} other {# were checked}}",
  "goal.next.ofGoal": "This goal’s own playbook",
  "goal.next.asksRecord":
    "It works on {objV, select, yes {an {obj}} other {a {obj}}}: you choose or create it next.",
  "goal.next.blocked.record":
    "It works on one record, and this goal is not about one it takes.",
  "goal.next.blocked.noSpace":
    "This project is in no space, so nothing says where it would run.",
  "goal.next.blocked.noAccess": "You can’t start work in the space it runs in.",
  "goal.next.blocked.input": "It needs something this page can’t ask for yet.",
  "goal.next.noneStarts":
    "No playbook can start from here. Start a session for this check instead.",
  "goal.next.blockedOnes":
    "{n, plural, one {# playbook that can’t start here} other {# playbooks that can’t start here}}",
  "goal.next.others":
    "{n, plural, one {# other playbook} other {# other playbooks}}",
  "goal.next.none": "No playbook fits this check yet.",
  "goal.next.noneHuman":
    "No playbook fits this check yet. A person judges it: start a session for it, and judge it there.",
  "goal.next.noneOutside":
    "No playbook fits this check. Someone outside decides it: record their answer.",
  "goal.next.startPlain": "Start a session",
  "goal.next.startNamed": "Start {name}",
  "goal.next.failed": "The playbooks for this check couldn’t be loaded.",
  "goal.next.busy": "That session is not on this check.",
  "goal.next.another": "Start another for this check",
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
  "goal.next.see": "Ensuite : {what}",
  "goal.next.how": "Comment le faire avancer",
  "goal.next.judge":
    "{named, select, yes {En attente de l’accord de {name}.} other {En attente de l’accord du juge de l’objectif.}}",
  "goal.next.workedIn": "En cours dans",
  "goal.next.working":
    "Quelqu’un y travaille, dans une session que vous ne pouvez pas ouvrir.",
  "goal.next.declared": "Cet objectif le désigne pour ce critère",
  "goal.next.suggested": "Ses mots correspondent à ce critère",
  "goal.next.runs":
    "{n, plural, =0 {Vous n’en avez encore terminé aucune exécution} one {Vous en avez terminé une exécution} other {Vous en avez terminé # exécutions}}",
  "goal.next.checked":
    "{n, plural, =0 {personne n’a vérifié le résultat} one {une a été vérifiée} other {# ont été vérifiées}}",
  "goal.next.ofGoal": "Le playbook de cet objectif",
  "goal.next.asksRecord":
    "Il travaille sur {objG, select, f {une {obj}} m {un {obj}} other {un élément ({obj})}} : à choisir ou à créer à l’étape suivante.",
  "goal.next.blocked.record":
    "Il travaille sur une fiche, et cet objectif n’en vise aucune qu’il accepte.",
  "goal.next.blocked.noSpace":
    "Ce projet n’est dans aucun espace : rien ne dit où il s’exécuterait.",
  "goal.next.blocked.noAccess":
    "Vous ne pouvez pas démarrer de travail dans l’espace où il s’exécute.",
  "goal.next.blocked.input":
    "Il lui faut quelque chose que cette page ne sait pas encore demander.",
  "goal.next.noneStarts":
    "Aucun playbook ne peut démarrer d’ici. Démarrez plutôt une session pour ce critère.",
  "goal.next.blockedOnes":
    "{n, plural, one {# playbook qui ne peut pas démarrer ici} other {# playbooks qui ne peuvent pas démarrer ici}}",
  "goal.next.others":
    "{n, plural, one {# autre playbook} other {# autres playbooks}}",
  "goal.next.none": "Aucun playbook ne convient encore à ce critère.",
  "goal.next.noneHuman":
    "Aucun playbook ne convient encore à ce critère. Une personne en juge : démarrez une session, puis jugez-le là.",
  "goal.next.noneOutside":
    "Aucun playbook ne convient à ce critère. Quelqu’un d’extérieur en décide : notez sa réponse.",
  "goal.next.startPlain": "Démarrer une session",
  "goal.next.startNamed": "Démarrer {name}",
  "goal.next.failed": "Les playbooks de ce critère n’ont pas pu être chargés.",
  "goal.next.busy": "Cette session ne porte pas sur ce critère.",
  "goal.next.another": "En démarrer une autre pour ce critère",
};

export const GOAL_WORK_CATALOGS = { en, fr };
