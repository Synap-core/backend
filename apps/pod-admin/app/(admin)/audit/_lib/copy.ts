/**
 * The audit log's words for the "went through without a proof" lens, as
 * catalogs (`@synap-core/types/i18n`): English is the source and the type.
 * DRAFT French ("vous"), awaiting the founder's review.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "lens.all": "Went through without a proof",
  "lens.kind": "Went through without a proof: {kind}",
  "lens.window": "Opens on the last {days} days, the window Security counts.",
  "lens.clear": "Show the whole audit log",
  "lens.empty": "Nothing went through without a proof in these dates.",
  showAll: "{n, plural, one {Show # event} other {Show all # events}}",
  podWide: "Pod-wide",
  "event.title": "Event",
  "event.someone": "Someone",
  "event.when": "When",
  "event.action": "Action",
  "event.subject": "What",
  "event.actor": "Who",
  "event.space": "Space",
  "event.source": "Came from",
  "event.type": "Event type",
  "event.phase": "Phase",
  "event.subjectId": "Subject ID",
  "event.actorId": "Actor ID",
  "event.spaceId": "Space ID",
  "event.correlation": "Correlation",
  "event.noData":
    "The log says who did what, and when. What was written is read on the object itself.",
} as const;

export const fr: Catalog<typeof en> = {
  "lens.all": "Passé sans preuve de présence",
  "lens.kind": "Passé sans preuve de présence : {kind}",
  "lens.window":
    "S’ouvre sur les {days} derniers jours, la période que compte Sécurité.",
  "lens.clear": "Afficher tout le journal d’audit",
  "lens.empty": "Rien n’est passé sans preuve de présence sur ces dates.",
  showAll:
    "{n, plural, one {Afficher l’événement} other {Afficher les # événements}}",
  podWide: "Tout le pod",
  "event.title": "Événement",
  "event.someone": "Quelqu’un",
  "event.when": "Quand",
  "event.action": "Action",
  "event.subject": "Quoi",
  "event.actor": "Qui",
  "event.space": "Espace",
  "event.source": "Origine",
  "event.type": "Type d’événement",
  "event.phase": "Phase",
  "event.subjectId": "Identifiant de l’objet",
  "event.actorId": "Identifiant de la personne",
  "event.spaceId": "Identifiant de l’espace",
  "event.correlation": "Corrélation",
  "event.noData":
    "Le journal dit qui a fait quoi, et quand. Ce qui a été écrit se lit sur l’objet lui-même.",
};

export const CATALOGS = { en, fr };
