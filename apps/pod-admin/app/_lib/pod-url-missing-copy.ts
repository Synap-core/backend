/**
 * The words of the "no pod address" notice, as catalogs
 * (`@synap-core/types/i18n`): English is the source and the type. DRAFT
 * French, awaiting the founder's review.
 */
import {
  ambientCatalogLocale,
  createT,
  type Catalog,
} from "@synap-core/types/i18n";

export const en = {
  title: "The console didn’t load its settings",
  body: "It doesn’t know where your pod is, so it stopped before sending anything. Nothing was signed out. Reload the page; if this stays, the console needs a restart.",
  reload: "Reload",
} as const;

export const fr: Catalog<typeof en> = {
  title: "La console n’a pas chargé ses réglages",
  body: "Elle ne sait pas où se trouve votre pod, elle s’est donc arrêtée avant d’envoyer quoi que ce soit. Personne n’a été déconnecté. Rechargez la page ; si cela persiste, la console doit être redémarrée.",
  reload: "Recharger",
};

export function podUrlMissingT() {
  return createT(ambientCatalogLocale(), { en, fr });
}
