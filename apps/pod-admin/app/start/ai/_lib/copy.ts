/**
 * The connect-your-AI step's words (`/start/ai`), as catalogs
 * (`@synap-core/types/i18n`). English is the source and the type. DRAFT
 * French ("vous"), awaiting the founder's review.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  title: "Connect your AI",
  lead: "Connect the AI you already use, so it can work with what is on your pod. You decide what it may do, and you can change it any time.",
  connected:
    "{count, plural, one {# AI is connected.} other {# AIs are connected.}}",
  unmeasured: "We couldn’t check which AI is connected.",
  manage: "Manage your AI",
  continue: "Continue",
  skip: "Skip for now",
  skipHint: "You can connect an AI later from Agents.",
  back: "Back",
  recordFailed: "Couldn’t save this step. Try again.",
} as const;

export const fr: Catalog<typeof en> = {
  title: "Connecter votre IA",
  lead: "Connectez l’IA que vous utilisez déjà, pour qu’elle travaille avec ce qui est dans votre pod. Vous décidez de ce qu’elle peut faire, et vous pouvez le changer à tout moment.",
  connected:
    "{count, plural, one {# IA est connectée.} other {# IA sont connectées.}}",
  unmeasured: "Impossible de vérifier quelle IA est connectée.",
  manage: "Gérer votre IA",
  continue: "Continuer",
  skip: "Passer pour l’instant",
  skipHint: "Vous pourrez connecter une IA plus tard depuis Agents.",
  back: "Retour",
  recordFailed: "Impossible d’enregistrer cette étape. Réessayez.",
};
