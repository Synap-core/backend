/**
 * Building blocks › Renderers: what draws each type, in words, for everyone.
 * English is the source and the type. DRAFT French ("vous"), awaiting the
 * founder's review. A pack's name is Settings' cards' own
 * (`display/renderers/_lib/copy.ts`).
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  explain:
    "A renderer turns your data into what you see. The same deals can be a board, a table or a map: the data stays yours, only the drawing changes.",
  "types.label": "What draws each type",
  "types.views": "Boards, tables and calendars",
  "types.documents": "Documents and pages",
  "types.records": "Homes and cards",
  drawnBy: "Drawn by {names}",
  plain: "Drawn by the plain card",
  failed: "Couldn’t read what draws each type.",
  "member.note": "An admin chooses what draws each type.",
  "admin.note": "Which renderer draws each type is set once, for everyone.",
  "admin.door": "Open in Settings",
} as const;

export const fr: Catalog<typeof en> = {
  explain:
    "Un moteur de rendu transforme vos données en ce que vous voyez. Les mêmes affaires peuvent être un tableau, une table ou une carte : les données restent les vôtres, seul le dessin change.",
  "types.label": "Ce qui dessine chaque type",
  "types.views": "Tableaux, tables et calendriers",
  "types.documents": "Documents et pages",
  "types.records": "Accueils et fiches",
  drawnBy: "Dessiné par : {names}",
  plain: "Dessiné en carte simple",
  failed: "Impossible de lire ce qui dessine chaque type.",
  "member.note": "Un administrateur choisit ce qui dessine chaque type.",
  "admin.note":
    "Le moteur de rendu qui dessine chaque type se choisit une fois, pour tout le monde.",
  "admin.door": "Ouvrir dans les réglages",
};

export const CATALOGS = { en, fr };
