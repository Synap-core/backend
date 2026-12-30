/**
 * The words of `/make`, as catalogs (`@synap-core/types/i18n`): English is the
 * source and the type. DRAFT French, awaiting the founder's review.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "ask.question": "What should it do?",
  "ask.placeholder": "A random episode of my favourite show, with its link",
  "ask.make": "Make it",
  "ask.draft": "You have a draft: {name}",
  "ask.continue": "Continue",
  "ask.noSpace":
    "Only an owner or admin of a space can keep a cell in it. Ask one of them to make this one.",
  "ask.spacesFailed": "Couldn’t read your spaces.",
  "move.title": "Bring “{name}” to your pod",
  "move.line":
    "It is made again as a cell. The copy on this computer stays until you keep the new one.",
  "move.wish": "The same thing. Keep what it does and how it looks.",
  "move.failed":
    "This computer did not hand it over. Nothing was changed: close this window and try again.",
  "making.new": "Making it",
  "making.change": "Changing it",
  "making.line": "The cell is being written. This can take a few minutes.",
  "making.stop": "Stop",
  "making.stopped": "Stopped. What was being written is thrown away.",
  "making.failed": "It couldn’t be made. Try again.",
  "making.notACell":
    "What came back can’t run as a cell. Try again, or say it another way.",
  "cell.sites":
    "It gets its data from {sites}. This preview can’t: the data loads once you allow it.",
  "cell.sitesAllowed":
    "It gets its data from {sites}. This preview can’t: the data loads once you keep it.",
  "cell.sample": "This preview runs on sample data.",
  "cell.change": "Change something",
  "cell.changeIt": "Change it",
  "cell.keep": "Keep it",
  "cell.space": "Keep it in",
  "cell.saveFailed": "It couldn’t be kept. Nothing was saved.",
  "sites.title.one": "Let this cell read this website?",
  "sites.title.many": "Let this cell read these websites?",
  "sites.line":
    "“{name}” gets its data there each time someone opens it. It can reach no other website.",
  "sites.new": "New",
  "sites.yes": "Allow and keep it",
  "sites.no": "Not now",
  "draft.held": "Not kept yet. A draft stays in this browser.",
  "draft.lost":
    "Not kept yet, and this browser can’t hold a draft: closing this page loses it.",
  "conflict.line":
    "Someone else saved this cell while you were changing it. If you keep yours, theirs stays in its versions.",
  "conflict.mine": "Keep mine",
  "conflict.theirs": "Open theirs",
  "kept.line": "Kept in {space}. Find it by its name in the command bar.",
  "kept.open": "Open it",
  "kept.stillHere":
    "It is on your pod. The copy on this computer could not be removed.",
  "locked.title": "This cell isn’t changed here",
  "locked.line":
    "Every space uses it, or it is not drawn from code of its own.",
  "locked.open": "Open its page",
} as const;

export const fr: Catalog<typeof en> = {
  "ask.question": "Que doit-elle faire ?",
  "ask.placeholder": "Un épisode au hasard de ma série préférée, avec son lien",
  "ask.make": "Créer",
  "ask.draft": "Vous avez un brouillon : {name}",
  "ask.continue": "Continuer",
  "ask.noSpace":
    "Seul un propriétaire ou un administrateur d’un espace peut y garder une cellule. Demandez à l’un d’eux de créer celle-ci.",
  "ask.spacesFailed": "Vos espaces n’ont pas pu être lus.",
  "move.title": "Mettre « {name} » sur votre pod",
  "move.line":
    "Elle est refaite en cellule. La copie sur cet ordinateur reste jusqu’à ce que vous gardiez la nouvelle.",
  "move.wish": "La même chose. Garde ce qu’elle fait et son apparence.",
  "move.failed":
    "Cet ordinateur ne l’a pas transmise. Rien n’a changé : fermez cette fenêtre et réessayez.",
  "making.new": "Création en cours",
  "making.change": "Modification en cours",
  "making.line":
    "La cellule est en cours d’écriture. Cela peut prendre quelques minutes.",
  "making.stop": "Arrêter",
  "making.stopped": "Arrêté. Ce qui était en cours d’écriture est jeté.",
  "making.failed": "La création a échoué. Réessayez.",
  "making.notACell":
    "Le résultat ne peut pas fonctionner comme cellule. Réessayez, ou dites-le autrement.",
  "cell.sites":
    "Ses données viennent de {sites}. Cet aperçu n’y a pas accès : elles se chargent quand vous l’autorisez.",
  "cell.sitesAllowed":
    "Ses données viennent de {sites}. Cet aperçu n’y a pas accès : elles se chargent quand vous la gardez.",
  "cell.sample": "Cet aperçu utilise des données d’exemple.",
  "cell.change": "Changer quelque chose",
  "cell.changeIt": "Modifier",
  "cell.keep": "Garder",
  "cell.space": "Garder dans",
  "cell.saveFailed": "Elle n’a pas pu être gardée. Rien n’a été enregistré.",
  "sites.title.one": "Autoriser cette cellule à lire ce site ?",
  "sites.title.many": "Autoriser cette cellule à lire ces sites ?",
  "sites.line":
    "« {name} » y prend ses données chaque fois que quelqu’un l’ouvre. Elle ne peut atteindre aucun autre site.",
  "sites.new": "Nouveau",
  "sites.yes": "Autoriser et garder",
  "sites.no": "Pas maintenant",
  "draft.held": "Pas encore gardée. Un brouillon reste dans ce navigateur.",
  "draft.lost":
    "Pas encore gardée, et ce navigateur ne peut pas garder de brouillon : fermer cette page la perd.",
  "conflict.line":
    "Quelqu’un d’autre a enregistré cette cellule pendant votre modification. Si vous gardez la vôtre, l’autre reste dans ses versions.",
  "conflict.mine": "Garder la mienne",
  "conflict.theirs": "Ouvrir l’autre",
  "kept.line":
    "Gardée dans {space}. Retrouvez-la par son nom dans la barre de commande.",
  "kept.open": "Ouvrir",
  "kept.stillHere":
    "Elle est sur votre pod. La copie sur cet ordinateur n’a pas pu être retirée.",
  "locked.title": "Cette cellule ne se modifie pas ici",
  "locked.line":
    "Tous les espaces l’utilisent, ou elle n’est pas dessinée par son propre code.",
  "locked.open": "Ouvrir sa page",
};
