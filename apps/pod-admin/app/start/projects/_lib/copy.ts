/**
 * The projects step's words (`/start/projects`), as catalogs
 * (`@synap-core/types/i18n`). English is the source and the type. DRAFT
 * French ("vous"), awaiting the founder's review.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  title: "Start your first projects",
  lead: "Here is what Synap would set up from what you told it. Nothing is created until you confirm it.",
  becauseIntent: "Suggested from what you want to run first.",
  becauseTools: "Suggested from the tools you added.",
  added: "Added",
  loading: "Loading templates",
  failed: "Couldn’t load the templates catalog.",
  emptyTitle: "No template to suggest yet",
  empty:
    "A template sets up a space and what goes with it: its kinds, views and first steps. Browse them to start one, or come back later.",
  browse: "Browse templates",
  continue: "Continue",
  skip: "Skip for now",
  skipHint: "You can start a project from the Marketplace any time.",
  back: "Back",
  recordFailed: "Couldn’t save this step. Try again.",
} as const;

export const fr: Catalog<typeof en> = {
  title: "Démarrez vos premiers projets",
  lead: "Voici ce que Synap mettrait en place à partir de ce que vous avez indiqué. Rien n’est créé tant que vous ne confirmez pas.",
  becauseIntent: "Proposé d’après ce que vous voulez faire d’abord.",
  becauseTools: "Proposé d’après les outils que vous avez ajoutés.",
  added: "Ajouté",
  loading: "Chargement des modèles",
  failed: "Impossible de charger le catalogue de modèles.",
  emptyTitle: "Aucun modèle à proposer pour l’instant",
  empty:
    "Un modèle met en place un espace et ce qui va avec : ses types, ses vues et ses premières étapes. Parcourez-les pour en démarrer un, ou revenez plus tard.",
  browse: "Parcourir les modèles",
  continue: "Continuer",
  skip: "Plus tard",
  skipHint:
    "Vous pourrez démarrer un projet depuis la Marketplace à tout moment.",
  back: "Retour",
  recordFailed: "Impossible d’enregistrer cette étape. Réessayez.",
};
