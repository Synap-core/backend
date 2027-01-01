/**
 * The words of one REQUEST as pod admin draws it — its row's chrome, the
 * detail's frame (who asked · for what, Now, Next), the decision bar, Refuse,
 * the secret card and the hand-over — as catalogs (`@synap-core/types/i18n`).
 * The story's own lines come from the shared catalog (`needsYouT`,
 * `@synap-core/types/needs-you`) and the ask's from `ASK_COPY`; verbs from the
 * vocabulary door. What an agent or a person wrote (a reason, a purpose, a
 * title, a name) is a param, printed as written. DRAFT French ("vous"),
 * awaiting the founder's review.
 */
import type { Catalog, Locale, NounParams } from "@synap-core/types/i18n";
import { nounParams, resolveNoun } from "@synap-core/types/vocabulary";

export const en = {
  // ── The story's frame ──────────────────────────────────────────────────
  "story.label": "What led here, what you decide, what comes next",
  // The one head: a row of chips (`RequestHead`).
  "head.label": "Who is asking",
  "head.for": "for",
  "head.forYou": "for you",
  // A person's automation an AI set off: the AI is the cause, not the asker.
  "head.setOffBy": "set off by {agent}",
  "head.statusAgo": "{status} · {ago}",
  "story.you": "you",
  "story.fullTimeline": "See the whole story",
  "story.failed": "What led here and what comes next could not be read.",
  "story.nothingAfter": "Nothing else waits on this.",
  "story.statusMove": "{now} → {next}",
  "story.subject": "What you decide",
  "story.subjectOpen": "Open it",
  "story.needs": "What it needs from you",
  "story.depth": "More about this request",
  "story.now": "Now",
  "story.whenNext": "Next",
  "story.whenThen": "Then",
  "story.approveDoes": "If you approve, {change} is applied.",
  "detail.close": "Close details",
  "detail.fallbackTitle": "Review",
  "detail.proposalId": "Proposal id",
  // ── The row ────────────────────────────────────────────────────────────
  "row.openDecision": "Open the decision: {title}",
  "row.openOnObject": "Open {title} on its page",
  "row.quickLook": "Quick look",
  "row.quickLookOne": "Quick look: {title}",
  "row.select": "Select {title}",
  "row.cut": "Long: open it to read all of it",
  "row.oneAtATimeAccess": "Access requests are reviewed one at a time",
  "row.oneAtATimeAsk": "Questions are answered one at a time",
  "row.approveOne": "Approve {title}",
  // ── Not this person's to decide: in place of the verbs (`cannot-decide.tsx`)
  "cannotDecide.admin":
    "You can’t decide this request. An admin of {space} can.",
  "cannotDecide.editor":
    "You can’t decide this request. An editor of {space} can.",
  // Filed in a session: the role is not enough, they must be in it too.
  // Reached past the session rung: the person may read the job, the ROLE is
  // what they lack.
  "cannotDecide.adminInSession":
    "You can’t decide this request. An admin of {space} who is in the job it belongs to can.",
  "cannotDecide.editorInSession":
    "You can’t decide this request. An editor of {space} who is in the job it belongs to can.",
  "cannotDecide.session":
    "You can’t decide this because you aren’t part of the job it was filed in.",
  "cannotDecide.record":
    "You can’t decide this request. It is about something you can’t open.",
  "cannotDecide.notShown":
    "You can’t decide this request here. It holds something that can’t be shown to you here.",
  "cannotDecide.unknown": "You can’t decide this request.",
  "cannotDecide.refuseOnly":
    "Nobody can approve this request: it is a person’s own, and nobody is left who may decide it. You can refuse it.",
  "cannotDecide.unread": "Synap could not check whether you can decide this.",
  // ── Refuse: one sheet for asks and proposals ───────────────────────────
  "refuse.reasons": "Why? The AI reads this.",
  "refuse.reason.notThisSecret": "Not this secret",
  "refuse.reason.notThisSecret.hint": "It should ask for a narrower one",
  "refuse.reason.notThisChange": "Not this change",
  "refuse.reason.notThisChange.hint": "Propose something narrower",
  "refuse.reason.notNow": "Not now",
  "refuse.reason.notNow.hint": "Ask me again later",
  "refuse.reason.otherWay": "Do it another way",
  "refuse.reason.otherWay.hint": "For example, open the PR and I merge it",
  "refuse.reason.notThisWork": "Not for this work",
  "refuse.reason.notThisWork.hint": "Stop this part of the job",
  "refuse.reasonLabel": "Tell the AI why (optional)",
  "refuse.cancel": "Keep it open",
  // Opened from "Not now…": the deferral is the picked reason.
  "refuse.confirmNotNow": "Not now, tell the AI",
  // `verb` is `refuseVerb(kind)`: an ask is refused, a proposal rejected.
  "refuse.confirm":
    "{verb, select, reject {Reject and tell the AI} other {Refuse and tell the AI}}",
  "refuse.reassure":
    "{verb, select, reject {Nothing is applied. The request closes as rejected, your reason goes in the conversation, the AI picks another route.} other {Nothing is shared. The request closes as refused, your reason goes in the conversation, the AI picks another route.}}",
  "refuse.proposalConsequence":
    "If you reject it, nothing is applied and {who} sees your reason.",
  // An approval the pod has not answered yet (`slow-answer.tsx`).
  "slow.working": "Synap is still working on it. No need to press again.",
  "slow.checking":
    "No answer yet. This page keeps checking, and shows it once it’s done.",
  "slow.reload": "Reload the page",
  // Ask for a change: a rejection that says what should differ.
  "change.ask": "Ask for a change…",
  "change.label": "What should be different? The AI reads this.",
  "change.consequence":
    "Nothing is applied. This request closes, and the AI can ask again with your change.",
  "change.send": "Send back",
  // ── The ask ────────────────────────────────────────────────────────────
  "ask.showCurrent": "Show the current question",
  "ask.movedOnBody": "It was answered, handed back, or the job ended.",
  "ask.claimedDone":
    "The AI says it did this after all. Check before you answer.",
  // What turning an ask down does, said in the Refuse sheet.
  "ask.refuseConsequence":
    "The request closes. The AI gets your reason in the conversation and picks its next step.",
  // Where the question was asked: "On <document> · <heading>".
  "ask.about": "On {title}",
  "ask.about.document": "a document",
  "ask.about.entity": "an item",
  // The why under the question, clamped to two lines, opened in place.
  "ask.whyMore": "Read more",
  "ask.whyLess": "Read less",
  "ask.whatToDo": "What to do",
  "ask.chooseOne": "Your answer · choose one",
  "ask.ownAnswer": "Your own answer",
  "ask.yourAnswer": "Your answer",
  "ask.provideLoading": "Loading what you can hand over",
  "ask.provideUnreadable": "What you can hand over could not be read.",
  "ask.send": "Send",
  "ask.sendAnswer": "Send answer",
  "ask.sent": "Answer sent",
  "ask.markedDone": "Marked as done",
  "ask.handedBack": "Handed back to the AI",
  "ask.messageSent":
    "Your message is in the conversation, where the AI reads it.",
  "ask.openConversation": "Open the conversation",
  // The waiting document change a question is about, drawn with it.
  "ask.draft.title": "The proposed change to “{title}”",
  "ask.draft.show": "Show the change",
  "ask.draft.hide": "Hide the change",
  "ask.draft.open": "Review it on the page",
  "ask.draft.more":
    "{n, plural, one {# other change waits on this page.} other {# other changes wait on this page.}}",
  "ask.draft.failed": "Couldn’t check “{title}” for a proposed change.",
  "ask.other": "Something else…",
  "ask.otherHint": "Answer in your own words",
  "ask.answerPlaceholder": "Write your answer for the AI",
  "ask.useAccount": "Use this account",
  "ask.signInUnopened": "The {service} sign-in couldn’t be opened. Try again.",
  "ask.signInOpen": "Open the {service} sign-in",
  "ask.stopWaiting": "Stop waiting",
  "ask.connectAnother": "Connect another {service} account",
  "ask.fileNowhere": "There is nowhere to save the file",
  "ask.chooseFile": "Choose a file",
  "ask.uploadSend": "Upload and send",
  // ── A secret asked for ─────────────────────────────────────────────────
  "secret.giveTo": "Give {name} to {agent}.",
  "secret.giveToFor": "Give {name} to {agent} so it can {action}.",
  "secret.giveToForOn": "Give {name} to {agent} so it can {action} on {on}.",
  "secret.giveNoAgent": "Give {name}.",
  "secret.change": "Change",
  "secret.howLong": "How long",
  // The grant option and its button name the session with the vocabulary's
  // noun (`jobNoun`): founder G1, the person's word is "job", as in the
  // shared note under it (`ASK_COPY.provideGrantNote`, UX review S11).
  "secret.usesSession": "This {obj} (up to {minutes} min)",
  "secret.usesOnce": "One read",
  "secret.give": "Give",
  "secret.giveSession": "Give for this {obj}",
  "secret.giveOnce": "Give for one read",
  "secret.stays": "It stays here and is read through your vault.",
  "secret.none": "You have no secrets in your vault that you could hand over.",
  "secret.for": "For",
  "secret.usedBy": "Used by",
  "secret.on": "On",
  "secret.askWhatFor": "Ask what for",
  "secret.askWhatForNote": "What will you use this secret for?",
  // ── A secret, after it was handed over ─────────────────────────────────
  "secret.used":
    "{n, plural, =0 {Not read yet} one {Read once} other {Read # times}}",
  "secret.lastAt": "last {at}",
  "secret.untilOnce": "One read",
  "secret.untilSession": "This job only",
  "secret.untilStanding": "Until you take it back",
  "secret.takeBack": "Take back",
  "secret.takenBack": "Taken back",
  "secret.usedUp": "Used up",
  "secret.ended": "Ended {at}",
  "secret.endedNoTime": "Ended",
  "secret.takeBackFailed": "It could not be taken back",
  "secret.useUnreadable": "What became of this secret could not be read.",
  "secret.takeBackStandingTitle": "Take back {name} from {agent}?",
  "secret.takeBackStanding":
    "{agent} could read it before this request. Taking it back ends that access for all its work, not only this one.",
  // ── What a proposal needs from you ─────────────────────────────────────
  "setup.fillFirst": "Fill in {name} first",
  "setup.connectFirst": "Make the connection first",
  "setup.cannotTell":
    "Synap cannot tell what this needs, so it cannot be approved yet.",
  "setup.loading": "Reading what it needs…",
  "setup.pickSaved": "One of your saved keys",
  "setup.pickPlaceholder": "Pick a saved key",
  "setup.typeNew": "Type a new key",
  "setup.typeValue": "Type it",
  "setup.newHint":
    "It is saved in your vault first; the request keeps only a pointer to it.",
  "setup.steps": "How to get it",
  "setup.openPage": "Open the page",
  "setup.connectOpen": "Connect",
  "setup.handOver": "Hand it over",
  "setup.handedOver": "Handed over. It can be approved now.",
  "setup.failed": "It could not be handed over",
  "setup.signInAgain": "Sign in again to type a new key, then try once more.",
  "setup.signIn": "Sign in again",
  "setup.unreadable": "What it needs could not be read.",
  "setup.retry": "Try again",
} as const;

export const fr: Catalog<typeof en> = {
  "story.label": "Ce qui a mené ici, ce que vous décidez, ce qui suit",
  "head.label": "Qui demande",
  "head.for": "pour",
  "head.forYou": "pour vous",
  "head.setOffBy": "déclenchée par {agent}",
  "head.statusAgo": "{status} · {ago}",
  "story.you": "vous",
  "story.fullTimeline": "Voir toute l’histoire",
  "story.failed": "Ce qui a mené ici et ce qui suit n’ont pas pu être lus.",
  "story.nothingAfter": "Rien d’autre n’attend ceci.",
  "story.statusMove": "{now} → {next}",
  "story.subject": "Ce que vous décidez",
  "story.subjectOpen": "L’ouvrir",
  "story.needs": "Ce qu’il vous faut fournir",
  "story.depth": "Plus sur cette demande",
  "story.now": "Maintenant",
  "story.whenNext": "Ensuite",
  "story.whenThen": "Puis",
  "story.approveDoes": "Si vous approuvez, {change} est appliqué.",
  "detail.close": "Fermer le détail",
  "detail.fallbackTitle": "À décider",
  "detail.proposalId": "Identifiant de la proposition",
  "row.openDecision": "Ouvrir la décision : {title}",
  "row.openOnObject": "Ouvrir {title} sur sa page",
  "row.quickLook": "Aperçu",
  "row.quickLookOne": "Aperçu : {title}",
  "row.select": "Sélectionner {title}",
  "row.cut": "Longue : ouvrez-la pour tout lire",
  "row.oneAtATimeAccess": "Les demandes d’accès se décident une par une",
  "row.oneAtATimeAsk": "Les questions se répondent une par une",
  "row.approveOne": "Approuver {title}",
  "cannotDecide.admin":
    "Vous ne pouvez pas décider de cette demande. Un administrateur de {space} le peut.",
  "cannotDecide.editor":
    "Vous ne pouvez pas décider de cette demande. Un éditeur de {space} le peut.",
  "cannotDecide.adminInSession":
    "Vous ne pouvez pas décider de cette demande. Un administrateur de {space} qui participe au travail auquel elle appartient le peut.",
  "cannotDecide.editorInSession":
    "Vous ne pouvez pas décider de cette demande. Un éditeur de {space} qui participe au travail auquel elle appartient le peut.",
  "cannotDecide.session":
    "Vous ne pouvez pas décider de cela, car vous ne participez pas au travail dans lequel la demande a été déposée.",
  "cannotDecide.record":
    "Vous ne pouvez pas décider de cette demande. Elle porte sur quelque chose que vous ne pouvez pas ouvrir.",
  "cannotDecide.notShown":
    "Vous ne pouvez pas décider de cette demande ici. Elle contient quelque chose qui ne peut pas vous être montré ici.",
  "cannotDecide.unknown": "Vous ne pouvez pas décider de cette demande.",
  "cannotDecide.refuseOnly":
    "Personne ne peut approuver cette demande : elle appartient à une personne, et plus personne ne peut en décider. Vous pouvez la refuser.",
  "cannotDecide.unread":
    "Synap n’a pas pu vérifier si vous pouvez décider de cette demande.",
  "refuse.reasons": "Pourquoi ? L’IA le lit.",
  "refuse.reason.notThisSecret": "Pas ce secret",
  "refuse.reason.notThisSecret.hint":
    "Il devrait en demander un plus restreint",
  "refuse.reason.notThisChange": "Pas ce changement",
  "refuse.reason.notThisChange.hint":
    "Proposez quelque chose de plus restreint",
  "refuse.reason.notNow": "Pas maintenant",
  "refuse.reason.notNow.hint": "Redemandez-moi plus tard",
  "refuse.reason.otherWay": "Faites-le autrement",
  "refuse.reason.otherWay.hint": "Par exemple, ouvrez la PR et je la fusionne",
  "refuse.reason.notThisWork": "Pas pour ce travail",
  "refuse.reason.notThisWork.hint": "Arrêtez cette partie du travail",
  "refuse.reasonLabel": "Dites à l’IA pourquoi (facultatif)",
  "refuse.cancel": "Laisser ouvert",
  "refuse.confirmNotNow": "Pas maintenant, le dire à l’IA",
  "refuse.confirm":
    "{verb, select, reject {Rejeter et le dire à l’IA} other {Refuser et le dire à l’IA}}",
  "refuse.reassure":
    "{verb, select, reject {Rien n’est appliqué. La demande est close comme rejetée, votre raison va dans la conversation, l’IA prend une autre voie.} other {Rien n’est partagé. La demande est close comme refusée, votre raison va dans la conversation, l’IA prend une autre voie.}}",
  "refuse.proposalConsequence":
    "Si vous la rejetez, rien n’est appliqué et {who} voit votre raison.",
  "slow.working": "Synap y travaille encore. Inutile d’appuyer de nouveau.",
  "slow.checking":
    "Pas encore de réponse. Cette page vérifie régulièrement et l’affichera dès que c’est fait.",
  "slow.reload": "Recharger la page",
  "change.ask": "Demander un changement…",
  "change.label": "Qu’est-ce qui doit être différent ? L’IA le lit.",
  "change.consequence":
    "Rien n’est appliqué. Cette demande est close, et l’IA peut redemander avec votre changement.",
  "change.send": "Renvoyer",
  "ask.showCurrent": "Voir la question actuelle",
  "ask.movedOnBody":
    "Elle a reçu une réponse, a été rendue, ou le travail s’est terminé.",
  "ask.claimedDone":
    "L’IA dit l’avoir fait finalement. Vérifiez avant de répondre.",
  "ask.refuseConsequence":
    "La demande se ferme. L’IA reçoit votre raison dans la conversation et choisit la suite.",
  "ask.about": "Sur {title}",
  "ask.about.document": "un document",
  "ask.about.entity": "un élément",
  "ask.whyMore": "Lire la suite",
  "ask.whyLess": "Réduire",
  "ask.whatToDo": "Ce qu’il faut faire",
  "ask.chooseOne": "Votre réponse · choisissez-en une",
  "ask.ownAnswer": "Votre propre réponse",
  "ask.yourAnswer": "Votre réponse",
  "ask.provideLoading": "Lecture de ce que vous pouvez fournir",
  "ask.provideUnreadable": "Ce que vous pouvez fournir n’a pas pu être lu.",
  "ask.send": "Envoyer",
  "ask.sendAnswer": "Envoyer la réponse",
  "ask.sent": "Réponse envoyée",
  "ask.markedDone": "Marqué comme fait",
  "ask.handedBack": "Rendu à l’IA",
  "ask.messageSent": "Votre message est dans la conversation, où l’IA le lit.",
  "ask.openConversation": "Ouvrir la conversation",
  "ask.draft.title": "La modification proposée pour «\u00a0{title}\u00a0»",
  "ask.draft.show": "Afficher la modification",
  "ask.draft.hide": "Masquer la modification",
  "ask.draft.open": "L’examiner sur la page",
  "ask.draft.more":
    "{n, plural, one {# autre modification attend sur cette page.} other {# autres modifications attendent sur cette page.}}",
  "ask.draft.failed":
    "Impossible de vérifier si une modification est proposée pour «\u00a0{title}\u00a0».",
  "ask.other": "Autre chose…",
  "ask.otherHint": "Répondez avec vos propres mots",
  "ask.answerPlaceholder": "Écrivez votre réponse pour l’IA",
  "ask.useAccount": "Utiliser ce compte",
  "ask.signInUnopened":
    "La page de connexion {service} n’a pas pu s’ouvrir. Réessayez.",
  "ask.signInOpen": "Ouvrir la connexion {service}",
  "ask.stopWaiting": "Arrêter d’attendre",
  "ask.connectAnother": "Connecter un autre compte {service}",
  "ask.fileNowhere": "Il n’y a nulle part où enregistrer le fichier",
  "ask.chooseFile": "Choisir un fichier",
  "ask.uploadSend": "Envoyer le fichier",
  "secret.giveTo": "Donner {name} à {agent}.",
  "secret.giveToFor": "Donner {name} à {agent} pour {action}.",
  "secret.giveToForOn": "Donner {name} à {agent} pour {action} sur {on}.",
  "secret.giveNoAgent": "Donner {name}.",
  "secret.change": "Changer",
  "secret.howLong": "Pour combien de temps",
  "secret.usesSession":
    "{objG, select, f {Cette {obj}} other {{objV, select, yes {Cet {obj}} other {Ce {obj}}}}} (jusqu’à {minutes} min)",
  "secret.usesOnce": "Une lecture",
  "secret.give": "Donner",
  "secret.giveSession":
    "Donner pour {objG, select, f {cette {obj}} other {{objV, select, yes {cet {obj}} other {ce {obj}}}}}",
  "secret.giveOnce": "Donner pour une lecture",
  "secret.stays": "Il reste ici et se lit via votre coffre.",
  "secret.none": "Votre coffre ne contient aucun secret à fournir.",
  "secret.for": "Pour",
  "secret.usedBy": "Utilisé par",
  "secret.on": "Sur",
  "secret.askWhatFor": "Demander à quoi il sert",
  "secret.askWhatForNote": "À quoi allez-vous utiliser ce secret ?",
  "secret.used":
    "{n, plural, =0 {Pas encore lu} one {Lu une fois} other {Lu # fois}}",
  "secret.lastAt": "dernière fois {at}",
  "secret.untilOnce": "Une seule lecture",
  "secret.untilSession": "Ce travail seulement",
  "secret.untilStanding": "Jusqu’à ce que vous le repreniez",
  "secret.takeBack": "Reprendre",
  "secret.takenBack": "Repris",
  "secret.usedUp": "Épuisé",
  "secret.ended": "Terminé {at}",
  "secret.endedNoTime": "Terminé",
  "secret.takeBackFailed": "Il n’a pas pu être repris",
  "secret.useUnreadable": "Ce qu’est devenu ce secret n’a pas pu être lu.",
  "secret.takeBackStandingTitle": "Reprendre {name} à {agent} ?",
  "secret.takeBackStanding":
    "{agent} pouvait le lire avant cette demande. Le reprendre met fin à cet accès pour tout son travail, pas seulement celui-ci.",
  "setup.fillFirst": "Renseignez d’abord {name}",
  "setup.connectFirst": "Faites d’abord la connexion",
  "setup.cannotTell":
    "Synap ne sait pas ce qu’il faut fournir : la demande ne peut pas encore être approuvée.",
  "setup.loading": "Lecture de ce qu’il faut fournir…",
  "setup.pickSaved": "Une de vos clés enregistrées",
  "setup.pickPlaceholder": "Choisir une clé enregistrée",
  "setup.typeNew": "Saisir une nouvelle clé",
  "setup.typeValue": "La saisir",
  "setup.newHint":
    "Elle est d’abord enregistrée dans votre coffre ; la demande n’en garde qu’un pointeur.",
  "setup.steps": "Comment l’obtenir",
  "setup.openPage": "Ouvrir la page",
  "setup.connectOpen": "Connecter",
  "setup.handOver": "La fournir",
  "setup.handedOver": "Fournie. La demande peut être approuvée.",
  "setup.failed": "Elle n’a pas pu être fournie",
  "setup.signInAgain":
    "Reconnectez-vous pour saisir une nouvelle clé, puis réessayez.",
  "setup.signIn": "Se reconnecter",
  "setup.unreadable": "Ce qu’il faut fournir n’a pas pu être lu.",
  "setup.retry": "Réessayer",
};

export const REQUEST_CATALOGS = { en, fr };

/**
 * The person's word for a session, as a noun bundle for the grant option and
 * its button (`secret.usesSession`, `secret.giveSession`): the vocabulary's
 * ("job"), so they agree with the shared grant note under them (founder G1).
 */
export function jobNoun(locale?: Locale): NounParams {
  return nounParams(resolveNoun("session", locale));
}
