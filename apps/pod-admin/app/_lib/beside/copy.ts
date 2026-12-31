/**
 * The words of the beside panel (`beside-panel.tsx`), as catalogs
 * (`@synap-core/types/i18n`): English is the source and the type. DRAFT
 * French ("vous"), awaiting the founder's review. A kind's noun is never
 * written here: it comes from `@synap-core/types/vocabulary`.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "panel.openPage": "Open as a page",
  "panel.close": "Close (Esc)",
  "panel.more": "More",
  "panel.resize": "Resize the side panel",
  "panel.copyLink": "Copy link",
  "panel.linkCopied": "Link copied: this page with it beside.",
  "panel.copyFailed": "Couldn’t copy the link.",
  "panel.retry": "Try again",
  "panel.time": "History",
  // The history panel is a rail; this opens it wide, and back.
  "panel.widen": "Widen the panel",
  "panel.narrow": "Narrow the panel",
  // The window controls over a cell that is its object's page (the room):
  // the panel's own, and the full screen's (`page-window.ts`).
  "panel.window": "Window",
  "panel.fullScreen": "Full screen",
  "panel.sidePanel": "Side panel",
  "panel.back": "Back",
  // The off switch: whether a page's "open this" lands beside or replaces
  // the page. Remembered in this browser, for this person.
  "panel.switch.off": "Always open in this tab",
  "panel.switch.on": "Open beside the page again",
  "panel.switch.offDone": "Objects now open in this tab.",
  "panel.switch.onDone": "Objects now open beside the page.",
  // The same switch in the console's side nav (pressed = on).
  "nav.switch": "Open beside the page",
  "nav.switch.hint":
    "A record, a session, a goal, a process or a room a page opens shows beside it",
} as const;

export const fr: Catalog<typeof en> = {
  "panel.openPage": "Ouvrir en pleine page",
  "panel.close": "Fermer (Échap)",
  "panel.more": "Plus",
  "panel.resize": "Redimensionner le panneau latéral",
  "panel.copyLink": "Copier le lien",
  "panel.linkCopied": "Lien copié : cette page, avec l’élément à côté.",
  "panel.copyFailed": "Impossible de copier le lien.",
  "panel.retry": "Réessayer",
  "panel.time": "Historique",
  "panel.widen": "Élargir le panneau",
  "panel.narrow": "Réduire le panneau",
  "panel.window": "Fenêtre",
  "panel.fullScreen": "Plein écran",
  "panel.sidePanel": "Panneau latéral",
  "panel.back": "Retour",
  "panel.switch.off": "Toujours ouvrir dans cet onglet",
  "panel.switch.on": "Ouvrir de nouveau à côté de la page",
  "panel.switch.offDone": "Les éléments s’ouvrent maintenant dans cet onglet.",
  "panel.switch.onDone": "Les éléments s’ouvrent maintenant à côté de la page.",
  "nav.switch": "Ouvrir à côté de la page",
  "nav.switch.hint":
    "Une fiche, une session, un objectif, un processus ou un canal qu’une page ouvre s’affiche à côté d’elle",
};

export const CATALOGS = { en, fr };
