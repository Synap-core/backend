/**
 * Words of the content renderers' marks (a reference in prose, a text
 * change's readings: `document-changes.tsx`), as catalogs
 * (`@synap-core/types/i18n`): English is the source and the type. DRAFT
 * French, awaiting the founder's review.
 */
import {
  ambientCatalogLocale,
  createT,
  type Catalog,
} from "@synap-core/types/i18n";

export const en = {
  "ref.failed": "Couldn’t look this up",
  "ref.retry": "Couldn’t look this up. Try again",
  "diff.added": "Added:",
  "diff.removed": "Removed:",
  "diff.addedLine": "Added",
  "diff.removedLine": "Removed",
  "diff.counts": " lines: {added} added, {removed} removed",
  "diff.reading.label": "Read this change as",
  "diff.reading.changes": "Changes",
  "diff.reading.side": "Side by side",
  "diff.reading.lines": "Lines",
  // The other readings of a change its page draws with marks, behind a door.
  "diff.more": "More",
  "diff.back": "Back to the document",
  "diff.fold.paragraph":
    "{n, plural, one {Show # unchanged paragraph} other {Show # unchanged paragraphs}}",
  "diff.fold.line":
    "{n, plural, one {Show # unchanged line} other {Show # unchanged lines}}",
} as const;

export const fr: Catalog<typeof en> = {
  "ref.failed": "Impossible de retrouver ceci",
  "ref.retry": "Impossible de retrouver ceci. Réessayer",
  "diff.added": "Ajouté :",
  "diff.removed": "Retiré :",
  "diff.addedLine": "Ajoutée",
  "diff.removedLine": "Retirée",
  "diff.counts":
    " lignes : {added, plural, one {# ajoutée} other {# ajoutées}}, {removed, plural, one {# retirée} other {# retirées}}",
  "diff.reading.label": "Lire ce changement comme",
  "diff.reading.changes": "Changements",
  "diff.reading.side": "Côte à côte",
  "diff.reading.lines": "Lignes",
  "diff.more": "Plus",
  "diff.back": "Retour au document",
  "diff.fold.paragraph":
    "{n, plural, one {Afficher # paragraphe inchangé} other {Afficher # paragraphes inchangés}}",
  "diff.fold.line":
    "{n, plural, one {Afficher # ligne inchangée} other {Afficher # lignes inchangées}}",
};

/** The content marks' translator, in the ambient catalog locale. */
export function contentMarksT() {
  return createT(ambientCatalogLocale(), { en, fr });
}
