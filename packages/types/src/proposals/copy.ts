/**
 * The words of this folder's sentences, as catalogs (`@synap-core/types/i18n`):
 * English is the source and the type, French translates it. DRAFT French,
 * awaiting the founder's review with the vocabulary's (session 1129210f).
 */
import { ambientCatalogLocale } from "../i18n/ambient.js";
import { createT, type Catalog, type Locale } from "../i18n/index.js";

export const en = {
  // A held-writes pack's name counts the writes it holds ("Claude Code,
  // 2026-10-27, 12 items").
  "proposals.heldWrites.items": "{n, plural, one {# item} other {# items}}",
  // WHO IS ASKING (`proposalRequester`): the person an actor acts for, alone
  // (a mark beside the actor) and in the one line.
  "proposals.requester.for": "for {name}",
  "proposals.requester.ownerUnknown": "owner unknown",
  "proposals.requester.forAnother": "for another user",
  "proposals.requester.actorFor": "{actor}, for {name}",
  "proposals.requester.actorOwnerUnknown": "{actor}, owner unknown",
  "proposals.requester.actorForAnother": "{actor}, for another user",
  "proposals.requester.guestThrough": "{guest}, through {form}",
  // A person's automation an AI's change set off (`AGENT_SET_OFF_AUTOMATION`):
  // the automation writes, the AI is only the cause.
  "proposals.requester.setOffBy": "{automation}, set off by {agent}",
  // HOW IT ENDED (`proposalEndLine`, `./ended.ts`): the line under a withdrawn
  // or expired request's status chip, one per end reason. It never repeats the
  // chip ("Withdrawn"); the doors it names (the newer version, the record, the
  // session, the goal) are drawn beside it by each surface.
  "proposals.ended.superseded": "Replaced by a newer version",
  "proposals.ended.author": "Taken back by {who}",
  "proposals.ended.authorUnnamed": "Taken back by the one who asked for it",
  "proposals.ended.record_landed": "The record already exists",
  "proposals.ended.session_ended": "Its session ended",
  "proposals.ended.goal_ended": "Its goal ended",
  "proposals.ended.lapsed":
    "Nobody decided it in time. Ask again if you still need it.",
  "proposals.ended.lifecycle_move": "A later change made it unnecessary",
  "proposals.ended.agent_attached":
    "The agent it asked for is already on this session",
  "proposals.ended.cleanup_pack": "Cleared by a cleanup you approved",
  "proposals.ended.sent_outside": "The message was sent directly",
  "proposals.ended.request_changed": "No longer asked for",
  "proposals.ended.app_revoked": "The app that asked was revoked",
  "proposals.ended.reconciled": "There was nothing left to decide",
  // The one door beside the end line (`ProposalEndLine.door`).
  "proposals.ended.door.proposal": "Open the newer version",
  "proposals.ended.door.entity": "Open the record",
  "proposals.ended.door.session": "Open the session",
  "proposals.ended.door.track": "Open the goal",
  // WHO (`proposalWho`, `./ended.ts`): who decided or ended a request, beside
  // its status chip. An expiry names nobody.
  "proposals.who.decided": "Decided by {who}",
  "proposals.who.rule": "Approved by a standing rule",
  "proposals.who.withdrawn": "Withdrawn by {who}",
  "proposals.who.asked": "Asked by {who}",
  // CANNOT APPLY YET (`cannotApplyYet`, `./cannot-apply.ts`): a request still
  // to decide that cannot apply until the person (or the day) does something.
  // One line per reason, naming the next step.
  "proposals.cannotApplyYet.label": "Can’t apply yet",
  "proposals.cannotApplyYet.not_connected":
    "Not one of your LinkedIn connections yet. It can go once they accept your connection request.",
  "proposals.cannotApplyYet.no_profile":
    "No LinkedIn profile on file for this person. Add their LinkedIn URL to their record, then approve the message.",
  "proposals.cannotApplyYet.no_provider_id":
    "LinkedIn gave no id for the profile on file. Check the LinkedIn URL on this person’s record, then approve the message.",
  "proposals.cannotApplyYet.no_account":
    "No account is connected to send this from, so it was not sent. It is kept here to approve later. Accounts are connected in Sources.",
  "proposals.cannotApplyYet.choose_account":
    "It does not say which of your connected accounts to send this from. Say which one, and the request is made again for that account.",
  "proposals.cannotApplyYet.choose_address":
    "The email address to write to is not settled. Check it on this person’s record, then ask for the message again.",
  "proposals.cannotApplyYet.no_send_right":
    "The connected mailbox was not allowed to send mail. Allow it in Sources, then approve the message.",
  "proposals.cannotApplyYet.no_sender":
    "The pod cannot read the address of the connected mailbox, so it cannot say where this goes out from. Connect it again in Sources and allow seeing the address.",
  "proposals.cannotApplyYet.no_subject":
    "The connected mailbox cannot send a first email with its subject. Connect your Google account in Sources, then approve the message.",
  "proposals.cannotApplyYet.daily_limit":
    "Your LinkedIn account reached today’s limit. It can go tomorrow.",
  "proposals.cannotApplyYet.needs_setup":
    "Needs setup before it can apply. Add what it asks for.",
  // THE TITLE READER (`./readings/title.ts`), what approving does, in words.
  // A tool run: its action and its tool ("Create server · Hetzner cloud").
  "proposals.reading.toolRun.heading": "{action} · {tool}",
  // A lifecycle move: where it goes, in the kind's word for the status. The
  // quotes are the title door's own (`vocabulary.title.verbOnly.named`).
  "proposals.reading.move.heading": '{verb} "{name}" to {status}',
  // A property-only update names what it sets and on what ("Set session on
  // "<PR title>""), never a bare "Update".
  "proposals.reading.setProperty.heading": '{verb} {properties} on "{name}"',
  // A workspace template's install request (`./readings/market-install.ts`):
  // the space it makes, by the template's name ("Install the Finance space").
  "proposals.reading.install.space": "Install the {name} space",
  // An extension is added to its base space; a suite makes no space of its own.
  "proposals.reading.install.extension": "Add {name} to {base}",
  "proposals.reading.install.suite": "Install {name}",
  // A document release an agent asks for (`document/release`): the version
  // becomes the document's next release once a person approves.
  "proposals.reading.release.heading": 'Release a version of "{name}"',
  // MOVED SINCE (founder, 4 Dec 2026): the thing moved after the move was
  // asked. Forward along its steps, approving still moves it, from now;
  // otherwise the line says why it cannot and what the person can do.
  "proposals.reading.move.movedSince":
    "Moved since to {now} · approving moves it {now} → {to}",
  "proposals.reading.move.stale.moved_back":
    "Moved back since to {now} · approving can’t move it to {to} any more. Reject it, or ask for it again.",
  "proposals.reading.move.stale.other_branch":
    "Moved since to {now}, off these steps · approving can’t move it to {to} any more. Reject it, or ask for it again.",
  "proposals.reading.move.stale.at_or_past_target":
    "Moved since to {now}, already at or past {to} · nothing is left to approve. Reject it.",
  "proposals.reading.move.stale.not_declared":
    "Moved since to {now} · its steps don’t lead from {now} to {to}. Reject it, or ask for it again.",
  // A move of several steps (two moves asked one after the other, merged):
  // approve every step, or stop at one on the way.
  "proposals.reading.move.approveTo": "{verb} to {status}",
  "proposals.reading.move.stopAt": "Stop at {status}",
  // A capture (`./readings/capture.ts`): what it saves, counted by kind
  // ("Save 3 decisions"), two kinds named, more counted as items.
  "proposals.reading.capture.count":
    "{n, plural, one {# {obj}} other {# {objs}}}",
  "proposals.reading.capture.oneKind":
    "{verb} {n, plural, one {# {obj}} other {# {objs}}}",
  "proposals.reading.capture.twoKinds": "{verb} {first} and {second}",
  "proposals.reading.capture.items":
    "{verb} {n, plural, one {# item} other {# items}}",
  // An import (`./readings/import.ts`): the files it brings in.
  "proposals.reading.import.files":
    "{verb} {n, plural, one {# file} other {# files}}",
  // AN ACTION ON THE OUTSIDE WORLD (`./readings/outbound.ts`), drawn as a
  // flow: what leaves, where it lands, what comes back.
  "proposals.reading.outbound.message.sends": "Message",
  "proposals.reading.outbound.message.sentenceTo":
    "Sends this message to {who} on {service}.",
  "proposals.reading.outbound.message.sentence":
    "Sends this message on {service}.",
  "proposals.reading.outbound.message.returns": "Returns the sent message",
  "proposals.reading.outbound.toolRun.sends": "What it sends",
  "proposals.reading.outbound.toolRun.sentence": "{action} on {service}.",
  "proposals.reading.outbound.toolRun.returns":
    "Returns what {service} answers",
  "proposals.reading.outbound.webhook.sends": "An address and a secret",
  "proposals.reading.outbound.webhook.sentence":
    "Gives {service} the address of “{source}” and its secret, so {service} can send its events there.",
  "proposals.reading.outbound.webhook.returns":
    "Events from {service} arrive in “{source}”",
  "proposals.reading.outbound.deploy.sends": "The code it ships",
  "proposals.reading.outbound.deploy.sentence": "{what}.",
  // A FAILED REQUEST'S HANDLING (`./readings/failure.ts`, decision A1): who
  // fixes it now. `{agent}` is the name of the AI that asked (content).
  "proposals.failure.sentBack":
    "There was a problem: sent back to {agent} to fix",
  "proposals.failure.sentBackUnnamed":
    "There was a problem: sent back to the AI to fix",
  "proposals.failure.retrying": "There was a problem: trying again on its own",
  // `{when}` is `formatUntil` ("in 10m", "now").
  "proposals.failure.retryingAttempt": "Try {attempt} of {max}, next {when}",
  "proposals.failure.needsYou.try_again": "Needs you: try it again",
  "proposals.failure.needsYou.connect":
    "Needs you: connect the account it uses",
  "proposals.failure.needsYou.dismiss": "Needs you: dismiss it",
  "proposals.failure.why.loop_cap": "{agent} couldn’t fix it twice",
  "proposals.failure.why.loop_capUnnamed": "The AI couldn’t fix it twice",
  "proposals.failure.why.unreachable": "{agent} isn’t working on this anymore",
  "proposals.failure.why.unreachableUnnamed":
    "The AI isn’t working on this anymore",
  "proposals.failure.why.changedSince":
    "The item changed since: ask for a fresh change",
  "proposals.failure.why.retries_done":
    "Tried {max, plural, one {once} other {# times}} on its own",
  "proposals.failure.why.awaiting_connection":
    "It goes ahead by itself once it is connected",
  "proposals.failure.action.try_again": "Try again",
  "proposals.failure.action.connect": "Connect",
  "proposals.failure.action.dismiss": "Dismiss",
  // ALWAYS (`deriveAlwaysRuleOptions`, `../trust-ladder/always-rules.ts`):
  // the two levels of a standing answer to a request, and the rule's name.
  "proposals.always.change": "{verb} {things}",
  "proposals.always.approve.agent": "Always let {agent} {verb} {things}",
  "proposals.always.approve.pod": "Always let your AIs {verb} {things}",
  "proposals.always.reject.agent": "Never let {agent} {verb} {things}",
  "proposals.always.reject.pod": "Never let your AIs {verb} {things}",
  "proposals.always.tool.approve": "Always let your AIs use “{name}”",
  "proposals.always.tool.reject": "Never let {agent} use “{name}”",
  "proposals.always.coversStatus":
    "This covers every status move it may make, finishing and reopening included.",
  "proposals.always.stillAsks": "Sending, publishing and deleting still ask.",
  "proposals.always.yourAIs": "Your AIs",
  "proposals.always.thisAI": "this AI",
  "proposals.rule.auto.agent": "{agent} may {verb} {things}",
  "proposals.rule.auto.pod": "Your AIs may {verb} {things}",
  "proposals.rule.deny.agent": "{agent} may not {verb} {things}",
  "proposals.rule.deny.pod": "Your AIs may not {verb} {things}",
  "proposals.rule.tool.auto": "{who} may use “{name}”",
  "proposals.rule.tool.deny": "{who} may not use “{name}”",
  // A cleanup item for a second agent of one program in one place (0530,
  // `retire_agent` why `same_place`): what it is, then what pausing and
  // removing it costs, said before the person approves.
  "proposals.cleanup.samePlace":
    "Same program and place as {kept} · one agent per program on a {computer}: pause it, then remove it from its page",
  "proposals.cleanup.samePlace.anOlderAgent": "an older agent",
  "proposals.cleanup.samePlace.usedWithinDay":
    "Used in the last day: pausing it stops that work",
  "proposals.cleanup.samePlace.keptLacksRole":
    "{kept} does not wear {role} yet: give it that duty first; removing {extra} deletes its history and its saved key (`agents.{slug}`) stops working until `synap agents add --as {slug}` is run again",
} as const;

export const fr: Catalog<typeof en> = {
  "proposals.heldWrites.items":
    "{n, plural, one {# élément} many {# d’éléments} other {# éléments}}",
  "proposals.requester.for": "pour {name}",
  "proposals.requester.ownerUnknown": "propriétaire inconnu",
  "proposals.requester.forAnother": "pour un autre utilisateur",
  "proposals.requester.actorFor": "{actor}, pour {name}",
  "proposals.requester.actorOwnerUnknown": "{actor}, propriétaire inconnu",
  "proposals.requester.actorForAnother": "{actor}, pour un autre utilisateur",
  "proposals.requester.guestThrough": "{guest}, via {form}",
  "proposals.requester.setOffBy": "{automation}, déclenchée par {agent}",
  // A participle agrees with the status chip beside it, which is masculine
  // ("Retiré", "Expiré": vocabulary D4).
  "proposals.ended.superseded": "Remplacé par une version plus récente",
  "proposals.ended.author": "Repris par {who}",
  "proposals.ended.authorUnnamed": "Repris par son demandeur",
  "proposals.ended.record_landed": "L’élément existe déjà",
  "proposals.ended.session_ended": "Sa session est terminée",
  "proposals.ended.goal_ended": "Son objectif est terminé",
  "proposals.ended.lapsed":
    "Personne ne l’a décidé à temps. Redemandez-le si vous en avez encore besoin.",
  "proposals.ended.lifecycle_move": "Un changement ultérieur l’a rendu inutile",
  "proposals.ended.agent_attached":
    "L’agent demandé travaille déjà sur cette session",
  "proposals.ended.cleanup_pack":
    "Retiré par un nettoyage que vous avez approuvé",
  "proposals.ended.sent_outside": "Le message a été envoyé directement",
  "proposals.ended.request_changed": "N’est plus demandé",
  "proposals.ended.app_revoked":
    "L’application qui le demandait a été révoquée",
  "proposals.ended.reconciled": "Il n’y avait plus rien à décider",
  "proposals.ended.door.proposal": "Ouvrir la version plus récente",
  "proposals.ended.door.entity": "Ouvrir l’élément",
  "proposals.ended.door.session": "Ouvrir la session",
  "proposals.ended.door.track": "Ouvrir l’objectif",
  "proposals.who.decided": "Décidé par {who}",
  "proposals.who.rule": "Approuvé par une règle permanente",
  "proposals.who.withdrawn": "Retiré par {who}",
  "proposals.who.asked": "Demandé par {who}",
  "proposals.cannotApplyYet.label": "Ne peut pas encore s’appliquer",
  "proposals.cannotApplyYet.not_connected":
    "Cette personne ne fait pas encore partie de vos relations LinkedIn. Le message pourra partir dès qu’elle aura accepté votre invitation.",
  "proposals.cannotApplyYet.no_profile":
    "Aucun profil LinkedIn enregistré pour cette personne. Ajoutez son URL LinkedIn à sa fiche, puis approuvez le message.",
  "proposals.cannotApplyYet.no_provider_id":
    "LinkedIn n’a donné aucun identifiant pour le profil enregistré. Vérifiez l’URL LinkedIn sur la fiche de cette personne, puis approuvez le message.",
  "proposals.cannotApplyYet.no_account":
    "Aucun compte n’est connecté pour envoyer ce message : il n’est pas parti. Il est gardé ici pour être approuvé plus tard. Les comptes se connectent dans Sources.",
  "proposals.cannotApplyYet.choose_account":
    "Le message ne dit pas depuis lequel de vos comptes connectés l’envoyer. Dites lequel, et la demande sera refaite pour ce compte.",
  "proposals.cannotApplyYet.choose_address":
    "L’adresse e-mail à utiliser n’est pas claire. Vérifiez-la sur la fiche de cette personne, puis redemandez le message.",
  "proposals.cannotApplyYet.no_send_right":
    "La boîte connectée n’a pas l’autorisation d’envoyer des e-mails. Autorisez-la dans Sources, puis approuvez le message.",
  "proposals.cannotApplyYet.no_sender":
    "Le pod ne peut pas lire l’adresse de la boîte connectée et ne peut donc pas dire d’où part ce message. Reconnectez-la dans Sources en autorisant la lecture de l’adresse.",
  "proposals.cannotApplyYet.no_subject":
    "La boîte connectée ne peut pas envoyer un premier e-mail avec son objet. Connectez votre compte Google dans Sources, puis approuvez le message.",
  "proposals.cannotApplyYet.daily_limit":
    "Votre compte LinkedIn a atteint sa limite du jour. Le message pourra partir demain.",
  "proposals.cannotApplyYet.needs_setup":
    "Une configuration est nécessaire avant de l’appliquer. Ajoutez ce qui est demandé.",
  "proposals.reading.toolRun.heading": "{action} · {tool}",
  "proposals.reading.move.heading": "{verb} «\u00a0{name}\u00a0» vers {status}",
  "proposals.reading.setProperty.heading":
    "{verb} {properties} sur «\u00a0{name}\u00a0»",
  "proposals.reading.install.space": "Installer l’espace {name}",
  "proposals.reading.install.extension": "Ajouter {name} à {base}",
  "proposals.reading.install.suite": "Installer {name}",
  // "release" is "version validée" in French (founder decision).
  "proposals.reading.release.heading":
    "Valider une version de «\u00a0{name}\u00a0»",
  "proposals.reading.move.movedSince":
    "Déplacé depuis vers {now} · approuver le fait passer de {now} à {to}",
  "proposals.reading.move.stale.moved_back":
    "Revenu depuis à {now} · approuver ne peut plus le faire passer à {to}. Refusez-la, ou demandez-la à nouveau.",
  "proposals.reading.move.stale.other_branch":
    "Déplacé depuis vers {now}, hors de ces étapes · approuver ne peut plus le faire passer à {to}. Refusez-la, ou demandez-la à nouveau.",
  "proposals.reading.move.stale.at_or_past_target":
    "Déplacé depuis vers {now}, déjà à {to} ou au-delà · il n’y a plus rien à approuver. Refusez-la.",
  "proposals.reading.move.stale.not_declared":
    "Déplacé depuis vers {now} · ses étapes ne mènent pas de {now} à {to}. Refusez-la, ou demandez-la à nouveau.",
  "proposals.reading.move.approveTo": "{verb} jusqu’à {status}",
  "proposals.reading.move.stopAt": "S’arrêter à {status}",
  "proposals.reading.capture.count":
    "{n, plural, one {# {obj}} many {# de {objs}} other {# {objs}}}",
  "proposals.reading.capture.oneKind":
    "{verb} {n, plural, one {# {obj}} many {# de {objs}} other {# {objs}}}",
  "proposals.reading.capture.twoKinds": "{verb} {first} et {second}",
  "proposals.reading.capture.items":
    "{verb} {n, plural, one {# élément} many {# d’éléments} other {# éléments}}",
  "proposals.reading.import.files":
    "{verb} {n, plural, one {# fichier} many {# de fichiers} other {# fichiers}}",
  "proposals.reading.outbound.message.sends": "Message",
  "proposals.reading.outbound.message.sentenceTo":
    "Envoie ce message à {who} sur {service}.",
  "proposals.reading.outbound.message.sentence":
    "Envoie ce message sur {service}.",
  "proposals.reading.outbound.message.returns": "Renvoie le message envoyé",
  "proposals.reading.outbound.toolRun.sends": "Ce qui est envoyé",
  "proposals.reading.outbound.toolRun.sentence": "{action} sur {service}.",
  "proposals.reading.outbound.toolRun.returns":
    "Renvoie la réponse de {service}",
  "proposals.reading.outbound.webhook.sends": "Une adresse et un secret",
  "proposals.reading.outbound.webhook.sentence":
    "Donne à {service} l’adresse de «\u00a0{source}\u00a0» et son secret, pour que {service} y envoie ses événements.",
  "proposals.reading.outbound.webhook.returns":
    "Les événements de {service} arrivent dans «\u00a0{source}\u00a0»",
  "proposals.reading.outbound.deploy.sends": "Le code livré",
  "proposals.reading.outbound.deploy.sentence": "{what}.",
  "proposals.failure.sentBack":
    "Un problème est survenu\u00a0: renvoyé à {agent} pour correction",
  "proposals.failure.sentBackUnnamed":
    "Un problème est survenu\u00a0: renvoyé à l’IA pour correction",
  "proposals.failure.retrying":
    "Un problème est survenu\u00a0: nouvel essai automatique",
  "proposals.failure.retryingAttempt":
    "Essai {attempt} sur {max}, prochain {when}",
  "proposals.failure.needsYou.try_again": "À vous d’agir\u00a0: réessayez",
  "proposals.failure.needsYou.connect":
    "À vous d’agir\u00a0: connectez le compte qu’il utilise",
  "proposals.failure.needsYou.dismiss": "À vous d’agir\u00a0: écartez-le",
  "proposals.failure.why.loop_cap":
    "{agent} n’a pas réussi à le corriger, deux fois",
  "proposals.failure.why.loop_capUnnamed":
    "L’IA n’a pas réussi à le corriger, deux fois",
  "proposals.failure.why.unreachable": "{agent} ne travaille plus dessus",
  "proposals.failure.why.unreachableUnnamed": "L’IA ne travaille plus dessus",
  "proposals.failure.why.changedSince":
    "L’élément a changé depuis\u00a0: demandez une nouvelle modification",
  "proposals.failure.why.retries_done":
    "Essayé {max, plural, one {une fois} other {# fois}} automatiquement",
  "proposals.failure.why.awaiting_connection":
    "Il partira tout seul une fois le compte connecté",
  "proposals.failure.action.try_again": "Réessayer",
  "proposals.failure.action.connect": "Connecter",
  "proposals.failure.action.dismiss": "Écarter",
  "proposals.always.change": "{verb} les {things}",
  "proposals.always.approve.agent":
    "Toujours laisser {agent} {verb} les {things}",
  "proposals.always.approve.pod": "Toujours laisser vos IA {verb} les {things}",
  "proposals.always.reject.agent":
    "Ne jamais laisser {agent} {verb} les {things}",
  "proposals.always.reject.pod": "Ne jamais laisser vos IA {verb} les {things}",
  "proposals.always.tool.approve":
    "Toujours laisser vos IA utiliser «\u00a0{name}\u00a0»",
  "proposals.always.tool.reject":
    "Ne jamais laisser {agent} utiliser «\u00a0{name}\u00a0»",
  "proposals.always.coversStatus":
    "Cela couvre tout changement de statut qui lui est permis, y compris terminer et rouvrir.",
  "proposals.always.stillAsks":
    "Envoyer, publier et supprimer vous sont toujours demandés.",
  "proposals.always.yourAIs": "Vos IA",
  "proposals.always.thisAI": "cette IA",
  "proposals.rule.auto.agent": "{agent} peut {verb} les {things}",
  "proposals.rule.auto.pod": "Vos IA peuvent {verb} les {things}",
  "proposals.rule.deny.agent": "{agent} ne peut pas {verb} les {things}",
  "proposals.rule.deny.pod": "Vos IA ne peuvent pas {verb} les {things}",
  "proposals.rule.tool.auto": "{who} peut utiliser «\u00a0{name}\u00a0»",
  "proposals.rule.tool.deny": "{who} ne peut pas utiliser «\u00a0{name}\u00a0»",
  "proposals.cleanup.samePlace":
    "Même programme et même place que {kept} · un seul agent par programme sur un {computer} : mettez-le en pause, puis supprimez-le depuis sa page",
  "proposals.cleanup.samePlace.anOlderAgent": "un agent plus ancien",
  "proposals.cleanup.samePlace.usedWithinDay":
    "Utilisé dans les dernières 24 heures : le mettre en pause arrête ce travail",
  "proposals.cleanup.samePlace.keptLacksRole":
    "{kept} n’a pas encore la fonction {role} : donnez-lui d’abord cette fonction ; supprimer {extra} efface son historique, et sa clé enregistrée (`agents.{slug}`) ne fonctionne plus tant que `synap agents add --as {slug}` n’est pas relancé",
};

export const proposalsCopy = { en, fr } as const;

/** This folder's translator, in `locale` (else the ambient catalog locale). */
export function proposalsT(locale?: Locale) {
  return createT(locale ?? ambientCatalogLocale(), proposalsCopy);
}
