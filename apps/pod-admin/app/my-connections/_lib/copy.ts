/**
 * Connected's words for "Apps your company uses", as catalogs
 * (`@synap-core/types/i18n`): English is the source and the type. DRAFT
 * French ("vous"), awaiting the founder's review. App names and domains are
 * content: passed in, never translated.
 */
import {
  ambientCatalogLocale,
  createT,
  type Catalog,
} from "@synap-core/types/i18n";

export const en = {
  "company.title": "Apps your company uses",
  "company.hint":
    "Your pod admin approved these apps for everyone. Each connects with no consent screen and works only in your own spaces.",
  "company.empty": "Your pod admin hasn’t approved an app for everyone yet.",
  "company.failed": "Couldn’t load the apps your company uses.",
  "company.retry": "Retry",
  "company.loading": "Loading the apps your company uses",
  "company.open": "Open",
  "company.synapApp": "Synap app",
} as const;

export const fr: Catalog<typeof en> = {
  "company.title": "Les apps qu’utilise votre entreprise",
  "company.hint":
    "L’admin de votre pod a approuvé ces apps pour tout le monde. Chacune se connecte sans écran de consentement et n’agit que dans vos propres espaces.",
  "company.empty":
    "L’admin de votre pod n’a pas encore approuvé d’app pour tout le monde.",
  "company.failed":
    "Impossible de charger les apps qu’utilise votre entreprise.",
  "company.retry": "Réessayer",
  "company.loading": "Chargement des apps qu’utilise votre entreprise",
  "company.open": "Ouvrir",
  "company.synapApp": "App Synap",
};

/** Connected's translator, in the ambient catalog locale. */
export function connectedT() {
  return createT(ambientCatalogLocale(), { en, fr });
}
