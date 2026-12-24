/**
 * "Make a page from a document": its words, as catalogs
 * (`@synap-core/types/i18n`). English is the source and the type. DRAFT
 * French ("vous"), awaiting the founder's review.
 *
 * Words this feature does NOT own: the nouns ("Page", "Document") and the
 * verbs "Open" and "Close", "Try again" (`@synap-core/types/vocabulary`:
 * `resolveObjectNoun`, `resolveActionLabel`).
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "door.label": "Make a page",
  "sheet.title": "Make a page from {title}",
  "sheet.lead":
    "Your document stays as it is. The page is drawn from its text.",
  "sheet.look.label": "Look",
  "look.page": "Page",
  "look.page.line": "A page to read, in one column.",
  "look.slides": "Slides",
  "look.slides.line": "A deck: one slide for each section.",
  "look.report": "Report",
  "look.report.line": "A report with a cover and contents.",
  "sheet.make": "Make it",
  "sheet.making": "Making the page…",
  "sheet.failed": "The page couldn’t be made. Nothing was changed.",
  "sheet.refused": "You can’t make a page in this document’s space.",
  "made.created": "Made from {title}.",
  "made.regenerated":
    "A new version of the page is made. The earlier version is kept in its history.",
  "made.back": "Back to the document",
  "source.madeFrom": "Made from",
  "source.unreadable": "Made from a document you can’t open",
  "source.changed": "The document changed since this page was made.",
  "source.regenerate": "Regenerate",
  "source.regenerating": "Regenerating…",
  "source.regenerated":
    "A new version of the page is made. The earlier version is kept.",
  "source.readFailed": "Couldn’t check the page’s document.",
} as const;

export const fr: Catalog<typeof en> = {
  "door.label": "Créer une page",
  "sheet.title": "Créer une page à partir de {title}",
  "sheet.lead":
    "Votre document reste tel quel. La page est composée à partir de son texte.",
  "sheet.look.label": "Style",
  "look.page": "Page",
  "look.page.line": "Une page à lire, sur une colonne.",
  "look.slides": "Diaporama",
  "look.slides.line": "Une présentation : une diapositive par section.",
  "look.report": "Rapport",
  "look.report.line": "Un rapport avec une couverture et un sommaire.",
  "sheet.make": "Créer",
  "sheet.making": "Création de la page…",
  "sheet.failed": "La page n’a pas pu être créée. Rien n’a été modifié.",
  "sheet.refused":
    "Vous ne pouvez pas créer de page dans l’espace de ce document.",
  "made.created": "Créée à partir de {title}.",
  "made.regenerated":
    "Une nouvelle version de la page est créée. La version précédente est conservée dans son historique.",
  "made.back": "Retour au document",
  "source.madeFrom": "Créée à partir de",
  "source.unreadable":
    "Créée à partir d’un document que vous ne pouvez pas ouvrir",
  "source.changed": "Le document a changé depuis la création de cette page.",
  "source.regenerate": "Régénérer",
  "source.regenerating": "Régénération…",
  "source.regenerated":
    "Une nouvelle version de la page est créée. La version précédente est conservée.",
  "source.readFailed": "Impossible de vérifier le document de la page.",
};

export const MAKE_PAGE_CATALOGS = { en, fr };
