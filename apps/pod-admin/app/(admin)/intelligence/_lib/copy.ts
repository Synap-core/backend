/**
 * The words of AI providers (the page, its Models tab, the add and settings
 * forms), as catalogs (`@synap-core/types/i18n`): English is the source
 * and the type. DRAFT French ("vous"), awaiting the founder's review. Cancel
 * is the vocabulary's (`resolveActionLabel`).
 */
import {
  ambientCatalogLocale,
  createT,
  type Catalog,
} from "@synap-core/types/i18n";

export const en = {
  "add.title": "Add provider",
  "add.intro":
    "Any OpenAI-compatible API. Its models and the rest are set on its page.",
  "add.code": "Code",
  "add.code.hint": "A short name apps use. Cannot be changed later",
  "add.added": "{name} added",
  "add.failed": "Couldn't add the provider",
  "add.submit": "Add provider",
  "field.name": "Name",
  "field.address": "API address",
  "field.key": "API key",
  "field.key.hint": "Stored encrypted, never shown again",
  "field.order": "Order",
  "field.order.hint": "Lower is tried first",
  "field.transcription": "Transcription model",
  "field.transcription.hint":
    "For dictation. Blank: the AI service's default for this provider, if it has one",
  "settings.title": "Settings",
  "settings.hint": "Its name, address, order and dictation model",
  "settings.save": "Save changes",
  "ids.row": "Record id",
  "tab.your-ai": "Your AI",
  "tab.models": "Models",
  "tab.service": "Service",
  "page.lead": "Your AI, the models it may use, and the service that runs it.",
  "page.sections": "{page} sections",
  "providers.title": "Providers",
  "providers.hint": "The model APIs the AI service calls, tried in this order",
  "providers.failed": "Couldn’t read the providers.",
  "providers.empty":
    "No provider yet: add one so the AI can answer with your own key.",
  "models.title": "Models apps can choose",
  "models.hint":
    "Every model of a provider that is on; the first one is the default",
  "models.failed": "Couldn’t read the models.",
  "models.empty":
    "No model yet: turn a provider on and list its models on its page.",
  "models.default": "Default",
  "models.showAll": "Show all {n}",
  "models.showFewer": "Show fewer",
  "models.listed":
    "{n, plural, =0 {No models listed} one {# model} other {# models}}",
  "pickers.title": "Image and embedding models",
  "pickers.hint": "Chosen among the models apps can choose",
  "pickers.saved": "Saved",
  "pickers.saveFailed": "Couldn’t save the model",
  "pickers.failed": "Couldn’t read the models in use.",
  "pickers.image": "Image model",
  "pickers.image.hint": "Reads photos and images you capture",
  "pickers.embedding": "Embedding model",
  "pickers.embedding.hint":
    "Turns what you keep into vectors for search and memory",
  "pickers.none": "Let the AI service choose",
  "pickers.gone": "{model} (no longer offered)",
} as const;

export const fr: Catalog<typeof en> = {
  "add.title": "Ajouter un fournisseur",
  "add.intro":
    "Toute API compatible OpenAI. Ses modèles et le reste se règlent sur sa page.",
  "add.code": "Code",
  "add.code.hint":
    "Un nom court utilisé par les applications. Non modifiable ensuite",
  "add.added": "{name} ajouté",
  "add.failed": "Impossible d’ajouter le fournisseur",
  "add.submit": "Ajouter le fournisseur",
  "field.name": "Nom",
  "field.address": "Adresse de l’API",
  "field.key": "Clé d’API",
  "field.key.hint": "Chiffrée, jamais réaffichée",
  "field.order": "Ordre",
  "field.order.hint": "Le plus petit est essayé en premier",
  "field.transcription": "Modèle de transcription",
  "field.transcription.hint":
    "Pour la dictée. Vide : le modèle par défaut du service d’IA pour ce fournisseur, s’il en a un",
  "settings.title": "Réglages",
  "settings.hint": "Son nom, son adresse, son ordre et son modèle de dictée",
  "settings.save": "Enregistrer les changements",
  "ids.row": "Identifiant de l’enregistrement",
  "tab.your-ai": "Votre IA",
  "tab.models": "Modèles",
  "tab.service": "Service",
  "page.lead":
    "Votre IA, les modèles qu’elle peut utiliser et le service qui la fait fonctionner.",
  "page.sections": "Sections : {page}",
  "providers.title": "Fournisseurs",
  "providers.hint":
    "Les API de modèles que le service d’IA appelle, essayées dans cet ordre",
  "providers.failed": "Impossible de lire les fournisseurs.",
  "providers.empty":
    "Aucun fournisseur : ajoutez-en un pour que l’IA réponde avec votre propre clé.",
  "models.title": "Modèles proposés aux applications",
  "models.hint":
    "Tous les modèles des fournisseurs activés ; le premier est celui par défaut",
  "models.failed": "Impossible de lire les modèles.",
  "models.empty":
    "Aucun modèle : activez un fournisseur et listez ses modèles sur sa page.",
  "models.default": "Par défaut",
  "models.showAll": "Tout afficher ({n})",
  "models.showFewer": "Afficher moins",
  "models.listed":
    "{n, plural, =0 {Aucun modèle listé} one {# modèle} other {# modèles}}",
  "pickers.title": "Modèles d’image et de vectorisation",
  "pickers.hint": "Choisis parmi les modèles proposés aux applications",
  "pickers.saved": "Enregistré",
  "pickers.saveFailed": "Impossible d’enregistrer le modèle",
  "pickers.failed": "Impossible de lire les modèles utilisés.",
  "pickers.image": "Modèle d’image",
  "pickers.image.hint": "Lit les photos et les images que vous capturez",
  "pickers.embedding": "Modèle de vectorisation",
  "pickers.embedding.hint":
    "Transforme ce que vous gardez en vecteurs pour la recherche et la mémoire",
  "pickers.none": "Laisser le service d’IA choisir",
  "pickers.gone": "{model} (plus proposé)",
};

export const PROVIDER_CATALOGS = { en, fr };

/** The same words for the model's pure rules (the ambient catalog locale). */
export function intelligenceT() {
  return createT(ambientCatalogLocale(), PROVIDER_CATALOGS);
}
