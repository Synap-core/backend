/**
 * The computer page's words for "What agents on this computer may do"
 * (plan 07ecf0be item 1), as catalogs (`@synap-core/types/i18n`): English is
 * the source and the type. The mode names and their one-sentence lines come
 * from `AGENT_WRITE_MODE_CHOICES` (@synap-core/types/agents), never from here.
 * DRAFT French ("vous"), awaiting the founder's review.
 */
import {
  ambientCatalogLocale,
  createT,
  type Catalog,
} from "@synap-core/types/i18n";

export const en = {
  "writes.title": "What agents on this computer may do",
  "writes.ceiling":
    "Every agent on {computer} does at most this, whatever its own setting allows.",
  "writes.whoMay":
    "Only the person who connected this computer, or a pod admin, can change this.",
  "writes.loadFailed": "Couldn’t load what agents on it may do.",
  "writes.held":
    "{n, plural, one {# agent on it asks more because of this computer.} other {# agents on it ask more because of this computer.}}",
  "writes.confirm.title": "Set {computer} to {mode}?",
  "writes.confirm.changes":
    "{n, plural, =0 {No agent on it changes now.} one {This changes how # of its agents’ changes land.} other {This changes how # of its agents’ changes land.}} Agents added to it later follow it too.",
  "writes.confirm.uncounted":
    "Couldn’t read every agent on it, so the number it changes is not known. Agents added to it later follow it too.",
  "writes.confirm.counting":
    "Still reading its agents. Agents added to it later follow it too.",
  "writes.confirm.action": "Change it",
  "writes.saved": "{computer}: {mode}",
  "writes.failed": "Couldn’t change this",
  "writes.failedHint": "Nothing changed. Try again.",
  "agent.mode.computer": "{mode}, inherited from this computer",
  "agent.mode.agent": "{mode}, set on the agent",
  "agent.mode.podDefault": "{mode}, the pod default",
  "agent.mode.failed": "Couldn’t read how its writes land",
  "rules.show": "Show the rules",
  "rules.hide": "Hide the rules",
  "rules.loadFailed": "Couldn’t load the rules.",
  "rules.none": "No rule names this computer or its agents.",
  "rules.source.computer": "This computer",
  "rules.source.allComputers": "All computers",
  "rules.source.agent": "{name}",
  "rules.source.agentClass": "Every {service} agent",
  "rules.source.pod": "Pod default",
  "rules.count": "{n, plural, one {# rule} other {# rules}}",
  "rules.inSpace": "{what} · in {space}",
  "rules.inAnySpace": "{what} · in a space",
  "rules.showAll": "Show all {n}",
  "rules.target.reversible": "Everything that can be undone",
  "rules.target.ownOrganise": "Tidying its own new work",
  "rules.target.everything": "Everything",
  "list.key": "Key",
  "list.showThem": "Show them",
  "list.loadFailed": "Couldn’t load computers.",
  "list.empty":
    "A computer appears here once it is connected. To add one, run this once on it: it connects it and sets it up to start its agents.",
  "list.moreAgents": "{n, plural, one {# more agent} other {# more agents}}",
  "model.runsAgents": "Runs {n, plural, one {# agent} other {# agents}}",
  "model.roster":
    "{agents, plural, one {# agent} other {# agents}} on {computers, plural, one {# computer} other {# computers}}",
  "model.expired":
    "{n, plural, one {One computer's key has expired} other {# computers' keys have expired}}",
  "model.expiredReconnect":
    "{n, plural, one {Its agents can't reach the pod until it has a fresh key. Run this on that computer:} other {Their agents can't reach the pod until each has a fresh key. Run this on each of those computers:}}",
  "model.seedsRevoked":
    "{n, plural, one {# approval it had inherited from its agent was taken back.} other {# approvals it had inherited from its agent were taken back.}}",
  "obj.rename": "Rename",
  "obj.lifetime": "Change key lifetime",
  "obj.revokingWaiting":
    "Revoking {name} is waiting for review. Nothing has been revoked yet.",
  "obj.belongsUnset": "Not set yet. Choose one.",
  "obj.agentsTitle": "Agents on this computer",
  "obj.showAllAgents": "Show all {n} agents",
  "obj.runningFailed": "What its agents are running couldn’t be read.",
  "takes.title": "Work it takes",
  "takes.all": "{computer} takes every kind of work.",
  "takes.one": "{computer} takes {work} only.",
  "takes.none": "{computer} takes no work.",
  "takes.change": "Change",
  "takes.choice.all": "All work",
  "takes.savedAll": "{computer} takes every kind of work again",
  "takes.savedOne": "{computer} now takes {work} only",
  "takes.proposed": "Waiting for review. Nothing changed yet.",
  "takes.failed": "Couldn’t change what it takes",
  "start.title": "Starts its agents",
  "start.switch": "Let {computer} start its agents",
  "start.mark.ready": "Ready",
  "start.mark.off": "Off",
  "start.mark.notRunning": "Not running",
  "start.mark.notSetUp": "Not set up",
  "start.mark.outdated": "Synap out of date",
  "start.outdated":
    "{computer} can’t start its agents until Synap on it is updated: see “Synap on this computer” above.",
  "start.ready": "{computer} starts its agents when work is handed to them.",
  "start.notRunning":
    "{computer} can’t start agents right now. Check it on {computer}:",
  "setup.title": "Set up this computer",
  "setup.run": "Run this once on {computer}:",
  "setup.ran": "Set up on {computer}",
  "setup.allowLine":
    "It starts them when work is handed to them, with no terminal open.",
  "setup.allowed": "Allowed to start its agents",
  "add.button": "Add agent",
  "add.menu": "Add an agent to {computer}",
  "add.loadFailed": "Couldn’t load the agents you can add.",
  "add.none": "Every agent the pod has is already on {computer}.",
  "add.more": "Get more agents",
  "add.move": "Move {agent} here",
  "add.moveWhy": "It is not on any computer yet: move it here from its page.",
  "add.installsFirst": "Turn on “{setting}” first",
  "add.installsWhy": "{computer} picks up a new agent through it.",
  "add.waiting": "Waiting for {computer}…",
  "add.waitingOffline":
    "Waiting for {computer}: it isn’t answering, so nothing picks it up yet.",
  "add.details": "Details",
  "add.failed": "Couldn’t add it on {computer}",
  "add.notAdded": "Not added",
  "add.retry": "Try again",
  "filter.all": "All",
  "filter.active": "Working",
  "filter.expiring": "Expiring",
  "filter.expired": "Expired",
  "filter.revoked": "Revoked",
  "add.refusedTitle": "Couldn’t add {agent}",
  "add.anAgent": "an agent",
  "add.fix.installs": "Open its settings",
  "add.fix.agents": "Open Agents",
  "add.refused.notSignedIn": "Only a person signed in can add an agent.",
  "add.refused.installsOff":
    "{computer} doesn’t install from the pod yet. Turn on “{setting}” in its settings, then add it again.",
  "add.refused.severalUsers":
    "{computer} has several users. Add {agent} on {computer} itself, from the user it is for.",
  "add.refused.noTemplate": "{agent} is no longer installed on the pod.",
  "add.refused.alreadyHere": "{agent} is already on {computer}.",
  "add.refused.otherTemplate":
    "{agent} is already on {computer}, from another template.",
  "add.refused.onNoComputer":
    "You already have {agent}, not on any computer. Move it onto {computer} from its page instead.",
  "start.note.linux":
    "It stops when you log out. To keep it running on a server, run this once:",
  "start.note.noService":
    "On {os}, it can’t start on its own: keep this running (a service manager can start it at boot).",
  "start.note.unknownOs":
    "Keep this running (a service manager can start it at boot).",
  "scripts.switch": "Run scripts here",
  "installs.switch": "Install from the pod here",
  "installs.repair": "Repair",
  "change.proposed": "Waiting for review. Nothing changed yet.",
  "change.failed": "Couldn’t change this",
  "obj.setUp": "Set it up",
  "obj.reconnect": "Reconnect",
  "obj.more": "More for {computer}",
  "tab.overview": "Overview",
  "tab.agents": "Agents ({n})",
  "tab.settings": "Settings",
  "tab.activity": "Activity",
  "obj.check": "Check it",
  "obj.repairInstalls": "Repair installs",
  "fact.hostname": "Hostname",
  "fact.platform": "Platform",
  "fact.owner": "Owner",
  "fact.whose": "Whose it is",
  "fact.created": "Created",
  "fact.keyLifetime": "Key lifetime",
  "agents.none":
    "No agent runs on it. Agents set up with this computer appear here.",
  "scripts.title": "Runs scripts",
  "scripts.on":
    "{computer} picks up the scripts {who, select, you {you approve} named {{owner} approves} other {its owner approves}} and runs each one in a fresh box, with no access to the pod. Their logs and files come back on the run.",
  "scripts.off":
    "Let {computer} run the scripts {who, select, you {you approve} named {{owner} approves} other {its owner approves}} (Python or Node with packages), each in a fresh box with no access to the pod.",
  "installs.title": "Installs from the pod",
  "installs.on":
    "{computer} installs, updates and removes the tools {who, select, you {you approve} named {{owner} approves} other {its owner approves}} for it.",
  "installs.off":
    "Let {computer} install, update and remove the tools {who, select, you {you approve} named {{owner} approves} other {its owner approves}} for it.",
  "installs.keyMissing":
    "The switch is on, but {computer}’s key does not have the permission to install yet, so its installs wait. Repair gives it the permission again; if they still wait, reconnect {computer}.",
  "installs.keyRefused":
    "{computer}’s worker was refused at {at} with key …{hint}: that key does not have the permission to install. Repair gives the computer’s keys the permission; if it is refused again, reconnect it with this command:",
  "installs.keyRefusedNoHint":
    "{computer}’s worker was refused at {at} with a key that does not have the permission to install. Repair gives the computer’s keys the permission; if it is refused again, reconnect it with this command:",
  "update.title": "Synap on this computer",
  "update.mark.needed": "Update needed (has {current}, needs {minimum})",
  "update.mark.neededUnknown": "Update needed (needs {minimum})",
  "update.mark.updating": "Updating",
  "update.mark.didNotTake": "The update did not take",
  "update.needed":
    "{computer} runs a Synap too old for this pod: its agents can’t start until it is updated.",
  "update.neededAuto":
    "{computer} runs a Synap too old for this pod. It updates itself once nothing is running on it, or update it now.",
  "update.neededOther":
    "{computer} runs a Synap too old for this pod: its agents can’t start until it is updated. Only {who, select, named {{owner}} other {its owner}} can update it from this page; on {computer}, run:",
  "update.neededByHand":
    "{computer} runs a Synap too old for this pod: its agents can’t start until it is updated. Run this on it:",
  "update.neededInstallsOff":
    "{computer} runs a Synap too old for this pod: its agents can’t start until it is updated. Run this on it, or turn on “Installs from the pod” in its settings to update it from here:",
  "update.updating":
    "{computer} installs the new Synap once its running work ends (30 minutes at most), then restarts. This clears once it answers with the new version.",
  "update.didNotTake":
    "{computer} still runs the old Synap after the update was sent. Run this on it:",
  "update.said": "What it said: {error}",
  "update.now": "Update now",
  "update.retry": "Try again",
  "autoUpdate.title": "Updates",
  "autoUpdate.switch": "Update Synap on {computer} automatically",
  "autoUpdate.on":
    "When this pod needs a newer Synap, {computer} installs it and restarts by itself.",
  "autoUpdate.off":
    "When this pod needs a newer Synap, {computer} waits to be updated from this page.",
  "trusted.title": "Trusted folders",
  "trusted.default":
    "Agents on {computer} trust the folder their work starts in and its work folder. Anywhere else, a run ignores the folder’s own settings.",
  "trusted.some":
    "Agents on {computer} trust the folder their work starts in, its work folder, and these folders too. Anywhere else, a run ignores the folder’s own settings.",
  "trusted.change": "Change",
  "trusted.modal.title": "Trusted folders on {computer}",
  "trusted.modal.intro":
    "Code in a trusted folder’s settings runs with your sign-in when an agent works there. Trust only folders whose content you wrote or checked.",
  "trusted.modal.label": "Also trust these folders, one per line",
  "trusted.modal.hint":
    "A full path, starting with / or ~/, never the whole disk or a home folder itself",
  "trusted.modal.invalid":
    "{n, plural, one {This line is not a folder that can be trusted: {lines}} other {These lines are not folders that can be trusted: {lines}}}",
  "trusted.modal.tooMany": "At most {max} folders.",
  "trusted.modal.save": "Save",
  "trusted.saved": "Trusted folders saved",
  "whose.title": "Whose computer it is",
  "keys.title": "Keys on this computer",
  "keys.count": "{n, plural, one {# key} other {# keys}}",
  "keys.none": "It holds no key.",
  "keys.own": "Computer key",
  "keys.expires": "expires {date}",
  "keys.noExpiry": "no expiry",
  "reconnect.title": "Reconnect or rotate keys",
  "reconnect.titleRevoked": "Connect it again",
  "reconnect.revoked":
    "Run this on {computer} to connect it again. You approve it in the browser.",
  "reconnect.rotate":
    "Run this on {computer} to replace its keys. Its agents keep running; the old keys stop working once the new ones are in use.",
  "reconnect.lifetime":
    "{n, plural, one {New keys last # day.} other {New keys last # days.}}",
  "revoke.label": "Revoke this computer",
  "revoke.confirm": "Revoke computer",
  "revoke.impact":
    "{keys, plural, =0 {{computer} holds no live key, so nothing stops working now,} one {Every key on {computer} stops working now (# live, its own and its agents’),} other {Every key on {computer} stops working now (# live, its own and its agents’),}} and {agents, plural, =0 {no agent on it is connected.} one {# agent running on it is disconnected.} other {# agents running on it are disconnected.}}",
  "revoke.stays":
    "The computer and its agents stay listed with their history. Running this on it connects it again:",
  "revoke.review":
    "If revoking needs a review on this pod, it waits for one and nothing is revoked until it is approved.",
  "revoke.proposed": "Sent for review",
  "revoke.proposedHint": "Nothing is revoked until it is approved.",
  "revoke.done": "Computer revoked",
  "revoke.doneKeys":
    "{n, plural, one {# key stopped working.} other {# keys stopped working.}}",
  "revoke.failed": "Couldn’t revoke this computer",
  "revoke.line.nothing": "Nothing on it can reach the pod now.",
  "revoke.line.keys":
    "{keys, plural, one {Revokes # key.} other {Revokes # keys.}}",
  "revoke.line.keysAgents":
    "{keys, plural, one {Revokes # key} other {Revokes # keys}} and {agents, plural, one {disconnects # agent.} other {disconnects # agents.}}",
} as const;

export const fr: Catalog<typeof en> = {
  "writes.title": "Ce que les agents de cet ordinateur peuvent faire",
  "writes.ceiling":
    "Chaque agent de {computer} fait au plus ceci, quel que soit son propre réglage.",
  "writes.whoMay":
    "Seule la personne qui a connecté cet ordinateur, ou un administrateur du pod, peut changer ceci.",
  "writes.loadFailed": "Impossible de charger ce que ses agents peuvent faire.",
  "writes.held":
    "{n, plural, one {# agent dessus demande davantage à cause de cet ordinateur.} other {# agents dessus demandent davantage à cause de cet ordinateur.}}",
  "writes.confirm.title": "Passer {computer} en {mode} ?",
  "writes.confirm.changes":
    "{n, plural, =0 {Aucun de ses agents ne change maintenant.} one {Cela change la façon dont les modifications de # de ses agents s’appliquent.} other {Cela change la façon dont les modifications de # de ses agents s’appliquent.}} Les agents ajoutés plus tard le suivent aussi.",
  "writes.confirm.uncounted":
    "Impossible de lire chacun de ses agents : le nombre qui change n’est pas connu. Les agents ajoutés plus tard le suivent aussi.",
  "writes.confirm.counting":
    "Lecture de ses agents en cours. Les agents ajoutés plus tard le suivent aussi.",
  "writes.confirm.action": "Le changer",
  "writes.saved": "{computer} : {mode}",
  "writes.failed": "Impossible de changer ceci",
  "writes.failedHint": "Rien n’a changé. Réessayez.",
  "agent.mode.computer": "{mode}, hérité de cet ordinateur",
  "agent.mode.agent": "{mode}, réglé sur l’agent",
  "agent.mode.podDefault": "{mode}, le réglage du pod",
  "agent.mode.failed": "Impossible de lire comment ses écritures s’appliquent",
  "rules.show": "Afficher les règles",
  "rules.hide": "Masquer les règles",
  "rules.loadFailed": "Impossible de charger les règles.",
  "rules.none": "Aucune règle ne vise cet ordinateur ni ses agents.",
  "rules.source.computer": "Cet ordinateur",
  "rules.source.allComputers": "Tous les ordinateurs",
  "rules.source.agent": "{name}",
  "rules.source.agentClass": "Chaque agent {service}",
  "rules.source.pod": "Réglage du pod",
  "rules.count": "{n, plural, one {# règle} other {# règles}}",
  "rules.inSpace": "{what} · dans {space}",
  "rules.inAnySpace": "{what} · dans un espace",
  "rules.showAll": "Tout afficher ({n})",
  "rules.target.reversible": "Tout ce qui peut être annulé",
  "rules.target.ownOrganise": "Ranger son propre travail récent",
  "rules.target.everything": "Tout",
  "list.key": "Clé",
  "list.showThem": "Les afficher",
  "list.loadFailed": "Impossible de charger les ordinateurs.",
  "list.empty":
    "Un ordinateur apparaît ici une fois connecté. Pour en ajouter un, exécutez ceci une fois dessus : cela le connecte et le configure pour démarrer ses agents.",
  "list.moreAgents":
    "{n, plural, one {# agent de plus} other {# agents de plus}}",
  "model.runsAgents":
    "Fait tourner {n, plural, one {# agent} other {# agents}}",
  "model.roster":
    "{agents, plural, one {# agent} other {# agents}} sur {computers, plural, one {# ordinateur} other {# ordinateurs}}",
  "model.expired":
    "{n, plural, one {La clé d’un ordinateur a expiré} other {Les clés de # ordinateurs ont expiré}}",
  "model.expiredReconnect":
    "{n, plural, one {Ses agents ne peuvent pas joindre le pod tant qu’il n’a pas une nouvelle clé. Exécutez ceci sur cet ordinateur :} other {Leurs agents ne peuvent pas joindre le pod tant que chacun n’a pas une nouvelle clé. Exécutez ceci sur chacun de ces ordinateurs :}}",
  "model.seedsRevoked":
    "{n, plural, one {# approbation héritée de son agent a été reprise.} other {# approbations héritées de son agent ont été reprises.}}",
  "obj.rename": "Renommer",
  "obj.lifetime": "Changer la durée de la clé",
  "obj.revokingWaiting":
    "La révocation de {name} attend une revue. Rien n’a encore été révoqué.",
  "obj.belongsUnset": "Pas encore défini. Choisissez-en un.",
  "obj.agentsTitle": "Agents sur cet ordinateur",
  "obj.showAllAgents": "Voir les {n} agents",
  "obj.runningFailed": "Impossible de lire ce que ses agents exécutent.",
  "takes.title": "Travail accepté",
  "takes.all": "{computer} accepte tout type de travail.",
  "takes.one": "{computer} accepte uniquement {work}.",
  "takes.none": "{computer} n’accepte aucun travail.",
  "takes.change": "Changer",
  "takes.choice.all": "Tout le travail",
  "takes.savedAll": "{computer} accepte de nouveau tout type de travail",
  "takes.savedOne": "{computer} accepte désormais uniquement {work}",
  "takes.proposed": "En attente de revue. Rien n’a encore changé.",
  "takes.failed": "Impossible de changer ce qu’il accepte",
  "start.title": "Démarre ses agents",
  "start.switch": "Laisser {computer} démarrer ses agents",
  "start.mark.ready": "Prêt",
  "start.mark.off": "Désactivé",
  "start.mark.notRunning": "Ne tourne pas",
  "start.mark.notSetUp": "Pas configuré",
  "start.mark.outdated": "Synap n’est plus à jour",
  "start.outdated":
    "{computer} ne peut pas démarrer ses agents avant la mise à jour de Synap : voir « Synap sur cet ordinateur » plus haut.",
  "start.ready":
    "{computer} démarre ses agents quand du travail leur est confié.",
  "start.notRunning":
    "{computer} ne peut pas démarrer d’agents pour le moment. Vérifiez sur {computer} :",
  "setup.title": "Configurer cet ordinateur",
  "setup.run": "Exécutez ceci une fois sur {computer} :",
  "setup.ran": "Configuré sur {computer}",
  "setup.allowLine":
    "Il les démarre quand du travail leur est confié, sans terminal ouvert.",
  "setup.allowed": "Autorisé à démarrer ses agents",
  "add.button": "Ajouter un agent",
  "add.menu": "Ajouter un agent à {computer}",
  "add.loadFailed": "Impossible de charger les agents à ajouter.",
  "add.none": "Chaque agent du pod est déjà sur {computer}.",
  "add.more": "Obtenir d’autres agents",
  "add.move": "Déplacer {agent} ici",
  "add.moveWhy":
    "Il n’est encore sur aucun ordinateur : déplacez-le ici depuis sa page.",
  "add.installsFirst": "Activez d’abord « {setting} »",
  "add.installsWhy": "{computer} reçoit un nouvel agent par là.",
  "add.waiting": "En attente de {computer}…",
  "add.waitingOffline":
    "En attente de {computer} : il ne répond pas, donc rien ne le prend en charge pour l’instant.",
  "add.details": "Détails",
  "add.failed": "Impossible de l’ajouter sur {computer}",
  "add.notAdded": "Pas ajouté",
  "add.retry": "Réessayer",
  "filter.all": "Tous",
  "filter.active": "En service",
  "filter.expiring": "Expirent bientôt",
  "filter.expired": "Expirés",
  "filter.revoked": "Révoqués",
  "add.refusedTitle": "Impossible d’ajouter {agent}",
  "add.anAgent": "un agent",
  "add.fix.installs": "Ouvrir ses réglages",
  "add.fix.agents": "Ouvrir Agents",
  "add.refused.notSignedIn":
    "Seule une personne connectée peut ajouter un agent.",
  "add.refused.installsOff":
    "{computer} n’installe pas encore depuis le pod. Activez « {setting} » dans ses réglages, puis ajoutez-le de nouveau.",
  "add.refused.severalUsers":
    "{computer} a plusieurs utilisateurs. Ajoutez {agent} sur {computer} même, depuis l’utilisateur concerné.",
  "add.refused.noTemplate": "{agent} n’est plus installé sur le pod.",
  "add.refused.alreadyHere": "{agent} est déjà sur {computer}.",
  "add.refused.otherTemplate":
    "{agent} est déjà sur {computer}, depuis un autre modèle.",
  "add.refused.onNoComputer":
    "Vous avez déjà {agent}, sur aucun ordinateur. Déplacez-le sur {computer} depuis sa page.",
  "start.note.linux":
    "Il s’arrête quand vous vous déconnectez. Pour qu’il continue sur un serveur, exécutez ceci une fois :",
  "start.note.noService":
    "Sur {os}, il ne peut pas démarrer seul : laissez ceci tourner (un gestionnaire de services peut le lancer au démarrage).",
  "start.note.unknownOs":
    "Laissez ceci tourner (un gestionnaire de services peut le lancer au démarrage).",
  "scripts.switch": "Exécuter des scripts ici",
  "installs.switch": "Installer depuis le pod ici",
  "installs.repair": "Réparer",
  "change.proposed": "En attente de revue. Rien n’a encore changé.",
  "change.failed": "Impossible de changer ceci",
  "obj.setUp": "Le configurer",
  "obj.reconnect": "Le reconnecter",
  "obj.more": "Plus pour {computer}",
  "tab.overview": "Vue d’ensemble",
  "tab.agents": "Agents ({n})",
  "tab.settings": "Réglages",
  "tab.activity": "Activité",
  "obj.check": "Le vérifier",
  "obj.repairInstalls": "Réparer les installations",
  "fact.hostname": "Nom d’hôte",
  "fact.platform": "Système",
  "fact.owner": "Propriétaire",
  "fact.whose": "À qui",
  "fact.created": "Créé",
  "fact.keyLifetime": "Durée de la clé",
  "agents.none":
    "Aucun agent ne tourne dessus. Les agents configurés avec cet ordinateur apparaissent ici.",
  "scripts.title": "Exécute des scripts",
  "scripts.on":
    "{computer} récupère les scripts {who, select, you {que vous approuvez} named {que {owner} approuve} other {que son propriétaire approuve}} et exécute chacun dans un environnement neuf, sans accès au pod. Leurs journaux et fichiers reviennent avec l’exécution.",
  "scripts.off":
    "Laissez {computer} exécuter les scripts {who, select, you {que vous approuvez} named {que {owner} approuve} other {que son propriétaire approuve}} (Python ou Node avec des paquets), chacun dans un environnement neuf, sans accès au pod.",
  "installs.title": "Installe depuis le pod",
  "installs.on":
    "{computer} installe, met à jour et retire les outils {who, select, you {que vous approuvez} named {que {owner} approuve} other {que son propriétaire approuve}} pour lui.",
  "installs.off":
    "Laissez {computer} installer, mettre à jour et retirer les outils {who, select, you {que vous approuvez} named {que {owner} approuve} other {que son propriétaire approuve}} pour lui.",
  "installs.keyMissing":
    "L’interrupteur est activé, mais la clé de {computer} n’a pas encore la permission d’installer : ses installations attendent. Réparer lui redonne la permission ; si elles attendent encore, reconnectez {computer}.",
  "installs.keyRefused":
    "Le service de {computer} a été refusé le {at} avec la clé …{hint} : cette clé n’a pas la permission d’installer. Réparer donne la permission aux clés de l’ordinateur ; s’il est encore refusé, reconnectez-le avec cette commande :",
  "installs.keyRefusedNoHint":
    "Le service de {computer} a été refusé le {at} avec une clé qui n’a pas la permission d’installer. Réparer donne la permission aux clés de l’ordinateur ; s’il est encore refusé, reconnectez-le avec cette commande :",
  "update.title": "Synap sur cet ordinateur",
  "update.mark.needed":
    "Mise à jour nécessaire (version {current}, il faut {minimum})",
  "update.mark.neededUnknown": "Mise à jour nécessaire (il faut {minimum})",
  "update.mark.updating": "Mise à jour en cours",
  "update.mark.didNotTake": "La mise à jour n’a pas pris",
  "update.needed":
    "{computer} utilise une version de Synap trop ancienne pour ce pod : ses agents ne peuvent pas démarrer avant sa mise à jour.",
  "update.neededAuto":
    "{computer} utilise une version de Synap trop ancienne pour ce pod. Il se met à jour dès que plus rien ne tourne dessus, ou mettez-le à jour maintenant.",
  "update.neededOther":
    "{computer} utilise une version de Synap trop ancienne pour ce pod : ses agents ne peuvent pas démarrer avant sa mise à jour. Seul {who, select, named {{owner}} other {son propriétaire}} peut le mettre à jour depuis cette page ; sur {computer}, exécutez :",
  "update.neededByHand":
    "{computer} utilise une version de Synap trop ancienne pour ce pod : ses agents ne peuvent pas démarrer avant sa mise à jour. Exécutez ceci dessus :",
  "update.neededInstallsOff":
    "{computer} utilise une version de Synap trop ancienne pour ce pod : ses agents ne peuvent pas démarrer avant sa mise à jour. Exécutez ceci dessus, ou activez « Installe depuis le pod » dans ses réglages pour le mettre à jour d’ici :",
  "update.updating":
    "{computer} installe la nouvelle version de Synap dès que son travail en cours se termine (30 minutes au plus), puis redémarre. Ce message disparaît dès qu’il répond avec la nouvelle version.",
  "update.didNotTake":
    "{computer} utilise toujours l’ancienne version de Synap après l’envoi de la mise à jour. Exécutez ceci dessus :",
  "update.said": "Ce qu’il a dit : {error}",
  "update.now": "Mettre à jour",
  "update.retry": "Réessayer",
  "autoUpdate.title": "Mises à jour",
  "autoUpdate.switch": "Mettre à jour Synap sur {computer} automatiquement",
  "autoUpdate.on":
    "Quand ce pod a besoin d’une version plus récente de Synap, {computer} l’installe et redémarre de lui-même.",
  "autoUpdate.off":
    "Quand ce pod a besoin d’une version plus récente de Synap, {computer} attend d’être mis à jour depuis cette page.",
  "trusted.title": "Dossiers de confiance",
  "trusted.default":
    "Les agents de {computer} font confiance au dossier où leur travail commence et à son dossier de travail. Ailleurs, une exécution ignore les réglages propres au dossier.",
  "trusted.some":
    "Les agents de {computer} font confiance au dossier où leur travail commence, à son dossier de travail, et aussi à ces dossiers. Ailleurs, une exécution ignore les réglages propres au dossier.",
  "trusted.change": "Changer",
  "trusted.modal.title": "Dossiers de confiance sur {computer}",
  "trusted.modal.intro":
    "Le code des réglages d’un dossier de confiance s’exécute avec votre connexion quand un agent y travaille. Ne faites confiance qu’aux dossiers dont vous avez écrit ou vérifié le contenu.",
  "trusted.modal.label": "Faire aussi confiance à ces dossiers, un par ligne",
  "trusted.modal.hint":
    "Un chemin complet, qui commence par / ou ~/, jamais le disque entier ni un dossier personnel lui-même",
  "trusted.modal.invalid":
    "{n, plural, one {Cette ligne n’est pas un dossier qui peut recevoir la confiance : {lines}} other {Ces lignes ne sont pas des dossiers qui peuvent recevoir la confiance : {lines}}}",
  "trusted.modal.tooMany": "{max} dossiers au plus.",
  "trusted.modal.save": "Enregistrer",
  "trusted.saved": "Dossiers de confiance enregistrés",
  "whose.title": "À qui est cet ordinateur",
  "keys.title": "Clés sur cet ordinateur",
  "keys.count": "{n, plural, one {# clé} other {# clés}}",
  "keys.none": "Il ne détient aucune clé.",
  "keys.own": "Clé de l’ordinateur",
  "keys.expires": "expire le {date}",
  "keys.noExpiry": "sans expiration",
  "reconnect.title": "Reconnecter ou renouveler les clés",
  "reconnect.titleRevoked": "Le connecter de nouveau",
  "reconnect.revoked":
    "Exécutez ceci sur {computer} pour le connecter de nouveau. Vous l’approuvez dans le navigateur.",
  "reconnect.rotate":
    "Exécutez ceci sur {computer} pour remplacer ses clés. Ses agents continuent de tourner ; les anciennes clés cessent de fonctionner dès que les nouvelles servent.",
  "reconnect.lifetime":
    "{n, plural, one {Les nouvelles clés durent # jour.} other {Les nouvelles clés durent # jours.}}",
  "revoke.label": "Révoquer cet ordinateur",
  "revoke.confirm": "Révoquer l’ordinateur",
  "revoke.impact":
    "{keys, plural, =0 {{computer} ne détient aucune clé active : rien ne cesse de fonctionner maintenant,} one {Chaque clé de {computer} cesse de fonctionner maintenant (# active, la sienne et celles de ses agents),} other {Chaque clé de {computer} cesse de fonctionner maintenant (# actives, la sienne et celles de ses agents),}} et {agents, plural, =0 {aucun agent dessus n’est connecté.} one {# agent qui tourne dessus est déconnecté.} other {# agents qui tournent dessus sont déconnectés.}}",
  "revoke.stays":
    "L’ordinateur et ses agents restent listés avec leur historique. Exécuter ceci dessus le connecte de nouveau :",
  "revoke.review":
    "Si la révocation demande une revue sur ce pod, elle l’attend et rien n’est révoqué avant son approbation.",
  "revoke.proposed": "Envoyé en revue",
  "revoke.proposedHint": "Rien n’est révoqué avant l’approbation.",
  "revoke.done": "Ordinateur révoqué",
  "revoke.doneKeys":
    "{n, plural, one {# clé a cessé de fonctionner.} other {# clés ont cessé de fonctionner.}}",
  "revoke.failed": "Impossible de révoquer cet ordinateur",
  "revoke.line.nothing": "Plus rien dessus ne peut joindre le pod.",
  "revoke.line.keys":
    "{keys, plural, one {Révoque # clé.} other {Révoque # clés.}}",
  "revoke.line.keysAgents":
    "{keys, plural, one {Révoque # clé} other {Révoque # clés}} et {agents, plural, one {déconnecte # agent.} other {déconnecte # agents.}}",
};

/** The words' translator, in the ambient catalog locale. */
export function computersT() {
  return createT(ambientCatalogLocale(), { en, fr });
}
