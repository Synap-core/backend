/**
 * The words of the project × space lens page (`@synap-core/types/i18n`
 * catalogs): English is the source and the type. DRAFT French ("vous"),
 * awaiting the founder's review.
 */
import { type Catalog } from "@synap-core/types/i18n";

export const en = {
  "lens.projectNotFound": "This project doesn’t exist, or you can’t see it.",
  "lens.projectLoadFailed": "This project couldn’t be loaded.",
  "lens.spaceNotFound": "This space doesn’t exist, or you can’t see it.",
  "lens.spaceLoadFailed": "This space couldn’t be loaded.",
  "lens.unfiltered":
    "This Home isn’t narrowed to {project}: it shows all of {space}.",
  "lens.failed": "This place couldn’t be read. Try again",
  "lens.pod": "Your pod",
  "lens.pod.aria": "Your pod",
  "lens.menu": "About {place} and more",
  "lens.about": "About {project}",
  "lens.changeHome": "Change Home",
  "lens.wholeSpaceNamed": "{space}, whole space",
  "lens.leave": "Leave {place}",
  "lens.about.title": "About {project}",
  "lens.about.none": "This project has no description yet.",
  "lens.about.close": "Close",
  "lens.about.readAll": "Read all",
  "lens.about.spaces": "{n, plural, one {# space} other {# spaces}}",
  "lens.about.created": "Created {date}",
  "lens.signedIn": "Signed in to {host}",
  "lens.parent": "Inside {name}",
};

export const fr: Catalog<typeof en> = {
  "lens.projectNotFound":
    "Ce projet n’existe pas, ou vous ne pouvez pas le voir.",
  "lens.projectLoadFailed": "Ce projet n’a pas pu être chargé.",
  "lens.spaceNotFound":
    "Cet espace n’existe pas, ou vous ne pouvez pas le voir.",
  "lens.spaceLoadFailed": "Cet espace n’a pas pu être chargé.",
  "lens.unfiltered":
    "Cet accueil n’est pas limité à {project} : il montre tout {space}.",
  "lens.failed": "Cet endroit n’a pas pu être lu. Réessayer",
  "lens.pod": "Votre pod",
  "lens.pod.aria": "Votre pod",
  "lens.menu": "À propos de {place} et plus",
  "lens.about": "À propos de {project}",
  "lens.changeHome": "Changer d’accueil",
  "lens.wholeSpaceNamed": "{space}, tout l’espace",
  "lens.leave": "Quitter {place}",
  "lens.about.title": "À propos de {project}",
  "lens.about.none": "Ce projet n’a pas encore de description.",
  "lens.about.close": "Fermer",
  "lens.about.readAll": "Tout lire",
  "lens.about.spaces": "{n, plural, one {# espace} other {# espaces}}",
  "lens.about.created": "Créé le {date}",
  "lens.signedIn": "Connecté à {host}",
  "lens.parent": "Dans {name}",
};

export const LENS_CATALOGS = { en, fr };
