/**
 * The words of a page shared with one person (`/shared/<id>`). English is the
 * source and the type; DRAFT French ("vous"), awaiting the founder's review.
 * Every miss reads the same: the pod does not say which one it was.
 */
import { createT, type Catalog, type Locale } from "@synap-core/types/i18n";

export const en = {
  loading: "Opening the page…",
  untitled: "Untitled page",
  sharedBy: "Shared with you by {name} on {date}",
  sharedOn: "Shared with you on {date}",
  "copy.all": "A copy of a view as it was that day. Rows: {rows}.",
  "copy.first":
    "A copy of a view as it was that day. It holds the first {rows} rows; the view has more.",
  "missing.title": "This page isn’t shared with you",
  "missing.body":
    "It may have been shared with another email, or its owner stopped sharing it.",
  "failed.title": "The page couldn’t be opened",
  "failed.body": "Check your connection and try again.",
  retry: "Try again",
} as const;

export const fr: Catalog<typeof en> = {
  loading: "Ouverture de la page…",
  untitled: "Page sans titre",
  sharedBy: "Partagée avec vous par {name} le {date}",
  sharedOn: "Partagée avec vous le {date}",
  "copy.all":
    "Une copie d’une vue telle qu’elle était ce jour-là. Lignes : {rows}.",
  "copy.first":
    "Une copie d’une vue telle qu’elle était ce jour-là. Elle contient les {rows} premières lignes ; la vue en contient d’autres.",
  "missing.title": "Cette page n’est pas partagée avec vous",
  "missing.body":
    "Elle a peut-être été partagée avec une autre adresse, ou son propriétaire a cessé de la partager.",
  "failed.title": "La page n’a pas pu être ouverte",
  "failed.body": "Vérifiez votre connexion, puis réessayez.",
  retry: "Réessayer",
};

export function sharedPageT(locale: Locale) {
  return createT(locale, { en, fr });
}
