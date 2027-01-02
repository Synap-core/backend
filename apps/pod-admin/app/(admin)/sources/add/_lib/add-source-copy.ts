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

  // Implement with AI: the first way in, and the session it starts.
  "ai.title": "Implement with AI",
  "ai.line":
    "Describe what you want to bring in. The pod’s AI builds the source and asks you when it needs something.",
  "ai.field": "What to bring in",
  "ai.placeholder": "A tool, a site, an API, a feed…",
  "ai.start": "Start with AI",
  "ai.failed": "Couldn’t start the session.",
  "ai.output": "Source connected",
  "ai.notStarted": "The AI did not start.",
  "ai.retry": "Retry",
  "ai.open": "Open the session",
  "ai.sessionTitle": "Bring in: {words}",
  "ai.sessionGoal":
    "Bring {words} into the pod as a source: find or build the connection, ask me for what only I can give, and show me what will come in.",

  // The grid.
  "grid.title": "What do you want to bring in?",
  "grid.sub": "Pick a tool, or something your pod follows or receives from.",
  "grid.service": "Showing {service} only.",
  "grid.allTools": "Show all tools",
  "grid.kind": "Showing tools that bring {kind}.",
  "grid.emptyKind": "No tool brings {kind} yet.",
  "tile.addAnother": "Add another account",
  "tile.open": "Open",
  "follow.title": "Follow events",
  "follow.why":
    "{service} sends its events straight to your pod; each becomes a fact in a space.",
  "follow.action": "Follow events",
  "follow.member": "A pod admin sets up event following for {service}.",
  "follow.page": "Follow {service} events",
  "follow.nameDefault": "{service} events",
  "follow.create": "Create the address",
  "minted.github.steps": "In {service}, in the repository or organisation:",
  "minted.github.step1": "Open Settings, then Webhooks, then Add webhook.",
  "minted.github.step2": "Payload URL: paste the address above.",
  "minted.github.step3": "Content type: application/json.",
  "minted.github.step4": "Secret: paste the secret above.",
  "minted.github.step5":
    "Events: choose the ones to send (or everything), then Add webhook.",
  "address.adminOnly": "A pod admin adds addresses.",
  "grid.tools": "From a tool",
  "grid.address": "From an address",
  "grid.search": "Search tools",
  "grid.chips": "What comes in",
  "grid.none": "No tool matches those filters.",
  "grid.clear": "Clear filters",
  "grid.failed": "The tools couldn’t be read.",
  "grid.empty": "No tool is offered yet.",
  "grid.browse": "Browse the Marketplace",
  "grid.unavailable":
    "Some places couldn’t be read ({places}): tools may be missing.",
  "grid.place.installed": "your installed tools",
  "grid.place.providers": "your accounts",
  "grid.place.catalog": "the Marketplace",
  "grid.showAll": "Show all {n}",
  "grid.showFewer": "Show fewer",
  "chip.connected": "Connected",
  "chip.toConnect": "Ready to connect",
  "chip.installable": "In the Marketplace",
  "chip.notOffered": "Not offered",
  "tile.setup.admin":
    "Add {service} to the accounts this pod can connect, then come back.",
  "tile.setup.member": "Ask a pod admin to add it.",
  "scratch.webhook": "A service that sends to your pod",
  "scratch.webhookWhy": "It posts to a web address Synap gives you.",
  "scratch.feed": "A web page or feed",
  "scratch.feedWhy": "Synap checks it and brings in what’s new.",
  "scratch.api": "An API",
  "scratch.apiWhy": "Synap reads it, with a key if it needs one.",

  // Step 3, a package that connects with a key.
  "vault.key": "Key",
  "vault.keyWhy": "Kept safe. It is never shown again.",
  "vault.steps": "How to get it",
  "vault.openPage": "Open the page",
  "vault.connect": "Connect",
  "vault.failed": "Couldn’t save the key. Try again.",
  "vault.readFailed": "{service} couldn’t be read.",
  "vault.connected": "{service} is already connected.",
  "vault.gone": "{service} doesn’t ask for a key here any more.",
  noVault:
    "This pod can’t keep keys yet. Ask a pod admin to finish setting it up.",

  // From scratch: a feed, a JSON API.
  "form.url.feed": "Feed address",
  "form.url.api": "API address",
  "form.urlPlaceholder": "https://",
  "form.urlMissing": "Enter the address, starting with https://",
  "form.key": "Key",
  "form.keyWhy": "Leave it empty when the API needs none. Kept safe.",
  "form.spaceMissing": "Choose a space",
  "form.keyMissing": "Enter {label}",
  "form.create": "Add the source",
  "form.unreachable": "Couldn’t read it. Check the address and try again.",

  // Step 3, a service.
  "connect.title": "Connect {service}",
  "connect.needsApproval": "Adding {service} needs your OK first.",
  "connect.needsApprovalWhy":
    "Approve it below, fill in what it asks for, and {service} is connected on the same card.",
  "connect.needsApprovalMember":
    "A pod admin has to OK adding {service} first. You can connect it here once they do.",
  "connect.declined":
    "Adding {service} was declined, so there is nothing to connect.",
  "connect.declinedNext": "Ask Synap AI for another way, or ask a pod admin.",
  "connect.seeRequest": "See the request",
  "connect.codeHost.failed": "{service} wasn’t connected.",
  "connect.codeHost.refused.notYours":
    "That installation isn’t one {service} lists as yours to grant. Nothing was connected.",
  "connect.codeHost.refused.noInstall":
    "{service} lists no installation of Synap's GitHub App on your account or an organization you administer. Install it, then connect again.",
  "connect.codeHost.refused.expired":
    "That confirmation expired or was already used. Connect {service} again.",
  "connect.codeHost.refused.unreachable":
    "{service} didn’t answer. Try again in a moment.",
  "connect.codeHost.refused.notConfigured":
    "Connecting {service} isn’t set up on this pod yet. A pod admin sets it up.",
  "connect.codeHost.refused.declined":
    "{service} refused the sign-in. Nothing was connected.",
  "connect.codeHost.refused.other": "Try connecting {service} again.",

  // Step 3, a webhook.
  "webhook.title": "Any service that sends webhooks",
  "webhook.name": "Name",
  "webhook.namePlaceholder": "For example Orders",
  "webhook.nameWhy":
    "An automation that listens to a source names it: use the name it expects.",
  "webhook.space": "Space",
  "webhook.spacePlaceholder": "Choose a space",
  "webhook.spacesFailed": "Your spaces couldn’t be read.",
  "webhook.noSpaces": "You have no space to receive it in yet.",
  "webhook.create": "Create the source",
  "webhook.missing": "Give it a name and choose a space to continue.",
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
  "done.titleAnother": "Another {service} account is connected",
  "done.titleReconnected": "{service} is reconnected",
  "done.line": "What comes in from now on:",
  "done.button": "Done",

  // The success step.
  "success.checking": "Checking {service}…",
  "success.slow": "This is taking longer than usual. It updates by itself.",
  "success.announce": "{service} is connected",
  "success.accounts": "{n} accounts connected",
  "success.accountFailed": "The account’s name couldn’t be read.",
  "success.key.nothingToWait":
    "Nothing to wait for. Synap calls it when needed.",
  "success.key.saved": "{name}’s key is saved",
  "success.key.checking": "Checking the key…",
  "success.key.connected": "{name} is connected",
  "success.key.notConnected": "{name} didn’t accept the key",
  "success.key.notChecked": "Couldn’t check the key with {name}",
  "success.key.details": "Details",
  "success.key.status": "Status {status}",
  "success.key.goTo": "Go to {name}",
  "success.key.failed.refused":
    "{name} didn’t accept this key. Check that you copied all of it, or try another.",
  "success.key.failed.rejected":
    "{name} accepted the key but won’t let it do this. It may need more permissions.",
  "success.key.failed.serviceError":
    "{name} had a problem answering. The key may be fine: check again in a moment.",
  "success.key.failed.unreachable":
    "{name} couldn’t be reached. Check again in a moment.",
  "success.key.failed.timeout":
    "{name} didn’t answer in time. Check again in a moment.",
  "success.key.tryAnother": "Try another key",
  "success.key.checkAgain": "Check again",
  "success.key.unchecked": "The key couldn’t be checked.",
  "success.githubFailed": "Its repositories couldn’t be read.",
  "success.github.repos.one": "1 repository",
  "success.github.repos.many": "{n} repositories",
  "success.github.repos.plus": "{n}+ repositories",
  "success.github.repos.unreadable": "Its repositories couldn’t be read",
  "success.can": "Now Synap can",
  "success.asksFirst": "Asks you first",
  "success.offers.title": "Also ready to turn on",
  "success.offers.titleArrives": "Put what arrives to work",
  "success.offers.runsByItself": "Runs by itself",
  "success.offers.readsOnly": "Only reads, runs by itself",
  "success.offers.runWithoutAsking": "Run {name} without asking",
  "success.offers.hint":
    "Anything that changes something asks you first. You can change it per item.",
  "success.offers.fromCatalog": "From the catalog",
  "success.offers.checking": "Checking what it can turn on…",
  "success.offers.afterRead": "Available once the first read works.",
  "success.offers.outcome.applied": "{n} turned on",
  "success.offers.outcome.proposed": "{n} sent for your approval",
  "success.offers.outcome.failed": "{n} didn’t turn on",
  "success.offers.someFailed.one": "{n} didn’t turn on: retry it above.",
  "success.offers.someFailed.many": "{n} didn’t turn on: retry them above.",
  "success.offers.turnOn": "Turn on {n}",
  "success.offers.applied": "Turned on",
  "success.offers.proposed": "Sent for your approval",
  "success.offers.failed": "It didn’t turn on.",
  "success.offers.modeNotSet":
    "Whether it asks you first couldn’t be set for this one.",
  "success.offers.readFailed": "What else could be turned on couldn’t be read.",
  "success.offers.inPodFailed":
    "Your own suggestions that could be turned on couldn’t be read.",
  "success.offers.catalogFailed": "The catalog’s suggestions couldn’t be read.",
  "success.offers.applyFailed": "Turning on didn’t go through.",
  "success.offers.notNow": "Not now",
  "success.offers.notNowWhy": "We won’t offer these again.",
  "success.offers.declineFailed": "“Not now” wasn’t saved.",
  "success.verbsFailed": "What it can do couldn’t be read.",
  "success.skip": "Skip for now",
  "success.another": "Add another source",
  "success.needsYes": "{service} is connected. One step needs your OK.",
  "success.needsYesWhy":
    "Nothing is wrong. Approve the request and {service} starts working.",
  "success.review": "Review the request",
  "success.failed": "{service} didn’t connect",
  "success.failed.readFailedTitle": "We couldn’t confirm {service}",
  "success.skips": "Skips: {rules}.",
  "success.skips.change": "Change this on the source page.",
  "success.failed.notConnected":
    "The pod doesn’t see a {service} account yet. Try connecting again.",
  "success.failed.readFailed":
    "Whether {service} connected couldn’t be checked.",
  "success.tryAgain": "Try again",

  // The landing of a followed feed or API: its first sync.
  "synced.title": "{name} added",
  "synced.checking": "Reading it for the first time…",
  "synced.ran":
    "Read for the first time at {time}. What’s new comes in from now on.",
  "synced.failed": "The first read failed.",
  "synced.failedForNow": "The first read didn’t go through.",
  "synced.retries": "The pod tries again at its next read.",
  "synced.why.rateLimited": "The feed asked the pod to slow down.",
  "synced.why.notFound": "Nothing is at that address any more.",
  "synced.why.refused": "The feed refused the pod: it may need a sign-in.",
  "synced.why.serverError": "The feed’s server had a problem.",
  "synced.why.unreachable": "The feed couldn’t be reached.",
  "synced.late":
    "The first read hasn’t started. It will run at the next scheduled check.",
  "synced.paused": "This source is paused: nothing is read.",
  "synced.notFollowed": "This source isn’t followed: nothing is read.",
  "synced.readFailed": "Whether it was read couldn’t be checked.",
  "synced.open": "Open the source",
  "synced.fallbackName": "The source",
  "success.feed.addressFailed": "The source’s address couldn’t be read.",
  "minted.continue": "I’ve saved it",
  "success.hook.ready": "{name} is ready",
  "success.hook.waiting": "Waiting for the first event",
  "success.hook.waitingHint":
    "Send a test event from the service: it shows here as soon as it arrives.",
  "success.hook.waitingStuck":
    "Still nothing. Check the address and the secret in the service.",
  "success.hook.arrived": "First event arrived",
  "success.hook.readFailed": "Whether anything arrived couldn’t be checked.",
} as const;

export const fr: Catalog<typeof en> = {
  title: "Ajouter une source",
  step: "Étape {n} sur {total}",
  cancel: "Annuler",
  back: "Retour",

  "ai.title": "Mettre en place avec l’IA",
  "ai.line":
    "Décrivez ce que vous voulez faire entrer. L’IA du pod construit la source et vous sollicite quand il le faut.",
  "ai.field": "Ce qu’il faut faire entrer",
  "ai.placeholder": "Un outil, un site, une API, un flux…",
  "ai.start": "Commencer avec l’IA",
  "ai.failed": "La session n’a pas pu démarrer.",
  "ai.output": "Source connectée",
  "ai.notStarted": "L’IA n’a pas démarré.",
  "ai.retry": "Réessayer",
  "ai.open": "Ouvrir la session",
  "ai.sessionTitle": "Faire entrer : {words}",
  "ai.sessionGoal":
    "Faire entrer {words} dans le pod comme source : trouvez ou construisez la connexion, demandez-moi ce que moi seul peux fournir, et montrez-moi ce qui entrera.",

  "grid.title": "Que voulez-vous faire entrer ?",
  "grid.sub":
    "Choisissez un outil, ou quelque chose que votre pod suit ou dont il reçoit.",
  "grid.service": "Seulement {service}.",
  "grid.allTools": "Afficher tous les outils",
  "grid.kind": "Outils qui font entrer : {kind}.",
  "grid.emptyKind": "Aucun outil ne fait encore entrer : {kind}.",
  "tile.addAnother": "Ajouter un autre compte",
  "tile.open": "Ouvrir",
  "follow.title": "Suivre les événements",
  "follow.why":
    "{service} envoie ses événements directement à votre pod ; chacun devient un fait dans un espace.",
  "follow.action": "Suivre les événements",
  "follow.member":
    "Un administrateur du pod configure le suivi des événements de {service}.",
  "follow.page": "Suivre les événements de {service}",
  "follow.nameDefault": "Événements {service}",
  "follow.create": "Créer l’adresse",
  "minted.github.steps": "Dans {service}, sur le dépôt ou l’organisation :",
  "minted.github.step1": "Ouvrez Settings, puis Webhooks, puis Add webhook.",
  "minted.github.step2": "Payload URL : collez l’adresse ci-dessus.",
  "minted.github.step3": "Content type : application/json.",
  "minted.github.step4": "Secret : collez le secret ci-dessus.",
  "minted.github.step5":
    "Events : choisissez ceux à envoyer (ou tous), puis Add webhook.",
  "address.adminOnly": "Un administrateur du pod ajoute les adresses.",
  "grid.tools": "Depuis un outil",
  "grid.address": "Depuis une adresse",
  "grid.search": "Chercher un outil",
  "grid.chips": "Ce qui entre",
  "grid.none": "Aucun outil ne correspond à ces filtres.",
  "grid.clear": "Effacer les filtres",
  "grid.failed": "Les outils n’ont pas pu être lus.",
  "grid.empty": "Aucun outil n’est encore proposé.",
  "grid.browse": "Parcourir le Marketplace",
  "grid.unavailable":
    "Certaines sources n’ont pas pu être lues ({places}) : des outils peuvent manquer.",
  "grid.place.installed": "vos outils installés",
  "grid.place.providers": "vos comptes",
  "grid.place.catalog": "le Marketplace",
  "grid.showAll": "Tout afficher ({n})",
  "grid.showFewer": "En afficher moins",
  "chip.connected": "Connecté",
  "chip.toConnect": "Prêt à connecter",
  "chip.installable": "Dans le Marketplace",
  "chip.notOffered": "Non proposé",
  "tile.setup.admin":
    "Ajoutez {service} aux comptes que ce pod peut connecter, puis revenez.",
  "tile.setup.member": "Demandez à un administrateur du pod de l’ajouter.",
  "scratch.webhook": "Un service qui envoie à votre pod",
  "scratch.webhookWhy": "Il envoie vers une adresse web que Synap vous donne.",
  "scratch.feed": "Une page web ou un flux",
  "scratch.feedWhy": "Synap la consulte et fait entrer ce qui est nouveau.",
  "scratch.api": "Une API",
  "scratch.apiWhy": "Synap la lit, avec une clé si elle en demande une.",

  "vault.key": "Clé",
  "vault.keyWhy": "Gardée en lieu sûr. Elle n’est plus jamais affichée.",
  "vault.steps": "Comment l’obtenir",
  "vault.openPage": "Ouvrir la page",
  "vault.connect": "Connecter",
  "vault.failed": "La clé n’a pas pu être enregistrée. Réessayez.",
  "vault.readFailed": "{service} n’a pas pu être lu.",
  "vault.connected": "{service} est déjà connecté.",
  "vault.gone": "{service} ne demande plus de clé ici.",
  noVault:
    "Ce pod ne peut pas encore garder de clés. Demandez à un administrateur du pod de finir sa configuration.",

  "form.url.feed": "Adresse du flux",
  "form.url.api": "Adresse de l’API",
  "form.urlPlaceholder": "https://",
  "form.urlMissing": "Saisissez l’adresse, en commençant par https://",
  "form.key": "Clé",
  "form.keyWhy": "Laissez vide si l’API n’en demande pas. Gardée en lieu sûr.",
  "form.spaceMissing": "Choisissez un espace",
  "form.keyMissing": "Saisissez : {label}",
  "form.create": "Ajouter la source",
  "form.unreachable": "Lecture impossible. Vérifiez l’adresse et réessayez.",

  "connect.title": "Connecter {service}",
  "connect.needsApproval": "Ajouter {service} demande votre accord.",
  "connect.needsApprovalWhy":
    "Approuvez ci-dessous, renseignez ce qui est demandé, et {service} est connecté sur la même carte.",
  "connect.needsApprovalMember":
    "Un administrateur du pod doit d’abord accepter l’ajout de {service}. Vous pourrez ensuite le connecter ici.",
  "connect.declined":
    "L’ajout de {service} a été refusé : il n’y a rien à connecter.",
  "connect.declinedNext":
    "Demandez une autre solution à Synap AI, ou à un administrateur du pod.",
  "connect.seeRequest": "Voir la demande",
  "connect.codeHost.failed": "{service} n’a pas été connecté.",
  "connect.codeHost.refused.notYours":
    "Cette installation n’est pas l’une de celles que {service} vous laisse accorder. Rien n’a été connecté.",
  "connect.codeHost.refused.noInstall":
    "{service} ne liste aucune installation de l’application GitHub de Synap sur votre compte ni sur une organisation que vous administrez. Installez-la, puis reconnectez.",
  "connect.codeHost.refused.expired":
    "Cette confirmation a expiré ou a déjà servi. Reconnectez {service}.",
  "connect.codeHost.refused.unreachable":
    "{service} n’a pas répondu. Réessayez dans un instant.",
  "connect.codeHost.refused.notConfigured":
    "La connexion à {service} n’est pas encore configurée sur ce pod. Un administrateur du pod la configure.",
  "connect.codeHost.refused.declined":
    "{service} a refusé la connexion. Rien n’a été connecté.",
  "connect.codeHost.refused.other": "Essayez de reconnecter {service}.",

  "webhook.title": "Tout service qui envoie des webhooks",
  "webhook.name": "Nom",
  "webhook.namePlaceholder": "Par exemple Commandes",
  "webhook.nameWhy":
    "Une automatisation qui écoute une source la nomme : utilisez le nom qu’elle attend.",
  "webhook.space": "Espace",
  "webhook.spacePlaceholder": "Choisir un espace",
  "webhook.spacesFailed": "Vos espaces n’ont pas pu être lus.",
  "webhook.noSpaces": "Vous n’avez pas encore d’espace où la recevoir.",
  "webhook.create": "Créer la source",
  "webhook.missing":
    "Donnez-lui un nom et choisissez un espace pour continuer.",
  "webhook.failed": "La source n’a pas été créée. Réessayez.",
  "webhook.failed.forbidden":
    "Seul un administrateur du pod peut créer une source.",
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
  "done.titleAnother": "Un autre compte {service} est connecté",
  "done.titleReconnected": "{service} est reconnecté",
  "done.line": "Ce qui entre désormais :",
  "done.button": "Terminé",

  "success.checking": "Vérification de {service}…",
  "success.slow":
    "Cela prend plus de temps que d’habitude. La page se met à jour seule.",
  "success.announce": "{service} est connecté",
  "success.accounts": "{n} comptes connectés",
  "success.accountFailed": "Le nom du compte n’a pas pu être lu.",
  "success.key.nothingToWait":
    "Rien à attendre : Synap l’appelle quand il en a besoin.",
  "success.key.saved": "La clé de {name} est enregistrée",
  "success.key.checking": "Vérification de la clé…",
  "success.key.connected": "{name} est connecté",
  "success.key.notConnected": "{name} n’a pas accepté la clé",
  "success.key.notChecked": "Impossible de vérifier la clé auprès de {name}",
  "success.key.details": "Détails",
  "success.key.status": "Statut {status}",
  "success.key.goTo": "Aller à {name}",
  "success.key.failed.refused":
    "{name} n’a pas accepté cette clé. Vérifiez qu’elle est copiée en entier, ou essayez-en une autre.",
  "success.key.failed.rejected":
    "{name} a accepté la clé mais ne l’autorise pas à faire cela. Il lui manque peut-être des droits.",
  "success.key.failed.serviceError":
    "{name} a eu un problème pour répondre. La clé est peut-être bonne : vérifiez à nouveau dans un instant.",
  "success.key.failed.unreachable":
    "{name} n’a pas pu être joint. Vérifiez à nouveau dans un instant.",
  "success.key.failed.timeout":
    "{name} n’a pas répondu à temps. Vérifiez à nouveau dans un instant.",
  "success.key.tryAnother": "Essayer une autre clé",
  "success.key.checkAgain": "Vérifier à nouveau",
  "success.key.unchecked": "La clé n’a pas pu être vérifiée.",
  "success.githubFailed": "Ses dépôts n’ont pas pu être lus.",
  "success.github.repos.one": "1 dépôt",
  "success.github.repos.many": "{n} dépôts",
  "success.github.repos.plus": "{n}+ dépôts",
  "success.github.repos.unreadable": "Ses dépôts n’ont pas pu être lus",
  "success.can": "Synap peut maintenant",
  "success.asksFirst": "Demande votre accord",
  "success.offers.title": "Autres réglages prêts à activer",
  "success.offers.titleArrives": "Réagir à ce qui arrive",
  "success.offers.runsByItself": "Agit sans vous demander",
  "success.offers.readsOnly": "Lecture seule, automatique",
  "success.offers.runWithoutAsking": "Exécuter {name} sans demander",
  "success.offers.hint":
    "Tout ce qui modifie quelque chose demande d’abord votre accord. Vous pouvez le changer pour chacun.",
  "success.offers.fromCatalog": "Du catalogue",
  "success.offers.checking": "Vérification de ce qui peut être activé…",
  "success.offers.afterRead": "Disponible dès que la première lecture aboutit.",
  "success.offers.outcome.applied": "Activés : {n}",
  "success.offers.outcome.proposed": "Envoyés pour votre accord : {n}",
  "success.offers.outcome.failed": "Non activés : {n}",
  "success.offers.someFailed.one":
    "{n} ne s’est pas activé : réessayez ci-dessus.",
  "success.offers.someFailed.many":
    "{n} ne se sont pas activés : réessayez ci-dessus.",
  "success.offers.turnOn": "Activer {n}",
  "success.offers.applied": "Activé",
  "success.offers.proposed": "Envoyé pour votre accord",
  "success.offers.failed": "Non activé.",
  "success.offers.modeNotSet":
    "Impossible de régler si cela demande votre accord pour celui-ci.",
  "success.offers.readFailed":
    "Ce qui pourrait être activé n’a pas pu être lu.",
  "success.offers.inPodFailed":
    "Vos propres suggestions à activer n’ont pas pu être lues.",
  "success.offers.catalogFailed":
    "Les suggestions du catalogue n’ont pas pu être lues.",
  "success.offers.applyFailed": "L’activation n’a pas abouti.",
  "success.offers.notNow": "Pas maintenant",
  "success.offers.notNowWhy": "Nous ne les reproposerons pas.",
  "success.offers.declineFailed": "« Pas maintenant » n’a pas été enregistré.",
  "success.verbsFailed": "Ce qu’il permet n’a pas pu être lu.",
  "success.skip": "Passer pour l’instant",
  "success.another": "Ajouter une autre source",
  "success.needsYes": "{service} est connecté. Une étape attend votre accord.",
  "success.needsYesWhy":
    "Rien ne cloche. Approuvez la demande et {service} se met au travail.",
  "success.review": "Examiner la demande",
  "success.failed": "{service} n’a pas été connecté",
  "success.failed.readFailedTitle": "Impossible de confirmer {service}",
  "success.skips": "Ignore : {rules}.",
  "success.skips.change": "Modifiable sur la page de la source.",
  "success.failed.notConnected":
    "Le pod ne voit pas encore de compte {service}. Essayez de vous reconnecter.",
  "success.failed.readFailed":
    "On n’a pas pu vérifier si {service} est connecté.",
  "success.tryAgain": "Réessayer",

  "synced.title": "{name} ajoutée",
  "synced.checking": "Première lecture en cours…",
  "synced.ran":
    "Lue une première fois à {time}. Ce qui est nouveau entre désormais.",
  "synced.failed": "La première lecture a échoué.",
  "synced.failedForNow": "La première lecture n’a pas abouti.",
  "synced.retries": "Le pod réessaie à sa prochaine lecture.",
  "synced.why.rateLimited": "Le flux a demandé au pod de ralentir.",
  "synced.why.notFound": "Il n’y a plus rien à cette adresse.",
  "synced.why.refused":
    "Le flux a refusé le pod : il demande peut-être une connexion.",
  "synced.why.serverError": "Le serveur du flux a eu un problème.",
  "synced.why.unreachable": "Le flux n’a pas pu être joint.",
  "synced.late":
    "La première lecture n’a pas démarré. Elle aura lieu à la prochaine vérification planifiée.",
  "synced.paused": "Cette source est en pause : rien n’est lu.",
  "synced.notFollowed": "Cette source n’est pas suivie : rien n’est lu.",
  "synced.readFailed": "On n’a pas pu vérifier si elle a été lue.",
  "synced.open": "Ouvrir la source",
  "synced.fallbackName": "La source",
  "success.feed.addressFailed": "On n’a pas pu lire l’adresse de la source.",
  "minted.continue": "Je l’ai enregistré",
  "success.hook.ready": "La source {name} est prête",
  "success.hook.waiting": "En attente du premier événement",
  "success.hook.waitingHint":
    "Envoyez un événement de test depuis le service : il s’affiche ici dès son arrivée.",
  "success.hook.waitingStuck":
    "Toujours rien. Vérifiez l’adresse et le secret dans le service.",
  "success.hook.arrived": "Le premier événement est arrivé",
  "success.hook.readFailed":
    "On n’a pas pu vérifier si quelque chose est arrivé.",
};

export const ADD_SOURCE_CATALOGS = { en, fr };
