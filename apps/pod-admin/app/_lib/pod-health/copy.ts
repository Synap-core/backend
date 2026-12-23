/**
 * The operator's words about the pod's health, as catalogs
 * (`@synap-core/types/i18n`): English is the source and the type. The
 * admin-only "Needs you" rows and passing lines (`home/_lib/needs-you.ts`)
 * and "Pod at a glance" (`home/_lib/health-band.tsx`, on the Status page).
 * Outside the member console's catalogs: only an admin reads these, and an
 * admin may read "pod" and "agent". A line a member can read belongs in
 * `home/_lib/copy.ts`. DRAFT French ("vous"), awaiting the founder's review.
 */
import {
  ambientCatalogLocale,
  createT,
  type Catalog,
} from "@synap-core/types/i18n";

export const en = {
  "agents.over":
    "{n, plural, one {# agent hit its daily limit of requests} other {# agents hit their daily limit of requests}}",
  "agents.near":
    "{n, plural, one {# agent is close to its daily limit of requests} other {# agents are close to their daily limit of requests}}",
  "agents.secondary": "Answering their requests lets them go on",
  "tidy.headline": "Some of the pod could be tidied up",
  "tidy.noRecords": "no records",
  "tidy.neverRan": "rule never ran",
  "tidy.action": "Show items",
  "resources.short": "The pod is running short of room",
  "resources.unread": "Couldn’t check the pod’s memory and disk.",
  "sync.one": "Sync with {name} is failing",
  "sync.many": "Sync with {n} pods is failing",
  "sync.action": "Show pods",
  "passing.stuck_runs": "No run is stuck",
  "passing.failed_flows": "Nothing failed recently",
  "passing.review_backlog": "Nothing waits for review",
  "passing.duplicate_proposals": "Nothing was asked twice",
  "passing.capabilities": "No installed tool is waiting to be turned on",
  "passing.agent_activity": "No agent is over its limit",
  "passing.review_queue": "Nothing unusual in your reviews",
  "passing.schema_contract": "Built-in record types are as expected",
  "passing.schema_hygiene": "Nothing to tidy",
  "passing.resources": "Memory, disk and database are within their limits",
  "passing.databaseOnly":
    "The database is within its limits. Memory and disk are not reported yet.",
  "passing.quality_by_prompt_version": "Agents’ work is accepted as usual",
  "glance.title": "Pod at a glance",
  "glance.hint": "Sync, backups and contents",
  "glance.failed": "Couldn’t load.",
  "glance.unknown": "Unknown",
  "glance.sync": "Sync",
  "glance.backups": "Backups",
  "glance.contents": "Contents",
  "glance.sync.none": "Sync · not connected to another pod",
  "glance.sync.ok": "Sync · up to date",
  "glance.sync.off": "Sync · stopped",
  "glance.sync.offLine": "{n} of {of} pods not connected",
  "glance.sync.behind": "Sync · behind",
  "glance.sync.behindLine": "{n} of {of} pods reporting errors",
  "glance.sync.pods": "{n, plural, one {# pod} other {# pods}}",
  "glance.sync.last": "last sync {when}",
  "glance.needsYou.off": "Not connected",
  "glance.needsYou.behind": "Behind",
  "glance.backups.ok": "Backups",
  "glance.backups.stale": "Backups are out of date",
  "glance.backups.error": "Backups are failing",
  "glance.backups.never": "No backups set up",
  "glance.backups.neverLine": "Set them up with your hosting provider.",
  "glance.backups.late": "Out of date",
  "glance.backups.failing": "Failing",
  "glance.backups.notSet": "Not set up",
  "glance.backups.last": "last {when}",
  "glance.records": "{n, plural, one {# record} other {# records}}",
} as const;

export const fr: Catalog<typeof en> = {
  "agents.over":
    "{n, plural, one {# agent a atteint sa limite quotidienne de demandes} other {# agents ont atteint leur limite quotidienne de demandes}}",
  "agents.near":
    "{n, plural, one {# agent approche de sa limite quotidienne de demandes} other {# agents approchent de leur limite quotidienne de demandes}}",
  "agents.secondary": "Répondre à leurs demandes leur permet de continuer",
  "tidy.headline": "Une partie du pod pourrait être rangée",
  "tidy.noRecords": "aucune fiche",
  "tidy.neverRan": "règle jamais exécutée",
  "tidy.action": "Voir les éléments",
  "resources.short": "Le pod commence à manquer de place",
  "resources.unread": "Impossible de vérifier la mémoire et le disque du pod.",
  "sync.one": "La synchronisation avec {name} échoue",
  "sync.many": "La synchronisation avec {n} pods échoue",
  "sync.action": "Voir les pods",
  "passing.stuck_runs": "Aucune exécution bloquée",
  "passing.failed_flows": "Aucun échec récent",
  "passing.review_backlog": "Rien à examiner",
  "passing.duplicate_proposals": "Rien n’a été demandé deux fois",
  "passing.capabilities": "Aucun outil installé n’attend d’être activé",
  "passing.agent_activity": "Aucun agent au-delà de sa limite",
  "passing.review_queue": "Rien d’inhabituel dans vos validations",
  "passing.schema_contract": "Les types de fiche intégrés sont conformes",
  "passing.schema_hygiene": "Rien à ranger",
  "passing.resources":
    "Mémoire, disque et base de données sont dans leurs limites",
  "passing.databaseOnly":
    "La base de données est dans ses limites. La mémoire et le disque ne sont pas encore mesurés.",
  "passing.quality_by_prompt_version":
    "Le travail des agents est accepté comme d’habitude",
  "glance.title": "Le pod en un coup d’œil",
  "glance.hint": "Synchronisation, sauvegardes et contenu",
  "glance.failed": "Impossible de charger.",
  "glance.unknown": "Inconnu",
  "glance.sync": "Synchronisation",
  "glance.backups": "Sauvegardes",
  "glance.contents": "Contenu",
  "glance.sync.none": "Synchronisation · aucun autre pod relié",
  "glance.sync.ok": "Synchronisation · à jour",
  "glance.sync.off": "Synchronisation · arrêtée",
  "glance.sync.offLine": "{n} pods sur {of} non connectés",
  "glance.sync.behind": "Synchronisation · en retard",
  "glance.sync.behindLine": "{n} pods sur {of} signalent des erreurs",
  "glance.sync.pods": "{n, plural, one {# pod} other {# pods}}",
  "glance.sync.last": "dernière synchronisation {when}",
  "glance.needsYou.off": "Non connecté",
  "glance.needsYou.behind": "En retard",
  "glance.backups.ok": "Sauvegardes",
  "glance.backups.stale": "Les sauvegardes ne sont plus à jour",
  "glance.backups.error": "Les sauvegardes échouent",
  "glance.backups.never": "Aucune sauvegarde configurée",
  "glance.backups.neverLine": "Configurez-les avec votre hébergeur.",
  "glance.backups.late": "Pas à jour",
  "glance.backups.failing": "En échec",
  "glance.backups.notSet": "Non configuré",
  "glance.backups.last": "dernière {when}",
  "glance.records": "{n, plural, one {# fiche} other {# fiches}}",
};

/** The words' translator, in the ambient catalog locale. */
export function podHealthT() {
  return createT(ambientCatalogLocale(), { en, fr });
}
