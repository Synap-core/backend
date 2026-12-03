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
  // A capture (`./readings/capture.ts`): what it saves, counted by kind
  // ("Save 3 decisions"), two kinds named, more counted as items.
  "proposals.reading.capture.count":
    "{n, plural, one {# {obj}} other {# {objs}}}",
  "proposals.reading.capture.oneKind":
    "{verb} {n, plural, one {# {obj}} other {# {objs}}}",
  "proposals.reading.capture.twoKinds": "{verb} {first} and {second}",
  "proposals.reading.capture.items":
    "{verb} {n, plural, one {# item} other {# items}}",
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
  "proposals.failure.needsYou.try_again": "Needs you: try it again",
  "proposals.failure.needsYou.connect":
    "Needs you: connect the account it uses",
  "proposals.failure.needsYou.dismiss": "Needs you: dismiss it",
  "proposals.failure.why.loop_cap": "{agent} couldn’t fix it twice",
  "proposals.failure.why.loop_capUnnamed": "The AI couldn’t fix it twice",
  "proposals.failure.why.unreachable": "{agent} isn’t working on this anymore",
  "proposals.failure.why.unreachableUnnamed":
    "The AI isn’t working on this anymore",
  "proposals.failure.action.try_again": "Try again",
  "proposals.failure.action.connect": "Connect",
  "proposals.failure.action.dismiss": "Dismiss",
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
  "proposals.cannotApplyYet.daily_limit":
    "Votre compte LinkedIn a atteint sa limite du jour. Le message pourra partir demain.",
  "proposals.cannotApplyYet.needs_setup":
    "Une configuration est nécessaire avant de l’appliquer. Ajoutez ce qui est demandé.",
  "proposals.reading.toolRun.heading": "{action} · {tool}",
  "proposals.reading.move.heading": "{verb} «\u00a0{name}\u00a0» vers {status}",
  "proposals.reading.capture.count":
    "{n, plural, one {# {obj}} many {# de {objs}} other {# {objs}}}",
  "proposals.reading.capture.oneKind":
    "{verb} {n, plural, one {# {obj}} many {# de {objs}} other {# {objs}}}",
  "proposals.reading.capture.twoKinds": "{verb} {first} et {second}",
  "proposals.reading.capture.items":
    "{verb} {n, plural, one {# élément} many {# d’éléments} other {# éléments}}",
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
  "proposals.failure.action.try_again": "Réessayer",
  "proposals.failure.action.connect": "Connecter",
  "proposals.failure.action.dismiss": "Écarter",
};

export const proposalsCopy = { en, fr } as const;

/** This folder's translator, in `locale` (else the ambient catalog locale). */
export function proposalsT(locale?: Locale) {
  return createT(locale ?? ambientCatalogLocale(), proposalsCopy);
}
