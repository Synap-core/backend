/**
 * Storage's words (`/disk`) as catalogs (`@synap-core/types/i18n`):
 * English is the source and the type. DRAFT French ("vous"), awaiting the
 * founder's review.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  title: "Storage",
  description: "Where this pod’s disk is heading, and what you can free on it.",
  "state.unknown": "The server has not sent its disk readings yet.",
  "state.full":
    "A disk is full in about {days, plural, one {# day} other {# days}}.",
  "state.low": "A disk is low on free space.",
  "state.room":
    "Room for about {days, plural, one {# day} other {# days}} at the pace of the last two weeks.",
  "state.calm": "No disk is filling up.",
  "forecast.title": "Where it is heading",
  "forecast.frame": "Disk forecast",
  "forecast.plan.title": "The disk forecast comes with a Synap plan",
  "forecast.plan.body":
    "With it, this page shows when each disk fills at its recent rate. Until then, Pod health has each disk’s used and free space.",
  "forecast.old.title": "This pod’s renderers are older than the disk forecast",
  "forecast.old.body":
    "Update them (Building blocks > Renderers) to get it. Until then, Pod health has each disk’s used and free space.",
  "forecast.unavailable":
    "The forecast can’t be drawn on this pod right now. Pod health has each disk’s used and free space.",
  "room.title": "Make room",
  "room.hint":
    "Each action says what it frees. Nothing you stored is touched: what is removed is rebuilt or downloaded again when needed.",
  "room.read.failed": "Couldn’t read what can be freed.",
  "room.read.unreadable": "The pod sent an answer this page can’t read.",
  "room.none":
    "Nothing to free right now: Docker holds no spare build cache and no old release images.",
  "door.health": "All readings on Pod health",
  "use.title": "What uses the disk",
  "use.hint":
    "Measured hourly from what the pod already knows; nothing walks your files.",
  "use.disk.data": "Data disk",
  "use.disk.docker": "Apps disk",
  "use.disk.backups": "Backups disk",
  "use.disk.other": "Disk “{label}”",
  "use.disk.line": "{used} used of {total} · {free} free",
  "use.cat.database": "Database",
  "use.cat.files": "Files",
  "use.cat.backups": "Local backup copies",
  "use.cat.images": "Docker images",
  "use.cat.buildCache": "Docker build cache",
  "use.cat.other": "System and other",
  "use.part.backups":
    "Database copies {dumps} · staging copy of files {mirror} · cache {cache}",
  "use.notMeasured": "Not measured yet",
  "use.otherUnknown": "Shown once every part above is measured",
  "use.absent": "This pod’s host doesn’t report its disks yet.",
  "use.unreadable": "The host’s readings can’t be read right now.",
  "use.read.failed": "Couldn’t read what uses the disk.",
} as const;

export const fr: Catalog<typeof en> = {
  title: "Stockage",
  description: "Où va le disque de ce pod, et ce que vous pouvez y libérer.",
  "state.unknown":
    "Le serveur n’a pas encore envoyé les mesures de ses disques.",
  "state.full":
    "Un disque sera plein dans environ {days, plural, one {# jour} other {# jours}}.",
  "state.low": "Un disque manque de place libre.",
  "state.room":
    "De la place pour environ {days, plural, one {# jour} other {# jours}} au rythme des deux dernières semaines.",
  "state.calm": "Aucun disque ne se remplit.",
  "forecast.title": "Où il va",
  "forecast.frame": "Prévision du disque",
  "forecast.plan.title": "La prévision du disque vient avec une offre Synap",
  "forecast.plan.body":
    "Avec elle, cette page montre quand chaque disque sera plein à son rythme récent. En attendant, Santé du pod donne l’espace utilisé et libre de chaque disque.",
  "forecast.old.title":
    "Les moteurs de rendu de ce pod sont plus anciens que la prévision du disque",
  "forecast.old.body":
    "Mettez-les à jour (Briques > Moteurs de rendu) pour l’obtenir. D’ici là, Santé du pod donne l’espace utilisé et libre de chaque disque.",
  "forecast.unavailable":
    "La prévision ne peut pas être affichée sur ce pod pour l’instant. Santé du pod donne l’espace utilisé et libre de chaque disque.",
  "room.title": "Faire de la place",
  "room.hint":
    "Chaque action dit ce qu’elle libère. Rien de ce que vous avez stocké n’est touché : ce qui est retiré est reconstruit ou retéléchargé au besoin.",
  "room.read.failed": "Impossible de lire ce qui peut être libéré.",
  "room.read.unreadable":
    "Le pod a envoyé une réponse que cette page ne sait pas lire.",
  "room.none":
    "Rien à libérer pour l’instant : Docker ne garde ni cache de construction en trop ni anciennes images.",
  "door.health": "Toutes les mesures dans Santé du pod",
  "use.title": "Ce qui occupe le disque",
  "use.hint":
    "Mesuré chaque heure à partir de ce que le pod sait déjà ; rien ne parcourt vos fichiers.",
  "use.disk.data": "Disque des données",
  "use.disk.docker": "Disque des applications",
  "use.disk.backups": "Disque des sauvegardes",
  "use.disk.other": "Disque « {label} »",
  "use.disk.line": "{used} utilisés sur {total} · {free} libres",
  "use.cat.database": "Base de données",
  "use.cat.files": "Fichiers",
  "use.cat.backups": "Copies de sauvegarde locales",
  "use.cat.images": "Images Docker",
  "use.cat.buildCache": "Cache de construction Docker",
  "use.cat.other": "Système et autres",
  "use.part.backups":
    "Copies de la base {dumps} · copie de travail des fichiers {mirror} · cache {cache}",
  "use.notMeasured": "Pas encore mesuré",
  "use.otherUnknown":
    "Affiché quand toutes les parties ci-dessus sont mesurées",
  "use.absent": "Le serveur de ce pod ne signale pas encore ses disques.",
  "use.unreadable":
    "Les mesures du serveur ne peuvent pas être lues pour l’instant.",
  "use.read.failed": "Impossible de lire ce qui occupe le disque.",
};

export const STORAGE_CATALOGS = { en, fr };
