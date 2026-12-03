/**
 * The proposal page's counted sentences, as catalogs (`@synap-core/types/i18n`):
 * English is the source and the type. DRAFT French, awaiting the founder's
 * review with the vocabulary's (session 1129210f).
 */
import {
  ambientCatalogLocale,
  createT,
  type Catalog,
} from "@synap-core/types/i18n";

export const en = {
  "deferredWrites.count": "{n, plural, one {# write} other {# writes}}",
  "deferredWrites.showAll":
    "Show all {n, plural, one {# write} other {# writes}}",
  "deferredWrites.unreadable":
    "{n, plural, one {# write} other {# writes}} could not be read — the raw request is under Advanced.",
  "move.final": "Final",
  "move.label": "Status",
  "session.stage": "Moves to the step",
  "session.completes": "Marks done",
  "session.withdraws": "Withdraws",
  "session.outputs": "Outputs",
  "session.criteria": "What counts as done",
  "session.goal": "Files it into the goal",
  "session.progress": "Progress",
  "session.progressValue": "{n}%",
  "session.unchanged":
    "{n, plural, one {# check unchanged} other {# checks unchanged}}",
  "session.added": "Added",
  "session.changed": "Changed",
  "session.removed": "Removed",
  "session.was": "Was: {text}",
  "toolRun.sends": "What it sends",
  "toolRun.noArguments": "It sends no arguments.",
  "toolRun.details": "Details",
  "toolRun.edit": "Edit",
  "toolRun.undoEdit": "Back to what was proposed",
  "toolRun.yourChange": "Your change, sent when you approve",
  "toolRun.proposedAs": "Proposed as",
  "toolRun.through": "through {tool}",
  "toolRun.as": "as {account}",
  "toolRun.approveWithChanges": "Approve with your changes",
  "toolRun.secret": "Hidden — a credential",
  "toolRun.empty": "empty",
  "toolRun.yes": "Yes",
  "toolRun.no": "No",
  "toolRun.returned": "What it returned",
  "toolRun.returnedNote": "The run finished. This is what it handed back.",
  // An action on the outside world drawn as a flow (`OutboundFlow.tsx`): who
  // sends, where it lands, what comes back. Its sentence and labels come from
  // the shared reading (`@synap-core/types/proposals/readings`).
  "outbound.from.pod": "Your Synap",
  "outbound.from.person": "A person",
  "outbound.as": "as {account}",
  "outbound.yourConnection": "through your connection",
  "outbound.unsendable": "Can’t be unsent once approved.",
  "outbound.irreversible": "Can’t be taken back once approved.",
  "outbound.got.sent": "Sent",
  "outbound.got.held": "Held",
  "outbound.got.done": "Done",
  "outbound.openConversation": "Open the conversation",
  "read.notFound.title": "This request couldn’t be found",
  "read.notFound": "It may have been withdrawn, or the link is out of date.",
  "read.forbidden.title": "You don’t have access to this request",
  "read.forbidden":
    "You’re signed in, but this request isn’t one you can see. Ask the person who sent you the link.",
  "read.failed.title": "This request couldn’t be loaded",
  "read.failed": "It didn’t load. Check your connection and try again.",
  "read.loading": "Reading the request…",
  "read.signIn.title": "Signing you in",
  "read.signIn": "You’re signed out. Taking you to sign in…",
  "read.retry": "Try again",
  "html.reading.label": "Read this change as",
  "html.reading.result": "Result",
  "html.reading.side": "Before | After",
  "html.reading.lines": "Lines",
  "html.before": "Before",
  "html.after": "After",
  "html.loading": "Reading the page…",
  "html.unreadable":
    "The current page couldn’t be read, so this shows the text changes instead.",
  "html.noBefore":
    "The previous page isn’t kept for this change, so only the result is shown.",
  "html.unchanged": "The page is the same before and after.",
  openInDesktop: "Open in the Synap desktop app",
  "decide.pickFirst": "Pick the record for each item first.",
  // An irreversible approve asks once more, in place (feedback-and-forms §3):
  // the verb on the button, named, and Cancel focused beside it.
  "decide.confirmIrreversible": "{verb} · can’t be undone",
  "decide.confirmCancel": "Cancel",
  // An AI-made verb's own request: the person may let it run without review
  // (founder, 21 Nov 2026). Taken back on the tool's page.
  "decide.allowWithoutReview":
    "From now on, let AIs run “{action}” without asking",
  "decide.allowWithoutReviewHint":
    "Its runs stop coming here for review. You can take this back on its tool’s page.",
  "decide.recorded": "Recorded in the",
  "decide.recordedMember": "Recorded in Activity.",
  "outcome.approved": "You approved this change: it’s now in your company.",
  "outcome.auto_approved":
    "This matched an auto-approve rule and is already applied.",
  // One verb with the bar, its sheet and its consequence: reject.
  "outcome.rejected": "You rejected this: the AI was told why.",
  "outcome.reverted": "This change was undone after it was applied.",
  // Expired and withdrawn: the status says it, the end line says who and why
  // (`proposalEndLine`), so this line says only what was left.
  "outcome.expired": "Nothing was applied.",
  "outcome.withdrawn": "Nothing was applied.",
  // A failed plan whose undo left items in place (`proposalItemsLeft`).
  "outcome.partlyLeft":
    "Not applied; {n, plural, one {# item} other {# items}} could not be rolled back",
  // One word with the chip: "Couldn’t apply".
  "repair.label": "Why it couldn’t apply",
  "repair.default": "No reason was recorded.",
  "repair.loadFailed": "Couldn’t load what can be fixed.",
  "repair.checking": "Checking what to fix…",
  "repair.use": "Use “{value}” and approve",
  "repair.add": "Add “{value}” as a choice and approve",
  "repair.missingKind":
    "The kind “{kind}” does not exist here. Create it, or ask the AI to file this under a kind that exists.",
  "repair.approved": "Repaired and approved",
  "repair.approveFailed": "Repaired, but couldn’t approve",
  "repair.failed": "Couldn’t repair this request",
  "repair.cause": "Open the server error",
  "stopped.filed":
    "{filed} of {total, plural, one {# item} other {# items}} filed",
  "stopped.couldNot": "{n} could not be filed",
  "stopped.notTried": "{n} not tried",
  "stopped.landed": "Filed",
  "stopped.linked": "already there, linked",
  "stopped.failed": "Could not be filed",
  "stopped.skipped": "Left out",
  "stopped.notRun": "Not tried: filing stopped before these",
  "stopped.kindMissing": "Kind “{kind}” isn’t available in {space}.",
  "stopped.kindMissingHere": "Kind “{kind}” isn’t available in this space.",
  "stopped.kindElsewhere": "It exists in {spaces}.",
  "stopped.kindNowhere": "No other space you can see has it either.",
  "stopped.and": "and",
  "advanced.proposalId": "Proposal id",
  "advanced.change": "Change",
  "advanced.targetId": "Target id",
  "review.asksFor": "What it asks for",
  "review.keyAfterApprove":
    "It gets a key only after you approve, and its writes still follow your review rules.",
  "review.turnsOnUnread":
    "{n, plural, one {It also turns on # skill you cannot read.} other {It also turns on # skills you cannot read.}}",
  "review.why": "Why",
  "review.noteFrom": "Note from {who}",
  "review.whoAsks": "Who is asking",
  "review.note": "Their note",
  "review.forYou": "you",
  "undo.cannot": "Approving applies it now, and it cannot be undone from here.",
  "undo.unknown":
    "Nobody checked whether this can be undone, so treat it as permanent.",
  // The door to the object a proposal updates (`UpdatedDoor`): the verb and
  // the noun bundle, so French says "Ouvrir le constat" / "Ouvrir la tâche".
  "updated.open": "{verb} {obj}",
  "made.title": "What it made",
  "made.showAll":
    "Show all {n, plural, one {# object} other {# objects}} it made",
  "doc.preview": "Document preview",
  // The document drawn with its proposed change on it (wave 7, design
  // fe9803a4 §2.3-§3.4): the frame's corner mark, drift, the live read.
  "frame.create": "Proposed · New",
  "frame.replace": "Proposed · New version",
  "frame.update": "Proposed · {n, plural, one {# change} other {# changes}}",
  "frame.drift": "Changed since asked",
  // An entity drawn with its proposed change on it (wave 7 slice 2, design
  // fe9803a4 §2.4): its move, its removal, a capture's items, the read floor.
  "frame.move": "Proposed · Status",
  "frame.delete": "Proposed · Will be removed",
  "frame.leftOut": "Left out",
  "item.leaveOut": "Leave out",
  "item.putBack": "Put back",
  "item.failed": "That didn’t go through. Try again.",
  "object.hidden":
    "You can’t open this {obj}, so only what this request would set is shown.",
  "object.hiddenAny":
    "You can’t open what this changes, so only what this request would set is shown.",
  "object.failed":
    "The rest of this {obj} couldn’t be read, so only what this request changes is shown.",
  "object.failedAny":
    "What this changes couldn’t be read, so only what this request changes is shown.",
  "object.retry": "Try again",
  "object.now": "Now",
  "object.markAdd": "Added:",
  "object.markChange": "Changed:",
  "object.markRemove": "Removed:",
  "object.markBefore": "Before:",
  "object.markAfter": "After:",
  "record.showAllFields": "Show all {n} fields",
  "doc.loading": "Reading the document…",
  "doc.hidden":
    "You can’t open this document, so only the parts this request changes are shown.",
  "doc.unreadable":
    "The document couldn’t be read, so only the parts this request changes are shown.",
  "doc.driftedRegion":
    "This part no longer reads as it did when it was asked, so it is shown on its own.",
  // The one line a decided document request shows (design §3.4).
  "decided.approvedByYou": "Approved by you",
  "decided.approvedBy": "Approved by {who}",
  "decided.approvedByRule": "Approved by a standing rule",
  "decided.approved": "Approved",
  "decided.rejectedByYou": "Rejected by you",
  "decided.rejectedBy": "Rejected by {who}",
  "decided.rejected": "Rejected",
  "decided.undo": "Undo",
  "decided.undoConfirm":
    "Undo this change? What it changed goes back to how it was.",
  "decided.undoKeep": "Keep it",
  // Once it applied, the request is the object it landed on, live; the
  // change folds under it (founder, 30 Nov and 1 Dec 2026, `LiveObject.tsx`).
  "live.title": "As it is now",
  "live.hidden": "You can’t open this {obj}, so it isn’t shown here.",
  "live.failed": "It couldn’t be loaded.",
  "live.changed": "What changed",
  "live.previewNote": "The change as it was asked. It reads none of your data.",
  // Once it applied, one door to start work from it (plan 1fb5ec9a §3.3, D6):
  // the matching process, else a job about it, opened where work is done.
  "start.process": "Start: {name}",
  "start.blank": "Start a job about it",
  "start.failed": "What you can start from this couldn’t be read.",
  "doc.showLess": "Show less",
  "doc.readWhole": "Read the whole document",
  "doc.truncated":
    "Only the first {percent}% is drawn here. The whole text is in Advanced, under the request.",
  "record.showAll": "Show all",
  "record.showAllLines": "Show all {lines} lines",
  "record.before": "Before",
  "record.after": "After",
  "record.empty": "empty",
  "record.removed": "removed",
  /** An agent's ask to add a duty (`agentDuty/create`), its fields. */
  "duty.sentence": "What it does",
  "duty.skills": "Skills it loads",
  "duty.writeMode": "How its changes land, suggested at approval",
  "duty.asApproved": "As the person approves it",
  "duty.worker": "Runs as a worker",
  "duty.yes": "Yes",
  "duty.no": "No",
} as const;

export const fr: Catalog<typeof en> = {
  "deferredWrites.count":
    "{n, plural, one {# écriture} many {# d’écritures} other {# écritures}}",
  "deferredWrites.showAll":
    "{n, plural, one {Afficher l’écriture} other {Afficher les # écritures}}",
  "deferredWrites.unreadable":
    "{n, plural, one {# écriture n’a pas pu être lue} other {# écritures n’ont pas pu être lues}}\u00a0: la requête brute est dans Avancé.",
  "move.final": "Final",
  "move.label": "Statut",
  "session.stage": "Passe à l’étape",
  "session.completes": "Marque comme fait",
  "session.withdraws": "Retire",
  "session.outputs": "Livrables",
  "session.criteria": "Ce qui compte comme fini",
  "session.goal": "La classe dans l’objectif",
  "session.progress": "Avancement",
  "session.progressValue": "{n} %",
  "session.unchanged":
    "{n, plural, one {# contrôle inchangé} other {# contrôles inchangés}}",
  "session.added": "Ajouté",
  "session.changed": "Modifié",
  "session.removed": "Retiré",
  "session.was": "Avant : {text}",
  "toolRun.sends": "Ce qu’il envoie",
  "toolRun.noArguments": "Il n’envoie aucun argument.",
  "toolRun.details": "Détails",
  "toolRun.edit": "Modifier",
  "toolRun.undoEdit": "Revenir à la demande",
  "toolRun.yourChange": "Votre modification, envoyée à l’approbation",
  "toolRun.proposedAs": "Proposé\u00a0:",
  "toolRun.through": "via {tool}",
  "toolRun.as": "en tant que {account}",
  "toolRun.approveWithChanges": "Approuver avec vos modifications",
  "toolRun.secret": "Masqué\u00a0: un identifiant",
  "toolRun.empty": "vide",
  "toolRun.yes": "Oui",
  "toolRun.no": "Non",
  "toolRun.returned": "Ce qu’il a renvoyé",
  "toolRun.returnedNote":
    "L’exécution est terminée. Voici ce qu’elle a renvoyé.",
  "outbound.from.pod": "Votre Synap",
  "outbound.from.person": "Une personne",
  "outbound.as": "en tant que {account}",
  "outbound.yourConnection": "via votre connexion",
  "outbound.unsendable": "Ne peut plus être annulé une fois approuvé.",
  "outbound.irreversible": "Irréversible une fois approuvé.",
  "outbound.got.sent": "Envoyé",
  "outbound.got.held": "Retenu",
  "outbound.got.done": "Terminé",
  "outbound.openConversation": "Ouvrir la conversation",
  "read.notFound.title": "Cette demande est introuvable",
  "read.notFound":
    "Elle a peut-être été retirée, ou le lien n’est plus à jour.",
  "read.forbidden.title": "Vous n’avez pas accès à cette demande",
  "read.forbidden":
    "Cette demande n’est pas visible depuis votre compte. Demandez à la personne qui vous a envoyé le lien.",
  "read.failed.title": "Cette demande ne s’est pas chargée",
  "read.failed":
    "Elle ne s’est pas chargée. Vérifiez votre connexion et réessayez.",
  "read.loading": "Lecture de la demande…",
  "read.signIn.title": "Connexion",
  "read.signIn": "Votre compte n’est plus connecté. Ouverture de la connexion…",
  "read.retry": "Réessayer",
  "html.reading.label": "Lire ce changement comme",
  "html.reading.result": "Résultat",
  "html.reading.side": "Avant | Après",
  "html.reading.lines": "Lignes",
  "html.before": "Avant",
  "html.after": "Après",
  "html.loading": "Lecture de la page…",
  "html.unreadable":
    "La page actuelle n’a pas pu être lue : voici à la place les changements du texte.",
  "html.noBefore":
    "La page précédente n’est pas conservée pour ce changement : seul le résultat est affiché.",
  "html.unchanged": "La page est identique avant et après.",
  openInDesktop: "Ouvrir dans l’application Synap pour ordinateur",
  "decide.pickFirst": "Choisissez d’abord la fiche de chaque élément.",
  "decide.confirmIrreversible": "{verb} · irréversible",
  "decide.confirmCancel": "Annuler",
  "decide.allowWithoutReview":
    "Désormais, laisser les IA lancer « {action} » sans vous demander",
  "decide.allowWithoutReviewHint":
    "Ses lancements ne passeront plus par votre revue. Vous pouvez revenir dessus sur la page de son outil.",
  "decide.recorded": "Enregistré dans",
  "decide.recordedMember": "Enregistré dans l’Activité.",
  "outcome.approved":
    "Vous avez approuvé ce changement\u00a0: il est maintenant dans votre entreprise.",
  "outcome.auto_approved":
    "Cette demande correspondait à une règle d’approbation automatique et est déjà appliquée.",
  "outcome.rejected":
    "Vous avez rejeté cette demande\u00a0: l’IA a été prévenue du motif.",
  "outcome.reverted": "Ce changement a été annulé après son application.",
  "outcome.expired": "Rien n’a été appliqué.",
  "outcome.withdrawn": "Rien n’a été appliqué.",
  "outcome.partlyLeft":
    "Non appliqué\u00a0; {n, plural, one {# élément n’a pas pu être annulé} other {# éléments n’ont pas pu être annulés}}",
  "repair.label": "Pourquoi elle n’a pas été appliquée",
  "repair.default": "Aucune raison n’a été enregistrée.",
  "repair.loadFailed": "Impossible de charger ce qui peut être corrigé.",
  "repair.checking": "Recherche de ce qu’il faut corriger…",
  "repair.use": "Utiliser «\u00a0{value}\u00a0» et approuver",
  "repair.add": "Ajouter «\u00a0{value}\u00a0» comme choix et approuver",
  "repair.missingKind":
    "Le type «\u00a0{kind}\u00a0» n’existe pas ici. Créez-le, ou demandez à l’IA de classer cette demande sous un type qui existe.",
  "repair.approved": "Corrigée et approuvée",
  "repair.approveFailed": "Corrigée, mais impossible de l’approuver",
  "repair.failed": "Impossible de corriger cette demande",
  "repair.cause": "Ouvrir l’erreur serveur",
  "stopped.filed":
    "{filed} sur {total, plural, one {# élément classé} other {# éléments classés}}",
  "stopped.couldNot":
    "{n, plural, one {# n’a pas pu être classé} other {# n’ont pas pu être classés}}",
  "stopped.notTried": "{n} non tentés",
  "stopped.landed": "Classés",
  "stopped.linked": "déjà là, relié",
  "stopped.failed": "N’a pas pu être classé",
  "stopped.skipped": "Laissés de côté",
  "stopped.notRun": "Non tentés : le classement s’est arrêté avant",
  "stopped.kindMissing":
    "Le type « {kind} » n’est pas disponible dans {space}.",
  "stopped.kindMissingHere":
    "Le type « {kind} » n’est pas disponible dans cet espace.",
  "stopped.kindElsewhere": "Il existe dans {spaces}.",
  "stopped.kindNowhere": "Aucun autre espace visible ne l’a non plus.",
  "stopped.and": "et",
  "advanced.proposalId": "Identifiant de la demande",
  "advanced.change": "Changement",
  "advanced.targetId": "Identifiant de la cible",
  "review.asksFor": "Ce qu’elle demande",
  "review.keyAfterApprove":
    "Elle ne reçoit une clé qu’après votre approbation, et ses écritures suivent toujours vos règles de revue.",
  "review.turnsOnUnread":
    "{n, plural, one {Elle active aussi # compétence que vous ne pouvez pas lire.} other {Elle active aussi # compétences que vous ne pouvez pas lire.}}",
  "review.why": "Pourquoi",
  "review.noteFrom": "Note de {who}",
  "review.whoAsks": "Qui demande",
  "review.note": "Sa note",
  "review.forYou": "vous",
  "undo.cannot":
    "Approuver l’applique maintenant, et cela ne peut pas être annulé d’ici.",
  "undo.unknown":
    "Personne n’a vérifié si cela peut être annulé : considérez-le comme définitif.",
  "updated.open":
    "{verb} {objG, select, f {{objV, select, yes {l’{obj}} other {la {obj}}}} m {{objV, select, yes {l’{obj}} other {le {obj}}}} other {l’élément {Obj}}}",
  "made.title": "Ce qui a été fait",
  "made.showAll":
    "Voir {n, plural, one {l’objet} other {les # objets}} concernés",
  "doc.preview": "Aperçu du document",
  "frame.create": "Proposé · Nouveau",
  "frame.replace": "Proposé · Nouvelle version",
  "frame.update":
    "Proposé · {n, plural, one {# changement} other {# changements}}",
  "frame.drift": "Modifié depuis la demande",
  "frame.move": "Proposé · Statut",
  "frame.delete": "Proposé · Sera supprimé",
  "frame.leftOut": "Laissé de côté",
  "item.leaveOut": "Laisser de côté",
  "item.putBack": "Remettre",
  "item.failed": "Cela n’a pas abouti. Réessayez.",
  "object.hidden":
    "Vous ne pouvez pas ouvrir {objG, select, f {cette {obj}} m {{objV, select, yes {cet {obj}} other {ce {obj}}}} other {cet élément}} : seul ce que cette demande définirait est affiché.",
  "object.failed":
    "Le reste {objG, select, f {de cette {obj}} m {{objV, select, yes {de cet {obj}} other {de ce {obj}}}} other {de cet élément}} n’a pas pu être lu : seul ce que cette demande modifie est affiché.",
  "object.hiddenAny":
    "Vous ne pouvez pas ouvrir ce que cette demande modifie : seul ce qu’elle définirait est affiché.",
  "object.failedAny":
    "Ce que cette demande modifie n’a pas pu être lu : seul ce qu’elle change est affiché.",
  "object.retry": "Réessayer",
  "object.now": "Maintenant",
  "object.markAdd": "Ajouté :",
  "object.markChange": "Modifié :",
  "object.markRemove": "Supprimé :",
  "object.markBefore": "Avant :",
  "object.markAfter": "Après :",
  "record.showAllFields": "Afficher les {n} champs",
  "doc.loading": "Lecture du document…",
  "doc.hidden":
    "Vous ne pouvez pas ouvrir ce document : seules les parties que cette demande modifie sont affichées.",
  "doc.unreadable":
    "Le document n’a pas pu être lu : seules les parties que cette demande modifie sont affichées.",
  "doc.driftedRegion":
    "Cette partie a changé depuis la demande : elle est affichée à part.",
  "decided.approvedByYou": "Approuvé par vous",
  "decided.approvedBy": "Approuvé par {who}",
  "decided.approvedByRule": "Approuvé par une règle permanente",
  "decided.approved": "Approuvé",
  "decided.rejectedByYou": "Rejeté par vous",
  "decided.rejectedBy": "Rejeté par {who}",
  "decided.rejected": "Rejeté",
  "decided.undo": "Annuler",
  "decided.undoConfirm":
    "Annuler ce changement ? Ce qu’il a modifié revient à l’état d’avant.",
  "decided.undoKeep": "Le garder",
  "live.title": "Tel qu’il est maintenant",
  "live.hidden":
    "Vous ne pouvez pas ouvrir {objG, select, f {cette {obj}} m {{objV, select, yes {cet {obj}} other {ce {obj}}}} other {cet élément}} : {objG, select, f {elle n’est pas affichée} other {il n’est pas affiché}} ici.",
  "live.failed": "Le chargement a échoué.",
  "live.changed": "Ce qui a changé",
  "live.previewNote":
    "Le changement tel qu’il a été demandé. Il ne lit aucune de vos données.",
  "start.process": "Démarrer : {name}",
  "start.blank": "Lancer un travail à ce sujet",
  "start.failed":
    "Ce que vous pouvez lancer à partir d’ici n’a pas pu être lu.",
  "doc.showLess": "Afficher moins",
  "doc.readWhole": "Lire tout le document",
  "doc.truncated":
    "Seuls les {percent} % premiers sont affichés ici. Le texte entier est dans Avancé, sous la demande.",
  "record.showAll": "Tout afficher",
  "record.showAllLines": "Afficher les {lines} lignes",
  "record.before": "Avant",
  "record.after": "Après",
  "record.empty": "vide",
  "record.removed": "supprimé",
  "duty.sentence": "Ce qu’elle fait",
  "duty.skills": "Compétences chargées",
  "duty.writeMode": "Comment ses changements arrivent, suggéré à l’approbation",
  "duty.asApproved": "Comme la personne l’approuve",
  "duty.worker": "Tourne en tâche de fond",
  "duty.yes": "Oui",
  "duty.no": "Non",
};

/** The catalog keys of a decided request's one-line outcome. */
export type OutcomeKey = Extract<keyof typeof en, `outcome.${string}`>;

/** The page's translator, in the ambient catalog locale. */
export function proposalPageT() {
  return createT(ambientCatalogLocale(), { en, fr });
}

/**
 * "Always approve…" (`AlwaysApproveMenu.tsx`; the founder's words, 18 Nov
 * 2026: the trigger is short, the menu's title and options say exactly what
 * the rule covers): each option says
 * what it covers and what still asks. "Sending, publishing and deleting still
 * ask" is true for every option but "this tool" and a session's tool grant: a
 * broad rule never authorizes a tool run (the outward floor,
 * `resolveGovernanceRule`), and deletes sit under the destructive floor. A
 * rule on the grant itself names the write, so the grant goes through and the
 * tools it hands out then run without asking (`always.grant.covers`). A rule
 * is taken back from a space's Governance tab, which lists the space's rules
 * and the pod-wide ones. The decision's title is the receipt's
 * (`_lib/receipt`).
 *
 * "Always reject…" (`RejectNeverMenu`, same file): stores a deny rule
 * for THIS agent and THIS act, pod-wide (`deriveGovernanceNeverOption`), then
 * rejects the request; the pod refuses that act from then on without asking
 * (decision 956930ad). Both rules are taken back in Settings.
 * `never.reason` is the rejection reason the agent reads.
 */
export const alwaysEn = {
  "always.trigger": "Always approve…",
  "always.menu": "Approve and keep allowing this",
  "always.capability.label": "Always let your AIs use “{name}”",
  "always.capability.covers":
    "Your AIs run this action without asking you, in every space, even when it sends outside your company. Other actions still ask. Take it back on its tool’s page.",
  "always.action.label": "{change}, always",
  "always.action.covers":
    "Your AIs make this change without asking you. Sending, publishing and deleting still ask.",
  "always.profile.label": "Changes to any “{kind}”, always",
  "always.profile.covers":
    "Your AIs change this kind of record without asking you. Sending, publishing and deleting still ask.",
  "always.agent.label": "This change from this AI, always",
  "always.agent.covers":
    "Only this AI, only this change. Your other AIs still ask you.",
  "always.grant.covers":
    "Your AIs get tools for their work without asking you, and what those tools send then goes without asking too.",
  "always.grantAgent.covers":
    "Only this AI gets tools without asking you, and what those tools send then goes without asking too.",
  "always.done.body": "From now on: {label}. Take it back in Settings.",
  "always.ruleSaved": "Rule saved",
  "always.ruleFailed": "Approved, but the rule wasn’t saved",
  "always.ruleFailedHint": "The next request like this one will ask you again.",
  "never.trigger": "Always reject…",
  "never.menu": "Reject, and never allow this from now on",
  "never.action.label": "This change from this AI, never",
  "never.action.covers":
    "Refused from now on, without asking you. Your other AIs and other changes still ask.",
  "never.capability.label": "Never let this AI use “{name}”",
  "never.capability.covers":
    "This AI can no longer use this tool, even to read. Your other AIs still ask you.",
  "never.reason":
    "Refused for good: you will not be allowed to make this change again.",
  "never.done.body": "From now on: {label}. Take it back in Settings.",
  "never.ruleFailed": "Nothing changed: the rule wasn’t saved",
  "never.ruleFailedHint": "This request is still waiting for you.",
  "never.rejectFailed": "Refused from now on, but this request is still open",
} as const;

export const alwaysFr: Catalog<typeof alwaysEn> = {
  "always.trigger": "Toujours approuver…",
  "always.menu": "Approuver et continuer à l’autoriser",
  "always.capability.label": "Toujours laisser vos IA utiliser « {name} »",
  "always.capability.covers":
    "Vos IA lancent cette action sans vous demander, dans tous les espaces, même pour envoyer hors de votre entreprise. Les autres actions vous sont toujours demandées. Vous pouvez le retirer sur la page de son outil.",
  "always.action.label": "{change}, toujours",
  "always.action.covers":
    "Vos IA font ce changement sans vous demander. Envoyer, publier et supprimer vous sont toujours demandés.",
  "always.profile.label": "Toute modification du type « {kind} », toujours",
  "always.profile.covers":
    "Vos IA modifient ce type de fiche sans vous demander. Envoyer, publier et supprimer vous sont toujours demandés.",
  "always.agent.label": "Ce changement par cette IA, toujours",
  "always.agent.covers":
    "Seulement cette IA, seulement ce changement. Vos autres IA vous demandent toujours.",
  "always.grant.covers":
    "Vos IA obtiennent des outils pour leur travail sans vous demander, et ce que ces outils envoient part alors sans vous demander.",
  "always.grantAgent.covers":
    "Seule cette IA obtient des outils sans vous demander, et ce que ces outils envoient part alors sans vous demander.",
  "always.done.body":
    "Désormais\u00a0: {label}. Vous pouvez le retirer dans Réglages.",
  "always.ruleSaved": "Règle enregistrée",
  "always.ruleFailed": "Approuvée, mais la règle n’a pas été enregistrée",
  "always.ruleFailedHint":
    "La prochaine demande comme celle-ci vous sera de nouveau soumise.",
  "never.trigger": "Toujours rejeter…",
  "never.menu": "Rejeter et ne plus l’autoriser",
  "never.action.label": "Ce changement par cette IA, jamais",
  "never.action.covers":
    "Refusé désormais, sans vous demander. Vos autres IA et les autres changements vous sont toujours demandés.",
  "never.capability.label": "Ne jamais laisser cette IA utiliser « {name} »",
  "never.capability.covers":
    "Cette IA ne peut plus utiliser cet outil, même pour lire. Vos autres IA vous demandent toujours.",
  "never.reason":
    "Refusé définitivement\u00a0: vous ne pourrez plus faire ce changement.",
  "never.done.body":
    "Désormais\u00a0: {label}. Vous pouvez le retirer dans Réglages.",
  "never.ruleFailed": "Rien n’a changé\u00a0: la règle n’a pas été enregistrée",
  "never.ruleFailedHint": "Cette demande vous attend toujours.",
  "never.rejectFailed": "Refusé désormais, mais cette demande reste ouverte",
};

/** The "Approve & always…" and "Reject & never…" menus' translator, in the ambient catalog locale. */
export function alwaysApproveT() {
  return createT(ambientCatalogLocale(), { en: alwaysEn, fr: alwaysFr });
}
