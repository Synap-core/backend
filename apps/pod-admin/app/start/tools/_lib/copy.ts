/**
 * The tools step's words (`/start/tools`), as catalogs
 * (`@synap-core/types/i18n`). English is the source and the type. DRAFT
 * French ("vous"), awaiting the founder's review.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  title: "Add your tools",
  lead: "Connect the tools you already work with, so Synap can read and act in them. Each one is added on its own; none is required.",
  showAll: "Show all tools",
  added: "Added",
  loading: "Loading tools",
  failed: "Couldn’t load the tools catalog.",
  empty:
    "The catalog has no tools to propose yet. Add a source in the Marketplace, or come back to this later.",
  continue: "Continue",
  skip: "Skip for now",
  skipHint: "Tools can be added any time from the Marketplace.",
  back: "Back",
  recordFailed: "Couldn’t save this step. Try again.",
} as const;

export const fr: Catalog<typeof en> = {
  title: "Ajoutez vos outils",
  lead: "Connectez les outils que vous utilisez déjà, pour que Synap puisse y lire et y agir. Chacun s’ajoute séparément ; aucun n’est obligatoire.",
  showAll: "Voir tous les outils",
  added: "Ajouté",
  loading: "Chargement des outils",
  failed: "Impossible de charger le catalogue d’outils.",
  empty:
    "Le catalogue n’a pas encore d’outil à proposer. Ajoutez une source dans la Marketplace, ou revenez-y plus tard.",
  continue: "Continuer",
  skip: "Plus tard",
  skipHint:
    "Vous pourrez ajouter des outils à tout moment depuis la Marketplace.",
  back: "Retour",
  recordFailed: "Impossible d’enregistrer cette étape. Réessayez.",
};
