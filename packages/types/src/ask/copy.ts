/**
 * The ASK CARD's words (`ASK_COPY`, `./card.ts`), as catalogs
 * (`@synap-core/types/i18n`): English is the source and the type, French
 * translates it. DRAFT French ("vous"), awaiting the founder's review with
 * the vocabulary's. What an agent or a person wrote (a label, a quote, a
 * reason, a service or space name) is a param, printed as written.
 *
 * `{job}` and `{step}` are the vocabulary's nouns for a session and a stage
 * in the same locale (`resolveObjectNoun`), lower-cased for a sentence. The
 * French articles agree with today's nouns ("le travail", "la prochaine
 * étape"): a new French noun re-reads these four messages.
 */
import { ambientCatalogLocale } from "../i18n/ambient.js";
import { createT, type Catalog, type Locale } from "../i18n/index.js";

export const en = {
  "ask.yes": "Yes",
  "ask.no": "No",
  "ask.didThis": "I did this",
  "ask.notMine": "Not mine",
  "ask.nextTime": "Next time: {line}",
  "ask.automateNextTime": "Automate this next time",
  "ask.notMineReceipt": "Not mine: {label}",
  "ask.refuseReason": "Tell the agent why (optional)",
  "ask.refuseConsequence":
    "The agent gets this back with your reason and picks its next step. Nothing is handed over.",
  "ask.talk": "Talk it through",
  "ask.answerDoor": "Answer…",
  "ask.movedOn": "This one moved on",
  "ask.askChanged": "The question changed. Check your answer.",
  "ask.failedTitle": "Didn't go through",
  "ask.doneByYou": "Done by you",
  "ask.youAnswered": "You answered: {answer}",
  "ask.agentHasIt": "The agent has it back.",
  "ask.lookedAt": "What I looked at",
  "ask.whyHeading": "Why",
  "ask.followedAiPick": "Followed AI pick",
  "ask.choseDifferently": "Chose differently from AI",
  "ask.aiPicked": "AI picked: {label}",
  "ask.neededBy": "Needed by {when}",
  "ask.neededIn": "Needed in {span}",
  "ask.overdueBy": "Overdue by {span}",
  "ask.provideTitle": "Not answerable here yet",
  "ask.provideBody": "Talk it through with the agent.",
  "ask.provideConnect": "Connect {service}",
  "ask.provideUseExisting": "Use an account you already connected",
  "ask.provideWhichAccount": "Which account?",
  "ask.provideConnectUnavailable":
    "{reason, select, no_broker {This pod can't connect accounts yet. A pod admin sets that up.} not_offered {This pod does not offer a {service} connection yet. A pod admin can add it.} other {Couldn't check which connections this pod offers. Try again in a moment.}}",
  "ask.provideAccountShared": "Shared with the pod",
  "ask.provideAccountNeedsSignIn": "Needs signing in again",
  "ask.provideWaitingForConnection":
    "Finish connecting {service}. This answers itself when it is done.",
  "ask.provideUpload": "Upload a file",
  "ask.provideLandsIn": "It will be saved in {space}.",
  "ask.providePickSecret": "Pick a secret from your vault",
  "ask.provideAddSecret": "Add the secret",
  "ask.provideAddSecretInApp":
    "New secrets are added in the Synap app, never typed here.",
  // The cap said as a cap, "up to" (review S11), as the option says it. The
  // noun is the vocabulary's ({job}): the card face never says "session"
  // (founder G1, `card-words.test.ts`).
  "ask.provideGrantNote":
    "{agent} can read it for up to {minutes, plural, one {# minute} other {# minutes}}, in this {job} only.",
  "ask.provideGrantOnceNote":
    "{agent} can read it once, within {minutes, plural, one {# minute} other {# minutes}}, in this {job} only.",
  "ask.provideStandingGrantNote":
    "{agent} can already read this secret, until you take it back. Nothing new is granted.",
  "ask.provideNoPurpose": "The agent did not say what it is for.",
  "ask.provideNoGrantNote":
    "No agent will be able to read it yet. The agent has to ask for access.",
  "ask.provideAgentChangedTitle": "No agent can read your secret yet",
  "ask.provideAgentChangedBody":
    "The agent working on this changed. Reopen it to see who gets access.",
  "ask.provideUploadKept":
    "The file was saved in {space}, but it wasn't handed over.",
  "ask.draftStarted":
    "{named, select, yes {{agent} started {work}} other {An agent started {work}}}",
  "ask.answeredByYou": "You answered",
  "ask.relayedBy":
    "{named, select, yes {Answered in chat · relayed by {agent}} other {Answered in chat · relayed}}",
  "ask.relayConfirmed":
    "{named, select, yes {You confirmed what {agent} relayed} other {You confirmed the relayed answer}}",
  "ask.awaitingYourTap":
    "{named, select, yes {Relayed by {agent} · needs your tap} other {Relayed · needs your tap}}",
  "ask.confirmRelayed": "Confirm",
  "ask.notWhatISaid": "Not what I said",
  "ask.youSaid": "You said “{quote}”",
  "ask.relayConfirmedReceipt": "Confirmed · {heading}",
  "ask.relayRejectedReceipt": "Not recorded · the question is yours again",
  "ask.withdrawn":
    "{noted, select, yes {Withdrawn · {note}} other {Withdrawn}}",
  "ask.closedSessionEnded": "Closed · the {job} ended",
  // Someone's words, quoted (`relayedWords`).
  "ask.quoted": "“{words}”",
  "ask.askedAgo": "Asked {span} ago",
  "ask.addNote": "Add a note",
  "ask.note": "Note",
  "ask.recommended": "Recommended",
  // A choose drawn as one recommendation: the fold, and Refuse as a deferral.
  "ask.otherOptions":
    "{n, plural, one {Other option (#)} other {Other options (#)}}",
  "ask.notNow": "Not now",
  // What raised an ask no agent asked (`askCause`), and its date.
  "ask.cause.decision": "From a proposed decision",
  "ask.cause.gate": "Before the {job}'s next {step}",
  "ask.cause.run": "From the run",
  "ask.cause.external_approval": "From the external agent's run",
  "ask.cause.param": "From the playbook's inputs",
  "ask.cause.criterion": "From the {job}'s checks",
  "ask.cause.playbook": "From the playbook",
  // A cause kind a newer pod sends: the ask still lives in a session.
  "ask.cause.unknown": "From the {job}",
  "ask.cause.withDate": "{cause} · {at}",
  // What closes a question without the person (`describeResolvesWhen`,
  // `./card.ts`). `{pr}`, `{repo}`, `{job}` are the dev fact's one name
  // (`untilFactLabel`); `{noun}` the vocabulary's, lower-cased.
  "ask.resolvesWhen.changeMerged": "Closes by itself when {pr} merges",
  "ask.resolvesWhen.changeClosed":
    "Closes by itself when {pr} is closed without merging",
  "ask.resolvesWhen.changeChecksFailed":
    "Closes by itself when the checks on {pr} fail",
  "ask.resolvesWhen.changeChecksGreen":
    "Closes by itself when the checks on {pr} pass",
  "ask.resolvesWhen.changeSettles":
    "Closes by itself when {pr} merges, is closed or fails its checks",
  "ask.resolvesWhen.mainGreen": "Closes by itself when {repo} is green again",
  "ask.resolvesWhen.jobEnds":
    "{verdict, select, passed {Closes by itself when {job} passes} failed {Closes by itself when {job} fails} other {Closes by itself when {job} finishes}}",
  "ask.resolvesWhen.aiBack": "Closes by itself when this pod’s AI is back",
  "ask.resolvesWhen.spaceCurrent":
    "{named, select, yes {Closes by itself when “{name}” is up to date} other {Closes by itself when the space it waits on is up to date}}",
  "ask.resolvesWhen.answered":
    "{named, select, yes {Closes by itself when “{name}” is answered} other {Closes by itself when the other question is answered}}",
  "ask.resolvesWhen.proposalDecided":
    "Closes by itself when the change it waits on is approved or refused",
  "ask.resolvesWhen.date": "Closes by itself on {date}",
  "ask.resolvesWhen.moves":
    "{named, select, yes {Closes by itself when “{name}” moves} other {Closes by itself when the {noun} it waits on moves}}",
  "ask.resolvesWhen.movesTo":
    "{named, select, yes {Closes by itself when “{name}” reaches {status}} other {Closes by itself when the {noun} it waits on reaches {status}}}",
  // A question that CLOSED on its own (`describeAskClosed`, `./card.ts`): the
  // card's line and its room's line, then what happened (`{why}`), in plain
  // words with the time it closed, never an id.
  "ask.closed.line": "Closed on its own: {why}",
  // A waiting request that ends unanswered (`requestEndsLine`, `./card.ts`):
  // said where it is shown, from its fate's end time.
  "ask.ends.line": "Ends {date} if nobody decides",
  "ask.closed.room": "“{question}” closed on its own: {why}.",
  // A permission question its request's Allow closed (`askAllowedRoomLine`).
  // Never "you allowed": the room is the asker's person's, and a pod admin may
  // be the one who allowed it.
  "ask.allowed.room":
    "“{question}” closed: “{permission}” is now allowed for this key. What it blocked can run again.",
  // A question whose fact had ALREADY happened when it was filed (the birth
  // policy): the door's reply to the asker. It was never put to the person.
  "ask.notAsked": "Not asked: {why}, before the question was filed.",
  // A question nobody answered in time went back to the agent (the lapse).
  "ask.lapsed.room":
    "“{question}” went back to the agent: nobody answered it in {days} days.",
  // A decision's card in the room, as text an AI reads too (founder, 28 Dec
  // 2026, `./decision-room.ts`): what is chosen between, then what was decided.
  "ask.decision.options": "Options:",
  "ask.decision.recommended": "{label} (recommended)",
  "ask.decision.decided": "Decided: {title} → {choice}, {date}",
  "ask.decision.decidedBy": "Decided: {title} → {choice}, by {name}, {date}",
  // The person's tap on a decision's card, said in the room as them.
  "ask.decision.tapRoom": "{name} decided “{title}”: {choice}",
  "ask.decision.tapRoomNoName": "Decided “{title}”: {choice}",
  // A question the person had already answered (same subject, asked the same
  // way, within 30 days; plan §11.4 A4): never asked again, and said in the
  // room so they can answer anew.
  "ask.notAskedAgain.room":
    "Not asked again: “{question}”. You answered this on {date}: {answer}",
  // A form whose every field was already on file (A4 check 2): not asked;
  // the values said, so the person can correct one an agent wrote.
  "ask.notAskedOnFile.room":
    "Not asked: “{question}”. Already on file: {values}",
  "ask.onFile.byAgent": "{label}: {value} (written by an agent)",
  "ask.onFile.value": "{label}: {value}",
  "ask.closedBy.request":
    "{named, select, yes {the request “{name}”} other {the request it waited on}} {to, select, approved {was approved} rejected {was refused} expired {expired} withdrawn {was withdrawn} other {was settled}} at {time}",
  "ask.closedBy.pr":
    "{pr} {to, select, merged {merged} closed {was closed without merging} checks_green {passed its checks} checks_failed {failed its checks} other {settled}} at {time}",
  "ask.closedBy.mainGreen": "{repo} was green again at {time}",
  "ask.closedBy.job":
    "{job} {to, select, passed {passed} failed {failed} other {finished}} at {time}",
  "ask.closedBy.aiBack": "this pod’s AI was back at {time}",
  "ask.closedBy.spaceCurrent":
    "{named, select, yes {“{name}”} other {the space it waited on}} was up to date at {time}",
  "ask.closedBy.answered":
    "{named, select, yes {“{name}”} other {the other question}} {to, select, ended {ended without an answer} other {was answered}} at {time}",
  "ask.closedBy.date": "the date it waited for came at {time}",
  "ask.closedBy.moved":
    "{named, select, yes {“{name}”} other {the {noun} it waited on}} reached {status} at {time}",
} as const;

export const fr: Catalog<typeof en> = {
  "ask.yes": "Oui",
  "ask.no": "Non",
  "ask.didThis": "Je l’ai fait",
  "ask.notMine": "Pas pour moi",
  "ask.nextTime": "La prochaine fois : {line}",
  "ask.automateNextTime": "Automatiser la prochaine fois",
  "ask.notMineReceipt": "Pas pour moi : {label}",
  "ask.refuseReason": "Dites à l’agent pourquoi (facultatif)",
  "ask.refuseConsequence":
    "L’agent reçoit votre refus avec votre raison et choisit la suite. Rien n’est transmis.",
  "ask.talk": "En discuter",
  "ask.answerDoor": "Répondre…",
  "ask.movedOn": "Cette demande a avancé",
  "ask.askChanged": "La question a changé. Vérifiez votre réponse.",
  "ask.failedTitle": "Cela n’a pas abouti",
  "ask.doneByYou": "Fait par vous",
  "ask.youAnswered": "Vous avez répondu : {answer}",
  "ask.agentHasIt": "L’agent a repris la main.",
  "ask.lookedAt": "Ce que j’ai consulté",
  "ask.whyHeading": "Pourquoi",
  "ask.followedAiPick": "Choix de l’IA suivi",
  "ask.choseDifferently": "Choix différent de l’IA",
  "ask.aiPicked": "Choix de l’IA : {label}",
  "ask.neededBy": "Attendu pour {when}",
  "ask.neededIn": "Attendu dans {span}",
  "ask.overdueBy": "En retard de {span}",
  "ask.provideTitle": "Pas encore possible de répondre ici",
  "ask.provideBody": "Voyez-le avec l’agent.",
  "ask.provideConnect": "Connecter {service}",
  "ask.provideUseExisting": "Utiliser un compte déjà connecté",
  "ask.provideWhichAccount": "Quel compte ?",
  "ask.provideConnectUnavailable":
    "{reason, select, no_broker {Ce pod ne peut pas encore connecter de comptes. Un administrateur du pod s’en charge.} not_offered {Ce pod ne propose pas encore de connexion {service}. Un administrateur du pod peut l’ajouter.} other {Impossible de vérifier les connexions que ce pod propose. Réessayez dans un instant.}}",
  "ask.provideAccountShared": "Partagé avec le pod",
  "ask.provideAccountNeedsSignIn": "Reconnexion nécessaire",
  "ask.provideWaitingForConnection":
    "Terminez la connexion à {service}. La réponse se fait d’elle-même une fois terminée.",
  "ask.provideUpload": "Envoyer un fichier",
  "ask.provideLandsIn": "Il sera enregistré dans {space}.",
  "ask.providePickSecret": "Choisissez un secret dans votre coffre",
  "ask.provideAddSecret": "Ajouter le secret",
  "ask.provideAddSecretInApp":
    "Les nouveaux secrets s’ajoutent dans l’app Synap, jamais saisis ici.",
  "ask.provideGrantNote":
    "{agent} peut le lire jusqu’à {minutes, plural, one {# minute} other {# minutes}}, dans ce {job} seulement.",
  "ask.provideGrantOnceNote":
    "{agent} peut le lire une fois, dans les {minutes, plural, one {# minute} other {# minutes}}, dans ce {job} seulement.",
  "ask.provideStandingGrantNote":
    "{agent} peut déjà lire ce secret, jusqu’à ce que vous le repreniez. Rien de nouveau n’est accordé.",
  "ask.provideNoPurpose": "L’agent n’a pas dit à quoi il sert.",
  "ask.provideNoGrantNote":
    "Aucun agent ne pourra le lire pour l’instant. L’agent doit demander l’accès.",
  "ask.provideAgentChangedTitle":
    "Aucun agent ne peut encore lire votre secret",
  "ask.provideAgentChangedBody":
    "L’agent qui travaille sur ceci a changé. Rouvrez-le pour voir qui y a accès.",
  "ask.provideUploadKept":
    "Le fichier a été enregistré dans {space}, mais il n’a pas été transmis.",
  "ask.draftStarted":
    "{named, select, yes {{agent} a commencé {work}} other {Un agent a commencé {work}}}",
  "ask.answeredByYou": "Vous avez répondu",
  "ask.relayedBy":
    "{named, select, yes {Répondu dans le chat · relayé par {agent}} other {Répondu dans le chat · relayé}}",
  "ask.relayConfirmed":
    "{named, select, yes {Vous avez confirmé ce que {agent} a relayé} other {Vous avez confirmé la réponse relayée}}",
  "ask.awaitingYourTap":
    "{named, select, yes {Relayé par {agent} · attend votre confirmation} other {Relayé · attend votre confirmation}}",
  "ask.confirmRelayed": "Confirmer",
  "ask.notWhatISaid": "Ce n’est pas ce que j’ai dit",
  "ask.youSaid": "Vous avez dit « {quote} »",
  "ask.relayConfirmedReceipt": "Confirmé · {heading}",
  "ask.relayRejectedReceipt": "Non enregistré · la question vous revient",
  "ask.withdrawn": "{noted, select, yes {Retirée · {note}} other {Retirée}}",
  "ask.closedSessionEnded": "Close · le {job} est terminé",
  "ask.quoted": "« {words} »",
  "ask.askedAgo": "Demandé il y a {span}",
  "ask.addNote": "Ajouter une note",
  "ask.note": "Note",
  "ask.recommended": "Recommandé",
  "ask.otherOptions":
    "{n, plural, one {Autre option (#)} other {Autres options (#)}}",
  "ask.notNow": "Pas maintenant",
  "ask.cause.decision": "D’une décision proposée",
  "ask.cause.gate": "Avant la prochaine {step} du {job}",
  "ask.cause.run": "De l’exécution",
  "ask.cause.external_approval": "De l’exécution de l’agent externe",
  "ask.cause.param": "Des entrées du playbook",
  "ask.cause.criterion": "Des vérifications du {job}",
  "ask.cause.playbook": "Du playbook",
  "ask.cause.unknown": "Du {job}",
  "ask.cause.withDate": "{cause} · {at}",
  "ask.resolvesWhen.changeMerged": "Se ferme seule quand {pr} est fusionnée",
  "ask.resolvesWhen.changeClosed":
    "Se ferme seule quand {pr} est fermée sans fusion",
  "ask.resolvesWhen.changeChecksFailed":
    "Se ferme seule quand les vérifications de {pr} échouent",
  "ask.resolvesWhen.changeChecksGreen":
    "Se ferme seule quand les vérifications de {pr} passent",
  "ask.resolvesWhen.changeSettles":
    "Se ferme seule quand {pr} est fusionnée, fermée ou échoue à ses vérifications",
  "ask.resolvesWhen.mainGreen": "Se ferme seule quand {repo} repasse au vert",
  "ask.resolvesWhen.jobEnds":
    "{verdict, select, passed {Se ferme seule quand {job} réussit} failed {Se ferme seule quand {job} échoue} other {Se ferme seule quand {job} se termine}}",
  "ask.resolvesWhen.aiBack":
    "Se ferme seule quand l’IA de ce pod est de retour",
  "ask.resolvesWhen.spaceCurrent":
    "{named, select, yes {Se ferme seule quand « {name} » est à jour} other {Se ferme seule quand l’espace attendu est à jour}}",
  "ask.resolvesWhen.answered":
    "{named, select, yes {Se ferme seule quand « {name} » a sa réponse} other {Se ferme seule quand l’autre question a sa réponse}}",
  "ask.resolvesWhen.proposalDecided":
    "Se ferme seule quand la modification attendue est acceptée ou refusée",
  "ask.resolvesWhen.date": "Se ferme seule le {date}",
  "ask.resolvesWhen.moves":
    "{named, select, yes {Se ferme seule quand « {name} » change} other {Se ferme seule quand l’élément attendu ({noun}) change}}",
  "ask.resolvesWhen.movesTo":
    "{named, select, yes {Se ferme seule quand « {name} » passe à {status}} other {Se ferme seule quand l’élément attendu ({noun}) passe à {status}}}",
  "ask.closed.line": "Fermée d’elle-même : {why}",
  "ask.ends.line": "Se termine le {date} si personne ne décide",
  "ask.closed.room": "« {question} » s’est fermée d’elle-même : {why}.",
  "ask.allowed.room":
    "« {question} » est fermée : « {permission} » est maintenant autorisé pour cette clé. Ce qu’elle bloquait peut reprendre.",
  "ask.notAsked": "Pas posée : {why}, avant que la question soit déposée.",
  "ask.lapsed.room":
    "« {question} » est revenue à l’agent : personne n’y a répondu en {days} jours.",
  "ask.decision.options": "Options :",
  "ask.decision.recommended": "{label} (recommandé)",
  "ask.decision.decided": "Décidé : {title} → {choice}, le {date}",
  "ask.decision.decidedBy":
    "Décidé : {title} → {choice}, par {name}, le {date}",
  "ask.decision.tapRoom": "{name} a décidé « {title} » : {choice}",
  "ask.decision.tapRoomNoName": "Décidé « {title} » : {choice}",
  "ask.notAskedAgain.room":
    "Pas reposée : « {question} ». Vous y avez répondu le {date} : {answer}",
  "ask.notAskedOnFile.room":
    "Pas posée : « {question} ». Déjà enregistré : {values}",
  "ask.onFile.byAgent": "{label} : {value} (écrit par un agent)",
  "ask.onFile.value": "{label} : {value}",
  "ask.closedBy.request":
    "{named, select, yes {la demande « {name} »} other {la demande attendue}} {to, select, approved {a été acceptée} rejected {a été refusée} expired {a expiré} withdrawn {a été retirée} other {a été réglée}} à {time}",
  "ask.closedBy.pr":
    "{pr} {to, select, merged {a été fusionnée} closed {a été fermée sans fusion} checks_green {a passé ses vérifications} checks_failed {a échoué à ses vérifications} other {s’est réglée}} à {time}",
  "ask.closedBy.mainGreen": "{repo} est repassé au vert à {time}",
  "ask.closedBy.job":
    "{job} {to, select, passed {a réussi} failed {a échoué} other {s’est terminé}} à {time}",
  "ask.closedBy.aiBack": "l’IA de ce pod est revenue à {time}",
  "ask.closedBy.spaceCurrent":
    "{named, select, yes {« {name} »} other {l’espace attendu}} était à jour à {time}",
  "ask.closedBy.answered":
    "{named, select, yes {« {name} »} other {l’autre question}} {to, select, ended {s’est terminée sans réponse} other {a eu sa réponse}} à {time}",
  "ask.closedBy.date": "la date attendue est arrivée à {time}",
  "ask.closedBy.moved":
    "{named, select, yes {« {name} »} other {l’élément attendu ({noun})}} a atteint {status} à {time}",
};

export const askCopyCatalogs = { en, fr } as const;

/** This folder's translator, in `locale` (else the ambient catalog locale). */
export function askT(locale?: Locale) {
  return createT(locale ?? ambientCatalogLocale(), askCopyCatalogs);
}
