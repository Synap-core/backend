/**
 * Words shared by the console's app-level pieces (the write-mode choice, the
 * duty picker; a duty's own name and sentence are the duty catalog's, in
 * `@synap-core/types/agents`), as
 * catalogs (`@synap-core/types/i18n`): English is the source and the type.
 * DRAFT French, awaiting the founder's review.
 */
import {
  ambientCatalogLocale,
  createT,
  type Catalog,
} from "@synap-core/types/i18n";

export const en = {
  "writeMode.recommended": "(recommended)",
  "writeMode.showAll": "Show all {n}",
  "brand.home": "Synap, go to Home",
  "duty.reading": "Reading the duties…",
  "duty.failed": "The duties couldn’t be read.",
  "duty.retry": "Retry",
  "duty.add.title": "Add a duty",
  "duty.add.name": "Name",
  "duty.add.sentence": "What it does, in one sentence",
  "duty.add.skills": "Skills it loads (optional, separated by commas)",
  "duty.add.writeMode": "How its changes land when it is approved",
  "duty.add.writeMode.none": "As the person approves it",
  "duty.add.worker": "Runs as a worker",
  "duty.add.save": "Add the duty",
  "duty.add.cancel": "Cancel",
  "duty.add.added": "Added {label}: every duty list shows it now.",
  "duty.add.proposed": "Filed for review: {label} shows once it is approved.",
  "error.tryAgain": "Something went wrong. Try again.",
  "appCap.exchangeUser": "Allow sign-in through this issuer",
  "appCap.linkUser": "Confirm a person’s existing pod identity",
  "appCap.other": "Also: {what}",
  "appCap.none": "Nothing more than signing in",
} as const;

export const fr: Catalog<typeof en> = {
  "writeMode.recommended": "(recommandé)",
  "writeMode.showAll": "Voir les {n}",
  "brand.home": "Synap, aller à l’accueil",
  "duty.reading": "Lecture des fonctions…",
  "duty.failed": "Les fonctions n’ont pas pu être lues.",
  "duty.retry": "Réessayer",
  "duty.add.title": "Ajouter une fonction",
  "duty.add.name": "Nom",
  "duty.add.sentence": "Ce qu’elle fait, en une phrase",
  "duty.add.skills":
    "Compétences chargées (facultatif, séparées par des virgules)",
  "duty.add.writeMode": "Comment ses changements arrivent à l’approbation",
  "duty.add.writeMode.none": "Comme la personne l’approuve",
  "duty.add.worker": "Tourne en tâche de fond",
  "duty.add.save": "Ajouter la fonction",
  "duty.add.cancel": "Annuler",
  "duty.add.added":
    "{label} ajoutée : toutes les listes de fonctions l’affichent.",
  "duty.add.proposed":
    "Envoyée pour revue : {label} apparaît une fois approuvée.",
  "error.tryAgain": "Un problème est survenu. Réessayez.",
  "appCap.exchangeUser": "Autoriser la connexion via cet émetteur",
  "appCap.linkUser": "Confirmer l’identité existante d’une personne sur le pod",
  "appCap.other": "Aussi : {what}",
  "appCap.none": "Rien de plus que la connexion",
};

/** The app-level translator, in the ambient catalog locale. */
export function appT() {
  return createT(ambientCatalogLocale(), { en, fr });
}
