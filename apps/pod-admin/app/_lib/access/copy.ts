/**
 * "What it can do" — the access summary, panel and Change dialog's words
 * (Access in pod admin P1, design 8a6437cb §6), as catalogs
 * (`@synap-core/types/i18n`): English is the source and the type.
 *
 * Not here, on purpose:
 *  - the level words (None · See · Change · Full): the vocabulary's
 *    (`areaLevelLabel` / `resolveAccessLevelLabel`), one set everywhere;
 *  - holder, key, app and space names: content, shown as written;
 *  - status chips beyond the access state: `resolveStatusLabel` ("Waiting"
 *    on an open request). An access request's "Allowed" and "Set aside" are
 *    here until the vocabulary's status table names them (it has neither).
 *
 * DRAFT French ("vous"), awaiting the founder's review.
 */
import {
  ambientCatalogLocale,
  createT,
  type Catalog,
} from "@synap-core/types/i18n";

export const en = {
  // Areas (the sections' groups, plus Secrets).
  "access.area.records": "Records",
  "access.area.content": "Content",
  "access.area.work": "Work",
  "access.area.activity": "Activity",
  "access.area.schema": "Schema",
  "access.area.agents": "Agents and tools",
  "access.area.secrets": "Secrets",
  "access.level.full.hint": "Changes, deletes and approves here",
  "access.level.partial": "only some",
  "access.level.unread": "Couldn’t read",

  // AccessSummary: the state chip.
  "access.state.nothing": "Nothing yet",
  "access.state.limited": "Limited",
  "access.state.full": "Full access",
  "access.state.ended": "Ended",
  "access.state.unread": "Couldn’t read",

  // AccessPanel.
  "access.panel.title": "What it can do",
  // A product name, the same in every language.
  "access.synapAi.name": "Synap AI",
  "access.panel.change": "Change",
  "access.panel.changeRole": "Change role",
  // The door to an agent's or a computer's page, where its access is set.
  "access.changeOnPage": "Change on {name}’s page",
  "access.synapAi.may": "Synap AI may do:",
  "access.panel.where.everywhere": "Everywhere",
  "access.panel.where.spaces": "in {spaces}",
  "access.panel.where.more":
    "in {spaces} and {n, plural, one {# more} other {# more}}",
  "access.panel.where.pod": "everywhere in your pod",
  "access.panel.where.projects":
    "{n, plural, one {only in # project} other {only in # projects}}",
  "access.panel.from": "from",
  "access.panel.source.key": "key: {name}",
  "access.panel.source.limits": "its agent limits",
  "access.panel.source.computer": "{computer}’s limit",
  "access.panel.source.app": "the app’s ask",
  "access.panel.source.role": "role: {role}",
  "access.panel.cappedBy": "Capped by {name}",
  "access.panel.ownAllows": "Its own allows {wanted}",
  "access.panel.cantTouch": "Can’t touch: {areas}",
  "access.panel.nothing.title": "Can’t touch anything yet",
  "access.panel.whoMay": "Only its owner or a pod admin can change this.",
  "access.panel.loadFailed": "Couldn’t read what it can do.",
  "access.panel.retry": "Try again",
  "access.panel.loading": "Reading what it can do",
  "access.panel.showAll": "Show all {n}",
  "access.panel.app.changeOnPage": "An app’s access is changed on its page.",
  "access.panel.app.open": "Open {app}",
  "access.panel.lines": "Where it comes from",

  // A device: the limit on the agents it hosts.
  "access.device.ceiling.title": "Agents here can have at most this",
  "access.device.ceiling.body":
    "Every agent on {computer} does at most this, whatever its own limits allow.",
  "access.device.ceiling.held":
    "{n, plural, =0 {Holds no agent back} one {held in # area} other {held in # areas}}",
  "access.device.ceiling.none": "No agent on it yet.",
  "access.device.rewiden.offer":
    "Also give {n, plural, one {its agent} other {its # agents}} this?",
  "access.device.rewiden.yes": "Give it to them too",
  "access.device.rewiden.no": "Only the computer",
  "access.device.rewiden.done":
    "{n, plural, one {Its agent has it too.} other {Its # agents have it too.}}",

  // AccessEditor: the Change dialog.
  "access.editor.title": "Change what {name} can do",
  "access.editor.byKind": "By kind…",
  "access.editor.ceiling.mark": "{computer}’s limit",
  "access.editor.ceiling.cant": "Can’t go above {computer}: {level}",
  "access.editor.change.none": "Nothing changes yet.",
  "access.editor.change.addSee": "{name} will also see {things}.",
  "access.editor.change.addChange": "{name} will also change {things}.",
  "access.editor.change.addFull":
    "{name} will be able to delete and approve in {things}.",
  "access.editor.change.loseSee": "{name} will no longer see {things}.",
  "access.editor.change.loseChange": "{name} will no longer change {things}.",
  "access.editor.change.loseFull":
    "{name} will no longer delete or approve in {things}.",
  "access.editor.change.where": "Where it acts changes too.",
  "access.editor.change.ceiling":
    "{computer}’s limit for its agents rises to {level} in {things}.",
  "access.editor.change.sameKey": "Same key, nothing else changes.",
  "access.editor.save": "Save",
  "access.editor.cancel": "Cancel",
  "access.editor.saved": "Saved",
  "access.editor.proposed": "Sent for approval. Nothing has changed yet.",
  "access.editor.review": "Review",
  "access.editor.failed": "Couldn’t save. Nothing changed.",
  "access.editor.level": "{area} for {name}",

  // "Refused lately" (P3, 2A): at the top of AccessPanel, only with refusals.
  "access.panel.refused.title": "Refused lately",
  "access.panel.refused.see": "Tried to see {things}",
  "access.panel.refused.change": "Tried to change {things}",
  "access.panel.refused.approve": "Tried to approve {things}",
  "access.panel.refused.meta":
    "{n, plural, one {Once} other {# times}}, last {when}",
  "access.panel.refused.allow": "Allow",
  "access.panel.refused.sent": "Sent for approval. Nothing has changed yet.",
  "access.panel.refused.review": "Review",
  "access.panel.refused.loadFailed": "Couldn’t load what it was refused.",

  // An access request's Review page (P3, 5A), and its row in Requests.
  // The title: one clause per level its lines need, in level order
  // ("Mac asks to see notes and tasks, and to change skills").
  "access.request.title": "{holder} asks {clauses}",
  "access.request.title.see": "to see {things}",
  "access.request.title.change": "to change {things}",
  "access.request.title.full": "for full access to {things}",
  "access.request.title.and": ", and ",
  "access.request.onKey": "On its key {key} · filed from its refusals",
  "access.request.onKeyAsked": "On its key {key} · its agent asked",
  "access.request.filed": "Filed {when}",
  "access.request.change.title": "The change",
  "access.request.why.title": "Why",
  "access.request.why.refused":
    "Refused {n, plural, one {once} other {# times}} since {since}, last {when}",
  "access.request.why.askedBy": "Its agent asked",
  "access.request.why.quote": "“{reason}”",
  "access.request.why.filed": "Its agent asked for this.",
  "access.request.effect.title": "What happens if you allow",
  "access.request.effect.sameKey": "Its existing key gets this. No new key.",
  "access.request.effect.agents":
    "Agents on {computer} can then have at most this too.",
  "access.request.allow": "Allow",
  "access.request.allowOne": "Allow: {title}",
  "access.request.allowLess": "Allow less…",
  "access.request.notNow": "Not now",
  "access.request.allowed": "Allowed",
  "access.request.allowedBody": "Its key {key} has it now.",
  "access.request.alreadyAllowed": "Already allowed",
  "access.request.alreadyBody": "Its key already has all of it.",
  "access.request.dismissed": "Set aside",
  "access.request.dismissedBody":
    "Not now. Its refusals won’t ask again for a week.",
  "access.request.keyEnded": "Its key ended: this can’t be allowed.",
  "access.request.proposed": "Sent for approval. Nothing has changed yet.",
  "access.request.partly":
    "Its key {key} has it now. Its agent’s limit waits for approval.",
  "access.request.more": "and {n, plural, one {# more} other {# more}}",
  "access.request.loading": "Reading the request",
  "access.request.loadFailed": "Couldn’t read this request.",
  "access.request.notFound.title": "No such request",
  "access.request.notFound.body":
    "It may be another person’s, or the link is wrong.",
  "access.request.failed": "Couldn’t allow it. Nothing changed.",
  "access.request.dismissFailed": "Couldn’t set it aside. Nothing changed.",

  "list.and": " and ",
  "list.comma": ", ",
} as const;

export const fr: Catalog<typeof en> = {
  "access.area.records": "Fiches",
  "access.area.content": "Contenu",
  "access.area.work": "Travail",
  "access.area.activity": "Activité",
  "access.area.schema": "Structure",
  "access.area.agents": "Agents et outils",
  "access.area.secrets": "Secrets",
  "access.level.full.hint": "Modifie, supprime et approuve ici",
  "access.level.partial": "en partie",
  "access.level.unread": "Lecture impossible",

  "access.state.nothing": "Rien pour l’instant",
  "access.state.limited": "Limité",
  "access.state.full": "Accès total",
  "access.state.ended": "Terminé",
  "access.state.unread": "Lecture impossible",

  "access.panel.title": "Ce qu’il peut faire",
  "access.synapAi.name": "Synap AI",
  "access.panel.change": "Modifier",
  "access.panel.changeRole": "Changer de rôle",
  "access.changeOnPage": "Modifier sur la page de {name}",
  "access.synapAi.may": "Synap AI peut faire :",
  "access.panel.where.everywhere": "Partout",
  "access.panel.where.spaces": "dans {spaces}",
  "access.panel.where.more":
    "dans {spaces} et {n, plural, one {# autre} other {# autres}}",
  "access.panel.where.pod": "partout dans votre pod",
  "access.panel.where.projects":
    "{n, plural, one {uniquement dans # projet} other {uniquement dans # projets}}",
  "access.panel.from": "via",
  "access.panel.source.key": "clé : {name}",
  "access.panel.source.limits": "ses limites d’agent",
  "access.panel.source.computer": "limite de {computer}",
  "access.panel.source.app": "la demande de l’app",
  "access.panel.source.role": "rôle : {role}",
  "access.panel.cappedBy": "Plafonné par {name}",
  "access.panel.ownAllows": "Le sien permet {wanted}",
  "access.panel.cantTouch": "Ne touche pas : {areas}",
  "access.panel.nothing.title": "Ne peut encore rien toucher",
  "access.panel.whoMay":
    "Seul son propriétaire ou un admin du pod peut modifier cela.",
  "access.panel.loadFailed": "Impossible de lire ce qu’il peut faire.",
  "access.panel.retry": "Réessayer",
  "access.panel.loading": "Lecture de ce qu’il peut faire",
  "access.panel.showAll": "Tout afficher ({n})",
  "access.panel.app.changeOnPage": "L’accès d’une app se modifie sur sa page.",
  "access.panel.app.open": "Ouvrir {app}",
  "access.panel.lines": "D’où cela vient",

  "access.device.ceiling.title": "Les agents ici ont au plus cet accès",
  "access.device.ceiling.body":
    "Chaque agent sur {computer} fait au plus cela, quelles que soient ses propres limites.",
  "access.device.ceiling.held":
    "{n, plural, =0 {Ne retient aucun agent} one {retenu dans # domaine} other {retenu dans # domaines}}",
  "access.device.ceiling.none": "Aucun agent dessus pour l’instant.",
  "access.device.rewiden.offer":
    "Donner aussi cet accès à {n, plural, one {son agent} other {ses # agents}} ?",
  "access.device.rewiden.yes": "Le leur donner aussi",
  "access.device.rewiden.no": "Seulement l’ordinateur",
  "access.device.rewiden.done":
    "{n, plural, one {Son agent l’a aussi.} other {Ses # agents l’ont aussi.}}",

  "access.editor.title": "Modifier ce que {name} peut faire",
  "access.editor.byKind": "Par type…",
  "access.editor.ceiling.mark": "Limite de {computer}",
  "access.editor.ceiling.cant": "Ne peut pas dépasser {computer} : {level}",
  "access.editor.change.none": "Rien ne change pour l’instant.",
  "access.editor.change.addSee": "{name} pourra aussi voir : {things}.",
  "access.editor.change.addChange": "{name} pourra aussi modifier : {things}.",
  "access.editor.change.addFull":
    "{name} pourra supprimer et approuver dans : {things}.",
  "access.editor.change.loseSee": "{name} ne pourra plus voir : {things}.",
  "access.editor.change.loseChange":
    "{name} ne pourra plus modifier : {things}.",
  "access.editor.change.loseFull":
    "{name} ne pourra plus supprimer ni approuver dans : {things}.",
  "access.editor.change.where": "L’endroit où il agit change aussi.",
  "access.editor.change.ceiling":
    "La limite de {computer} pour ses agents passe à {level} pour : {things}.",
  "access.editor.change.sameKey": "Même clé, rien d’autre ne change.",
  "access.editor.save": "Enregistrer",
  "access.editor.cancel": "Annuler",
  "access.editor.saved": "Enregistré",
  "access.editor.proposed": "Envoyé pour approbation. Rien n’a encore changé.",
  "access.editor.review": "Examiner",
  "access.editor.failed": "Échec de l’enregistrement. Rien n’a changé.",
  "access.editor.level": "{area} pour {name}",

  "access.panel.refused.title": "Refusé récemment",
  "access.panel.refused.see": "A essayé de voir : {things}",
  "access.panel.refused.change": "A essayé de modifier : {things}",
  "access.panel.refused.approve": "A essayé d’approuver : {things}",
  "access.panel.refused.meta":
    "{n, plural, one {Une fois} other {# fois}}, la dernière {when}",
  "access.panel.refused.allow": "Autoriser",
  "access.panel.refused.sent":
    "Envoyé pour approbation. Rien n’a encore changé.",
  "access.panel.refused.review": "Examiner",
  "access.panel.refused.loadFailed": "Impossible de charger ses refus.",

  "access.request.title": "{holder} demande {clauses}",
  "access.request.title.see": "à voir : {things}",
  "access.request.title.change": "à modifier : {things}",
  "access.request.title.full": "un accès total à : {things}",
  "access.request.title.and": ", et ",
  "access.request.onKey": "Sur sa clé {key} · créée à partir de ses refus",
  "access.request.onKeyAsked": "Sur sa clé {key} · demandée par son agent",
  "access.request.filed": "Créée {when}",
  "access.request.change.title": "Le changement",
  "access.request.why.title": "Pourquoi",
  "access.request.why.refused":
    "Refusé {n, plural, one {une fois} other {# fois}} depuis le {since}, la dernière {when}",
  "access.request.why.askedBy": "Son agent a demandé",
  "access.request.why.quote": "« {reason} »",
  "access.request.why.filed": "Son agent a demandé cet accès.",
  "access.request.effect.title": "Ce qui se passe si vous autorisez",
  "access.request.effect.sameKey":
    "Sa clé actuelle reçoit cet accès. Aucune nouvelle clé.",
  "access.request.effect.agents":
    "Les agents sur {computer} pourront alors avoir au plus cet accès.",
  "access.request.allow": "Autoriser",
  "access.request.allowOne": "Autoriser : {title}",
  "access.request.allowLess": "Autoriser moins…",
  "access.request.notNow": "Pas maintenant",
  "access.request.allowed": "Autorisé",
  "access.request.allowedBody": "Sa clé {key} a maintenant cet accès.",
  "access.request.alreadyAllowed": "Déjà autorisé",
  "access.request.alreadyBody": "Sa clé a déjà tout cet accès.",
  "access.request.dismissed": "Mise de côté",
  "access.request.dismissedBody":
    "Pas maintenant. Ses refus ne la redemanderont pas avant une semaine.",
  "access.request.keyEnded": "Sa clé a pris fin : impossible d’autoriser.",
  "access.request.proposed": "Envoyé pour approbation. Rien n’a encore changé.",
  "access.request.partly":
    "Sa clé {key} a maintenant cet accès. La limite de son agent attend une approbation.",
  "access.request.more": "et {n, plural, one {# autre} other {# autres}}",
  "access.request.loading": "Lecture de la demande",
  "access.request.loadFailed": "Impossible de lire cette demande.",
  "access.request.notFound.title": "Demande introuvable",
  "access.request.notFound.body":
    "Elle appartient peut-être à une autre personne, ou le lien est erroné.",
  "access.request.failed": "Échec de l’autorisation. Rien n’a changé.",
  "access.request.dismissFailed":
    "Impossible de la mettre de côté. Rien n’a changé.",

  "list.and": " et ",
  "list.comma": ", ",
};

export const ACCESS_CATALOGS = { en, fr };

/** The translator in the ambient catalog locale (for pure helpers and tests). */
export function accessT() {
  return createT(ambientCatalogLocale(), ACCESS_CATALOGS);
}
