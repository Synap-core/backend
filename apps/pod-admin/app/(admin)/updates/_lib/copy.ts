/**
 * Pod updates page words (`/updates`), as catalogs (`@synap-core/types/i18n`):
 * English is the source and the type. DRAFT French ("vous"), awaiting the
 * founder's review. "Install" / "Installed", "Update" and "Undo" are the
 * vocabulary's (`resolveActionLabel`), not here; the channel names are
 * `updates-model.ts`'s. The `outcome.*`, `reason.*` and `issue.*` sentences
 * are the last update's, drawn here and on Home.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "page.description": "Which version your pod runs and how it updates.",

  "release.title": "Release",
  "release.hint": "What this pod runs, and the last update",
  "release.current": "Current release",
  "release.notRecorded": "Not recorded",
  "release.last": "Last update",
  "release.why": "Why: {reason}",
  "release.disk.hint":
    "Removing old release images frees room. Then choose Update now.",
  "release.disk.run": "Remove old images",
  "release.unreadable": "The record of the last update couldn’t be read.",
  "release.none": "No update has run on this pod yet.",
  "release.older":
    "This pod’s server runs an older release that can’t show its updates here. They show once it has updated.",
  "release.failed": "Couldn’t read this pod’s update status.",

  "auto.title": "Auto-update",
  "auto.hint": "Whether the pod installs new releases by itself",
  "auto.switch": "Install updates automatically",
  "auto.on": "New releases on your channel are installed as they come.",
  "auto.off": "Nothing is installed until you choose Update now.",
  "auto.intentOn": "Automatic updates are switched on here.",
  "auto.intentOff": "Automatic updates are switched off here.",
  "auto.host.mark.scheduled": "Scheduled",
  "auto.host.mark.notRunning": "Not running",
  "auto.host.mark.waiting": "Waiting",
  "auto.host.mark.notScheduled": "Not scheduled",
  "auto.host.mark.serverDecides": "Set on the server",
  "auto.host.mark.notReportedYet": "Not reported yet",
  "auto.host.mark.unreadable": "Unreadable",
  "auto.host.on":
    "This server updates nightly {window} (server time) on the {channel} channel.",
  "auto.host.onNoWindow":
    "This server updates nightly on the {channel} channel.",
  "auto.host.overrideOn":
    "This server’s operator set its update policy, and it decides instead of this switch: it updates nightly {window} (server time) on the {channel} channel.",
  "auto.host.overrideOnNoWindow":
    "This server’s operator set its update policy, and it decides instead of this switch: it updates nightly on the {channel} channel.",
  "auto.host.overrideOff":
    "This server’s operator turned automatic updates off in its own policy, and this switch can’t change that. Update now still works.",
  "auto.host.timerOff":
    "Your setting is on, but this server’s update timer is off and the server couldn’t turn it on by itself, so nothing installs by itself. Choose Update now to install updates yourself.",
  "auto.host.timerOffLinked":
    "Your setting is on, but this server’s update timer is off and the server couldn’t turn it on by itself, so nothing installs by itself. Your Synap operator is notified automatically.",
  "auto.host.timerInactive":
    "Your setting is on, but this server’s update timer can’t run here (it is masked, or systemd isn’t available), and installing it again wouldn’t help.",
  "auto.host.hostOff":
    "This server isn’t set to update by itself yet, so nothing installs until you choose Update now.",
  "auto.host.pending":
    "Not applied yet: this server hasn’t picked up this setting. It checks regularly.",
  "auto.host.pendingStuck":
    "This is taking longer than usual: the server picks it up within about 15 minutes.",
  "auto.host.absent":
    "This server hasn’t reported its update status yet. This is normal just after an update; check again in a few minutes.",
  "auto.host.unreadable":
    "This server’s update status couldn’t be read. Pod health shows the state of the server.",
  "auto.host.unknown":
    "This pod’s server runs an older release that can’t show its update schedule. It shows once it has updated.",
  "auto.door.updateNow": "Update now",
  "auto.channel": "Channel",
  "auto.adminOnly": "Only a pod admin can change these.",
  "auto.save.failed": "Couldn’t save",
  "auto.save.forbidden": "Only a pod admin can change this.",
  "auto.save.retry": "The setting wasn’t changed. Try again.",

  "now.title": "Update now",
  "now.hint": "Install the latest release of your channel",
  "now.body":
    "The server installs the latest {channel} release now, checks it, and goes back to this one by itself if it fails. The pod is away for a few minutes.",
  "now.run": "Update now",
  "now.adminOnly": "Only a pod admin can update the pod.",
  "now.waiting": "Asked: the server starts it within a minute.",
  "now.busy": "The server is doing another task first; try again in a minute.",
  "now.started":
    "Update started {when}. Its outcome shows under Release when it ends.",
  "now.refused.pinned":
    "The server didn’t start it {when}: its operator has pinned this pod’s release.",
  "now.refused.waiting":
    "The server didn’t start it {when}: an update is already waiting to start.",
  "now.refused.channel":
    "The server didn’t start it {when}: its channel isn’t updated from here.",
  "now.refused.policy":
    "The server didn’t start it {when}: its update policy isn’t valid.",
  "now.refused.other": "The server didn’t start it {when}.",
  "now.failed": "The server couldn’t start it {when}. Try again.",
  "now.confirm.title": "Update this pod now?",
  "now.confirm.body":
    "The pod restarts to install the latest {channel} release. It is away for a few minutes and comes back by itself; if the new release fails its checks, it returns to the current one.",
  "now.confirm.cancel": "Cancel",
  "now.help.waiting.any": "It starts by itself; nothing to do.",
  "now.help.pinned.managed":
    "Your adviser holds updates on this pod: ask them to lift the hold.",
  "now.help.pinned.host":
    "Whoever runs this server holds updates on this pod: ask them to lift the hold.",
  "now.help.channel.managed":
    "Your adviser chooses where this pod’s updates come from: ask them.",
  "now.help.channel.host":
    "Whoever runs this server chooses where this pod’s updates come from: ask them.",
  "now.help.check.managed": "Your adviser can check it: ask them.",
  "now.help.check.host": "Whoever runs this server can check it: ask them.",

  "lab.status.upToDate": "Up to date",
  "lab.status.updating": "Updating",
  "lab.status.failed": "The last update failed",
  "lab.status.unreadable": "Couldn’t read the last update",
  "lab.build": "Build from {age} · updated at {time}",
  "lab.build.none": "No update recorded yet",
  "lab.summary.fast": "This lab installs every new build within minutes.",
  "lab.summary.stable": "This lab installs tested releases only.",
  "lab.summary.autoOff":
    "Automatic updates are off on this lab: nothing installs until you choose Update now.",
  "lab.channel.default":
    "Set for you because this is a lab: new work reaches it the same hour it is merged.",
  "lab.channel.chosenFast": "You chose every new build for this lab.",
  "lab.channel.chosenStable":
    "You chose tested releases only: new builds wait for a release.",
  "lab.now.hint":
    "Rarely needed: each new build arrives on its own. Use it if an update failed.",
  "lab.change": "Change how often",
  "lab.choice.fast": "Every new build (this lab)",
  "lab.choice.stable": "Tested releases only",

  "renderers.title": "Renderers",
  "renderers.door":
    "Synap’s renderers, their version and their updates are in Settings.",
  "renderers.door.open": "Open Renderers",

  "outcome.applied.to": "Updated to {to}.",
  "outcome.applied": "The update was applied.",
  "outcome.upToDate.label": "Up to date",
  "outcome.upToDate.on": "Already on {to}; nothing needed to change.",
  "outcome.upToDate":
    "Already on the requested release; nothing needed to change.",
  "outcome.rolledBack.label": "Rolled back",
  "outcome.rolledBack":
    "The update{route} didn't work, so the pod went back to {from}{database, select, restored { and its database was restored from the pre-update copy} other {}}.",
  "outcome.previousRelease": "its previous release",
  "outcome.rollbackFailed.label": "Needs attention",
  "outcome.rollbackFailed":
    "The update failed and the pod could not go back by itself: the person who runs its server has to look at it.",
  "outcome.failed": "The update{route} failed.",
  "outcome.aborted.label": "Didn't start",
  "outcome.aborted":
    "The update stopped before changing anything. The pod is still on its previous release.",
  "outcome.other":
    "The pod recorded an update outcome this console doesn't recognise.",
  "issue.rolledBack": "The last update was rolled back",
  "issue.rollbackFailed": "The last update failed and could not roll back",
  "issue.failed": "The last update failed",
  "reason.manifest": "The new release's details couldn't be downloaded.",
  "reason.bundle": "The new release's files weren't valid.",
  "reason.refused": "The new release was refused as invalid.",
  "reason.minFrom":
    "This pod has to update to an earlier release first, then to this one.",
  "reason.disk": "There wasn't enough free disk space.",
  "reason.preflight": "The pre-update check of the pod's setup failed.",
  "reason.images": "The new release's images couldn't be downloaded.",
  "reason.source": "Building the update from source failed.",
  "reason.interrupted": "The update was interrupted part-way.",
  "reason.deployFiles": "Installing the new release's files failed.",
  "reason.imagePins": "Setting up the new release's images failed.",
  "reason.podAgent": "The pod's agent was misconfigured.",
  "reason.signIn": "Setting up sign-in for the new release failed.",
  "reason.signInDb": "Preparing the sign-in databases failed.",
  "reason.migration": "A database change in the new release failed.",
  "reason.canary": "The new version didn't pass its health check.",
  "reason.unhealthy": "The new version became unhealthy once it took over.",
  "reason.services": "Some services didn't start on the new release.",
  "reason.verification": "The final check after the update failed.",
} as const;

export const fr: Catalog<typeof en> = {
  "page.description":
    "La version que fait tourner votre pod, et comment il se met à jour.",

  "release.title": "Version",
  "release.hint": "Ce que fait tourner ce pod, et la dernière mise à jour",
  "release.current": "Version actuelle",
  "release.notRecorded": "Non enregistrée",
  "release.last": "Dernière mise à jour",
  "release.why": "Pourquoi : {reason}",
  "release.disk.hint":
    "Supprimer les anciennes images de version libère de la place. Choisissez ensuite Mettre à jour maintenant.",
  "release.disk.run": "Supprimer les anciennes images",
  "release.unreadable":
    "Impossible de lire l’enregistrement de la dernière mise à jour.",
  "release.none": "Aucune mise à jour n’a encore eu lieu sur ce pod.",
  "release.older":
    "Le serveur de ce pod fait tourner une version plus ancienne qui ne peut pas afficher ses mises à jour ici. Elles s’affichent une fois qu’il s’est mis à jour.",
  "release.failed": "Impossible de lire l’état des mises à jour de ce pod.",

  "auto.title": "Mise à jour automatique",
  "auto.hint": "Si le pod installe lui-même les nouvelles versions",
  "auto.switch": "Installer les mises à jour automatiquement",
  "auto.on":
    "Les nouvelles versions de votre canal sont installées dès qu’elles sortent.",
  "auto.off":
    "Rien n’est installé tant que vous ne choisissez pas Mettre à jour maintenant.",
  "auto.intentOn": "Les mises à jour automatiques sont activées ici.",
  "auto.intentOff": "Les mises à jour automatiques sont désactivées ici.",
  "auto.host.mark.scheduled": "Planifiée",
  "auto.host.mark.notRunning": "À l’arrêt",
  "auto.host.mark.waiting": "En attente",
  "auto.host.mark.notScheduled": "Non planifiée",
  "auto.host.mark.serverDecides": "Défini sur le serveur",
  "auto.host.mark.notReportedYet": "Pas encore communiqué",
  "auto.host.mark.unreadable": "Illisible",
  "auto.host.on":
    "Ce serveur se met à jour chaque nuit {window} (heure du serveur), sur le canal {channel}.",
  "auto.host.onNoWindow":
    "Ce serveur se met à jour chaque nuit, sur le canal {channel}.",
  "auto.host.overrideOn":
    "L’administrateur de ce serveur a défini sa politique de mise à jour, et elle prime sur ce bouton : il se met à jour chaque nuit {window} (heure du serveur), sur le canal {channel}.",
  "auto.host.overrideOnNoWindow":
    "L’administrateur de ce serveur a défini sa politique de mise à jour, et elle prime sur ce bouton : il se met à jour chaque nuit, sur le canal {channel}.",
  "auto.host.overrideOff":
    "L’administrateur de ce serveur a désactivé les mises à jour automatiques dans sa propre politique, et ce bouton n’y change rien. Mettre à jour maintenant fonctionne toujours.",
  "auto.host.timerOff":
    "Votre réglage est activé, mais le minuteur de mise à jour de ce serveur est désactivé et le serveur n’a pas pu le réactiver de lui-même : rien ne s’installera seul. Choisissez Mettre à jour maintenant pour installer les mises à jour.",
  "auto.host.timerOffLinked":
    "Votre réglage est activé, mais le minuteur de mise à jour de ce serveur est désactivé et le serveur n’a pas pu le réactiver de lui-même : rien ne s’installera seul. Votre opérateur Synap est prévenu automatiquement.",
  "auto.host.timerInactive":
    "Votre réglage est activé, mais le minuteur de mise à jour de ce serveur ne peut pas fonctionner ici (il est masqué, ou systemd n’est pas disponible), et le réinstaller n’y changerait rien.",
  "auto.host.hostOff":
    "Ce serveur n’est pas encore configuré pour se mettre à jour seul : rien ne s’installe tant que vous ne choisissez pas Mettre à jour maintenant.",
  "auto.host.pending":
    "Pas encore appliqué : ce serveur n’a pas encore relevé ce réglage. Il vérifie régulièrement.",
  "auto.host.pendingStuck":
    "Cela prend plus de temps que d’habitude : le serveur le relève en 15 minutes environ.",
  "auto.host.absent":
    "Ce serveur n’a pas encore communiqué son état de mise à jour. C’est normal juste après une mise à jour ; revenez dans quelques minutes.",
  "auto.host.unreadable":
    "Impossible de lire l’état de mise à jour de ce serveur. Santé du pod montre l’état du serveur.",
  "auto.host.unknown":
    "Le serveur de ce pod fait tourner une version plus ancienne qui ne peut pas afficher son calendrier de mise à jour. Il s’affiche une fois qu’il s’est mis à jour.",
  "auto.door.updateNow": "Mettre à jour maintenant",
  "auto.channel": "Canal",
  "auto.adminOnly": "Seul un administrateur du pod peut les modifier.",
  "auto.save.failed": "Enregistrement impossible",
  "auto.save.forbidden": "Seul un administrateur du pod peut modifier ceci.",
  "auto.save.retry": "Le réglage n’a pas changé. Réessayez.",

  "now.title": "Mettre à jour maintenant",
  "now.hint": "Installer la dernière version de votre canal",
  "now.body":
    "Le serveur installe maintenant la dernière version du canal {channel}, la vérifie, et revient de lui-même à celle-ci en cas d’échec. Le pod est indisponible quelques minutes.",
  "now.run": "Mettre à jour maintenant",
  "now.adminOnly": "Seul un administrateur du pod peut le mettre à jour.",
  "now.waiting": "Demandé : le serveur la lance dans la minute.",
  "now.busy":
    "Le serveur termine d’abord une autre tâche ; réessayez dans une minute.",
  "now.started":
    "Mise à jour lancée {when}. Son résultat s’affiche sous Version une fois terminée.",
  "now.refused.pinned":
    "Le serveur ne l’a pas lancée {when} : son administrateur a figé la version de ce pod.",
  "now.refused.waiting":
    "Le serveur ne l’a pas lancée {when} : une mise à jour attend déjà de démarrer.",
  "now.refused.channel":
    "Le serveur ne l’a pas lancée {when} : son canal ne se met pas à jour d’ici.",
  "now.refused.policy":
    "Le serveur ne l’a pas lancée {when} : sa politique de mise à jour n’est pas valide.",
  "now.refused.other": "Le serveur ne l’a pas lancée {when}.",
  "now.failed": "Le serveur n’a pas pu la lancer {when}. Réessayez.",
  "now.confirm.title": "Mettre ce pod à jour maintenant ?",
  "now.confirm.body":
    "Le pod redémarre pour installer la dernière version du canal {channel}. Il est indisponible quelques minutes puis revient de lui-même ; si la nouvelle version échoue à ses vérifications, il revient à l’actuelle.",
  "now.confirm.cancel": "Annuler",
  "now.help.waiting.any": "Elle démarre d’elle-même ; rien à faire.",
  "now.help.pinned.managed":
    "Votre conseiller gère les mises à jour de ce pod : demandez-lui de lever le blocage.",
  "now.help.pinned.host":
    "La personne qui gère ce serveur bloque les mises à jour de ce pod : demandez-lui de lever le blocage.",
  "now.help.channel.managed":
    "Votre conseiller choisit d’où viennent les mises à jour de ce pod : demandez-lui.",
  "now.help.channel.host":
    "La personne qui gère ce serveur choisit d’où viennent les mises à jour de ce pod : demandez-lui.",
  "now.help.check.managed": "Votre conseiller peut vérifier : demandez-lui.",
  "now.help.check.host":
    "La personne qui gère ce serveur peut vérifier : demandez-lui.",

  "lab.status.upToDate": "À jour",
  "lab.status.updating": "Mise à jour en cours",
  "lab.status.failed": "La dernière mise à jour a échoué",
  "lab.status.unreadable": "Impossible de lire la dernière mise à jour",
  "lab.build": "Version d’il y a {age} · mise à jour à {time}",
  "lab.build.none": "Aucune mise à jour enregistrée",
  "lab.summary.fast":
    "Ce labo installe chaque nouvelle version en quelques minutes.",
  "lab.summary.stable": "Ce labo n’installe que les versions testées.",
  "lab.summary.autoOff":
    "Les mises à jour automatiques sont désactivées sur ce labo : rien ne s’installe tant que vous ne choisissez pas Mettre à jour maintenant.",
  "lab.channel.default":
    "Réglé pour vous parce que c’est un labo : le nouveau travail l’atteint dans l’heure qui suit sa fusion.",
  "lab.channel.chosenFast":
    "Vous avez choisi chaque nouvelle version pour ce labo.",
  "lab.channel.chosenStable":
    "Vous avez choisi les versions testées uniquement : les nouvelles versions attendent une publication.",
  "lab.now.hint":
    "Rarement utile : chaque nouvelle version arrive d’elle-même. À utiliser si une mise à jour a échoué.",
  "lab.change": "Changer la fréquence",
  "lab.choice.fast": "Chaque nouvelle version (ce labo)",
  "lab.choice.stable": "Versions testées uniquement",

  "renderers.title": "Moteurs de rendu",
  "renderers.door":
    "Les moteurs de rendu de Synap, leur version et leurs mises à jour sont dans Réglages.",
  "renderers.door.open": "Ouvrir les moteurs de rendu",

  "outcome.applied.to": "Mis à jour vers {to}.",
  "outcome.applied": "La mise à jour a été appliquée.",
  "outcome.upToDate.label": "À jour",
  "outcome.upToDate.on": "Déjà en {to} ; il n’y avait rien à changer.",
  "outcome.upToDate":
    "Déjà sur la version demandée ; il n’y avait rien à changer.",
  "outcome.rolledBack.label": "Version rétablie",
  "outcome.rolledBack":
    "La mise à jour{route} n’a pas fonctionné : le pod est revenu à {from}{database, select, restored { et sa base de données a été restaurée à partir de la copie faite avant la mise à jour} other {}}.",
  "outcome.previousRelease": "sa version précédente",
  "outcome.rollbackFailed.label": "À vérifier",
  "outcome.rollbackFailed":
    "La mise à jour a échoué et le pod n’a pas pu revenir en arrière seul : la personne qui gère son serveur doit intervenir.",
  "outcome.failed": "La mise à jour{route} a échoué.",
  "outcome.aborted.label": "Non démarrée",
  "outcome.aborted":
    "La mise à jour s’est arrêtée avant de rien changer. Le pod est toujours sur sa version précédente.",
  "outcome.other":
    "Le pod a enregistré un résultat de mise à jour que cette console ne reconnaît pas.",
  "issue.rolledBack": "La dernière mise à jour a été annulée",
  "issue.rollbackFailed":
    "La dernière mise à jour a échoué et n’a pas pu être annulée",
  "issue.failed": "La dernière mise à jour a échoué",
  "reason.manifest":
    "Impossible de télécharger les informations de la nouvelle version.",
  "reason.bundle": "Les fichiers de la nouvelle version n’étaient pas valides.",
  "reason.refused":
    "La nouvelle version a été refusée : elle n’est pas valide.",
  "reason.minFrom":
    "Ce pod doit d’abord passer à une version antérieure, puis à celle-ci.",
  "reason.disk": "Il n’y avait pas assez d’espace disque libre.",
  "reason.preflight":
    "La vérification de la configuration du pod, avant la mise à jour, a échoué.",
  "reason.images":
    "Impossible de télécharger les images de la nouvelle version.",
  "reason.source":
    "La construction de la mise à jour à partir des sources a échoué.",
  "reason.interrupted": "La mise à jour a été interrompue en cours de route.",
  "reason.deployFiles":
    "L’installation des fichiers de la nouvelle version a échoué.",
  "reason.imagePins":
    "La préparation des images de la nouvelle version a échoué.",
  "reason.podAgent": "L’agent du pod était mal configuré.",
  "reason.signIn":
    "La préparation de la connexion pour la nouvelle version a échoué.",
  "reason.signInDb":
    "La préparation des bases de données de connexion a échoué.",
  "reason.migration":
    "Une modification de la base de données de la nouvelle version a échoué.",
  "reason.canary": "La nouvelle version n’a pas passé son contrôle de santé.",
  "reason.unhealthy":
    "La nouvelle version est devenue défaillante une fois en service.",
  "reason.services":
    "Certains services n’ont pas démarré avec la nouvelle version.",
  "reason.verification":
    "La vérification finale après la mise à jour a échoué.",
};
