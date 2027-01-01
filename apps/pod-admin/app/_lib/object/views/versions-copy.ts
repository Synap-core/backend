/**
 * The words around an object's two versions (`object-versions.tsx`), as
 * catalogs (`@synap-core/types/i18n`): English is the source and the type.
 * DRAFT French ("vous"), awaiting the founder's review.
 */
import {
  ambientCatalogLocale,
  createT,
  type Catalog,
} from "@synap-core/types/i18n";

export const en = {
  // The floating button. `{mark}`: what stops the object from working.
  "switch.toNormal": "Normal version",
  "switch.toNormalMark": "Normal version. {mark}",
  "switch.toPage": "Back to its page",
  "page.failed": "Its page couldn’t be shown, so this is the normal version.",
  "page.hidden":
    "You can’t open the page chosen for this, so this is the normal version.",
  "page.unread":
    "Whether it has its own page couldn’t be read, so this is the normal version.",
  "page.retry": "Try again",
  "mark.notConnected": "Not connected yet.",
  "mark.needsYou": "Something here waits for you.",
  "create.label": "Create its page",
  "create.make": "Make a page",
  "create.existing": "Use an existing one",
} as const;

export const fr: Catalog<typeof en> = {
  "switch.toNormal": "Version normale",
  "switch.toNormalMark": "Version normale. {mark}",
  "switch.toPage": "Revenir à sa page",
  "page.failed": "Sa page n’a pas pu s’afficher : voici la version normale.",
  "page.hidden":
    "Vous ne pouvez pas ouvrir la page choisie : voici la version normale.",
  "page.unread":
    "Impossible de lire s’il a sa propre page : voici la version normale.",
  "page.retry": "Réessayer",
  "mark.notConnected": "Pas encore connecté.",
  "mark.needsYou": "Quelque chose vous attend ici.",
  "create.label": "Créer sa page",
  "create.make": "Créer une page",
  "create.existing": "En choisir une qui existe",
};

/** The two versions' translator, in the ambient catalog locale. */
export function versionsT() {
  return createT(ambientCatalogLocale(), { en, fr });
}
