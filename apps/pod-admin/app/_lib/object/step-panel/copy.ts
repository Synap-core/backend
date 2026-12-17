/**
 * The words of the step panel (`step-panel.tsx`): its chrome only. A step's
 * field labels ("Instruction", "Worked by", "Looks at"…) come from the
 * vocabulary (`resolveStepFieldLabel`), never from here. English is the
 * source and the type; DRAFT French ("vous"), awaiting the founder's review.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "panel.label": "The selected step",
  "panel.stepOf": "Step {n} of {m}",
  "panel.close": "Close the step",
  "makes.failed": "What it makes couldn’t be read.",
  "value.hidden": "Set, not shown",
  "value.showAll": "Show all",
  "value.showLess": "Show less",
  "edit.start": "Edit step",
  "edit.approvalNote":
    "If this change needs approval, it is sent for review and runs keep the current instruction until then.",
  "edit.reload": "Read it again",
  "edit.conflict":
    "This process changed since you opened this step, so nothing was saved. What you typed is kept here: read the process again, then save.",
  "edit.refused":
    "You can’t change this process. Only an editor of its space can. What you typed is kept here.",
  "edit.signedOut":
    "You are signed out, so nothing was saved. What you typed is kept here.",
  "edit.failed":
    "The change couldn’t be saved. What you typed is kept here: try again.",
  "waiting.title": "Change waiting for approval",
  "waiting.note":
    "Sent for review. Runs still follow the current instruction until it is approved.",
  "waiting.open": "Open the request",
  "waiting.proposed": "Instruction, as proposed",
  "waiting.current": "The current step",
} as const;

export const fr: Catalog<typeof en> = {
  "panel.label": "L’étape sélectionnée",
  "panel.stepOf": "Étape {n} sur {m}",
  "panel.close": "Fermer l’étape",
  "makes.failed": "Ce qu’elle produit n’a pas pu être lu.",
  "value.hidden": "Défini, non affiché",
  "value.showAll": "Tout afficher",
  "value.showLess": "Réduire",
  "edit.start": "Modifier l’étape",
  "edit.approvalNote":
    "Si cette modification demande une approbation, elle est envoyée en revue et les exécutions gardent la consigne actuelle d’ici là.",
  "edit.reload": "Relire",
  "edit.conflict":
    "Ce processus a changé depuis l’ouverture de cette étape : rien n’a été enregistré. Votre texte est conservé ici : relisez le processus, puis enregistrez.",
  "edit.refused":
    "Vous ne pouvez pas modifier ce processus. Seul un éditeur de son espace le peut. Votre texte est conservé ici.",
  "edit.signedOut":
    "Vous êtes déconnecté : rien n’a été enregistré. Votre texte est conservé ici.",
  "edit.failed":
    "La modification n’a pas pu être enregistrée. Votre texte est conservé ici : réessayez.",
  "waiting.title": "Modification en attente d’approbation",
  "waiting.note":
    "Envoyée en revue. Les exécutions suivent la consigne actuelle jusqu’à son approbation.",
  "waiting.open": "Ouvrir la demande",
  "waiting.proposed": "Consigne proposée",
  "waiting.current": "L’étape actuelle",
};

export const CATALOGS = { en, fr };
