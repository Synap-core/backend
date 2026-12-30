/**
 * Pod health's words (`/health`) as catalogs (`@synap-core/types/i18n`):
 * English is the source and the type. DRAFT French ("vous"), awaiting the
 * founder's review. A disk's or a service's machine name is a token, worded
 * here when known and humanized otherwise.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  title: "Pod health",
  description:
    "What needs a look in this pod: its work, its reactions and its machine.",

  "analyze.run": "Analyze with AI",
  "analyze.more": "More ways to analyze",
  "analyze.again": "Analyze again",
  "analyze.scope.whole": "Analyze the whole pod",
  "analyze.scope.work": "Analyze its work only",
  "analyze.scope.reactions": "Analyze its reactions only",
  "analyze.reading": "Checking for an analysis",
  "analyze.failed": "Couldn’t check the analysis",
  "analyze.live": "Analyzing…",
  "analyze.openRun": "Open run",
  "analyze.review": "Review the pack",
  "analyze.blocked":
    "Nothing ran: the analysis needs skills that aren’t enabled yet",
  "analyze.blocked.skills": "Enable {skills} in Tools, then analyze again.",
  "analyze.proposed": "The analysis waits for review before it runs",
  "analyze.draft": "The analysis is a draft until you accept it",
  "analyze.notStarted": "The analysis didn’t start",
  "analyze.runFailed": "The analysis wasn’t started. Try again.",
  "analyze.open": "Open",

  "sections.label": "Work and reactions",
  "sections.frame": "Pod health sections",
  "sections.noBundle":
    "This pod has no renderers yet, so its health marks can’t be drawn.",
  "sections.noCell":
    "This pod’s renderers don’t draw health yet. They update on their own.",
  "sections.renderers": "Open renderers",

  "machine.title": "Machine",
  "machine.details.show": "Readings and what frees room",
  "machine.details.hide": "Hide readings",
  "read.failed": "Couldn’t read this pod’s health.",
  "read.unreadable": "The pod sent an answer this page can’t read.",
  updated: "Checked {when}",

  "state.ok": "All good",
  "state.okNoHost":
    "The database is fine. This pod’s host doesn’t report memory or disks yet.",
  "state.memory.warning": "Memory is running high since {time}",
  "state.memory.critical": "Memory is nearly full since {time}",
  "state.swap.warning": "The host is swapping since {time}",
  "state.swap.critical": "The host is swapping heavily since {time}",
  "state.memoryPressure.warning": "Memory pressure is high since {time}",
  "state.memoryPressure.critical":
    "The pod is stalling for lack of memory since {time}",
  "state.disk.warning": "{disk} is filling up since {time}",
  "state.disk.critical": "{disk} is nearly full since {time}",
  "state.disk.daysLeft":
    "{disk} will be full in about {days, plural, one {# day} other {# days}}",
  "state.postgresConnections.warning":
    "Database connections are running out since {time}",
  "state.postgresConnections.critical":
    "The database is nearly out of connections since {time}",
  "state.search.critical": "Search is down since {time}",
  "state.readings.stale": "The host stopped reporting its readings at {time}",
  "state.readings.unreadable": "The host’s readings can’t be read",
  "state.other.warning": "A resource is running high since {time}",
  "state.other.critical": "A resource is nearly exhausted since {time}",
  "state.more": "{n, plural, one {and # more alert} other {and # more alerts}}",

  "section.readings": "Readings",
  "section.readings.hint": "What the host and the database report now",
  "section.actions": "What frees room",
  "section.actions.hint": "Each one can be undone, or comes back by itself",
  "section.thresholds": "Thresholds",

  "reading.readings": "Host readings",
  "reading.memory": "Memory",
  "reading.swap": "Swap",
  "reading.memoryPressure": "Memory pressure",
  "reading.disk": "{disk}",
  "reading.postgresConnections": "Database connections",
  "reading.cpuPressure": "CPU pressure",
  "reading.ioPressure": "Disk wait",
  "reading.load": "Load",
  "reading.databaseSize": "Database size",
  "reading.eventLoop": "Request delay",
  "reading.backup": "Last backup",
  "reading.vaultKey": "Vault key",
  "reading.closedFiles": "Closed files in search",
  "reading.eventLog": "Event history",
  "reading.search": "Search",
  "reading.console": "Console",

  "disk.data": "The data disk",
  "disk.docker": "The apps disk",
  "disk.backups": "The backups disk",
  "disk.other": "The {label} disk",

  "mark.ok": "OK",
  "mark.warning": "Warning",
  "mark.critical": "Critical",
  "mark.unavailable": "Not measured",

  "value.percent": "{n}%",
  "unit.percent": "%",
  "row.valueDetail": "{value} · {detail}",
  "value.perCore": "{n} per core",

  "detail.memory": "{available} available of {total}",
  "detail.swap": "{total} in all",
  "detail.disk": "{free} free of {total}",
  "detail.disk.daysLeft":
    "{free} free of {total}, full in about {days, plural, one {# day} other {# days}} at its recent rate",
  "detail.postgres": "{used} of {max} connections",
  "detail.memoryPressure": "Time the pod waited on memory, last minute",
  "detail.cpuPressure": "Time work waited for the processor, last minute",
  "detail.ioPressure": "Time work waited for the disk, last minute",
  "detail.load": "{cores, plural, one {# core} other {# cores}}",
  "detail.eventLoop": "Slowest 1% of the server’s turns",
  "detail.backup.ok": "Backed up {when}",
  "detail.backup.stale": "Last backup {when}, older than a day",
  "detail.backup.failed": "The last backup, or a check of the data, failed",
  "detail.backup.never": "No backup yet",
  "detail.closedFiles":
    "{files, plural, one {People of a space may still find the title of # file that left it. They cannot open it.} other {People of a space may still find the titles of # files that left it. They cannot open them.}} The pod tries again every few minutes",
  "detail.eventLog":
    "{rows} events, {pct}% of the size at which to decide how long events are kept. Time to decide how long to keep them",
  "detail.vaultKey": "Missing: webhook signing secrets are kept in plain text",
  "detail.search.ready": "Answering",
  "detail.search.notReady": "Not answering. The host restarts it by itself",
  "detail.search.degraded":
    "Answering, but its index refuses some records ({collections}). The next update reindexes them",
  "detail.console.ok": "Answering",
  "detail.console.okErrors":
    "Answering. {n, plural, one {# page render} other {# page renders}} failed in the last minute, below the alert line",
  "detail.console.degraded":
    "Failing page renders: {n} in the last minute. Last error digest {digest}. The console keeps no message, only this digest",
  "detail.console.cannotTell":
    "Could not be read from the pod, so its state is not known. This is not a sign it is healthy",
  "detail.readings.fresh": "Last reading {when}",
  "detail.readings.stale": "Last reading {when}",
  "detail.readings.unreadable": "The readings file can’t be read",
  "detail.readings.absent": "This pod’s host doesn’t report its readings yet",

  "action.pause.title": "Pause what is running",
  "action.pause.body":
    "Pausing an automation, a worker or an agent frees memory and connections at once. Resume it the same way.",
  "action.pause.rules": "Open automations",
  "action.pause.agents": "Open agents",
  "action.buildCache.title": "Trim the build cache",
  "action.buildCache.body":
    "Frees up to {bytes}. Docker keeps 2 GB and rebuilds the rest when it needs it.",
  "action.buildCache.bodyUnknown":
    "Docker keeps 2 GB and rebuilds the rest when it needs it.",
  "action.buildCache.run": "Trim",
  "action.images.title": "Remove old release images",
  "action.images.body":
    "Frees up to {bytes}. Keeps the current and the previous release, so you can still roll back.",
  "action.images.bodyUnknown":
    "Keeps the current and the previous release, so you can still roll back.",
  "action.images.run": "Remove old images",
  "action.restart.title": "Restart a service",
  "action.restart.body":
    "Frees the memory a service holds. It is away for a few seconds and nothing stored is lost. The database is never restarted from here.",
  "action.restart.select": "Service",
  "action.restart.run": "Restart…",
  "action.readings.title": "Readings stopped",
  "action.readings.body":
    "The host writes its readings every 2 minutes, with its heal timer. It has stopped, so it no longer heals or updates the pod by itself, and nothing on this screen can restart it.",
  "action.readings.linked":
    "The host writes its readings every 2 minutes, with its heal timer. It has stopped, so it no longer heals or updates the pod by itself. Your Synap operator is notified automatically.",

  "confirm.restart.title": "Restart {service}?",
  "confirm.restart.body":
    "{service} stops and starts again. It is away for a few seconds; nothing stored is lost.",
  "confirm.restart.confirm": "Restart {service}",

  "result.pending": "Waiting for the host to take it",
  "result.done": "Done {when}",
  "result.doneFreed": "Done {when}, freed {bytes}",
  "result.refused": "The host refused it {when}",
  "result.failed": "It failed {when}",
  "result.unreadable": "The host’s last answer can’t be read",
  "result.notReady":
    "The host is getting ready; its answers show in a few minutes",

  "error.title": "Couldn’t ask the host",
  "error.busy": "Another request is still waiting for the host.",
  "error.unavailable": "This pod can’t send requests to its host yet.",
  "error.notReady":
    "The host is getting ready after an update. Try again in a few minutes.",
  "error.generic": "The request wasn’t sent. Try again.",

  "delivery.title": "Is the pod keeping up?",
  "delivery.onTime": "Everything that happened was handled on time",
  "delivery.waiting":
    "{n, plural, one {# event is waiting, for {age}} other {# events are waiting, the oldest for {age}}}",
  "delivery.waiting.over":
    "More than {n} events are waiting, the oldest for {age}",
  "delivery.gaveUp":
    "{n, plural, one {# event was given up on and won’t be tried again on its own} other {# events were given up on and won’t be tried again on their own}}",
  "delivery.unknown":
    "We couldn’t check whether everything was handled on time",
  "delivery.failed": "Couldn’t check whether everything was handled on time.",
  "delivery.older":
    "{n, plural, one {# older event was given up on} other {# older events were given up on}}",
  "delivery.retry": "Try again",
  "delivery.retry.done":
    "{n, plural, =0 {Nothing left to try again} one {# event is being tried again} other {# events are being tried again}}",
  "delivery.retry.failed": "Couldn’t try everything again",
  "delivery.mark.late": "Late",
  "delivery.mark.stuck": "Stuck",
  "delivery.mark.unknown": "Unknown",
  "delivery.details.show": "Show details",
  "delivery.details.hide": "Hide details",
  "delivery.lane.events": "Things that happened",
  "delivery.lane.status_changes": "Status changes",
  "delivery.lane.incoming": "Messages from other services",
  "delivery.lane.follow_ups": "Automatic follow-ups",
  "delivery.lane.clear": "Nothing waiting",
  "delivery.lane.unread": "Couldn’t check",
  "delivery.lane.waiting": "{n} waiting, the oldest for {age}",
  "delivery.lane.retrying":
    "{n, plural, one {# failed and will be tried again} other {# failed and will be tried again}}",
  "delivery.lane.gaveUp": "{n} given up on, the last {when}",
  "delivery.lane.gaveUpType": "{n} given up on, the last {when}: {type}",
  "holdResume.title": "The old check of paused work",
  "holdResume.hint":
    "Before Waits, a check every few minutes resumed paused work. Once no paused thing has lacked a Wait for {days, plural, one {# day} other {# days}}, it can stop.",
  "holdResume.failed": "Couldn’t read this setting.",
  "holdResume.aria": "Keep the old check of paused work running",
  "holdResume.on": "On",
  "holdResume.asked":
    "You asked to switch it off. It stays on until the pod’s own check passes.",
  "holdResume.off": "Off",
  "holdResume.why.not_asked": "You haven’t asked to switch it off.",
  "holdResume.why.too_young":
    "The pod hasn’t counted paused work without a Wait for {days, plural, one {# day} other {# days}} yet.",
  "holdResume.why.gap":
    "A daily count was missed in the last {days, plural, one {# day} other {# days}}, and a missing count is not a clean one.",
  "holdResume.why.not_zero":
    "Some paused work lacked a Wait in the last {days, plural, one {# day} other {# days}}.",
  "holdResume.why.clean":
    "No paused work lacked a Wait for {days, plural, one {# day} other {# days}}.",
  "holdResume.switchedOff": "Asked to switch the old check off",
  "holdResume.switchedOn": "The old check stays on",
  "holdResume.notChanged": "Couldn’t change this setting",
  "needsYou.title": "Needs-you projection",
  "needsYou.hint":
    "Keeps needs-you in one table and compares it with today’s read; nothing reads the table yet.",
  "needsYou.failed": "Couldn’t read this setting.",
  "needsYou.on": "On",
  "needsYou.off": "Off",
  "needsYou.lastRun":
    "Last comparison {time}: {count, plural, =0 {no differences} one {# difference} other {# differences}}.",
  "needsYou.notChanged": "Couldn’t change this setting",
  "thresholds.show": "Change thresholds",
  "thresholds.hide": "Hide thresholds",
  "thresholds.hint":
    "An alert needs 3 readings in a row (about 5 minutes) and clears 5 points below its line.",
  "thresholds.disks": "Disks",
  "thresholds.warn": "Warn at",
  "thresholds.critical": "Critical at",
  "thresholds.diskNote":
    "A disk with under 5 GB free is critical, whatever its percentage. It also warns under 10 GB free, and when its last two weeks’ growth would fill it within 30 days (critical within 7).",
  "thresholds.save": "Save thresholds",
  "thresholds.saved": "Thresholds saved",
  "thresholds.failed": "The thresholds weren’t saved. Try again.",
  "problem.not_a_number": "Enter a number.",
  "problem.out_of_range": "Use a number from 1 to 100.",
  "problem.warn_not_below_critical": "Warn must be below critical.",

  "service.backend": "API",
  "service.realtime": "Realtime",
  "service.pod-admin": "Pod admin",
  "service.typesense": "Search",
  "service.browserless": "Web reader",
  "service.page-render": "Page pictures",
  "service.rsshub": "Feeds",
} as const;

export const fr: Catalog<typeof en> = {
  title: "Santé du pod",
  description:
    "Ce qui demande un coup d’œil dans ce pod : son travail, ses réactions et sa machine.",

  "analyze.run": "Analyser avec l’IA",
  "analyze.more": "Autres analyses",
  "analyze.again": "Analyser à nouveau",
  "analyze.scope.whole": "Analyser tout le pod",
  "analyze.scope.work": "Analyser seulement son travail",
  "analyze.scope.reactions": "Analyser seulement ses réactions",
  "analyze.reading": "Recherche d’une analyse",
  "analyze.failed": "Impossible de vérifier l’analyse",
  "analyze.live": "Analyse en cours…",
  "analyze.openRun": "Ouvrir l’exécution",
  "analyze.review": "Examiner le lot",
  "analyze.blocked":
    "Rien n’a été lancé : l’analyse a besoin de compétences qui ne sont pas encore activées",
  "analyze.blocked.skills":
    "Activez {skills} dans Outils, puis relancez l’analyse.",
  "analyze.proposed": "L’analyse attend d’être examinée avant de démarrer",
  "analyze.draft": "L’analyse est un brouillon jusqu’à ce que vous l’acceptiez",
  "analyze.notStarted": "L’analyse n’a pas démarré",
  "analyze.runFailed": "L’analyse n’a pas été lancée. Réessayez.",
  "analyze.open": "Ouvrir",

  "sections.label": "Travail et réactions",
  "sections.frame": "Sections de santé du pod",
  "sections.noBundle":
    "Ce pod n’a pas encore de moteurs de rendu : ses marques de santé ne peuvent pas être dessinées.",
  "sections.noCell":
    "Les moteurs de rendu de ce pod ne dessinent pas encore la santé. Ils se mettent à jour d’eux-mêmes.",
  "sections.renderers": "Ouvrir les moteurs de rendu",

  "machine.title": "Machine",
  "machine.details.show": "Mesures et ce qui libère de la place",
  "machine.details.hide": "Masquer les mesures",
  "read.failed": "Impossible de lire la santé de ce pod.",
  "read.unreadable":
    "Le pod a envoyé une réponse que cette page ne sait pas lire.",
  updated: "Vérifié {when}",

  "state.ok": "Tout va bien",
  "state.okNoHost":
    "La base de données va bien. L’hôte de ce pod ne transmet pas encore la mémoire ni les disques.",
  "state.memory.warning": "La mémoire est élevée depuis {time}",
  "state.memory.critical": "La mémoire est presque pleine depuis {time}",
  "state.swap.warning": "L’hôte utilise le swap depuis {time}",
  "state.swap.critical": "L’hôte utilise fortement le swap depuis {time}",
  "state.memoryPressure.warning":
    "La pression mémoire est élevée depuis {time}",
  "state.memoryPressure.critical":
    "Le pod est ralenti faute de mémoire depuis {time}",
  "state.disk.warning": "{disk} se remplit depuis {time}",
  "state.disk.critical": "{disk} est presque plein depuis {time}",
  "state.disk.daysLeft":
    "{disk} sera plein dans environ {days, plural, one {# jour} other {# jours}}",
  "state.postgresConnections.warning":
    "Les connexions à la base de données s’épuisent depuis {time}",
  "state.postgresConnections.critical":
    "La base de données n’a presque plus de connexions depuis {time}",
  "state.search.critical": "La recherche est en panne depuis {time}",
  "state.readings.stale": "L’hôte a cessé d’envoyer ses mesures à {time}",
  "state.readings.unreadable": "Les mesures de l’hôte sont illisibles",
  "state.other.warning": "Une ressource est élevée depuis {time}",
  "state.other.critical": "Une ressource est presque épuisée depuis {time}",
  "state.more":
    "{n, plural, one {et # autre alerte} other {et # autres alertes}}",

  "section.readings": "Mesures",
  "section.readings.hint":
    "Ce que l’hôte et la base de données indiquent maintenant",
  "section.actions": "Ce qui libère de la place",
  "section.actions.hint":
    "Chaque action peut être annulée, ou se rétablit d’elle-même",
  "section.thresholds": "Seuils",

  "reading.readings": "Mesures de l’hôte",
  "reading.memory": "Mémoire",
  "reading.swap": "Swap",
  "reading.memoryPressure": "Pression mémoire",
  "reading.disk": "{disk}",
  "reading.postgresConnections": "Connexions à la base de données",
  "reading.cpuPressure": "Pression processeur",
  "reading.ioPressure": "Attente disque",
  "reading.load": "Charge",
  "reading.databaseSize": "Taille de la base de données",
  "reading.eventLoop": "Délai des requêtes",
  "reading.backup": "Dernière sauvegarde",
  "reading.vaultKey": "Clé du coffre",
  "reading.closedFiles": "Fichiers fermés dans la recherche",
  "reading.eventLog": "Historique des événements",
  "reading.search": "Recherche",
  "reading.console": "Console",

  "disk.data": "Le disque des données",
  "disk.docker": "Le disque des applications",
  "disk.backups": "Le disque des sauvegardes",
  "disk.other": "Le disque {label}",

  "mark.ok": "OK",
  "mark.warning": "Attention",
  "mark.critical": "Critique",
  "mark.unavailable": "Non mesuré",

  "value.percent": "{n}\u00a0%",
  "unit.percent": "%",
  "row.valueDetail": "{value} · {detail}",
  "value.perCore": "{n} par cœur",

  "detail.memory": "{available} disponibles sur {total}",
  "detail.swap": "{total} au total",
  "detail.disk": "{free} libres sur {total}",
  "detail.disk.daysLeft":
    "{free} libres sur {total}, plein dans environ {days, plural, one {# jour} other {# jours}} au rythme récent",
  "detail.postgres": "{used} connexions sur {max}",
  "detail.memoryPressure":
    "Temps d’attente du pod sur la mémoire, dernière minute",
  "detail.cpuPressure": "Temps d’attente du processeur, dernière minute",
  "detail.ioPressure": "Temps d’attente du disque, dernière minute",
  "detail.load": "{cores, plural, one {# cœur} other {# cœurs}}",
  "detail.eventLoop": "Le 1\u00a0% des tours les plus lents du serveur",
  "detail.backup.ok": "Sauvegardé {when}",
  "detail.backup.stale": "Dernière sauvegarde {when}, il y a plus d’un jour",
  "detail.backup.failed":
    "La dernière sauvegarde, ou une vérification des données, a échoué",
  "detail.backup.never": "Aucune sauvegarde pour l’instant",
  "detail.closedFiles":
    "{files, plural, one {Les personnes d’un espace peuvent encore trouver le titre de # fichier qui en est sorti. Elles ne peuvent pas l’ouvrir.} other {Les personnes d’un espace peuvent encore trouver les titres de # fichiers qui en sont sortis. Elles ne peuvent pas les ouvrir.}} Le pod réessaie toutes les quelques minutes",
  "detail.eventLog":
    "{rows} événements, {pct} % de la taille à laquelle décider combien de temps les garder. Il est temps de décider",
  "detail.vaultKey":
    "Absente : les secrets de signature des webhooks restent en clair",
  "detail.search.ready": "Répond",
  "detail.search.notReady": "Ne répond pas. L’hôte la redémarre de lui-même",
  "detail.search.degraded":
    "Répond, mais son index refuse certains éléments ({collections}). La prochaine mise à jour les réindexe",
  "detail.console.ok": "Répond",
  "detail.console.okErrors":
    "Répond. {n, plural, one {# affichage de page a échoué} other {# affichages de page ont échoué}} dans la dernière minute, sous le seuil d’alerte",
  "detail.console.degraded":
    "Des affichages de page échouent : {n} dans la dernière minute. Dernière empreinte d’erreur {digest}. La console ne garde aucun message, seulement cette empreinte",
  "detail.console.cannotTell":
    "Illisible depuis le pod : son état n’est pas connu. Ce n’est pas un signe qu’elle va bien",
  "detail.readings.fresh": "Dernière mesure {when}",
  "detail.readings.stale": "Dernière mesure {when}",
  "detail.readings.unreadable": "Le fichier des mesures est illisible",
  "detail.readings.absent":
    "L’hôte de ce pod ne transmet pas encore ses mesures",

  "action.pause.title": "Mettre en pause ce qui tourne",
  "action.pause.body":
    "Mettre en pause une automatisation, un worker ou un agent libère aussitôt mémoire et connexions. Vous la reprenez de la même façon.",
  "action.pause.rules": "Ouvrir les automatisations",
  "action.pause.agents": "Ouvrir les agents",
  "action.buildCache.title": "Réduire le cache de build",
  "action.buildCache.body":
    "Libère jusqu’à {bytes}. Docker en garde 2 Go et reconstruit le reste quand il en a besoin.",
  "action.buildCache.bodyUnknown":
    "Docker en garde 2 Go et reconstruit le reste quand il en a besoin.",
  "action.buildCache.run": "Réduire",
  "action.images.title": "Supprimer les anciennes images de version",
  "action.images.body":
    "Libère jusqu’à {bytes}. Garde la version actuelle et la précédente : vous pouvez toujours revenir en arrière.",
  "action.images.bodyUnknown":
    "Garde la version actuelle et la précédente : vous pouvez toujours revenir en arrière.",
  "action.images.run": "Supprimer les anciennes images",
  "action.restart.title": "Redémarrer un service",
  "action.restart.body":
    "Libère la mémoire qu’un service occupe. Il est absent quelques secondes et rien de ce qui est stocké n’est perdu. La base de données n’est jamais redémarrée d’ici.",
  "action.restart.select": "Service",
  "action.restart.run": "Redémarrer…",
  "action.readings.title": "Mesures interrompues",
  "action.readings.body":
    "L’hôte écrit ses mesures toutes les 2 minutes, avec son minuteur de réparation. Il s’est arrêté : il ne répare ni ne met plus à jour le pod de lui-même, et rien sur cet écran ne peut le relancer.",
  "action.readings.linked":
    "L’hôte écrit ses mesures toutes les 2 minutes, avec son minuteur de réparation. Il s’est arrêté : il ne répare ni ne met plus à jour le pod de lui-même. Votre opérateur Synap est prévenu automatiquement.",

  "confirm.restart.title": "Redémarrer {service} ?",
  "confirm.restart.body":
    "{service} s’arrête et redémarre. Il est absent quelques secondes ; rien de ce qui est stocké n’est perdu.",
  "confirm.restart.confirm": "Redémarrer {service}",

  "result.pending": "En attente de l’hôte",
  "result.done": "Fait {when}",
  "result.doneFreed": "Fait {when}, {bytes} libérés",
  "result.refused": "L’hôte l’a refusé {when}",
  "result.failed": "Échec {when}",
  "result.unreadable": "La dernière réponse de l’hôte est illisible",
  "result.notReady":
    "L’hôte se prépare ; ses réponses s’affichent dans quelques minutes",

  "error.title": "Impossible de demander à l’hôte",
  "error.busy": "Une autre demande attend encore l’hôte.",
  "error.unavailable":
    "Ce pod ne peut pas encore envoyer de demandes à son hôte.",
  "error.notReady":
    "L’hôte se prépare après une mise à jour. Réessayez dans quelques minutes.",
  "error.generic": "La demande n’a pas été envoyée. Réessayez.",

  "delivery.title": "Le pod suit-il le rythme ?",
  "delivery.onTime": "Tout ce qui s’est passé a été traité à temps",
  "delivery.waiting":
    "{n, plural, one {# événement attend depuis {age}} other {# événements attendent, le plus ancien depuis {age}}}",
  "delivery.waiting.over":
    "Plus de {n} événements attendent, le plus ancien depuis {age}",
  "delivery.gaveUp":
    "{n, plural, one {# événement a été abandonné et ne sera pas réessayé automatiquement} other {# événements ont été abandonnés et ne seront pas réessayés automatiquement}}",
  "delivery.unknown": "Impossible de vérifier que tout a été traité à temps",
  "delivery.failed": "Impossible de vérifier que tout a été traité à temps.",
  "delivery.older":
    "{n, plural, one {# événement plus ancien a été abandonné} other {# événements plus anciens ont été abandonnés}}",
  "delivery.retry": "Réessayer",
  "delivery.retry.done":
    "{n, plural, =0 {Plus rien à réessayer} one {# événement est en cours de nouvel essai} other {# événements sont en cours de nouvel essai}}",
  "delivery.retry.failed": "Impossible de tout réessayer",
  "delivery.mark.late": "En retard",
  "delivery.mark.stuck": "Bloqué",
  "delivery.mark.unknown": "Inconnu",
  "delivery.details.show": "Voir le détail",
  "delivery.details.hide": "Masquer le détail",
  "delivery.lane.events": "Ce qui s’est passé",
  "delivery.lane.status_changes": "Changements d’état",
  "delivery.lane.incoming": "Messages d’autres services",
  "delivery.lane.follow_ups": "Suites automatiques",
  "delivery.lane.clear": "Rien en attente",
  "delivery.lane.unread": "Vérification impossible",
  "delivery.lane.waiting": "En attente : {n}, le plus ancien depuis {age}",
  "delivery.lane.retrying":
    "{n, plural, one {# a échoué et sera réessayé} other {# ont échoué et seront réessayés}}",
  "delivery.lane.gaveUp": "Abandonnés : {n}, le dernier {when}",
  "delivery.lane.gaveUpType": "Abandonnés : {n}, le dernier {when} : {type}",
  "holdResume.title": "L’ancienne vérification du travail en pause",
  "holdResume.hint":
    "Avant les Attentes, une vérification toutes les quelques minutes reprenait le travail en pause. Quand plus rien en pause n’a manqué d’Attente pendant {days, plural, one {# jour} other {# jours}}, elle peut s’arrêter.",
  "holdResume.failed": "Impossible de lire ce réglage.",
  "holdResume.aria": "Garder l’ancienne vérification du travail en pause",
  "holdResume.on": "Activée",
  "holdResume.asked":
    "Vous avez demandé de l’arrêter. Elle reste active tant que la vérification du pod ne passe pas.",
  "holdResume.off": "Arrêtée",
  "holdResume.why.not_asked": "Vous n’avez pas demandé de l’arrêter.",
  "holdResume.why.too_young":
    "Le pod n’a pas encore compté le travail en pause sans Attente pendant {days, plural, one {# jour} other {# jours}}.",
  "holdResume.why.gap":
    "Un comptage quotidien a manqué au cours {days, plural, one {du dernier jour} other {des # derniers jours}}, et un comptage manquant n’est pas un comptage propre.",
  "holdResume.why.not_zero":
    "Du travail en pause a manqué d’Attente au cours {days, plural, one {du dernier jour} other {des # derniers jours}}.",
  "holdResume.why.clean":
    "Aucun travail en pause n’a manqué d’Attente pendant {days, plural, one {# jour} other {# jours}}.",
  "holdResume.switchedOff": "Arrêt de l’ancienne vérification demandé",
  "holdResume.switchedOn": "L’ancienne vérification reste active",
  "holdResume.notChanged": "Impossible de modifier ce réglage",
  "needsYou.title": "Projection de « Pour vous »",
  "needsYou.hint":
    "Garde ce qui vous attend dans une seule table et la compare à la lecture actuelle ; rien ne lit encore la table.",
  "needsYou.failed": "Impossible de lire ce réglage.",
  "needsYou.on": "Activée",
  "needsYou.off": "Arrêtée",
  "needsYou.lastRun":
    "Dernière comparaison {time} : {count, plural, =0 {aucune différence} one {# différence} other {# différences}}.",
  "needsYou.notChanged": "Impossible de modifier ce réglage",
  "thresholds.show": "Modifier les seuils",
  "thresholds.hide": "Masquer les seuils",
  "thresholds.hint":
    "Une alerte demande 3 mesures de suite (environ 5 minutes) et se lève 5 points sous son seuil.",
  "thresholds.disks": "Disques",
  "thresholds.warn": "Alerte à",
  "thresholds.critical": "Critique à",
  "thresholds.diskNote":
    "Un disque avec moins de 5 Go libres est critique, quel que soit son pourcentage. Il alerte aussi sous 10 Go libres, et quand sa croissance des deux dernières semaines le remplirait en moins de 30 jours (critique sous 7).",
  "thresholds.save": "Enregistrer les seuils",
  "thresholds.saved": "Seuils enregistrés",
  "thresholds.failed": "Les seuils n’ont pas été enregistrés. Réessayez.",
  "problem.not_a_number": "Saisissez un nombre.",
  "problem.out_of_range": "Utilisez un nombre de 1 à 100.",
  "problem.warn_not_below_critical":
    "L’alerte doit être inférieure au seuil critique.",

  "service.backend": "API",
  "service.realtime": "Temps réel",
  "service.pod-admin": "Administration du pod",
  "service.typesense": "Recherche",
  "service.browserless": "Lecteur web",
  "service.page-render": "Aperçus des pages",
  "service.rsshub": "Flux",
};

export const HEALTH_CATALOGS = { en, fr };
