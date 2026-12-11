/**
 * People's header words (a client place, audit a48761f2 PA-G-06; the Team
 * group's first row, founder 10–11 Dec 2026, so French says "Équipe" on the
 * group and "Personnes" here), as catalogs
 * (`@synap-core/types/i18n`): English is the source and the type. The lists,
 * drawer and invite form below keep their English words for now. DRAFT
 * French ("vous"), awaiting the founder's review.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  title: "People",
  description:
    "The people who can sign in, what they can do, and the invitations still open.",
  add: "Add people",
} as const;

export const fr: Catalog<typeof en> = {
  title: "Personnes",
  description:
    "Les personnes qui peuvent se connecter, ce qu’elles peuvent faire, et les invitations en cours.",
  add: "Ajouter des personnes",
};
