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
  "auto.host.mark.ok": "Scheduled",
  "auto.host.mark.attention": "Not running",
  "auto.host.mark.waiting": "Waiting",
  "auto.host.mark.unknown": "Not reported",
  "auto.host.on":
    "This server updates nightly {window} (server time), channel {channel}.",
  "auto.host.overrideOn":
    "This server’s own policy file decides: it updates nightly {window} (server time), channel {channel}.",
  "auto.host.overrideOff":
    "This server’s own policy file decides: no automatic updates.",
  "auto.host.timerOff":
    "The setting is on but this server’s update timer is off: run sudo synap units install on the server.",
  "auto.host.timerInactive":
    "The setting is on but this server’s update timer isn’t active. Update by hand below.",
  "auto.host.hostOff":
    "This server isn’t set to update by itself, whatever this setting says. Update by hand below.",
  "auto.host.pending":
    "Not applied yet: this server hasn’t picked up the setting. It checks every few minutes.",
  "auto.host.absent": "This server hasn’t reported its update status yet.",
  "auto.host.unreadable": "This server’s update status couldn’t be read.",
  "auto.host.unknown":
    "This pod’s version doesn’t report its server’s update timer yet.",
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
    "Synap’s renderers, their version and their updates are in Display.",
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
  "auto.host.mark.ok": "Planifiée",
  "auto.host.mark.attention": "À l’arrêt",
  "auto.host.mark.waiting": "En attente",
  "auto.host.mark.unknown": "Non communiqué",
  "auto.host.on":
    "Ce serveur se met à jour chaque nuit {window} (heure du serveur), canal {channel}.",
  "auto.host.overrideOn":
    "Le fichier de politique propre à ce serveur décide : il se met à jour chaque nuit {window} (heure du serveur), canal {channel}.",
  "auto.host.overrideOff":
    "Le fichier de politique propre à ce serveur décide : pas de mise à jour automatique.",
  "auto.host.timerOff":
    "Le réglage est activé mais le minuteur de mise à jour de ce serveur est désactivé : lancez sudo synap units install sur le serveur.",
  "auto.host.timerInactive":
    "Le réglage est activé mais le minuteur de mise à jour de ce serveur n’est pas actif. Mettez à jour à la main ci-dessous.",
  "auto.host.hostOff":
    "Ce serveur n’est pas configuré pour se mettre à jour seul, quel que soit ce réglage. Mettez à jour à la main ci-dessous.",
  "auto.host.pending":
    "Pas encore appliqué : ce serveur n’a pas encore pris le réglage en compte. Il vérifie toutes les quelques minutes.",
  "auto.host.absent":
    "Ce serveur n’a pas encore communiqué son état de mise à jour.",
  "auto.host.unreadable":
    "Impossible de lire l’état de mise à jour de ce serveur.",
  "auto.host.unknown":
    "Cette version du pod ne communique pas encore l’état du minuteur de son serveur.",
  "auto.channel": "Canal",
  "auto.adminOnly": "Seul un administrateur du pod peut les modifier.",
  "auto.save.failed": "Enregistrement impossible",
  "auto.save.forbidden": "Seul un administrateur du pod peut modifier ceci.",
  "auto.save.retry": "Le réglage n’a pas changé. Réessayez.",

  "now.title": "Mettre à jour maintenant",
  "now.hint": "À lancer sur la machine qui héberge votre pod",
  "now.body":
    "Cette console ne peut pas lancer de commandes sur la machine hôte : la mise à jour à la main se fait dans un terminal sur celle-ci.",

  "renderers.title": "Affichages",
  "renderers.door":
    "Les affichages de Synap, leur version et leurs mises à jour sont dans Apparence.",
  "renderers.door.open": "Ouvrir les affichages",
};
