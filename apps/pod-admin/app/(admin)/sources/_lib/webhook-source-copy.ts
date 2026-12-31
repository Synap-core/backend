/**
 * The words of a webhook source's page (`/sources/<id>` for an inbound
 * webhook), as catalogs (`@synap-core/types/i18n`): English is the source and
 * the type. DRAFT French ("vous"), awaiting the founder's review.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "summary.live": "It receives what an outside service posts to its address.",
  "summary.paused": "It refuses what is posted to it while paused.",
  "read.failed": "Couldn’t read this source.",
  "key.summary": "Nothing has arrived yet.",
  "key.comesIn": "What comes in",
  "key.note":
    "Nothing is read from {name} on a schedule: data arrives only when {name} sends it.",
  "key.notePull": "This key is not read on a schedule yet, so nothing arrives.",
  "key.remove": "Remove key",
  "key.remove.title": "Remove {name}?",
  "key.remove.consequence":
    "The key is removed from the vault and {name} stops bringing data in. What it already brought stays in the pod. Adding the key again brings it back.",
  "key.remove.confirm": "Remove key",
  "key.remove.done": "Key removed.",
  "key.remove.gone": "This key was already removed.",
  "key.remove.forbidden":
    "Only the person who added this key, or a pod admin, can remove it. Ask them to remove it.",
  "key.remove.failed": "Couldn’t remove the key",
  "notFound.title": "This source is not here",
  "notFound.body": "It was deleted, or it belongs to another member.",
  "notFound.back": "Back to Sources",
  "rail.url": "Address to post to",
  "rail.howTo":
    "Send JSON (content type application/json). Sign the raw body with HMAC-SHA256 and the secret, as sha256=<hex> in X-Hub-Signature-256 (GitHub does this) or X-Synap-Signature. The event name rides in X-GitHub-Event or X-Synap-Event.",
  "rail.adminOnly": "Only a pod admin can change this source.",
  "fact.space": "Space",
  "fact.lastArrival": "Last arrival",
  "fact.noArrival": "Nothing has arrived yet",
  "fact.pod": "Whole pod",
  "rotate.title": "Replace the secret of {name}?",
  "rotate.consequence":
    "The current secret stops working at once: events the service signs with it are refused until you paste the new one there. The new secret is shown once.",
  "rotate.confirm": "Replace secret",
  "rotate.failed": "Couldn’t replace the secret",
  "reveal.title": "{name}: copy the secret now",
  "reveal.secret": "Secret",
  "reveal.done": "Done",
  "reveal.once":
    "This secret will only be shown once. Copy it now before closing.",
  copy: "Copy",
  "rail.howToTitle": "How to send",
  "toggle.failed": "Couldn’t change this source",
  "delete.title": "Delete {name}?",
  "delete.consequence":
    "Its address stops answering and the automations that listen to it stop firing. Creating a source with the same name gives a new address and secret.",
  "delete.confirm": "Delete source",
  "delete.failed": "Couldn’t delete the source",
  "deliveries.title": "What came in",
  "deliveries.hint":
    "The latest events this source received. Delivered means the event was handed to your rules; each rule decides what it does.",
  "deliveries.failed": "Couldn’t read what this source received.",
  "deliveries.nextFailed": "Couldn’t read older events.",
  "deliveries.adminOnly":
    "Only a pod admin can read what this source received.",
  "deliveries.empty":
    "Nothing has arrived yet. Send a first event to this source’s address: it and how to sign the request are in the side panel.",
  "deliveries.pausedNote":
    "This source is paused: what is posted to it is refused, so nothing arrives until you resume it.",
  "deliveries.noEvent": "Event",
  "deliveries.state.delivered": "Delivered",
  "deliveries.state.retrying": "Retrying",
  "deliveries.state.failed": "Failed",
  "deliveries.state.nothing_reacted": "Nothing reacted",
  "deliveries.retry":
    "{attempts, plural, =0 {Not handed on yet} one {# attempt} other {# attempts}}, next try {when}",
  "deliveries.retryNoDate":
    "{attempts, plural, =0 {Not handed on yet} one {# attempt} other {# attempts}}",
  "deliveries.error": "Gave up: {message}",
  "deliveries.errorNoMessage": "Gave up, no reason was recorded",
  "deliveries.noRule":
    "No rule ran from it. Add a rule that listens to this source.",
  "deliveries.rules": "Open Automations",
  "deliveries.arrival.fact": "Recorded as {type}: {subject}",
  "deliveries.arrival.factAgain": "Already recorded as {type}: {subject}",
  "deliveries.arrival.not_used": "Kept as received, not used yet",
  "deliveries.arrival.failed": "Couldn’t be turned into a fact",
  "deliveries.arrival.retry": "Not recorded yet, trying again",
  "summary.github":
    "GitHub posts its events here; each becomes a fact in the space.",
  "rail.githubNote":
    "Marked as GitHub’s: what arrives is recorded as facts in this space, as its owner. What GitHub sends that is not covered stays as received.",
  "adopt.done": "Adopted as GitHub events",
  "adopt.doneBody": "What GitHub sends here is now recorded as facts.",
  "adopt.failed": "Couldn’t adopt this source",
} as const;

export const fr: Catalog<typeof en> = {
  "summary.live":
    "Elle reçoit ce qu’un service extérieur envoie à son adresse.",
  "summary.paused":
    "Elle refuse ce qu’on lui envoie tant qu’elle est en pause.",
  "read.failed": "Impossible de lire cette source.",
  "key.summary": "Rien n’est arrivé pour l’instant.",
  "key.comesIn": "Ce qui arrive",
  "key.note":
    "Rien n’est lu chez {name} à intervalle régulier : les données n’arrivent que lorsque {name} les envoie.",
  "key.notePull":
    "Cette clé n’est pas encore lue à intervalle régulier, rien n’arrive donc.",
  "key.remove": "Retirer la clé",
  "key.remove.title": "Retirer {name} ?",
  "key.remove.consequence":
    "La clé est retirée du coffre et {name} n’apporte plus de données. Ce qu’elle a déjà apporté reste dans le pod. Ajouter de nouveau la clé la remet en service.",
  "key.remove.confirm": "Retirer la clé",
  "key.remove.done": "Clé retirée.",
  "key.remove.gone": "Cette clé était déjà retirée.",
  "key.remove.forbidden":
    "Seule la personne qui a ajouté cette clé, ou un administrateur du pod, peut la retirer. Demandez-lui de la retirer.",
  "key.remove.failed": "Impossible de retirer la clé",
  "notFound.title": "Cette source n’est pas ici",
  "notFound.body":
    "Elle a été supprimée, ou elle appartient à un autre membre.",
  "notFound.back": "Retour aux sources",
  "rail.url": "Adresse où envoyer",
  "rail.howTo":
    "Envoyez du JSON (content type application/json). Signez le corps brut en HMAC-SHA256 avec le secret, sous la forme sha256=<hex> dans X-Hub-Signature-256 (GitHub le fait) ou X-Synap-Signature. Le nom de l’événement passe dans X-GitHub-Event ou X-Synap-Event.",
  "rail.adminOnly": "Seul un administrateur du pod peut modifier cette source.",
  "fact.space": "Espace",
  "fact.lastArrival": "Dernière arrivée",
  "fact.noArrival": "Rien n’est encore arrivé",
  "fact.pod": "Tout le pod",
  "rotate.title": "Remplacer le secret de {name} ?",
  "rotate.consequence":
    "Le secret actuel cesse de fonctionner tout de suite : les événements signés avec lui sont refusés jusqu’à ce que vous colliez le nouveau chez le service. Le nouveau secret n’est montré qu’une fois.",
  "rotate.confirm": "Remplacer le secret",
  "rotate.failed": "Impossible de remplacer le secret",
  "reveal.title": "{name} : copiez le secret maintenant",
  "reveal.secret": "Secret",
  "reveal.done": "Terminé",
  "reveal.once":
    "Ce secret ne sera montré qu’une fois. Copiez-le maintenant avant de fermer.",
  copy: "Copier",
  "rail.howToTitle": "Comment envoyer",
  "toggle.failed": "Impossible de modifier cette source",
  "delete.title": "Supprimer {name} ?",
  "delete.consequence":
    "Son adresse ne répond plus et les automatisations qui l’écoutent cessent de se déclencher. Créer une source du même nom donne une nouvelle adresse et un nouveau secret.",
  "delete.confirm": "Supprimer la source",
  "delete.failed": "Impossible de supprimer la source",
  "deliveries.title": "Ce qui est arrivé",
  "deliveries.hint":
    "Les derniers événements reçus par cette source. Remis signifie que l’événement a été transmis à vos règles ; chaque règle décide de ce qu’elle en fait.",
  "deliveries.failed": "Impossible de lire ce que cette source a reçu.",
  "deliveries.nextFailed": "Impossible de lire les événements plus anciens.",
  "deliveries.adminOnly":
    "Seul un administrateur du pod peut lire ce que cette source a reçu.",
  "deliveries.empty":
    "Rien n’est encore arrivé. Envoyez un premier événement à l’adresse de cette source : elle et la façon de signer la requête sont dans le panneau latéral.",
  "deliveries.pausedNote":
    "Cette source est en pause : ce qu’on lui envoie est refusé, donc rien n’arrive tant que vous ne la reprenez pas.",
  "deliveries.noEvent": "Événement",
  "deliveries.state.delivered": "Remis",
  "deliveries.state.retrying": "Nouvel essai",
  "deliveries.state.failed": "Échec",
  "deliveries.state.nothing_reacted": "Aucune réaction",
  "deliveries.retry":
    "{attempts, plural, =0 {Pas encore transmis} one {# essai} other {# essais}}, prochain essai {when}",
  "deliveries.retryNoDate":
    "{attempts, plural, =0 {Pas encore transmis} one {# essai} other {# essais}}",
  "deliveries.error": "Abandonné : {message}",
  "deliveries.errorNoMessage": "Abandonné, aucune raison n’a été notée",
  "deliveries.noRule":
    "Aucune règle ne s’est lancée. Ajoutez une règle qui écoute cette source.",
  "deliveries.rules": "Ouvrir les automatisations",
  "deliveries.arrival.fact": "Enregistré comme {type} : {subject}",
  "deliveries.arrival.factAgain": "Déjà enregistré comme {type} : {subject}",
  "deliveries.arrival.not_used": "Conservé tel que reçu, pas encore utilisé",
  "deliveries.arrival.failed": "N’a pas pu devenir un fait",
  "deliveries.arrival.retry": "Pas encore enregistré, nouvel essai en cours",
  "summary.github":
    "GitHub envoie ses événements ici ; chacun devient un fait dans l’espace.",
  "rail.githubNote":
    "Marquée comme source GitHub : ce qui arrive est enregistré comme des faits dans cet espace, au nom de son propriétaire. Ce que GitHub envoie sans être couvert reste tel que reçu.",
  "adopt.done": "Adoptée comme événements GitHub",
  "adopt.doneBody":
    "Ce que GitHub envoie ici est désormais enregistré comme des faits.",
  "adopt.failed": "Impossible d’adopter cette source",
};

export const WEBHOOK_SOURCE_CATALOGS = { en, fr };
