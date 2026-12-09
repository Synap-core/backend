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
  "mine.title": "Made by you",
  "mine.hint": "The apps and sites you made on this pod.",
  "mine.empty":
    "You haven’t made an app on this pod yet. An app made from a playbook, or a site from the Website Factory, shows here.",
  "offers.title": "Yours, not recorded yet",
  "offers.hint":
    "Apps you connected to your pod. If you made one, record it as yours: it then shows above, with what it reads.",
  "offers.record": "Record it as yours",
  "offers.recorded": "Recorded",
  "offers.proposed": "Sent for review",
  "offers.recordFailed": "That app wasn’t recorded",
  "offers.failed": "Couldn’t read the apps you connected.",
  "offers.showAll": "Show all {n}",
  "offers.via.key": "Key app",
  "offers.via.podApp": "Signs in with your pod",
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
  "mine.title": "Faites par vous",
  "mine.hint": "Les apps et les sites que vous avez faits sur ce pod.",
  "mine.empty":
    "Vous n’avez pas encore fait d’app sur ce pod. Une app faite à partir d’un playbook, ou un site de la Website Factory, apparaît ici.",
  "offers.title": "À vous, pas encore enregistrées",
  "offers.hint":
    "Les apps que vous avez connectées à votre pod. Si vous en avez fait une, enregistrez-la comme la vôtre : elle apparaît alors au-dessus, avec ce qu’elle lit.",
  "offers.record": "L’enregistrer comme la vôtre",
  "offers.recorded": "Enregistrée",
  "offers.proposed": "Envoyée pour validation",
  "offers.recordFailed": "Cette app n’a pas été enregistrée",
  "offers.failed": "Impossible de lire les apps que vous avez connectées.",
  "offers.showAll": "Tout afficher ({n})",
  "offers.via.key": "App à clé",
  "offers.via.podApp": "Se connecte avec votre pod",
  "using.title": "Qui utilisent votre pod",
};

/** The applications page's translator, in the ambient catalog locale. */
export function applicationsT() {
  return createT(ambientCatalogLocale(), { en, fr });
}
