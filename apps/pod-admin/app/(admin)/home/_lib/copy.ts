/**
 * Home's words, as catalogs (`@synap-core/types/i18n`): English is the
 * source and the type. Client words (audit 110dd4ab G1): requests, never
 * proposals. The "Needs you" rows (`needs-you.ts`) say each health check in
 * these words, never in the server's; "Pod at a glance" is the operator's.
 * DRAFT French ("vous"), awaiting the
 * founder's review.
 */
import {
  ambientCatalogLocale,
  createT,
  type Catalog,
} from "@synap-core/types/i18n";

export const en = {
  title: "Home",
  "description.member": "What your AIs did and what waits for you.",
  "brief.title": "Morning brief",
  "brief.hint": "From your AIs, {when}",
  "brief.empty":
    "No brief yet. Each morning, a few lines on what was done and what waits for you arrive here.",
  "brief.failed": "Couldn’t load the morning brief.",
  "brief.history": "See what was decided",
  "requests.title": "Requests waiting",
  "requests.hint": "Approve or refuse what your AIs want to change.",
  "requests.seeAll":
    "{n, plural, one {See the request} other {See all # requests}}",
  "requests.seeAllFloor": "See all {n}+ requests",
  "requests.open": "Open requests",
  "requests.empty": "Nothing waits for you.",
  "requests.failed": "Couldn’t count the requests.",
  "needsYou.title": "Needs you",
  "needsYou.hint": "Most urgent first",
  "needsYou.none": "Nothing needs you.",
  "needsYou.more": "+{n} more, less urgent",
  "needsYou.passing":
    "{n, plural, one {# check passing} other {# checks passing}}",
  "health.unknown": "The service status is unknown right now.",
  "health.checked": "Checked {when}",
  "health.checkAgain": "Check again",
  "failed.health": "Couldn’t run the health checks.",
  "failed.sync": "Couldn’t load the sync status.",
  "failed.updates": "Couldn’t read the update status.",
  "band.title": "Getting started",
  "band.saved":
    "Your setup is saved at step {n} of {of}. The next steps are not in the console yet.",
  "band.change": "Change what Synap runs first",
  "band.failed": "Couldn't load your setup progress.",
  offline: "You’re offline. This shows again when you’re back online.",
  "access.title": "My spaces",
  "access.hint": "The spaces you work in",
  "access.spaces.empty":
    "You’re not in any space yet. An admin adds you to one.",
  "access.spaces.failed": "Couldn’t load your spaces.",
  "access.spaces.showAll": "Show all {n} spaces",
  "artifacts.title": "Made for you",
  "artifacts.hint": "What your AIs made for you, newest first",
  "artifacts.empty":
    "Nothing made for you recently. When one of your AIs makes something for you, it shows here.",
  "artifacts.failed": "Couldn’t load what your AIs made for you.",
  "artifacts.showAll": "Show all {n}",
  "receipts.title": "Done for you",
  "receipts.hint": "What AIs did in your spaces, and who decided it",
  "receipts.empty":
    "Nothing yet. What AIs do in your spaces is listed here once it is decided.",
  "receipts.failed": "Couldn’t load what your AIs did.",
  "receipts.all": "See all in History",
  "check.unknown": "A check needs a look",
  "check.passed": "One check passed",
  "status.ok": "All good — nothing needs you right now.",
  "status.count":
    "{n, plural, one {# thing needs you.} other {# things need you.}}",
  "age.underHour": "under an hour",
  "age.hours": "{n}h",
  "age.days": "{n} days",
  "open.page": "Open {page}",
  "backlog.headline":
    "{n, plural, one {# change waiting for review} other {# changes waiting for review}}",
  "backlog.headlineOldest":
    "{n, plural, one {# change waiting for review} other {# changes waiting for review}} · oldest {age}",
  "backlog.outside": "{n} more of yours sit outside your spaces",
  "backlog.action": "Review",
  "tools.headline":
    "{n, plural, one {# installed tool is off} other {# installed tools are off}}",
  "tools.secondary": "Nothing can use them until you turn them on.",
  "tools.action": "Turn on in Tools",
  "flows.headline": "{n, plural, one {# flow failing} other {# flows failing}}",
  "flows.headlineWindow":
    "{n, plural, one {# flow failing} other {# flows failing}} in the last {days} days",
  "flows.worst": "“{name}” failed {n, plural, one {# time} other {# times}}",
  "flows.failedRuns": "{n, plural, one {# failed run} other {# failed runs}}",
  "flows.itemFailed": "failed {n, plural, one {# time} other {# times}}",
  "flows.action": "Show flows",
  "runs.aged":
    "{n, plural, one {# run still going} other {# runs still going}}",
  "runs.agedAfter":
    "{n, plural, one {# run still going} other {# runs still going}} after {hours}h",
  "runs.agedIdle":
    "{n, plural, one {# run still going} other {# runs still going}}, {idle} more idle",
  "runs.agedAfterIdle":
    "{n, plural, one {# run still going} other {# runs still going}} after {hours}h, {idle} more idle",
  "runs.idle":
    "{n, plural, one {# run running but idle} other {# runs running but idle}}",
  "runs.oldest": "Oldest: “{name}”, {age}",
  "runs.running": "running",
  "runs.runningFor": "running {age}",
  "runs.idleItem": "idle",
  "runs.idleFor": "idle {n} min",
  "runs.action": "Show runs",
  "agents.over":
    "{n, plural, one {# agent hit its daily limit of requests} other {# agents hit their daily limit of requests}}",
  "agents.near":
    "{n, plural, one {# agent is close to its daily limit of requests} other {# agents are close to their daily limit of requests}}",
  "agents.secondary": "Answering their requests lets them go on",
  "twice.headline":
    "{n, plural, one {# change was asked more than once} other {# changes were asked more than once}}",
  "approve.headline": "You approve almost everything you are asked",
  "approve.secondary":
    "{pct}% of {n} answered. The review rules may be asking too much.",
  "approve.action": "Tune rules",
  "tidy.headline": "Some of the pod could be tidied up",
  "tidy.noRecords": "no records",
  "tidy.neverRan": "rule never ran",
  "tidy.action": "Show items",
  "types.headline": "Some built-in record types need a look",
  "console.headline": "Some pages of this console are failing to show",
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
  title: "Accueil",
  "description.member": "Ce que vos IA ont fait et ce qui vous attend.",
  "brief.title": "Le point du matin",
  "brief.hint": "De vos IA, {when}",
  "brief.empty":
    "Pas encore de point. Chaque matin, quelques lignes sur ce qui a été fait et ce qui vous attend arrivent ici.",
  "brief.failed": "Impossible de charger le point du matin.",
  "brief.history": "Voir ce qui a été décidé",
  "requests.title": "Demandes en attente",
  "requests.hint": "Acceptez ou refusez ce que vos IA veulent changer.",
  "requests.seeAll":
    "{n, plural, one {Voir la demande} other {Voir les # demandes}}",
  "requests.seeAllFloor": "Voir les {n}+ demandes",
  "requests.open": "Ouvrir les demandes",
  "requests.empty": "Rien ne vous attend.",
  "requests.failed": "Impossible de compter les demandes.",
  "needsYou.title": "À traiter",
  "needsYou.hint": "Le plus urgent d’abord",
  "needsYou.none": "Rien ne demande votre attention.",
  "needsYou.more":
    "{n, plural, one {+# autre, moins urgent} other {+# autres, moins urgents}}",
  "needsYou.passing":
    "{n, plural, one {# vérification réussie} other {# vérifications réussies}}",
  "health.unknown": "L’état du service est inconnu pour le moment.",
  "health.checked": "Vérifié {when}",
  "health.checkAgain": "Vérifier à nouveau",
  "failed.health": "Impossible de lancer les vérifications.",
  "failed.sync": "Impossible de charger l’état de la synchronisation.",
  "failed.updates": "Impossible de lire l’état des mises à jour.",
  "band.title": "Pour démarrer",
  "band.saved":
    "Votre configuration est enregistrée à l’étape {n} sur {of}. Les étapes suivantes ne sont pas encore dans la console.",
  "band.change": "Changer ce que Synap lance en premier",
  "band.failed": "Impossible de charger l’avancement de votre configuration.",
  offline:
    "Vous êtes hors ligne. Ceci réapparaîtra une fois la connexion revenue.",
  "access.title": "Mes espaces",
  "access.hint": "Les espaces où vous travaillez",
  "access.spaces.empty":
    "Vous n’êtes encore dans aucun espace. Un administrateur vous y ajoute.",
  "access.spaces.failed": "Impossible de charger vos espaces.",
  "access.spaces.showAll": "Voir les {n} espaces",
  "artifacts.title": "Fait pour vous",
  "artifacts.hint": "Ce que vos IA ont fait pour vous, le plus récent d’abord",
  "artifacts.empty":
    "Rien de fait pour vous récemment. Quand une de vos IA fait quelque chose pour vous, cela apparaît ici.",
  "artifacts.failed": "Impossible de charger ce que vos IA ont fait pour vous.",
  "artifacts.showAll": "Tout voir ({n})",
  "receipts.title": "Fait en votre nom",
  "receipts.hint": "Ce que les IA ont fait dans vos espaces, et qui l’a décidé",
  "receipts.empty":
    "Rien pour l’instant. Ce que les IA font dans vos espaces s’affiche ici une fois décidé.",
  "receipts.failed": "Impossible de charger ce que vos IA ont fait.",
  "receipts.all": "Tout voir dans l’Historique",
  "check.unknown": "Une vérification demande votre attention",
  "check.passed": "Une vérification réussie",
  "status.ok": "Tout va bien : rien ne demande votre attention.",
  "status.count":
    "{n, plural, one {# point demande votre attention.} other {# points demandent votre attention.}}",
  "age.underHour": "moins d’une heure",
  "age.hours": "{n} h",
  "age.days": "{n} jours",
  "open.page": "Ouvrir {page}",
  "backlog.headline":
    "{n, plural, one {# changement à examiner} other {# changements à examiner}}",
  "backlog.headlineOldest":
    "{n, plural, one {# changement à examiner} other {# changements à examiner}} · le plus ancien : {age}",
  "backlog.outside": "{n} autres des vôtres sont hors de vos espaces",
  "backlog.action": "Examiner",
  "tools.headline":
    "{n, plural, one {# outil installé est désactivé} other {# outils installés sont désactivés}}",
  "tools.secondary":
    "Rien ne peut les utiliser tant que vous ne les activez pas.",
  "tools.action": "Activer dans Outils",
  "flows.headline":
    "{n, plural, one {# flux en échec} other {# flux en échec}}",
  "flows.headlineWindow":
    "{n, plural, one {# flux en échec} other {# flux en échec}} sur les {days} derniers jours",
  "flows.worst": "« {name} » a échoué {n, plural, one {# fois} other {# fois}}",
  "flows.failedRuns":
    "{n, plural, one {# exécution en échec} other {# exécutions en échec}}",
  "flows.itemFailed": "{n, plural, one {# échec} other {# échecs}}",
  "flows.action": "Voir les flux",
  "runs.aged":
    "{n, plural, one {# exécution toujours en cours} other {# exécutions toujours en cours}}",
  "runs.agedAfter":
    "{n, plural, one {# exécution toujours en cours} other {# exécutions toujours en cours}} après {hours} h",
  "runs.agedIdle":
    "{n, plural, one {# exécution toujours en cours} other {# exécutions toujours en cours}}, {idle} autres inactives",
  "runs.agedAfterIdle":
    "{n, plural, one {# exécution toujours en cours} other {# exécutions toujours en cours}} après {hours} h, {idle} autres inactives",
  "runs.idle":
    "{n, plural, one {# exécution en cours mais inactive} other {# exécutions en cours mais inactives}}",
  "runs.oldest": "La plus ancienne : « {name} », {age}",
  "runs.running": "en cours",
  "runs.runningFor": "en cours depuis {age}",
  "runs.idleItem": "inactive",
  "runs.idleFor": "inactive depuis {n} min",
  "runs.action": "Voir les exécutions",
  "agents.over":
    "{n, plural, one {# agent a atteint sa limite quotidienne de demandes} other {# agents ont atteint leur limite quotidienne de demandes}}",
  "agents.near":
    "{n, plural, one {# agent approche de sa limite quotidienne de demandes} other {# agents approchent de leur limite quotidienne de demandes}}",
  "agents.secondary": "Répondre à leurs demandes leur permet de continuer",
  "twice.headline":
    "{n, plural, one {# changement a été demandé plusieurs fois} other {# changements ont été demandés plusieurs fois}}",
  "approve.headline": "Vous acceptez presque tout ce qu’on vous demande",
  "approve.secondary":
    "{pct} % de {n} réponses. Les règles de validation demandent peut-être trop souvent.",
  "approve.action": "Ajuster les règles",
  "tidy.headline": "Une partie du pod pourrait être rangée",
  "tidy.noRecords": "aucune fiche",
  "tidy.neverRan": "règle jamais exécutée",
  "tidy.action": "Voir les éléments",
  "types.headline": "Certains types de fiche intégrés sont à vérifier",
  "console.headline": "Certaines pages de cette console ne s’affichent pas",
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
export function homeT() {
  return createT(ambientCatalogLocale(), { en, fr });
}
