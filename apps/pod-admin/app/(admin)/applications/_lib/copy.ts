/**
 * The applications page's words, as catalogs (`@synap-core/types/i18n`):
 * English is the source and the type. DRAFT French ("vous"), awaiting the
 * founder's review.
 */
import {
  ambientCatalogLocale,
  createT,
  type Catalog,
} from "@synap-core/types/i18n";

export const en = {
  connect: "Connect an app",
  "filter.label": "How it connects",
  "filter.all": "All apps",
  waiting:
    "{n, plural, one {# app request waiting} other {# app requests waiting}}",
  "made.title": "Made on your pod",
  "made.hint":
    "Your data, turned into something to use or to show: a site, a portfolio, a private tool.",
  "made.empty":
    "Nothing is made on this pod yet. An app made from a playbook, or a site from the Website Factory, shows here.",
  "made.failed": "Couldn’t load what is made on your pod.",
  "made.partlyFailed.records":
    "Couldn’t load the app records, so they are missing here.",
  "made.partlyFailed.sites":
    "Couldn’t load the published sites, so they are missing here.",
  "made.retry": "Retry",
  "made.unnamed": "Untitled app",
  "made.site.unnamed": "Site",
  "made.site.notRecorded": "Site, not recorded yet",
  "made.reads": "Reads {kinds}",
  "using.title": "Using your pod",
} as const;

export const fr: Catalog<typeof en> = {
  connect: "Connecter une app",
  "filter.label": "Comment elle se connecte",
  "filter.all": "Toutes les apps",
  waiting:
    "{n, plural, one {# demande d’app en attente} other {# demandes d’app en attente}}",
  "made.title": "Faites sur votre pod",
  "made.hint":
    "Vos données, devenues quelque chose à utiliser ou à montrer : un site, un portfolio, un outil privé.",
  "made.empty":
    "Rien n’est encore fait sur ce pod. Une app faite à partir d’un playbook, ou un site du Website Factory, apparaît ici.",
  "made.failed": "Impossible de charger ce qui est fait sur votre pod.",
  "made.partlyFailed.records":
    "Impossible de charger les fiches d’app : elles manquent ici.",
  "made.partlyFailed.sites":
    "Impossible de charger les sites publiés : ils manquent ici.",
  "made.retry": "Réessayer",
  "made.unnamed": "App sans titre",
  "made.site.unnamed": "Site",
  "made.site.notRecorded": "Site, pas encore enregistré",
  "made.reads": "Lit {kinds}",
  "using.title": "Qui utilisent votre pod",
};

/** The applications page's translator, in the ambient catalog locale. */
export function applicationsT() {
  return createT(ambientCatalogLocale(), { en, fr });
}
