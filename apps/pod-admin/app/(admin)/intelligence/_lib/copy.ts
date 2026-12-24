/**
 * The words of the AI provider forms (add a provider, its settings and its
 * Details ids), as catalogs (`@synap-core/types/i18n`): English is the source
 * and the type. DRAFT French ("vous"), awaiting the founder's review. Cancel
 * is the vocabulary's (`resolveActionLabel`).
 */
import type { Catalog } from "@synap-core/types/i18n";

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
};

export const PROVIDER_CATALOGS = { en, fr };
