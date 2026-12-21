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
  "setup.retry": "Try again",
  "setup.none":
    "Nothing that writes down speech can be set up here yet. Look for one in Marketplace.",
  "setup.noneDoor": "Open Marketplace",
  "setup.toolsPending": "Looking for tools on your computers…",
  "option.use": "Use {name}",
  "option.use.turnOn": "Your key is saved, the provider is off: turn it on.",
  "option.use.addKey": "Add your {name} key on its page.",
  "option.use.checkService":
    "{name} is on with your key, but the AI service has not taken it up: check the service.",
  "option.add": "Add {name} with your key",
  "option.add.next": "{name} writes down speech as soon as its key is saved.",
  "option.tool": "{name} on your computer",
  "option.tool.install": "Install it on one of your computers.",
  "option.tool.noComputer": "None of your computers can take it yet.",
  "option.tool.connected": "Installed on {computer}.",
  "option.tool.installing": "Being installed on {computer}.",
  "option.tool.failed": "Its install on {computer} failed: open it to see why.",
  "option.tool.notDictation":
    "It writes down audio files on your computer. This microphone does not use it yet: dictation goes through the AI service only.",
  "mark.connected": "Connected",
  "mark.installing": "Installing",
  "mark.failed": "Install failed",
  "privacy.cloud":
    "Audio goes from your pod through the AI service to {name}. Neither keeps it; {name} keeps it only as long as its terms for your key say.",
  "privacy.computer":
    "Audio goes from your pod to your own computer only; no outside service hears it.",
  "card.title": "Dictation",
  "card.hint": "Speaking into the input instead of typing",
  "card.ready": "Ready",
  "card.readyLine":
    "The input shows a microphone. Audio goes through the AI service to the provider it picks; the pod keeps nothing.",
  "card.notSetUp": "Not set up",
  "card.notSetUpLine":
    "The input shows no microphone until something can write down speech.",
  "card.failed": "Couldn’t read whether this pod can write down speech.",
  "engines.label": "Engines, in order",
  "engines.failed": "Couldn’t read this pod’s dictation engines.",
  "engines.inUse": "In use",
  "engines.state.ready": "Ready",
  "engines.state.not-ready": "Not ready",
  "engines.state.not-used-yet": "Not used yet",
  "engines.reason.no_key": "No key saved.",
  "engines.reason.turned_off": "Turned off.",
  "engines.reason.service_not_using": "The AI service has not taken it up.",
  "engines.reason.installing": "Being installed on {computer}.",
  "engines.reason.install_failed": "Its install on {computer} failed.",
  "engines.reason.no_dictation_recipe":
    "Installed on {computer}. Dictation cannot use it yet.",
  "engines.cloudOff": "Cloud is off for this pod.",
  "engines.up": "Move {name} up",
  "engines.down": "Move {name} down",
  "engines.saveFailed": "Couldn’t save the order",
  "cloud.label": "Allow cloud engines",
  "cloud.hint": "Off: audio is never sent to an outside service.",
  "cloud.saveFailed": "Couldn’t change the cloud switch",
  "engines.notRouted":
    "Dictation does not follow this order or the cloud switch yet: the AI service picks its provider by its own priority.",
} as const;

export const fr: Catalog<typeof en> = {
  "setup.door": "Configurer la dictée",
  "setup.title": "Configurer la dictée",
  "setup.lead": "Choisissez ce qui écrit ce que vous dites.",
  "setup.loading": "Recherche de ce que ce pod peut utiliser…",
  "setup.failed": "Impossible de lire ce que ce pod peut utiliser.",
  "setup.retry": "Réessayer",
  "setup.none":
    "Rien ici ne peut encore écrire la parole. Cherchez-en un dans le Marketplace.",
  "setup.noneDoor": "Ouvrir le Marketplace",
  "setup.toolsPending": "Recherche des outils sur vos ordinateurs…",
  "option.use": "Utiliser {name}",
  "option.use.turnOn":
    "Votre clé est enregistrée, le fournisseur est désactivé : activez-le.",
  "option.use.addKey": "Ajoutez votre clé {name} sur sa page.",
  "option.use.checkService":
    "{name} est actif avec votre clé, mais le service d’IA ne l’a pas encore pris en compte : vérifiez le service.",
  "option.add": "Ajouter {name} avec votre clé",
  "option.add.next": "{name} écrit la parole dès que sa clé est enregistrée.",
  "option.tool": "{name} sur votre ordinateur",
  "option.tool.install": "Installez-le sur l’un de vos ordinateurs.",
  "option.tool.noComputer":
    "Aucun de vos ordinateurs ne peut encore l’accueillir.",
  "option.tool.connected": "Installé sur {computer}.",
  "option.tool.installing": "En cours d’installation sur {computer}.",
  "option.tool.failed":
    "Son installation sur {computer} a échoué : ouvrez-le pour voir pourquoi.",
  "option.tool.notDictation":
    "Il écrit des fichiers audio sur votre ordinateur. Ce micro ne l’utilise pas encore : la dictée passe uniquement par le service d’IA.",
  "mark.connected": "Connecté",
  "mark.installing": "Installation en cours",
  "mark.failed": "Échec de l’installation",
  "privacy.cloud":
    "L’audio va de votre pod au service d’IA, puis à {name}. Aucun des deux ne le garde ; {name} le garde seulement aussi longtemps que ses conditions pour votre clé le prévoient.",
  "privacy.computer":
    "L’audio va de votre pod à votre propre ordinateur uniquement ; aucun service extérieur ne l’entend.",
  "card.title": "Dictée",
  "card.hint": "Parler dans le champ au lieu de taper",
  "card.ready": "Prête",
  "card.readyLine":
    "Le champ affiche un micro. L’audio passe par le service d’IA vers le fournisseur qu’il choisit ; le pod ne garde rien.",
  "card.notSetUp": "Non configurée",
  "card.notSetUpLine":
    "Le champ n’affiche pas de micro tant que rien ne peut écrire la parole.",
  "card.failed": "Impossible de savoir si ce pod peut écrire la parole.",
  "engines.label": "Moteurs, dans l’ordre",
  "engines.failed": "Impossible de lire les moteurs de dictée de ce pod.",
  "engines.inUse": "Utilisé",
  "engines.state.ready": "Prêt",
  "engines.state.not-ready": "Pas prêt",
  "engines.state.not-used-yet": "Pas encore utilisé",
  "engines.reason.no_key": "Aucune clé enregistrée.",
  "engines.reason.turned_off": "Désactivé.",
  "engines.reason.service_not_using":
    "Le service d’IA ne l’a pas encore pris en compte.",
  "engines.reason.installing": "En cours d’installation sur {computer}.",
  "engines.reason.install_failed": "Son installation sur {computer} a échoué.",
  "engines.reason.no_dictation_recipe":
    "Installé sur {computer}. La dictée ne peut pas encore l’utiliser.",
  "engines.cloudOff": "Le cloud est désactivé pour ce pod.",
  "engines.up": "Monter {name}",
  "engines.down": "Descendre {name}",
  "engines.saveFailed": "Impossible d’enregistrer l’ordre",
  "cloud.label": "Autoriser les moteurs cloud",
  "cloud.hint":
    "Désactivé : l’audio n’est jamais envoyé à un service extérieur.",
  "cloud.saveFailed": "Impossible de changer le réglage cloud",
  "engines.notRouted":
    "La dictée ne suit pas encore cet ordre ni le réglage cloud : le service d’IA choisit son fournisseur selon sa propre priorité.",
};

export type VoiceSetupCopyKey = keyof typeof en;

export const VOICE_SETUP_CATALOGS = { en, fr };
