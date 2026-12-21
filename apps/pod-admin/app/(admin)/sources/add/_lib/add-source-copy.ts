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
  "pick.title": "What do you want to bring in?",
  "pick.search": "Search a service or what comes in",
  "pick.none": "No service matches “{query}”.",
  "pick.showAll": "Show all {n}",
  "pick.showFewer": "Show fewer",
  "pick.failed": "The services this pod can connect couldn’t be read.",
  retry: "Try again",
  "pick.noBroker":
    "This pod can’t connect accounts yet. A pod admin sets that up first.",
  "pick.empty": "This pod offers no service to connect yet.",
  "chip.connected": "Connected",
  "chip.pending": "Waiting for approval",
  "webhook.row": "Any service that sends webhooks",
  "webhook.rowWhy": "It posts to a web address Synap gives you.",
  "group.other": "Other services",

  // Step 2, a service.
  "connect.title": "Connect {service}",

  // Step 2, a webhook.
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

  // Step 3.
  "done.title": "{service} is connected",
  "done.line": "What comes in from now on:",
  "done.button": "Done",
} as const;

export const fr: Catalog<typeof en> = {
  title: "Ajouter une source",
  step: "Étape {n} sur {total}",
  cancel: "Annuler",
  back: "Retour",

  "pick.title": "Que voulez-vous faire entrer ?",
  "pick.search": "Chercher un service ou ce qui entre",
  "pick.none": "Aucun service ne correspond à « {query} ».",
  "pick.showAll": "Tout afficher ({n})",
  "pick.showFewer": "En afficher moins",
  "pick.failed":
    "Les services que ce pod peut connecter n’ont pas pu être lus.",
  retry: "Réessayer",
  "pick.noBroker":
    "Ce pod ne peut pas encore connecter de comptes. Un admin du pod doit d’abord le configurer.",
  "pick.empty": "Ce pod ne propose encore aucun service à connecter.",
  "chip.connected": "Connecté",
  "chip.pending": "En attente d’approbation",
  "webhook.row": "Tout service qui envoie des webhooks",
  "webhook.rowWhy": "Il envoie vers une adresse web que Synap vous donne.",
  "group.other": "Autres services",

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
