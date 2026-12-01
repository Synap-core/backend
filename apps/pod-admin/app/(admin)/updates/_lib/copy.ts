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
