/**
 * The words of "Tools offered to your team" (Sources), as catalogs
 * (`@synap-core/types/i18n`): English is the source and the type. DRAFT
 * French ("vous"), awaiting the founder's review.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "team.title": "Tools offered to your team",
  "team.hint":
    "Choose which tools members can connect their own accounts to. Owners and admins can always connect any tool, and accounts already connected keep working.",
  "team.allOffered": "Every tool is offered. Switch one off to choose.",
  "team.someOffered": "{n} of {total} tools are offered to members.",
  "team.offerAll": "Offer every tool",
  "team.toolLabel": "Offer {name} to the team",
  "team.empty": "This pod has no tool to offer yet.",
  "team.failed": "Couldn’t load the tools offered to your team.",
  "team.saveFailed": "Couldn’t save the tools offered to your team.",
} as const;

export const fr: Catalog<typeof en> = {
  "team.title": "Outils proposés à l’équipe",
  "team.hint":
    "Choisissez les outils auxquels les membres peuvent connecter leur propre compte. Les propriétaires et administrateurs peuvent toujours connecter n’importe quel outil, et les comptes déjà connectés continuent de fonctionner.",
  "team.allOffered":
    "Tous les outils sont proposés. Désactivez-en un pour faire un choix.",
  "team.someOffered": "{n} outils sur {total} sont proposés aux membres.",
  "team.offerAll": "Proposer tous les outils",
  "team.toolLabel": "Proposer {name} à l’équipe",
  "team.empty": "Ce pod n’a pas encore d’outil à proposer.",
  "team.failed": "Impossible de charger les outils proposés à l’équipe.",
  "team.saveFailed": "Impossible d’enregistrer les outils proposés à l’équipe.",
};

export const TEAM_TOOLS_CATALOGS = { en, fr };
