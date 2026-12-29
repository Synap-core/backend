/**
 * The words of the script-once page (`ScriptOnceReview.tsx`), as catalogs
 * (`@synap-core/types/i18n`): English is the source and the type. DRAFT
 * French, awaiting the founder's review.
 *
 * The honest limit and the note on what the script touches are the POD's
 * words (the card carries them: `SCRIPT_ONCE_HONEST_LIMIT`, `touchesNote`).
 * English draws the card's own sentences; another language draws these
 * translations, kept to the same claims.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  title: "{who} asks to run a script once",
  "title.apiKey": "A request filed with your API key asks to run a script once",
  apiKeyNote:
    "No agent is named: this was filed with your own API key. Whoever holds that key can file it.",
  purposeBy: "{who} says it is for:",
  "purposeBy.apiKey": "The request says it is for:",
  "title.on": "On {computer}",
  "title.computer": "your computer",
  purposeTitle: "What it is for",
  whereToFind: "Where to find the key: {where}",
  computer: "Computer",
  computerId: "Computer id",
  runsAs: "Runs as",
  "runsAs.none": "the account its runner uses (not named)",
  limit: "Time limit",
  "limit.value": "{seconds, plural, one {# second} other {# seconds}}",
  logins: "Logins and files",
  "logins.yes":
    "This script can use your logins on this computer (GitHub, SSH, cloud tools) and read your files.",
  "logins.no":
    "This script runs in an empty private folder, without your logins.",
  program: "Runs with {interpreter}",
  keyName: "The key is given to the script as the variable {name}.",
  scriptTitle: "The script",
  scriptHint:
    "This is the whole script, exactly as it will run: long lines wrap, nothing is cut. Read all of it.",
  scriptLabel: "The script, {n, plural, one {# line} other {# lines}}",
  scriptLines: "{n, plural, one {# line} other {# lines}}",
  "runs.spaces": "Line {line} has {count} spaces in a row.",
  "runs.blank":
    "Lines {from} to {to} are blank: {count} blank lines in a row.",
  "runs.title": "Look closely at:",
  touchesTitle: "What the agent says it touches",
  touchesNone: "The agent named nothing.",
  "touches.note":
    "This is the agent’s own claim. Nothing checks it: read the script.",
  limitTitle: "What this does not protect",
  "limit.text":
    "The pod never shows this key to the agent. But if the agent works on this same computer with the same account as the script, nothing walls it off: it could run Synap with this computer’s own key, ask for this job and collect the key itself, read the script’s environment while it runs, or read the files and shell history the script leaves. Only a separate account on the computer (or another computer) closes that. Approve only a script you read, for a key you can revoke.",
  expires: "Open until {time}.",
  keyTitle: "Your key",
  keyLabel: "Key for the script",
  keyHint:
    "It goes to that computer only, for this one run, and is erased after. It is not shown again.",
  keyEmpty: "Paste the key to approve.",
  approve: "Approve and run once",
  approving: "Approving…",
  refuse: "Refuse",
  refusing: "Refusing…",
  readAgain: "Read it again",
  retry: "Try again",
  loading: "Reading the request…",
  failed: "Couldn’t read this request.",
  "gone.title": "This request isn’t here",
  "gone.body":
    "It may be another person’s, or the link is wrong. Nothing was approved.",
  "changed.title": "This request changed",
  "changed.body":
    "It is not the script you first read. Nothing was approved. Read it again before you decide.",
  "answered.body":
    "This request was answered or ended while you read it. Nothing was approved by this page.",
  "after.queued.title": "Approved. Waiting for the computer",
  "after.queued.body":
    "{computer} will pick it up when it next checks in. If it doesn’t within 30 minutes, the request ends and the key is erased.",
  "after.running.title": "Running now",
  "after.running.body": "The script is running on {computer}.",
  "after.succeeded.title": "Done",
  "after.succeeded.body":
    "The script ran on {computer} and finished. The key was erased.",
  "after.succeeded.bodyTimed":
    "The script ran on {computer} and finished in {seconds} s. The key was erased.",
  "after.failed.title": "It failed",
  "after.failed.body":
    "The script did not finish well on {computer}. The key was erased.",
  "after.failed.bodyCode":
    "The script did not finish well on {computer} (exit code {code}). The key was erased.",
  "after.refused.title": "Refused",
  "after.refused.body": "Nothing ran. The agent was told no.",
  "after.expired.title": "It ran out of time",
  "after.expired.body": "It was not run in time, so nothing ran. Any key was erased.",
  "after.computerFallback": "the computer",
  "after.agentLearns":
    "The agent learns only how it ended: done or failed, an exit code and how long it took. It does not see the key or what the script printed.",
  "state.queued": "Waiting for the computer",
  "state.running": "Running",
  "state.succeeded": "Done",
  "state.failed": "Failed",
  "state.refused": "Refused",
  "state.expired": "Expired",
  "state.awaiting_approval": "Waiting for you",
  "error.refuseFailed": "It wasn’t refused. Try again.",
  "error.lost":
    "No answer came back, so we can’t tell whether this was approved. Checking now. If this card is still here, it was not approved.",
  stop: "Stop it",
  stopping: "Stopping…",
  "stop.queued":
    "It has not started. Stopping takes it back, and the key is erased.",
  "stop.running":
    "It is running. Stopping ends it. The script already has the key in its own environment, and stopping cannot take it back from there.",
  "stop.asked":
    "Stop asked. The computer is told on its next check, and the key is erased from the pod.",
  "stop.done": "Stopped. Nothing will run.",
  "error.stopFailed": "It wasn’t stopped. Try again.",
  "error.declined": "Nothing was approved: you did not confirm.",
  "error.badKey": "The key can’t be used. Paste it again.",
  "error.noVault": "This pod can’t keep a key right now. Nothing was approved.",
  "error.computerOff":
    "That computer is off or not connected. Nothing was approved.",
  "error.signedIn": "Only you, signed in, can approve this.",
};

export const fr: Catalog<typeof en> = {
  title: "{who} demande d’exécuter un script une fois",
  "title.apiKey":
    "Une demande déposée avec votre clé d’API demande d’exécuter un script une fois",
  apiKeyNote:
    "Aucun agent n’est nommé : elle a été déposée avec votre propre clé d’API. Quiconque détient cette clé peut la déposer.",
  purposeBy: "{who} dit que c’est pour :",
  "purposeBy.apiKey": "La demande dit que c’est pour :",
  "title.on": "Sur {computer}",
  "title.computer": "votre ordinateur",
  purposeTitle: "À quoi il sert",
  whereToFind: "Où trouver la clé : {where}",
  computer: "Ordinateur",
  computerId: "Identifiant de l’ordinateur",
  runsAs: "Exécuté sous le compte",
  "runsAs.none": "celui qu’utilise son exécuteur (non nommé)",
  limit: "Durée maximale",
  "limit.value": "{seconds, plural, one {# seconde} other {# secondes}}",
  logins: "Connexions et fichiers",
  "logins.yes":
    "Ce script peut utiliser tes connexions sur cet ordinateur (GitHub, SSH, outils cloud) et lire tes fichiers.",
  "logins.no": "Ce script tourne dans un dossier vide, sans tes connexions.",
  program: "Exécuté avec {interpreter}",
  keyName: "La clé est donnée au script dans la variable {name}.",
  scriptTitle: "Le script",
  scriptHint:
    "Voici le script en entier, tel qu’il sera exécuté : les longues lignes passent à la ligne, rien n’est coupé. Lisez-le en entier.",
  scriptLabel: "Le script, {n, plural, one {# ligne} other {# lignes}}",
  scriptLines: "{n, plural, one {# ligne} other {# lignes}}",
  "runs.spaces": "La ligne {line} contient {count} espaces à la suite.",
  "runs.blank":
    "Les lignes {from} à {to} sont vides : {count} lignes vides à la suite.",
  "runs.title": "À regarder de près :",
  touchesTitle: "Ce que l’agent dit toucher",
  touchesNone: "L’agent n’a rien indiqué.",
  "touches.note":
    "C’est ce que l’agent affirme. Rien ne le vérifie : lisez le script.",
  limitTitle: "Ce que cela ne protège pas",
  "limit.text":
    "Le pod ne montre jamais cette clé à l’agent. Mais si l’agent travaille sur ce même ordinateur, avec le même compte que le script, rien ne l’en sépare : il pourrait lancer Synap avec la clé propre de cet ordinateur, demander cette tâche et récupérer la clé lui-même, lire l’environnement du script pendant qu’il tourne, ou lire les fichiers et l’historique du terminal que le script laisse. Seul un compte séparé sur l’ordinateur (ou un autre ordinateur) l’empêche. N’approuvez qu’un script que vous avez lu, pour une clé que vous pouvez révoquer.",
  expires: "Ouverte jusqu’à {time}.",
  keyTitle: "Votre clé",
  keyLabel: "Clé pour le script",
  keyHint:
    "Elle va uniquement à cet ordinateur, pour cette seule exécution, puis elle est effacée. Elle ne s’affiche plus.",
  keyEmpty: "Collez la clé pour approuver.",
  approve: "Approuver et exécuter une fois",
  approving: "Approbation…",
  refuse: "Refuser",
  refusing: "Refus…",
  readAgain: "Le relire",
  retry: "Réessayer",
  loading: "Lecture de la demande…",
  failed: "Impossible de lire cette demande.",
  "gone.title": "Cette demande n’est pas ici",
  "gone.body":
    "Elle est peut-être à quelqu’un d’autre, ou le lien est faux. Rien n’a été approuvé.",
  "changed.title": "Cette demande a changé",
  "changed.body":
    "Ce n’est plus le script que vous avez lu d’abord. Rien n’a été approuvé. Relisez-la avant de décider.",
  "answered.body":
    "Cette demande a reçu une réponse ou s’est terminée pendant votre lecture. Rien n’a été approuvé par cette page.",
  "after.queued.title": "Approuvé. En attente de l’ordinateur",
  "after.queued.body":
    "{computer} la prendra à sa prochaine connexion. Sinon, au bout de 30 minutes, la demande se termine et la clé est effacée.",
  "after.running.title": "En cours",
  "after.running.body": "Le script s’exécute sur {computer}.",
  "after.succeeded.title": "Terminé",
  "after.succeeded.body":
    "Le script s’est exécuté sur {computer} et s’est terminé. La clé a été effacée.",
  "after.succeeded.bodyTimed":
    "Le script s’est exécuté sur {computer} et s’est terminé en {seconds} s. La clé a été effacée.",
  "after.failed.title": "Échec",
  "after.failed.body":
    "Le script ne s’est pas bien terminé sur {computer}. La clé a été effacée.",
  "after.failed.bodyCode":
    "Le script ne s’est pas bien terminé sur {computer} (code de sortie {code}). La clé a été effacée.",
  "after.refused.title": "Refusé",
  "after.refused.body": "Rien n’a été exécuté. L’agent a reçu un refus.",
  "after.expired.title": "Le délai est passé",
  "after.expired.body":
    "Il n’a pas été exécuté à temps, donc rien n’a tourné. Toute clé a été effacée.",
  "after.computerFallback": "l’ordinateur",
  "after.agentLearns":
    "L’agent apprend seulement comment cela s’est terminé : réussi ou échoué, un code de sortie et la durée. Il ne voit ni la clé ni ce que le script a affiché.",
  "state.queued": "En attente de l’ordinateur",
  "state.running": "En cours",
  "state.succeeded": "Terminé",
  "state.failed": "Échec",
  "state.refused": "Refusé",
  "state.expired": "Expiré",
  "state.awaiting_approval": "En attente de vous",
  "error.refuseFailed": "Le refus n’a pas été enregistré. Réessayez.",
  "error.lost":
    "Aucune réponse n’est revenue : nous ne savons pas si c’est approuvé. Vérification en cours. Si cette carte est toujours là, ce n’est pas approuvé.",
  stop: "L’arrêter",
  stopping: "Arrêt…",
  "stop.queued":
    "Il n’a pas démarré. L’arrêter le retire, et la clé est effacée.",
  "stop.running":
    "Il tourne. L’arrêter le termine. Le script a déjà la clé dans son propre environnement : l’arrêter ne peut pas la lui reprendre.",
  "stop.asked":
    "Arrêt demandé. L’ordinateur en est informé à sa prochaine connexion, et la clé est effacée du pod.",
  "stop.done": "Arrêté. Rien ne s’exécutera.",
  "error.stopFailed": "L’arrêt n’a pas été enregistré. Réessayez.",
  "error.declined": "Rien n’a été approuvé : vous n’avez pas confirmé.",
  "error.badKey": "La clé est inutilisable. Collez-la à nouveau.",
  "error.noVault":
    "Ce pod ne peut pas garder de clé pour le moment. Rien n’a été approuvé.",
  "error.computerOff":
    "Cet ordinateur est éteint ou non connecté. Rien n’a été approuvé.",
  "error.signedIn": "Seul vous, connecté, pouvez approuver ceci.",
};

export const SCRIPT_ONCE_CATALOGS = { en, fr };
