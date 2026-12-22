/**
 * The words of "Add a source", as catalogs (`@synap-core/types/i18n`):
 * English is the source and the type. DRAFT French ("vous"), awaiting the
 * founder's review. Screen words: "Add a source", "What comes in", "source"
 * (glossary 25c3089e §3.6); never "connector", "integration" or a bare
 * "type". Service names come from the service-marks door.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  title: "Add a source",
  step: "Step {n} of {total}",
  cancel: "Cancel",
  back: "Back",

  // Step 1.
  "intent.title": "What do you want to bring in?",
  "intent.search": "Search what comes in",
  "intent.none": "Nothing matches “{query}”.",
  "intent.else": "Something else",
  "intent.elseWhy": "Bring it in from scratch.",

  // Step 2: who brings it.
  "offers.title": "Which service sends your {plural}?",
  "offers.failed": "The services that bring {plural} couldn’t be read.",
  "offers.unavailable":
    "Some places couldn’t be read ({places}): services may be missing.",
  "offers.place.installed": "your installed tools",
  "offers.place.providers": "your accounts",
  "offers.place.catalog": "the Marketplace",
  "offers.empty": "No package brings {plural} yet.",
  "offers.browse": "Browse the Marketplace",
  "offers.showAll": "Show all {n}",
  "offers.showFewer": "Show fewer",
  "chip.connected": "Connected",
  "chip.toConnect": "Ready to connect",
  "chip.installable": "In the Marketplace",
  "scratch.row": "From scratch",
  "scratch.rowWhy": "A webhook, a feed or an API.",

  // From scratch.
  "scratch.title": "How will it reach the pod?",
  "scratch.webhook": "A webhook any service can post to",
  "scratch.webhookWhy": "It posts to a web address Synap gives you.",
  "scratch.feed": "A feed to follow",
  "scratch.feedWhy":
    "An RSS or Atom address: Synap checks it and brings in what’s new.",
  "scratch.api": "A JSON API",
  "scratch.apiWhy": "Synap reads its address, with a key if it needs one.",
  "scratch.refused": "Only a pod admin can add this.",

  // Step 3, a package that connects with a key.
  "vault.key": "Key",
  "vault.keyWhy": "Kept in your vault. It is never shown again.",
  "vault.steps": "How to get it",
  "vault.openPage": "Open the page",
  "vault.connect": "Connect",
  "vault.failed": "Couldn’t save the key. Try again.",
  "vault.readFailed": "{service} couldn’t be read.",
  "vault.connected": "{service} is already connected.",
  "vault.gone": "{service} doesn’t ask for a key here any more.",
  noVault:
    "This pod’s vault has no server key, so it can’t keep this key. Set VAULT_SERVER_KEY and try again.",

  // From scratch: a feed, a JSON API.
  "form.url.feed": "Feed address",
  "form.url.api": "API address",
  "form.urlPlaceholder": "https://",
  "form.urlMissing": "Enter the address, starting with https://",
  "form.key": "Key",
  "form.keyWhy": "Leave it empty when the API needs none. Kept in your vault.",
  "form.spaceMissing": "Choose a space",
  "form.keyMissing": "Enter {label}",
  "form.create": "Add the source",
  "form.unreachable": "Couldn’t read it. Check the address and try again.",

  // Step 3, a service.
  "connect.title": "Connect {service}",

  // Step 3, a webhook.
  "webhook.title": "Any service that sends webhooks",
  "webhook.name": "Name",
  "webhook.namePlaceholder": "For example GitHub",
  "webhook.nameWhy":
    "An automation that listens to a source names it: use the name it expects.",
  "webhook.space": "Space",
  "webhook.spacePlaceholder": "Choose a space",
  "webhook.spacesFailed": "Your spaces couldn’t be read.",
  "webhook.noSpaces": "You have no space to receive it in yet.",
  "webhook.create": "Create the source",
  "webhook.failed": "The source wasn’t created. Try again.",
  "webhook.failed.forbidden": "Only a pod admin can create a source.",
  "webhook.failed.conflict":
    "This space already has a source with that name. Choose another name.",

  // The minted address, shown once.
  "minted.title": "{name} is ready: copy the secret now",
  "minted.once":
    "This secret will not be shown again. Copy it now, then paste it into the service.",
  "minted.url": "Address to post to",
  "minted.secret": "Secret",
  "minted.copy": "Copy",
  "minted.copied": "Copied",
  "minted.copyFailed": "Couldn’t copy. Select the text and copy it by hand.",
  "minted.how":
    "Send JSON (content type application/json). Sign the raw body with HMAC-SHA256 and this secret, as sha256=<hex> in X-Hub-Signature-256 (GitHub does this) or X-Synap-Signature. The event name rides in X-GitHub-Event or X-Synap-Event.",

  // The landing.
  "done.title": "{service} is connected",
  "done.line": "What comes in from now on:",
  "done.button": "Done",

  // The landing of a followed feed or API: its first sync.
  "synced.title": "Source added",
  "synced.checking": "Reading it for the first time…",
  "synced.ran":
    "Read for the first time at {time}. What’s new comes in from now on.",
  "synced.failed": "The first read failed.",
  "synced.late":
    "The first read hasn’t started. It will run at the next scheduled check.",
  "synced.paused": "This source is paused: nothing is read.",
  "synced.notFollowed": "This source isn’t followed: nothing is read.",
  "synced.readFailed": "Whether it was read couldn’t be checked.",
  "synced.open": "Open the source",
} as const;

export const fr: Catalog<typeof en> = {
  title: "Ajouter une source",
  step: "Étape {n} sur {total}",
  cancel: "Annuler",
  back: "Retour",

  "intent.title": "Que voulez-vous faire entrer ?",
  "intent.search": "Chercher ce qui entre",
  "intent.none": "Rien ne correspond à « {query} ».",
  "intent.else": "Autre chose",
  "intent.elseWhy": "Le faire entrer de zéro.",

  "offers.title": "Quel service envoie vos {plural} ?",
  "offers.failed":
    "Les services qui apportent vos {plural} n’ont pas pu être lus.",
  "offers.unavailable":
    "Certaines sources n’ont pas pu être lues ({places}) : des services peuvent manquer.",
  "offers.place.installed": "vos outils installés",
  "offers.place.providers": "vos comptes",
  "offers.place.catalog": "le Marketplace",
  "offers.empty": "Aucun paquet n’apporte encore de {plural}.",
  "offers.browse": "Parcourir le Marketplace",
  "offers.showAll": "Tout afficher ({n})",
  "offers.showFewer": "En afficher moins",
  "chip.connected": "Connecté",
  "chip.toConnect": "Prêt à connecter",
  "chip.installable": "Dans le Marketplace",
  "scratch.row": "De zéro",
  "scratch.rowWhy": "Un webhook, un flux ou une API.",

  "scratch.title": "Comment arrivera-t-il dans le pod ?",
  "scratch.webhook": "Un webhook où tout service peut envoyer",
  "scratch.webhookWhy": "Il envoie vers une adresse web que Synap vous donne.",
  "scratch.feed": "Un flux à suivre",
  "scratch.feedWhy":
    "Une adresse RSS ou Atom : Synap la consulte et fait entrer ce qui est nouveau.",
  "scratch.api": "Une API JSON",
  "scratch.apiWhy":
    "Synap lit son adresse, avec une clé si elle en demande une.",
  "scratch.refused": "Seul un admin du pod peut ajouter ceci.",

  "vault.key": "Clé",
  "vault.keyWhy": "Gardée dans votre coffre. Elle n’est plus jamais affichée.",
  "vault.steps": "Comment l’obtenir",
  "vault.openPage": "Ouvrir la page",
  "vault.connect": "Connecter",
  "vault.failed": "La clé n’a pas pu être enregistrée. Réessayez.",
  "vault.readFailed": "{service} n’a pas pu être lu.",
  "vault.connected": "{service} est déjà connecté.",
  "vault.gone": "{service} ne demande plus de clé ici.",
  noVault:
    "Le coffre de ce pod n’a pas de clé serveur : il ne peut pas garder cette clé. Définissez VAULT_SERVER_KEY et réessayez.",

  "form.url.feed": "Adresse du flux",
  "form.url.api": "Adresse de l’API",
  "form.urlPlaceholder": "https://",
  "form.urlMissing": "Saisissez l’adresse, en commençant par https://",
  "form.key": "Clé",
  "form.keyWhy":
    "Laissez vide si l’API n’en demande pas. Gardée dans votre coffre.",
  "form.spaceMissing": "Choisissez un espace",
  "form.keyMissing": "Saisissez : {label}",
  "form.create": "Ajouter la source",
  "form.unreachable": "Lecture impossible. Vérifiez l’adresse et réessayez.",

  "connect.title": "Connecter {service}",

  "webhook.title": "Tout service qui envoie des webhooks",
  "webhook.name": "Nom",
  "webhook.namePlaceholder": "Par exemple GitHub",
  "webhook.nameWhy":
    "Une automatisation qui écoute une source la nomme : utilisez le nom qu’elle attend.",
  "webhook.space": "Espace",
  "webhook.spacePlaceholder": "Choisir un espace",
  "webhook.spacesFailed": "Vos espaces n’ont pas pu être lus.",
  "webhook.noSpaces": "Vous n’avez pas encore d’espace où la recevoir.",
  "webhook.create": "Créer la source",
  "webhook.failed": "La source n’a pas été créée. Réessayez.",
  "webhook.failed.forbidden": "Seul un admin du pod peut créer une source.",
  "webhook.failed.conflict":
    "Cet espace a déjà une source de ce nom. Choisissez un autre nom.",

  "minted.title": "{name} est prête : copiez le secret maintenant",
  "minted.once":
    "Ce secret ne sera plus affiché. Copiez-le maintenant, puis collez-le dans le service.",
  "minted.url": "Adresse où envoyer",
  "minted.secret": "Secret",
  "minted.copy": "Copier",
  "minted.copied": "Copié",
  "minted.copyFailed":
    "Copie impossible. Sélectionnez le texte et copiez-le à la main.",
  "minted.how":
    "Envoyez du JSON (content type application/json). Signez le corps brut avec HMAC-SHA256 et ce secret, sous la forme sha256=<hex> dans X-Hub-Signature-256 (GitHub le fait) ou X-Synap-Signature. Le nom de l’événement voyage dans X-GitHub-Event ou X-Synap-Event.",

  "done.title": "{service} est connecté",
  "done.line": "Ce qui entre désormais :",
  "done.button": "Terminé",

  "synced.title": "Source ajoutée",
  "synced.checking": "Première lecture en cours…",
  "synced.ran":
    "Lue une première fois à {time}. Ce qui est nouveau entre désormais.",
  "synced.failed": "La première lecture a échoué.",
  "synced.late":
    "La première lecture n’a pas démarré. Elle aura lieu à la prochaine vérification planifiée.",
  "synced.paused": "Cette source est en pause : rien n’est lu.",
  "synced.notFollowed": "Cette source n’est pas suivie : rien n’est lu.",
  "synced.readFailed": "On n’a pas pu vérifier si elle a été lue.",
  "synced.open": "Ouvrir la source",
};

export const ADD_SOURCE_CATALOGS = { en, fr };
