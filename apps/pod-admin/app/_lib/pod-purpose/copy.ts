/**
 * "Who is this pod for?" words (R4): the pod's purpose, set in Settings and
 * at the onboarding start. English is the source and the type. DRAFT French
 * ("vous"), awaiting the founder's review.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  title: "Who is this pod for?",
  hint: "Every AI connected to this pod reads this first, and works by it.",
  "kind.personal": "Just me",
  "kind.personal.line":
    "Your personal hub: your AIs keep everything here, notes, skills, tools and what they learn about you.",
  "kind.team": "A team or company",
  "kind.team.line":
    "Used only for that team's work. Your AIs keep everything else out, and file what they learn about a member for review.",
  "subject.label": "Its name",
  "subject.placeholder": "Company or project",
  "subject.required": "Name the company or project.",
  suggested: "Suggested for this pod. Nothing is set until you save.",
  save: "Save",
  saved: "Saved. Every AI reads it from its next connection.",
  notSaved: "Couldn’t save who this pod is for",
  failed: "Couldn’t read who this pod is for.",
  retry: "Try again",
  adminOnly: "Only an admin can change this.",
};

export const fr: Catalog<typeof en> = {
  title: "Pour qui est ce pod\u00a0?",
  hint: "Chaque IA connectée à ce pod lit ceci en premier, et travaille en conséquence.",
  "kind.personal": "Pour moi",
  "kind.personal.line":
    "Votre centre personnel\u00a0: vos IA y gardent tout, notes, compétences, outils et ce qu’elles apprennent de vous.",
  "kind.team": "Une équipe ou une entreprise",
  "kind.team.line":
    "Utilisé seulement pour le travail de cette équipe. Vos IA en gardent tout le reste dehors, et soumettent à validation ce qu’elles apprennent d’un membre.",
  "subject.label": "Son nom",
  "subject.placeholder": "Entreprise ou projet",
  "subject.required": "Nommez l’entreprise ou le projet.",
  suggested:
    "Suggéré pour ce pod. Rien n’est enregistré tant que vous n’enregistrez pas.",
  save: "Enregistrer",
  saved: "Enregistré. Chaque IA le lit dès sa prochaine connexion.",
  notSaved: "Impossible d’enregistrer pour qui est ce pod",
  failed: "Impossible de lire pour qui est ce pod.",
  retry: "Réessayer",
  adminOnly: "Seul un administrateur peut le modifier.",
};
