/**
 * Pod updates page words (`/updates`), as catalogs (`@synap-core/types/i18n`):
 * English is the source and the type. DRAFT French ("vous"), awaiting the
 * founder's review. "Install" / "Installed", "Update" and "Undo" are the
 * vocabulary's (`resolveActionLabel`), not here; the channel names and the
 * last update's sentences are `updates-model.ts`'s (shared with Home).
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
  "release.unreadable": "The record of the last update couldn’t be read.",
  "release.none": "No update has run on this pod yet.",
  "release.older":
    "This pod manages updates in a newer version. Update it once from the machine hosting it, then come back.",
  "release.failed": "Couldn’t read this pod’s update status.",

  "auto.title": "Auto-update",
  "auto.hint": "Whether the pod installs new releases by itself",
  "auto.switch": "Install updates automatically",
  "auto.on": "New releases on your channel are installed as they come.",
  "auto.off": "Nothing is installed until you update by hand.",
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
    "This server’s own settings decide, not this switch: it updates nightly {window} (server time) on the {channel} channel. To change that, edit the policy on the server.",
  "auto.host.overrideOnNoWindow":
    "This server’s own settings decide, not this switch: it updates nightly on the {channel} channel. To change that, edit the policy on the server.",
  "auto.host.overrideOff":
    "This server’s own settings turn automatic updates off, and this switch can’t change that. To change it, edit the policy on the server.",
  "auto.host.timerOff":
    "Your setting is on, but this server’s update timer is off and the server couldn’t turn it on by itself, so nothing installs by itself. Tell the person who runs the server.",
  "auto.host.timerInactive":
    "Your setting is on, but this server’s update timer can’t run here (it is masked, or systemd isn’t available), and installing it again wouldn’t help.",
  "auto.host.hostOff":
    "This server isn’t set to update by itself yet, so nothing installs until you update it by hand.",
  "auto.host.pending":
    "Not applied yet: this server hasn’t picked up this setting. It checks regularly.",
  "auto.host.pendingStuck": "If this stays, check the server.",
  "auto.host.absent":
    "This server hasn’t reported its update status yet. This is normal just after an update; check again in a few minutes.",
  "auto.host.unreadable":
    "This server’s update status couldn’t be read. Tell the person who runs the server.",
  "auto.host.unknown":
    "This pod is too old to show its server’s update schedule. Update it once by hand to see it here.",
  "auto.door.updateNow": "Update by hand",
  "auto.channel": "Channel",
  "auto.adminOnly": "Only a pod admin can change these.",
  "auto.save.failed": "Couldn’t save",
  "auto.save.forbidden": "Only a pod admin can change this.",
  "auto.save.retry": "The setting wasn’t changed. Try again.",

  "now.title": "How to update now",
  "now.hint": "Run this on the machine that hosts your pod",
  "now.body":
    "This console can’t run commands on the host, so updating by hand happens in a terminal there.",

  "renderers.title": "Renderers",
  "renderers.door":
    "Synap’s renderers, their version and their updates are in Building blocks.",
  "renderers.door.open": "Open Renderers",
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
  "release.unreadable":
    "Impossible de lire l’enregistrement de la dernière mise à jour.",
  "release.none": "Aucune mise à jour n’a encore eu lieu sur ce pod.",
  "release.older":
    "Ce pod gère ses mises à jour dans une version plus récente. Mettez-le à jour une fois depuis la machine qui l’héberge, puis revenez.",
  "release.failed": "Impossible de lire l’état des mises à jour de ce pod.",

  "auto.title": "Mise à jour automatique",
  "auto.hint": "Si le pod installe lui-même les nouvelles versions",
  "auto.switch": "Installer les mises à jour automatiquement",
  "auto.on":
    "Les nouvelles versions de votre canal sont installées dès qu’elles sortent.",
  "auto.off":
    "Rien n’est installé tant que vous ne mettez pas à jour vous-même.",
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
    "Les réglages propres à ce serveur priment sur ce bouton : il se met à jour chaque nuit {window} (heure du serveur), sur le canal {channel}. Pour changer cela, modifiez la politique sur le serveur.",
  "auto.host.overrideOnNoWindow":
    "Les réglages propres à ce serveur priment sur ce bouton : il se met à jour chaque nuit, sur le canal {channel}. Pour changer cela, modifiez la politique sur le serveur.",
  "auto.host.overrideOff":
    "Les réglages propres à ce serveur désactivent les mises à jour automatiques, et ce bouton n’y change rien. Pour changer cela, modifiez la politique sur le serveur.",
  "auto.host.timerOff":
    "Votre réglage est activé, mais le minuteur de mise à jour de ce serveur est désactivé et le serveur n’a pas pu le réactiver de lui-même : rien ne s’installera seul. Prévenez la personne qui administre le serveur.",
  "auto.host.timerInactive":
    "Votre réglage est activé, mais le minuteur de mise à jour de ce serveur ne peut pas fonctionner ici (il est masqué, ou systemd n’est pas disponible), et le réinstaller n’y changerait rien.",
  "auto.host.hostOff":
    "Ce serveur n’est pas encore configuré pour se mettre à jour seul : rien ne s’installe tant que vous ne le mettez pas à jour vous-même.",
  "auto.host.pending":
    "Pas encore appliqué : ce serveur n’a pas encore relevé ce réglage. Il vérifie régulièrement.",
  "auto.host.pendingStuck": "Si cela dure, vérifiez le serveur.",
  "auto.host.absent":
    "Ce serveur n’a pas encore communiqué son état de mise à jour. C’est normal juste après une mise à jour ; revenez dans quelques minutes.",
  "auto.host.unreadable":
    "Impossible de lire l’état de mise à jour de ce serveur. Prévenez la personne qui l’administre.",
  "auto.host.unknown":
    "Ce pod est trop ancien pour afficher le calendrier de mise à jour de son serveur. Mettez-le à jour une fois vous-même pour le voir ici.",
  "auto.door.updateNow": "Mettre à jour vous-même",
  "auto.channel": "Canal",
  "auto.adminOnly": "Seul un administrateur du pod peut les modifier.",
  "auto.save.failed": "Enregistrement impossible",
  "auto.save.forbidden": "Seul un administrateur du pod peut modifier ceci.",
  "auto.save.retry": "Le réglage n’a pas changé. Réessayez.",

  "now.title": "Mettre à jour maintenant",
  "now.hint": "À lancer sur la machine qui héberge votre pod",
  "now.body":
    "Cette console ne peut pas lancer de commandes sur la machine hôte : mettre à jour vous-même se fait dans un terminal sur celle-ci.",

  "renderers.title": "Affichages",
  "renderers.door":
    "Les affichages de Synap, leur version et leurs mises à jour sont dans Briques.",
  "renderers.door.open": "Ouvrir les affichages",
};
