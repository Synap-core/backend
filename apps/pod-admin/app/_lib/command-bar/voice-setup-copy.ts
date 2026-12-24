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
  "setup.lead": "Choose what writes down what you say.",
  "setup.loading": "Looking at what this pod can use…",
  "setup.failed": "Couldn’t read what this pod can use.",
  "setup.none":
    "Nothing can write down speech on this pod right now. A pod admin can change that in AI providers.",
  "setup.podEngineOff":
    "A pod can also have its own speech engine, so the audio stays on it. Whoever runs this pod’s server switches it on.",
  "option.use": "Use {name}",
  "option.use.turnOn": "Your key is saved, the provider is off: turn it on.",
  "option.use.addKey": "Add your {name} key on its page.",
  "option.use.checkService":
    "{name} is on with your key, but the AI service has not taken it up: check the service.",
  "option.add": "Add {name} with your key",
  "option.add.next": "{name} writes down speech as soon as its key is saved.",
  "option.allowCloud": "Allow cloud engines",
  "option.allowCloud.next":
    "They are off for this pod: turn them on under Dictation, in AI providers.",
  "privacy.cloud":
    "Audio goes from your pod through the AI service to {name}. Neither keeps it; {name} keeps it only as long as its terms for your key say.",
  "privacy.pod":
    "Audio stays on this pod: no outside service hears it, and the pod does not keep it.",
  "card.title": "Dictation",
  "card.hint": "Speaking into the input instead of typing",
  "card.ready": "Ready",
  "card.readyLine":
    "The input shows a microphone. The pod does not keep what it records.",
  "card.notSetUp": "Not set up",
  "card.notSetUpLine":
    "The input shows no microphone until something can write down speech.",
  "card.failed": "Couldn’t read whether this pod can write down speech.",
  "engines.label": "Engines, in order",
  "engines.failed": "Couldn’t read this pod’s dictation engines.",
  "engines.pod": "Speech engine on this pod",
  "engines.inUse": "In use",
  "engines.state.ready": "Ready",
  "engines.state.not-ready": "Not ready",
  "engines.state.not-used-yet": "Not used yet",
  "engines.reason.no_key": "No key saved.",
  "engines.reason.turned_off": "Turned off.",
  "engines.reason.service_not_using": "The AI service has not taken it up.",
  "engines.reason.engine_down":
    "It is not answering. Whoever runs this pod’s server can restart it.",
  "engines.reason.engine_busy": "It is writing down another recording.",
  "engines.cloudOff": "Cloud is off for this pod.",
  "engines.up": "Move {name} up",
  "engines.down": "Move {name} down",
  "engines.saveFailed": "Couldn’t save the order",
  "cloud.label": "Allow cloud engines",
  "cloud.hint": "Off: dictation never uses the cloud.",
  "cloud.saveFailed": "Couldn’t change the cloud switch",
  "cloud.failed": "Couldn’t read the cloud switch.",
  "engines.order":
    "Dictation follows this order: if the first engine is unavailable, it moves to the next one.",
  "engines.cloudChoice":
    "Between cloud providers, the AI service chooses which one it uses.",
} as const;

export const fr: Catalog<typeof en> = {
  "setup.door": "Configurer la dictée",
  "setup.title": "Configurer la dictée",
  "setup.lead": "Choisissez ce qui écrit ce que vous dites.",
  "setup.loading": "Recherche de ce que ce pod peut utiliser…",
  "setup.failed": "Impossible de lire ce que ce pod peut utiliser.",
  "setup.none":
    "Rien ne peut écrire la parole sur ce pod pour le moment. Un administrateur du pod peut changer cela dans les fournisseurs d’IA.",
  "setup.podEngineOff":
    "Un pod peut aussi avoir son propre moteur de dictée : l’audio y reste. La personne qui gère le serveur de ce pod l’active.",
  "option.use": "Utiliser {name}",
  "option.use.turnOn":
    "Votre clé est enregistrée, le fournisseur est désactivé : activez-le.",
  "option.use.addKey": "Ajoutez votre clé {name} sur sa page.",
  "option.use.checkService":
    "{name} est actif avec votre clé, mais le service d’IA ne l’a pas encore pris en compte : vérifiez le service.",
  "option.add": "Ajouter {name} avec votre clé",
  "option.add.next": "{name} écrit la parole dès que sa clé est enregistrée.",
  "option.allowCloud": "Autoriser les moteurs cloud",
  "option.allowCloud.next":
    "Ils sont désactivés pour ce pod : activez-les sous Dictée, dans les fournisseurs d’IA.",
  "privacy.cloud":
    "L’audio va de votre pod au service d’IA, puis à {name}. Aucun des deux ne le garde ; {name} le garde seulement aussi longtemps que ses conditions pour votre clé le prévoient.",
  "privacy.pod":
    "L’audio reste sur ce pod : aucun service extérieur ne l’entend, et le pod ne le garde pas.",
  "card.title": "Dictée",
  "card.hint": "Parler dans le champ au lieu de taper",
  "card.ready": "Prête",
  "card.readyLine":
    "Le champ affiche un micro. Le pod ne garde pas ce qu’il enregistre.",
  "card.notSetUp": "Non configurée",
  "card.notSetUpLine":
    "Le champ n’affiche pas de micro tant que rien ne peut écrire la parole.",
  "card.failed": "Impossible de savoir si ce pod peut écrire la parole.",
  "engines.label": "Moteurs, dans l’ordre",
  "engines.failed": "Impossible de lire les moteurs de dictée de ce pod.",
  "engines.pod": "Moteur de dictée de ce pod",
  "engines.inUse": "Utilisé",
  "engines.state.ready": "Prêt",
  "engines.state.not-ready": "Pas prêt",
  "engines.state.not-used-yet": "Pas encore utilisé",
  "engines.reason.no_key": "Aucune clé enregistrée.",
  "engines.reason.turned_off": "Désactivé.",
  "engines.reason.service_not_using":
    "Le service d’IA ne l’a pas encore pris en compte.",
  "engines.reason.engine_down":
    "Il ne répond pas. La personne qui gère le serveur de ce pod peut le redémarrer.",
  "engines.reason.engine_busy": "Il écrit un autre enregistrement.",
  "engines.cloudOff": "Le cloud est désactivé pour ce pod.",
  "engines.up": "Monter {name}",
  "engines.down": "Descendre {name}",
  "engines.saveFailed": "Impossible d’enregistrer l’ordre",
  "cloud.label": "Autoriser les moteurs cloud",
  "cloud.hint": "Désactivé : la dictée n’utilise jamais le cloud.",
  "cloud.saveFailed": "Impossible de changer le réglage cloud",
  "cloud.failed": "Impossible de lire le réglage cloud.",
  "engines.order":
    "La dictée suit cet ordre : si le premier moteur est indisponible, elle passe au suivant.",
  "engines.cloudChoice":
    "Entre les fournisseurs cloud, c’est le service d’IA qui choisit celui qu’il utilise.",
};

export type VoiceSetupCopyKey = keyof typeof en;

export const VOICE_SETUP_CATALOGS = { en, fr };
