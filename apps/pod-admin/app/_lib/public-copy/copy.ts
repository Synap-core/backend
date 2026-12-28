/**
 * The words of the PUBLIC COPY page (`app/d/[token]`): what a stranger
 * holding a link reads. English is the source and the type; DRAFT French
 * ("vous"), awaiting the founder's review. The copy's own title and text are
 * content and are never translated.
 *
 * Every kind of miss (unknown, stopped, expired, never published) reads the
 * same words: the pod answers them with the same 404, and the page must not
 * tell them apart either.
 */
import { createT, type Catalog, type Locale } from "@synap-core/types/i18n";

export const en = {
  "page.title": "Shared copy",
  "page.loading": "Opening the copy…",
  "page.untitled": "Untitled copy",
  "page.publishedOn": "Published {date}",
  "page.readOnly":
    "A copy anyone with the link can read. It changes only when its author publishes it again.",
  "page.empty": "This copy has no text.",
  "page.notText":
    "This copy is a web page that can’t be shown. Its author can publish it again.",
  "page.file.pdf": "This copy is a PDF file, which can’t be opened here.",
  "page.file.docx": "This copy is a Word file, which can’t be opened here.",
  "page.file.whiteboard":
    "This copy is a whiteboard, which can’t be opened here.",
  "page.missing.title": "This link doesn’t open a copy",
  "page.missing.body":
    "The link may be mistyped, or its author may have stopped sharing it.",
  "page.closed.title": "This copy isn’t available right now",
  "page.closed.body":
    "Its author’s public pages are switched off. Try again later.",
  "page.failed.title": "The copy couldn’t be opened",
  "page.failed.body": "Check your connection and try again.",
  "page.retry": "Try again",
} as const;

export const fr: Catalog<typeof en> = {
  "page.title": "Copie partagée",
  "page.loading": "Ouverture de la copie…",
  "page.untitled": "Copie sans titre",
  "page.publishedOn": "Publiée le {date}",
  "page.readOnly":
    "Une copie que toute personne ayant le lien peut lire. Elle ne change que lorsque son auteur la publie à nouveau.",
  "page.empty": "Cette copie n’a pas de texte.",
  "page.notText":
    "Cette copie est une page web qui ne peut pas être affichée. Son auteur peut la publier à nouveau.",
  "page.file.pdf":
    "Cette copie est un fichier PDF, qui ne peut pas être ouvert ici.",
  "page.file.docx":
    "Cette copie est un fichier Word, qui ne peut pas être ouvert ici.",
  "page.file.whiteboard":
    "Cette copie est un tableau blanc, qui ne peut pas être ouvert ici.",
  "page.missing.title": "Ce lien n’ouvre aucune copie",
  "page.missing.body":
    "Le lien est peut-être mal saisi, ou son auteur a cessé de le partager.",
  "page.closed.title": "Cette copie n’est pas disponible pour l’instant",
  "page.closed.body":
    "Les pages publiques de son auteur sont désactivées. Réessayez plus tard.",
  "page.failed.title": "La copie n’a pas pu être ouverte",
  "page.failed.body": "Vérifiez votre connexion, puis réessayez.",
  "page.retry": "Réessayer",
};

/** The public copy page's translator, in the reader's language. */
export function publicCopyT(locale: Locale) {
  return createT(locale, { en, fr });
}

export type PublicCopyKey = keyof typeof en;
