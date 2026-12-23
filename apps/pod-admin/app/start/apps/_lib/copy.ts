/**
 * The apps step's words (`/start/apps`), as catalogs
 * (`@synap-core/types/i18n`). English is the source and the type. DRAFT
 * French ("vous"), awaiting the founder's review.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  title: "The apps you can use now",
  lead: "These apps are approved on your pod. Everyone who joins can open them with their own account.",
  open: "Open",
  openApp: "Open {name}",
  synapApp: "Synap app",
  showAll: "Show all {count}",
  loading: "Loading the approved apps",
  failed: "Couldn’t load the approved apps.",
  emptyTitle: "No app is approved yet",
  empty:
    "An approved app is one you trust to work in your pod: it signs in with a person’s own account and only does what its permissions say. Approve one and everyone on your pod can use it.",
  emptyDoor: "Approve an app",
  continue: "Continue",
  back: "Back",
  recordFailed: "Couldn’t save this step. Try again.",
} as const;

export const fr: Catalog<typeof en> = {
  title: "Les apps que vous pouvez utiliser maintenant",
  lead: "Ces apps sont approuvées sur votre pod. Chaque personne qui le rejoint peut les ouvrir avec son propre compte.",
  open: "Ouvrir",
  openApp: "Ouvrir {name}",
  synapApp: "App Synap",
  showAll: "Tout voir ({count})",
  loading: "Chargement des apps approuvées",
  failed: "Impossible de charger les apps approuvées.",
  emptyTitle: "Aucune app n’est encore approuvée",
  empty:
    "Une app approuvée est une app à laquelle vous faites confiance pour travailler dans votre pod : elle se connecte avec le compte de chaque personne et ne fait que ce que ses permissions disent. Approuvez-en une et tout votre pod peut l’utiliser.",
  emptyDoor: "Approuver une app",
  continue: "Continuer",
  back: "Retour",
  recordFailed: "Impossible d’enregistrer cette étape. Réessayez.",
};
