/**
 * Words the console's plain-TypeScript doors say to a person (sign-in
 * recovery), as catalogs (`@synap-core/types/i18n`): English is the source
 * and the type. DRAFT French ("vous"), awaiting the founder's review.
 */
import {
  ambientCatalogLocale,
  createT,
  type Catalog,
} from "@synap-core/types/i18n";

export const en = {
  "cookieScope.title": "You're signed in, but this page can't tell yet.",
  "cookieScope.body":
    "Reload the page. If you land here again, this pod's sign-in isn't shared with the address you opened it at — open the console from the pod's own address, or ask whoever runs the pod.",
  "unconfirmed.signedOut.title": "Sign in again",
  "unconfirmed.signedOut.body":
    "This browser's sign-in to the console has ended.",
  "unconfirmed.signedOut.action": "Sign in",
  "unconfirmed.limited.title": "You're still signed in",
  "unconfirmed.limited.now":
    "Synap asked for a short pause. You can continue now.",
  "unconfirmed.limited.action": "Continue",
  "unconfirmed.down.title": "Your pod didn't answer just now",
  "unconfirmed.down.body":
    "The pod is busy or restarting, so the console couldn't check your sign-in. Nothing was signed out. Try again in a few seconds.",
  "unconfirmed.down.action": "Try again",
  "signInAgain.app": "{name} asks you to confirm it's you.",
  "signInAgain.anApp": "An app asks you to confirm it's you.",
  "signInAgain.settings": "Sign in again to change your security settings.",
  "rateLimited.wait":
    "Synap asked for a short pause. You can continue in {n, plural, one {# second} other {# seconds}}.",
} as const;

export const fr: Catalog<typeof en> = {
  "cookieScope.title":
    "Vous êtes connecté, mais cette page ne le voit pas encore.",
  "cookieScope.body":
    "Rechargez la page. Si vous revenez ici, la connexion n’est pas partagée avec l’adresse utilisée : ouvrez la console depuis l’adresse propre à votre espace, ou demandez à la personne qui l’administre.",
  "unconfirmed.signedOut.title": "Reconnectez-vous",
  "unconfirmed.signedOut.body":
    "Votre connexion à la console, dans ce navigateur, est terminée.",
  "unconfirmed.signedOut.action": "Se connecter",
  "unconfirmed.limited.title": "Vous êtes toujours connecté",
  "unconfirmed.limited.now":
    "Synap a demandé une courte pause. Vous pouvez continuer.",
  "unconfirmed.limited.action": "Continuer",
  "unconfirmed.down.title": "Votre espace n’a pas répondu",
  "unconfirmed.down.body":
    "Il est occupé ou redémarre : la console n’a pas pu vérifier votre connexion. Vous n’avez pas été déconnecté. Réessayez dans quelques secondes.",
  "unconfirmed.down.action": "Réessayer",
  "signInAgain.app": "{name} vous demande de confirmer que c’est bien vous.",
  "signInAgain.anApp":
    "Une application vous demande de confirmer que c’est bien vous.",
  "signInAgain.settings": "Reconnectez-vous pour modifier votre sécurité.",
  "rateLimited.wait":
    "Synap a demandé une courte pause. Vous pourrez continuer dans {n, plural, one {# seconde} other {# secondes}}.",
};

/** The console doors' translator, in the ambient catalog locale. */
export function libT() {
  return createT(ambientCatalogLocale(), { en, fr });
}
