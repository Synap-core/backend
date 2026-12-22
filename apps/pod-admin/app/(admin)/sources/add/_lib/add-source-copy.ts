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
  "scratch.rowWhy": "A webhook, a page to follow or an API.",

  // From scratch.
  "scratch.title": "How will it reach the pod?",
  "scratch.webhook": "A webhook any service can post to",
  "scratch.webhookWhy": "It posts to a web address Synap gives you.",
  "scratch.feed": "A page or feed to follow",
  "scratch.feedWhy": "Synap checks it and brings in what’s new.",
  "scratch.api": "An HTTP API with a key",
  "scratch.apiWhy": "Synap calls it with a key you give.",
  "scratch.refused": "Only a pod admin can add this.",

  // Steps S5 fills: a key kept in the vault, a feed, an API.
  "soon.vault": "Connect it with a key",
  "soon.line": "This way of bringing it in is not ready yet.",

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
  "scratch.rowWhy": "Un webhook, une page à suivre ou une API.",

  "scratch.title": "Comment arrivera-t-il dans le pod ?",
  "scratch.webhook": "Un webhook où tout service peut envoyer",
  "scratch.webhookWhy": "Il envoie vers une adresse web que Synap vous donne.",
  "scratch.feed": "Une page ou un flux à suivre",
  "scratch.feedWhy": "Synap le consulte et fait entrer ce qui est nouveau.",
  "scratch.api": "Une API HTTP avec une clé",
  "scratch.apiWhy": "Synap l’appelle avec une clé que vous donnez.",
  "scratch.refused": "Seul un admin du pod peut ajouter ceci.",

  "soon.vault": "Le connecter avec une clé",
  "soon.line": "Cette façon de le faire entrer n’est pas encore prête.",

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
};

export const ADD_SOURCE_CATALOGS = { en, fr };
