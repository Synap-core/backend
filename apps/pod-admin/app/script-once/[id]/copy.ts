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
  "title.on": "On {computer}",
  "title.computer": "your computer",
  purposeTitle: "What it is for",
  whereToFind: "Where to find the key: {where}",
  computer: "Computer",
  limit: "Time limit",
  "limit.value": "{seconds, plural, one {# second} other {# seconds}}",
  program: "Runs with {interpreter}",
  keyName: "The key is given to the script as the variable {name}.",
  scriptTitle: "The script",
  scriptHint:
    "This is the whole script, exactly as it will run. Read all of it.",
  scriptLabel: "The script, {n, plural, one {# line} other {# lines}}",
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
  "error.approveFailed": "It wasn’t approved. Nothing ran. Try again.",
  "error.declined": "Nothing was approved: you did not confirm.",
  "error.badKey": "The key can’t be used. Paste it again.",
  "error.noVault": "This pod can’t keep a key right now. Nothing was approved.",
  "error.computerOff":
    "That computer is off or not connected. Nothing was approved.",
  "error.signedIn": "Only you, signed in, can approve this.",
};

export const fr: Catalog<typeof en> = {
  title: "{who} demande d’exécuter un script une fois",
  "title.on": "Sur {computer}",
  "title.computer": "votre ordinateur",
  purposeTitle: "À quoi il sert",
  whereToFind: "Où trouver la clé : {where}",
  computer: "Ordinateur",
  limit: "Durée maximale",
  "limit.value": "{seconds, plural, one {# seconde} other {# secondes}}",
  program: "Exécuté avec {interpreter}",
  keyName: "La clé est donnée au script dans la variable {name}.",
  scriptTitle: "Le script",
  scriptHint:
    "Voici le script en entier, tel qu’il sera exécuté. Lisez-le en entier.",
  scriptLabel: "Le script, {n, plural, one {# ligne} other {# lignes}}",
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
  "error.approveFailed":
    "L’approbation n’a pas été enregistrée. Rien n’a été exécuté. Réessayez.",
  "error.declined": "Rien n’a été approuvé : vous n’avez pas confirmé.",
  "error.badKey": "La clé est inutilisable. Collez-la à nouveau.",
  "error.noVault":
    "Ce pod ne peut pas garder de clé pour le moment. Rien n’a été approuvé.",
  "error.computerOff":
    "Cet ordinateur est éteint ou non connecté. Rien n’a été approuvé.",
  "error.signedIn": "Seul vous, connecté, pouvez approuver ceci.",
};

export const SCRIPT_ONCE_CATALOGS = { en, fr };
