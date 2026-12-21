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
  "lens.wholeSpace": "Whole space",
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
  "lens.wholeSpace": "Tout l’espace",
};

export const LENS_CATALOGS = { en, fr };
