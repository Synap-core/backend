/**
 * Sources' "what it may reach" words, as catalogs (`@synap-core/types/i18n`):
 * English is the source and the type. DRAFT French ("vous"), awaiting the
 * founder's review. Scope names, host names and skill names are content,
 * shown as written.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "reach.column": "May reach",
  "reach.fact": "May reach",
  "reach.more": "+{n} more",
  "reach.notReported": "Not reported",
  "reach.notReportedWhy":
    "The service did not say which permissions it granted. Synap never shows the ones it asked for in their place.",
  "reach.notRead": "Not read yet",
  "reach.notReadWhy":
    "The pod reads what a service may reach when it is connected or signed into again.",
  "reach.readAt": "Read {when}",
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
  "reach.more": "+{n} de plus",
  "reach.notReported": "Non indiqué",
  "reach.notReportedWhy":
    "Le service n’a pas indiqué les autorisations qu’il a accordées. Synap n’affiche jamais à leur place celles qu’il a demandées.",
  "reach.notRead": "Pas encore lu",
  "reach.notReadWhy":
    "Le serveur lit ce qu’un service peut atteindre lorsqu’il est connecté ou reconnecté.",
  "reach.readAt": "Lu {when}",
  "hosts.title": "Où le serveur peut appeler",
  "hosts.hint": "Les hôtes hors du serveur que les outils peuvent atteindre.",
  "hosts.podWide": "Tout le serveur",
  "hosts.podWideFailed": "Impossible de charger les hôtes de tout le serveur.",
  "hosts.podWideEmpty": "Aucun hôte extérieur pour l’instant.",
  "hosts.manage": "Ouvrir Sécurité › Réseau",
  "hosts.skillsFailed":
    "Impossible de charger les hôtes que déclarent les compétences.",
  "hosts.skill": "Compétence « {name} »",
  "hosts.skillsTruncated":
    "Seules les {n} premières compétences sont listées ici.",
};

export const REACH_CATALOGS = { en, fr };
