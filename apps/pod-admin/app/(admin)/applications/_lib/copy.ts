/**
 * The applications page's words, as catalogs (`@synap-core/types/i18n`):
 * English is the source and the type. DRAFT French ("vous"), awaiting the
 * founder's review.
 */
import {
  ambientCatalogLocale,
  createT,
  type Catalog,
} from "@synap-core/types/i18n";

export const en = {
  connect: "Connect an app",
  "filter.label": "How it connects",
  "filter.all": "All apps",
  waiting:
    "{n, plural, one {# app request waiting} other {# app requests waiting}}",
  "made.title": "Made on your pod",
  "made.hint":
    "Your data, turned into something to use or to show: a site, a portfolio, a private tool.",
  "made.empty":
    "Nothing is made on this pod yet. An app made from a playbook, or a site from the Website Factory, shows here.",
  "made.failed": "Couldn’t load what is made on your pod.",
  "made.partlyFailed.records":
    "Couldn’t load the app records, so they are missing here.",
  "made.partlyFailed.sites":
    "Couldn’t load the published sites, so they are missing here.",
  "made.unnamed": "Untitled app",
  "made.site.unnamed": "Site",
  "made.site.notRecorded": "Site, not recorded yet",
  "made.reads": "Reads {kinds}",
  "mine.title": "Made by you",
  "mine.hint": "The apps and sites you made on this pod.",
  "mine.empty":
    "You haven’t made an app on this pod yet. An app made from a playbook, or a site from the Website Factory, shows here.",
  "offers.title": "Yours, not recorded yet",
  "offers.hint":
    "Apps you connected to your pod. If you made one, record it as yours: it then shows above, with what it reads.",
  "offers.record": "Record it as yours",
  "offers.recorded": "Recorded",
  "offers.proposed": "Sent for review",
  "offers.recordFailed": "That app wasn’t recorded",
  "offers.failed": "Couldn’t read the apps you connected.",
  "offers.showAll": "Show all {n}",
  "offers.via.key": "Key app",
  "offers.via.podApp": "Signs in with your pod",
  "using.title": "Using your pod",
  "podApps.mode.label": "Which apps members may connect",
  "podApps.mode.all": "Any app",
  "podApps.mode.synap_only": "Synap apps",
  "podApps.mode.approved_only": "Apps you approve",
  "podApps.mode.all.hint":
    "Members may connect any app, within what they can do themselves. Unverified apps show their domain and a warning.",
  "podApps.mode.synap_only.hint":
    "Only Synap apps and AI clients such as Claude can connect.",
  "podApps.mode.approved_only.hint":
    "Only Synap apps and the apps you approved for everyone can connect, AI clients such as Claude included.",
  "podApps.mode.managed":
    "This pod is managed, so it starts with only the apps you approve.",
  "podApps.mode.stillLive":
    "{n, plural, =0 {No other app is connected.} one {# connection made before stays until you revoke it below.} other {# connections made before stay until you revoke them below.}}",
  "podApps.mode.failed": "Couldn’t load which apps members may connect.",
  "podApps.approved.title": "Approved for everyone",
  "podApps.approved.hint":
    "Members connect these apps with no consent screen. Each works only in that member’s own spaces, and never deletes or approves anything.",
  "podApps.approved.empty": "No app is approved for everyone yet.",
  "podApps.approved.add": "Approve an app",
  "podApps.approved.lapsed": "Changed since you approved it",
  "podApps.approved.ok": "Approved",
  "podApps.approved.when": "approved {when}",
  "podApps.approved.lapsedHint":
    "Members see its consent screen until you approve it again.",
  "podApps.approved.again": "Approve again",
  "podApps.approved.end": "End approval",
  "podApps.approved.endTitle": "End the approval of {name}?",
  "podApps.approved.endConsequence":
    "{mode, select, approved_only {New members can no longer connect it.} other {New members see its consent screen again.}} Members who connected it keep their connection: revoke it for everyone to end it.",
  "podApps.approved.ended": "Approval ended",
  "podApps.approved.forEveryone": "Approve for everyone",
  "podApps.approved.done": "Approved for everyone",
  "podApps.approved.failed": "Couldn’t change it",
  "podApps.trust.label": "Trust this app",
  "podApps.trust.hint":
    "It can send a member to Synap to confirm a change, and hear the answer. Only a member’s own tap approves; the app never can.",
  "podApps.trust.on": "Trusted",
  "podApps.trust.lapsed": "Changed since you trusted it",
  "podApps.trust.lapsedHint":
    "Trust is paused until you trust it again, or revoke it.",
  "podApps.trust.revoke": "Revoke trust",
  "podApps.trust.done": "App trusted",
  "podApps.trust.ended": "Trust revoked",
  "podApps.trust.title": "Trust {name}",
  "podApps.add.title": "Approve an app for everyone",
  "podApps.add.field": "Its address or client id",
  "podApps.add.fieldHint":
    "A pod app’s client id (its https address), or the website an AI client sends you back to, such as claude.ai.",
  "podApps.add.submit": "Approve",
  "decides.title": "What can be approved in the app",
  "decides.level.none": "Nothing",
  "decides.level.daily": "Everyday things",
  "decides.level.almost": "Almost everything",
  "decides.changes": "Records and documents",
  "decides.changes.hint": "Create, edit",
  "decides.followups": "Follow-ups",
  "decides.followups.hint": "Start, move to the next step",
  "decides.imports": "Imports",
  "decides.imports.hint": "Add several records at once",
  "decides.sends": "Sends",
  "decides.sends.hint": "Emails, messages, posts",
  "decides.deletions": "Deletions",
  "decides.deletions.hint": "Records, documents",
  "decides.pod": "Access, tools and security",
  "decides.pod.hint": "Members, connections, keys",
  "decides.pod.always": "Always in the pod",
  "decides.rest": "The rest opens in the pod.",
  "decides.all": "Everything opens in the pod.",
  "decides.ask.sends": "Send from {name}?",
  "decides.ask.deletions": "Delete from {name}?",
  "decides.ask.both": "Send and delete from {name}?",
  "decides.ask.body":
    "The pod will trust {name} when it says you approved. It will no longer ask for Face ID.",
  "decides.ask.cancel": "Cancel",
  "decides.ask.confirm": "Confirm with Face ID",
  "decides.untrusted":
    "Trust {name} first, then choose what can be approved in it.",
  "decides.lapsed":
    "{name} changed since you trusted it, so nothing can be approved in it for now.",
  "decides.trustAgain": "Trust it again",
  "decides.loading": "Loading what can be approved in the app",
  "decides.failed": "Couldn’t load what can be approved in the app.",
  "decides.saving": "Saving…",
  "decides.saved": "Saved",
  "decides.saveFailed":
    "The change may not have gone through. Here is what the pod holds now.",
  "decides.link": "What can be approved in the app",
  "podApps.renewal.label": "Let {name} renew the apps you already use",
  "podApps.renewal.hint":
    "When an app you use asks for more, {name} can approve the new version for you. They can’t add new apps.",
  "podApps.renewal.manager": "your manager",
  "via.key": "Key",
  "via.sign-in": "Sign in with your pod",
  "via.mcp": "Claude/MCP",
} as const;

export const fr: Catalog<typeof en> = {
  connect: "Connecter une application",
  "filter.label": "Comment elle se connecte",
  "filter.all": "Toutes les applications",
  waiting:
    "{n, plural, one {# demande d’application en attente} other {# demandes d’application en attente}}",
  "made.title": "Faites sur votre pod",
  "made.hint":
    "Vos données, devenues quelque chose à utiliser ou à montrer : un site, un portfolio, un outil privé.",
  "made.empty":
    "Rien n’est encore fait sur ce pod. Une application faite à partir d’un playbook, ou un site du Website Factory, apparaît ici.",
  "made.failed": "Impossible de charger ce qui est fait sur votre pod.",
  "made.partlyFailed.records":
    "Impossible de charger les fiches d’application : elles manquent ici.",
  "made.partlyFailed.sites":
    "Impossible de charger les sites publiés : ils manquent ici.",
  "made.unnamed": "Application sans titre",
  "made.site.unnamed": "Site",
  "made.site.notRecorded": "Site, pas encore enregistré",
  "made.reads": "Lit {kinds}",
  "mine.title": "Faites par vous",
  "mine.hint": "Les applications et les sites que vous avez faits sur ce pod.",
  "mine.empty":
    "Vous n’avez pas encore fait d’application sur ce pod. Une application faite à partir d’un playbook, ou un site de la Website Factory, apparaît ici.",
  "offers.title": "À vous, pas encore enregistrées",
  "offers.hint":
    "Les applications que vous avez connectées à votre pod. Si vous en avez fait une, enregistrez-la comme la vôtre : elle apparaît alors au-dessus, avec ce qu’elle lit.",
  "offers.record": "L’enregistrer comme la vôtre",
  "offers.recorded": "Enregistrée",
  "offers.proposed": "Envoyée pour validation",
  "offers.recordFailed": "Cette application n’a pas été enregistrée",
  "offers.failed":
    "Impossible de lire les applications que vous avez connectées.",
  "offers.showAll": "Tout afficher ({n})",
  "offers.via.key": "Application à clé",
  "offers.via.podApp": "Se connecte avec votre pod",
  "using.title": "Qui utilisent votre pod",
  "podApps.mode.label": "Les applications que les membres peuvent connecter",
  "podApps.mode.all": "Toutes les applications",
  "podApps.mode.synap_only": "Applications Synap",
  "podApps.mode.approved_only": "Applications que vous approuvez",
  "podApps.mode.all.hint":
    "Les membres peuvent connecter n’importe quelle application, dans la limite de ce qu’ils peuvent faire eux-mêmes. Les applications non vérifiées affichent leur domaine et un avertissement.",
  "podApps.mode.synap_only.hint":
    "Seules les applications Synap et les clients IA comme Claude peuvent se connecter.",
  "podApps.mode.approved_only.hint":
    "Seules les applications Synap et les applications que vous avez approuvées pour tout le monde peuvent se connecter, clients IA comme Claude compris.",
  "podApps.mode.managed":
    "Ce pod est géré : il commence avec seulement les applications que vous approuvez.",
  "podApps.mode.stillLive":
    "{n, plural, =0 {Aucune autre application n’est connectée.} one {# connexion faite avant reste active jusqu’à ce que vous la révoquiez ci-dessous.} other {# connexions faites avant restent actives jusqu’à ce que vous les révoquiez ci-dessous.}}",
  "podApps.mode.failed":
    "Impossible de charger les applications que les membres peuvent connecter.",
  "podApps.approved.title": "Approuvées pour tout le monde",
  "podApps.approved.hint":
    "Les membres connectent ces applications sans écran de consentement. Chacune n’agit que dans les espaces de ce membre, et ne supprime ni n’approuve jamais rien.",
  "podApps.approved.empty":
    "Aucune application n’est encore approuvée pour tout le monde.",
  "podApps.approved.add": "Approuver une application",
  "podApps.approved.lapsed": "Modifiée depuis votre approbation",
  "podApps.approved.ok": "Approuvée",
  "podApps.approved.when": "approuvée {when}",
  "podApps.approved.lapsedHint":
    "Les membres voient son écran de consentement jusqu’à ce que vous l’approuviez à nouveau.",
  "podApps.approved.again": "Approuver à nouveau",
  "podApps.approved.end": "Retirer l’approbation",
  "podApps.approved.endTitle": "Retirer l’approbation de {name} ?",
  "podApps.approved.endConsequence":
    "{mode, select, approved_only {Les nouveaux membres ne pourront plus la connecter.} other {Les nouveaux membres verront à nouveau son écran de consentement.}} Les membres qui l’ont connectée gardent leur connexion : révoquez-la pour tout le monde pour y mettre fin.",
  "podApps.approved.ended": "Approbation retirée",
  "podApps.approved.forEveryone": "Approuver pour tout le monde",
  "podApps.approved.done": "Approuvée pour tout le monde",
  "podApps.approved.failed": "Impossible de faire ce changement",
  "podApps.trust.label": "Faire confiance à cette application",
  "podApps.trust.hint":
    "Elle peut envoyer un membre sur Synap confirmer un changement, et en connaître la réponse. Seul le geste du membre approuve ; l’application ne le peut jamais.",
  "podApps.trust.on": "De confiance",
  "podApps.trust.lapsed": "Modifiée depuis que vous lui faites confiance",
  "podApps.trust.lapsedHint":
    "La confiance est suspendue jusqu’à ce que vous la redonniez, ou la retiriez.",
  "podApps.trust.revoke": "Retirer la confiance",
  "podApps.trust.done": "Application de confiance",
  "podApps.trust.ended": "Confiance retirée",
  "podApps.trust.title": "Faire confiance à {name}",
  "podApps.add.title": "Approuver une application pour tout le monde",
  "podApps.add.field": "Son adresse ou son identifiant client",
  "podApps.add.fieldHint":
    "L’identifiant client d’une application de pod (son adresse https), ou le site vers lequel un client IA vous renvoie, comme claude.ai.",
  "podApps.add.submit": "Approuver",
  "decides.title": "Ce qui se valide dans l’appli",
  "decides.level.none": "Rien",
  "decides.level.daily": "Le quotidien",
  "decides.level.almost": "Presque tout",
  "decides.changes": "Fiches et documents",
  "decides.changes.hint": "Créer, modifier",
  "decides.followups": "Suivis",
  "decides.followups.hint": "Lancer, passer à l’étape suivante",
  "decides.imports": "Imports",
  "decides.imports.hint": "Ajouter plusieurs fiches d’un coup",
  "decides.sends": "Envois",
  "decides.sends.hint": "E-mails, messages, publications",
  "decides.deletions": "Suppressions",
  "decides.deletions.hint": "Fiches, documents",
  "decides.pod": "Accès, outils et sécurité",
  "decides.pod.hint": "Membres, connexions, clés",
  "decides.pod.always": "Toujours dans le pod",
  "decides.rest": "Le reste s’ouvre dans le pod.",
  "decides.all": "Tout s’ouvre dans le pod.",
  "decides.ask.sends": "Envoyer depuis {name} ?",
  "decides.ask.deletions": "Supprimer depuis {name} ?",
  "decides.ask.both": "Envoyer et supprimer depuis {name} ?",
  "decides.ask.body":
    "Le pod fera confiance à {name} quand il dira que vous avez validé. Il ne demandera plus Face ID.",
  "decides.ask.cancel": "Annuler",
  "decides.ask.confirm": "Confirmer avec Face ID",
  "decides.untrusted":
    "Faites d’abord confiance à {name}, puis choisissez ce qui peut s’y valider.",
  "decides.lapsed":
    "{name} a changé depuis que vous lui faites confiance : rien ne peut s’y valider pour l’instant.",
  "decides.trustAgain": "Lui faire de nouveau confiance",
  "decides.loading": "Chargement de ce qui se valide dans l’appli",
  "decides.failed": "Impossible de charger ce qui se valide dans l’appli.",
  "decides.saving": "Enregistrement…",
  "decides.saved": "Enregistré",
  "decides.saveFailed":
    "Le changement n’a peut-être pas été pris en compte. Voici ce que le pod retient maintenant.",
  "decides.link": "Ce qui se valide dans l’appli",
  "podApps.renewal.label":
    "Laisser {name} renouveler les apps que vous utilisez déjà",
  "podApps.renewal.hint":
    "Quand une app que vous utilisez demande plus, {name} peut approuver la nouvelle version pour vous. {name} ne peut pas en ajouter de nouvelles.",
  "podApps.renewal.manager": "votre gestionnaire",
  "via.key": "Clé",
  "via.sign-in": "Connexion avec votre pod",
  "via.mcp": "Claude/MCP",
};

/** The applications page's translator, in the ambient catalog locale. */
export function applicationsT() {
  return createT(ambientCatalogLocale(), { en, fr });
}
