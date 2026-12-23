/**
 * Sources' "what it may reach" words, as catalogs (`@synap-core/types/i18n`):
 * English is the source and the type. DRAFT French ("vous"), awaiting the
 * founder's review. Host names and skill names are content,
 * shown as written.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "reach.column": "May reach",
  "reach.fact": "May reach",
  "reach.notReported": "Not reported",
  "reach.notReportedWhy":
    "The service did not say which permissions it granted. Synap never shows the ones it asked for in their place.",
  "reach.notRead": "Not read yet",
  "reach.notReadWhy":
    "The pod reads what a service may reach when it is connected or signed into again.",
  "reach.readAt": "Read {when}",
  "reach.readOnly": "{area} (read only)",
  "reach.raw": "Permissions as the service wrote them",
  "reach.area.mail": "Mail",
  "reach.area.calendar": "Calendar",
  "reach.area.contacts": "Contacts",
  "reach.area.files": "Files",
  "reach.area.documents": "Documents",
  "reach.area.sheets": "Spreadsheets",
  "reach.area.tasks": "Tasks",
  "reach.area.messages": "Messages",
  "reach.area.code": "Code",
  "reach.area.profile": "Your profile",
  "reach.area.stay": "Staying connected",
  "reach.area.other": "Other permissions",
  "hosts.title": "Where the pod may call",
  "hosts.hint": "Hosts outside the pod that tools may reach.",
  "hosts.podWide": "Pod-wide",
  "hosts.podWideFailed": "Couldn’t load the pod-wide hosts.",
  "hosts.podWideEmpty": "No outside host yet.",
  "hosts.manage": "Open Security › Network",
  "hosts.skillsFailed": "Couldn’t load the hosts skills declare.",
  "hosts.skill": "Skill “{name}”",
  "hosts.skillsTruncated": "Only the first {n} skills are listed here.",
} as const;

export const fr: Catalog<typeof en> = {
  "reach.column": "Peut atteindre",
  "reach.fact": "Peut atteindre",
  "reach.notReported": "Non indiqué",
  "reach.notReportedWhy":
    "Le service n’a pas indiqué les autorisations qu’il a accordées. Synap n’affiche jamais à leur place celles qu’il a demandées.",
  "reach.notRead": "Pas encore lu",
  "reach.notReadWhy":
    "Le pod lit ce qu’un service peut atteindre lorsqu’il est connecté ou reconnecté.",
  "reach.readAt": "Lu {when}",
  "reach.readOnly": "{area} (lecture seule)",
  "reach.raw": "Autorisations telles que le service les écrit",
  "reach.area.mail": "E-mails",
  "reach.area.calendar": "Agenda",
  "reach.area.contacts": "Contacts",
  "reach.area.files": "Fichiers",
  "reach.area.documents": "Documents",
  "reach.area.sheets": "Feuilles de calcul",
  "reach.area.tasks": "Tâches",
  "reach.area.messages": "Messages",
  "reach.area.code": "Code",
  "reach.area.profile": "Votre profil",
  "reach.area.stay": "Rester connecté",
  "reach.area.other": "Autres autorisations",
  "hosts.title": "Où le pod peut appeler",
  "hosts.hint": "Les hôtes hors du pod que les outils peuvent atteindre.",
  "hosts.podWide": "Tout le pod",
  "hosts.podWideFailed": "Impossible de charger les hôtes de tout le pod.",
  "hosts.podWideEmpty": "Aucun hôte extérieur pour l’instant.",
  "hosts.manage": "Ouvrir Sécurité › Réseau",
  "hosts.skillsFailed":
    "Impossible de charger les hôtes que déclarent les compétences.",
  "hosts.skill": "Compétence « {name} »",
  "hosts.skillsTruncated":
    "Seules les {n} premières compétences sont listées ici.",
};

export const REACH_CATALOGS = { en, fr };
