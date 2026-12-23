/**
 * The words of setting up dictation (`voice-setup-model.ts`): the door in
 * the input when the pod cannot write down speech yet, and the Dictation
 * section of AI providers (its engines in order, the cloud switch). Catalogs (`@synap-core/types/i18n`): English is
 * the source and the type. DRAFT French ("vous"), awaiting the founder's
 * review. Its own catalog, beside the input's (`copy.ts`), so the two can
 * change apart.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "setup.door": "Set up dictation",
  "setup.title": "Set up dictation",
  "setup.lead": "Choose how your voice becomes text.",
  "setup.loading": "Checking what your Synap can use…",
  "setup.failed": "Couldn’t check what your Synap can use.",
  "setup.none":
    "Dictation isn’t available on your Synap yet. An admin can set it up in AI providers.",
  "setup.podEngineOff":
    "Your Synap can also turn your voice into text by itself, without sending anything outside. Its admin has to switch that on.",
  "option.use": "Use {name}",
  "option.use.turnOn": "Your key is saved but the provider is off: turn it on.",
  "option.use.addKey": "Add your {name} key on its page.",
  "option.use.checkService":
    "{name} is on with your key, but the AI service isn’t using it yet. Check the service.",
  "option.add": "Add {name} with your key",
  "option.add.next":
    "{name} turns your voice into text as soon as its key is saved.",
  "option.allowCloud": "Allow online services",
  "option.allowCloud.next":
    "They are off for your Synap: turn them on under Dictation, in AI providers.",
  "privacy.cloud":
    "Your voice is sent through the AI service to {name}. Neither keeps it; {name} keeps it only as long as its terms for your key say.",
  "privacy.pod":
    "Your voice stays here: nobody outside hears it, and it isn’t kept.",
  "card.title": "Dictation",
  "card.hint": "Speaking into the input instead of typing",
  "card.ready": "Ready",
  "card.readyLine": "The input shows a microphone. What you say isn’t kept.",
  "card.notSetUp": "Not set up",
  "card.notSetUpLine":
    "The input shows no microphone until dictation is available.",
  "card.failed": "Couldn’t check whether dictation is available.",
  "engines.label": "Dictation services, in order",
  "engines.failed": "Couldn’t read your dictation services.",
  "engines.pod": "Dictation built into your Synap",
  "engines.inUse": "In use",
  "engines.state.ready": "Ready",
  "engines.state.not-ready": "Not ready",
  "engines.state.not-used-yet": "Not used yet",
  "engines.reason.no_key": "No key saved.",
  "engines.reason.turned_off": "Turned off.",
  "engines.reason.service_not_using": "The AI service has not taken it up.",
  "engines.reason.engine_down":
    "It isn’t answering. Whoever runs your Synap’s server can restart it.",
  "engines.reason.engine_busy": "It’s busy with another recording.",
  "engines.cloudOff": "Online services are off.",
  "engines.up": "Move {name} up",
  "engines.down": "Move {name} down",
  "engines.saveFailed": "Couldn’t save the order",
  "cloud.label": "Allow online services",
  "cloud.hint":
    "Off: your voice never leaves your Synap for an online service.",
  "cloud.saveFailed": "Couldn’t change this setting",
  "cloud.failed": "Couldn’t read this setting.",
  "engines.order":
    "Dictation follows this order: if the first one is unavailable, it tries the next.",
  "engines.cloudChoice":
    "Among online providers, the AI service picks which one to use.",
} as const;

export const fr: Catalog<typeof en> = {
  "setup.door": "Configurer la dictée",
  "setup.title": "Configurer la dictée",
  "setup.lead": "Choisissez comment votre voix devient du texte.",
  "setup.loading": "Vérification de ce que votre espace Synap peut utiliser…",
  "setup.failed":
    "Impossible de vérifier ce que votre espace Synap peut utiliser.",
  "setup.none":
    "La dictée n’est pas encore disponible sur votre espace Synap. Un administrateur peut la mettre en place dans les fournisseurs d’IA.",
  "setup.podEngineOff":
    "Votre espace Synap peut aussi transformer la voix en texte lui-même, sans rien envoyer à l’extérieur. Son administrateur doit l’activer.",
  "option.use": "Utiliser {name}",
  "option.use.turnOn":
    "Votre clé est enregistrée, mais le fournisseur est désactivé : activez-le.",
  "option.use.addKey": "Ajoutez votre clé {name} sur sa page.",
  "option.use.checkService":
    "{name} est actif avec votre clé, mais le service d’IA ne l’utilise pas encore. Vérifiez le service.",
  "option.add": "Ajouter {name} avec votre clé",
  "option.add.next":
    "{name} transforme votre voix en texte dès que sa clé est enregistrée.",
  "option.allowCloud": "Autoriser les services en ligne",
  "option.allowCloud.next":
    "Ils sont désactivés pour votre espace Synap : activez-les sous Dictée, dans les fournisseurs d’IA.",
  "privacy.cloud":
    "Votre voix passe par le service d’IA jusqu’à {name}. Aucun des deux ne la garde ; {name} la garde seulement aussi longtemps que ses conditions pour votre clé le prévoient.",
  "privacy.pod":
    "Votre voix reste chez vous : personne d’extérieur ne l’écoute, et elle n’est pas conservée.",
  "card.title": "Dictée",
  "card.hint": "Parler dans le champ au lieu de taper",
  "card.ready": "Prête",
  "card.readyLine":
    "Le champ affiche un micro. Ce que vous dites n’est pas conservé.",
  "card.notSetUp": "Non configurée",
  "card.notSetUpLine":
    "Le champ n’affiche pas de micro tant que la dictée n’est pas disponible.",
  "card.failed": "Impossible de vérifier si la dictée est disponible.",
  "engines.label": "Services de dictée, dans l’ordre",
  "engines.failed": "Impossible de lire vos services de dictée.",
  "engines.pod": "Dictée intégrée à votre espace Synap",
  "engines.inUse": "Utilisé",
  "engines.state.ready": "Prêt",
  "engines.state.not-ready": "Pas prêt",
  "engines.state.not-used-yet": "Pas encore utilisé",
  "engines.reason.no_key": "Aucune clé enregistrée.",
  "engines.reason.turned_off": "Désactivé.",
  "engines.reason.service_not_using":
    "Le service d’IA ne l’a pas encore pris en compte.",
  "engines.reason.engine_down":
    "Il ne répond pas. La personne qui gère le serveur de votre espace Synap peut le redémarrer.",
  "engines.reason.engine_busy": "Il traite un autre enregistrement.",
  "engines.cloudOff": "Les services en ligne sont désactivés.",
  "engines.up": "Monter {name}",
  "engines.down": "Descendre {name}",
  "engines.saveFailed": "Impossible d’enregistrer l’ordre",
  "cloud.label": "Autoriser les services en ligne",
  "cloud.hint":
    "Désactivé : votre voix ne part jamais vers un service en ligne.",
  "cloud.saveFailed": "Impossible de changer ce réglage",
  "cloud.failed": "Impossible de lire ce réglage.",
  "engines.order":
    "La dictée suit cet ordre : si le premier est indisponible, elle essaie le suivant.",
  "engines.cloudChoice":
    "Parmi les fournisseurs en ligne, c’est le service d’IA qui choisit lequel utiliser.",
};

export type VoiceSetupCopyKey = keyof typeof en;

export const VOICE_SETUP_CATALOGS = { en, fr };
