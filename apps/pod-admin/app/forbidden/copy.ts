/**
 * The words of `/forbidden`, as catalogs (`@synap-core/types/i18n`): English
 * is the source and the type. DRAFT French, awaiting the founder's review.
 */
import {
  ambientCatalogLocale,
  createT,
  type Catalog,
} from "@synap-core/types/i18n";

export const en = {
  title: "This page is for admins",
  body: "You’re signed in, but only an admin of your company’s Synap can open this page. Ask them if you need something here.",
  "owner.title": "This page is for the pod’s owner",
  "owner.body":
    "Only the person who owns this pod can open this page. Ask them if you need something here.",
  home: "Back to home",
  signOut: "Sign out",
  signOutFailed: "Couldn’t sign you out",
  signOutFailedHint:
    "The pod didn’t confirm. You’re still signed in. Try again.",
} as const;

export const fr: Catalog<typeof en> = {
  title: "Cette page est réservée aux administrateurs",
  body: "Seul un administrateur du Synap de votre entreprise peut ouvrir cette page. Demandez-lui si vous en avez besoin.",
  "owner.title": "Cette page est réservée au propriétaire du pod",
  "owner.body":
    "Seule la personne à qui appartient ce pod peut ouvrir cette page. Demandez-lui si vous en avez besoin.",
  home: "Retour à l’accueil",
  signOut: "Se déconnecter",
  signOutFailed: "Impossible de vous déconnecter",
  signOutFailedHint:
    "Le pod n’a pas confirmé. Vous êtes toujours connecté. Réessayez.",
};

/** `/forbidden`'s translator, in the ambient catalog locale. */
export function forbiddenT() {
  return createT(ambientCatalogLocale(), { en, fr });
}
