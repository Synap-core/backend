/**
 * Storage's words (`/storage`) as catalogs (`@synap-core/types/i18n`):
 * English is the source and the type. DRAFT French ("vous"), awaiting the
 * founder's review.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  title: "Storage",
  description: "Where this pod’s disk is heading, and what you can free on it.",
  "forecast.title": "Where it is heading",
  "forecast.frame": "Disk forecast",
  "forecast.plan.title": "The disk forecast comes with a Synap plan",
  "forecast.plan.body":
    "With it, this page shows when each disk fills at its recent rate. Until then, Pod health has each disk’s used and free space.",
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
} as const;

export const fr: Catalog<typeof en> = {
  title: "Stockage",
  description: "Où va le disque de ce pod, et ce que vous pouvez y libérer.",
  "forecast.title": "Où il va",
  "forecast.frame": "Prévision du disque",
  "forecast.plan.title": "La prévision du disque vient avec une offre Synap",
  "forecast.plan.body":
    "Avec elle, cette page montre quand chaque disque sera plein à son rythme récent. En attendant, Santé du pod donne l’espace utilisé et libre de chaque disque.",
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
};

export const STORAGE_CATALOGS = { en, fr };
