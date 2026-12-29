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
  "goal.work.empty": "No open job is filed in this goal.",
  "goal.work.emptyPaused":
    "This goal is paused: its jobs are on hold until you resume it.",
  "goal.work.emptyWaits": "Every open job waits on you, above.",
  "goal.work.emptyPausedWaits":
    "This goal is paused. Its open jobs wait on you, above, and on a resume.",
  "goal.rail.paused": "Paused: nothing moves until it is resumed.",
  "goal.doneWhen.title": "Done when",
  "goal.act.takeBack": "Take back",
  // A criterion row's own words are the shared goal catalog's (`goalCopy`,
  // `goal.view.*`, `@synap-core/types/goal`), which relay reads too.
  /** A criterion's acceptance and the judge's note, in one line. */
  "goal.acceptance.withNote": "{label}: {note}",
  /** How a write answered: held for review (a success), or nothing to do. */
  "goal.notice.proposed": "Proposed for review — it applies once approved.",
  "goal.notice.unchanged": "Nothing to change — it already was.",
  /** The pasteable summary's end state line. */
  "goal.summary.doneWhen": "{label}: {endState}",
  "goal.who.title": "Who’s on it",
  "goal.who.failed": "Who’s on it couldn’t be read.",
  "goal.loading": "Loading goal…",
  "goal.fact.project": "Project",
  "goal.fact.kind": "Kind of work",
  "goal.id.goal": "Goal id",
  "goal.id.project": "Project id",
  "goal.done.declared": "Declared.",
  "goal.done.accepted": "Accepted.",
  "goal.done.sentBack": "Sent back.",
  "goal.done.reopened": "A new version is open.",
  "goal.done.move": "{label}: done.",
  "goal.work.failed": "Its jobs couldn’t be loaded.",
  "goal.work.retry": "Try again",
  "goal.work.truncated":
    "This goal holds more open jobs than the {n} read here.",
  "goal.work.group": "{label} ({n})",
  "goal.produced.title": "Produced",
  "goal.produced.group": "{label} ({n})",
  "goal.produced.more": "{n} more",
  "goal.produced.failed": "What its jobs made couldn’t be read.",
  "goal.produced.empty": "Nothing has been made for this goal yet.",
  "goal.invite.title": "Nothing is moving on this goal yet",
  "goal.invite.body": "Start work and its jobs show up here.",
  "goal.start": "Start work",
  "goal.start.failed": "Work couldn’t be started. Nothing was created.",
  "goal.nothingWaits": "Nothing waits on you",
  "goal.wait.label": "Waiting on",
  "goal.wait.all": "All",
  "goal.progress.title": "Progress by space",
  "goal.progress.open":
    "{n, plural, =0 {Nothing open} one {# open job} other {# open jobs}}",
  "goal.progress.asking": "{n} wait on you",
  "goal.progress.elsewhere":
    "{n, plural, one {# more open job is filed in another space} other {# more open jobs are filed in other spaces}}",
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
  /** The same, named for one check (a screen reader's label). */
  "goal.next.howFor": "{how}: {statement}",
  "goal.next.judge":
    "{named, select, yes {Waits on {name} to accept it.} other {Waits on the goal’s judge to accept it.}}",
  /** Followed by the session's title, a link. */
  "goal.next.workedIn": "Worked on in",
  "goal.next.working": "Someone works on it, in a job you can’t open.",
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
  "goal.next.passed.record":
    "{name} can’t start here yet: it asks for a record ({label}) that this form can’t choose.",
  "goal.next.passed.secret":
    "{name} can’t start here yet: it asks for a secret ({label}) that this form can’t take.",
  "goal.next.noneStarts":
    "No playbook can start from here. Start a job for this check instead.",
  "goal.next.blockedOnes":
    "{n, plural, one {# playbook that can’t start here} other {# playbooks that can’t start here}}",
  "goal.next.others":
    "{n, plural, one {# other playbook} other {# other playbooks}}",
  "goal.next.none": "No playbook fits this check yet.",
  "goal.next.noneHuman":
    "No playbook fits this check yet. A person judges it: start a job for it, and judge it there.",
  "goal.next.noneOutside":
    "No playbook fits this check. Someone outside decides it: record their answer.",
  "goal.note.readers": "Everybody who can see this goal can read it.",
  "goal.next.noneOwn":
    "This check is yours to answer: accept it once it is true.",
  "goal.next.startPlain": "Start a job",
  "goal.next.startNamed": "Start {name}",
  "goal.next.failed": "The playbooks for this check couldn’t be loaded.",
  "goal.next.busy": "That job is not on this check.",
  "goal.next.another": "Start another for this check",
};

export const fr: Catalog<typeof en> = {
  "goal.needs.title": "Attend votre réponse",
  "goal.moving.title": "En cours",
  "goal.moving.noWait": "En cours, aucune attente nommée",
  "goal.work.showAll": "Tout afficher ({n})",
  "goal.work.showLess": "Afficher moins",
  "goal.work.empty": "Aucun travail ouvert n’est rattaché à cet objectif.",
  "goal.work.emptyPaused":
    "Cet objectif est en pause : ses travaux sont suspendus jusqu’à la reprise.",
  "goal.work.emptyWaits": "Chaque travail ouvert vous attend, ci-dessus.",
  "goal.work.emptyPausedWaits":
    "Cet objectif est en pause. Ses travaux ouverts vous attendent, ci-dessus, et attendent une reprise.",
  "goal.rail.paused": "En pause : rien n’avance tant qu’il n’est pas repris.",
  "goal.doneWhen.title": "Terminé quand",
  // Not "Reprendre": on this page it also means resuming a paused goal.
  "goal.act.takeBack": "Retirer ma réponse",
  "goal.acceptance.withNote": "{label} : {note}",
  "goal.notice.proposed":
    "Proposé pour relecture : la modification s’applique une fois approuvée.",
  "goal.notice.unchanged": "Rien à changer : c’était déjà le cas.",
  "goal.summary.doneWhen": "{label} : {endState}",
  "goal.who.title": "Qui y travaille",
  "goal.who.failed": "Impossible de lire qui y travaille.",
  "goal.loading": "Chargement de l’objectif…",
  "goal.fact.project": "Projet",
  "goal.fact.kind": "Type de travail",
  "goal.id.goal": "Identifiant de l’objectif",
  "goal.id.project": "Identifiant du projet",
  "goal.done.declared": "Déclaré.",
  "goal.done.accepted": "Accepté.",
  "goal.done.sentBack": "Renvoyé.",
  "goal.done.reopened": "Une nouvelle version est ouverte.",
  "goal.done.move": "{label} : fait.",
  "goal.work.failed": "Ses travaux n’ont pas pu être chargés.",
  "goal.work.retry": "Réessayer",
  "goal.work.truncated":
    "Cet objectif compte plus de travaux ouverts que les {n} lus ici.",
  "goal.work.group": "{label} ({n})",
  "goal.produced.title": "Produit",
  "goal.produced.group": "{label} ({n})",
  "goal.produced.more": "{n} de plus",
  "goal.produced.failed": "Ce que ses travaux ont produit n’a pas pu être lu.",
  "goal.produced.empty": "Rien n’a encore été produit pour cet objectif.",
  "goal.invite.title": "Rien n’avance encore sur cet objectif",
  "goal.invite.body": "Démarrez un travail et il apparaîtra ici.",
  "goal.start": "Démarrer le travail",
  "goal.start.failed": "Le travail n’a pas pu démarrer. Rien n’a été créé.",
  "goal.nothingWaits": "Rien n’attend votre réponse",
  "goal.wait.label": "En attente de",
  "goal.wait.all": "Tout",
  "goal.progress.title": "Avancement par espace",
  "goal.progress.open":
    "{n, plural, =0 {Rien d’ouvert} one {# travail ouvert} other {# travaux ouverts}}",
  "goal.progress.asking": "{n} attendent votre réponse",
  "goal.progress.elsewhere":
    "{n, plural, one {# autre travail ouvert est rattaché à un autre espace} other {# autres travaux ouverts sont rattachés à d’autres espaces}}",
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
  "goal.next.howFor": "{how} : {statement}",
  "goal.next.judge":
    "{named, select, yes {En attente de l’accord de {name}.} other {En attente de l’accord du juge de l’objectif.}}",
  "goal.next.workedIn": "En cours dans",
  "goal.next.working":
    "Quelqu’un y travaille, dans un travail que vous ne pouvez pas ouvrir.",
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
  "goal.next.passed.record":
    "{name} ne peut pas encore démarrer d’ici : il demande une fiche ({label}) que ce formulaire ne sait pas choisir.",
  "goal.next.passed.secret":
    "{name} ne peut pas encore démarrer d’ici : il demande un secret ({label}) que ce formulaire ne sait pas recevoir.",
  "goal.next.noneStarts":
    "Aucun playbook ne peut démarrer d’ici. Démarrez plutôt un travail pour ce critère.",
  "goal.next.blockedOnes":
    "{n, plural, one {# playbook qui ne peut pas démarrer ici} other {# playbooks qui ne peuvent pas démarrer ici}}",
  "goal.next.others":
    "{n, plural, one {# autre playbook} other {# autres playbooks}}",
  "goal.next.none": "Aucun playbook ne convient encore à ce critère.",
  "goal.next.noneHuman":
    "Aucun playbook ne convient encore à ce critère. Une personne en juge : démarrez un travail, puis jugez-le là.",
  "goal.next.noneOutside":
    "Aucun playbook ne convient à ce critère. Quelqu’un d’extérieur en décide : notez sa réponse.",
  "goal.note.readers":
    "Toute personne qui voit cet objectif peut lire cette note.",
  "goal.next.noneOwn":
    "C’est à vous de répondre à ce critère : acceptez-le quand c’est vrai.",
  "goal.next.startPlain": "Démarrer un travail",
  "goal.next.startNamed": "Démarrer {name}",
  "goal.next.failed": "Les playbooks de ce critère n’ont pas pu être chargés.",
  "goal.next.busy": "Ce travail ne porte pas sur ce critère.",
  "goal.next.another": "En démarrer un autre pour ce critère",
};

export const GOAL_WORK_CATALOGS = { en, fr };
