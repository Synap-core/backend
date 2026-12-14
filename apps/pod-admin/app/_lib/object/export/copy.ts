/**
 * The words of the Share popover (`../share/share-menu.tsx`), its Download
 * section (`download-section.tsx`) and the print view
 * (`app/open/_views/document-print-view.tsx`), as catalogs
 * (`@synap-core/types/i18n`): English is the source and the type. DRAFT
 * French ("vous"), awaiting the founder's review.
 *
 * The trigger's "Share" is the vocabulary's verb (`resolveActionLabel`), not
 * a word of this catalog. There is no "export" verb in the vocabulary: what
 * the person reads says Download (founder, 11 Dec 2026). The keys keep their
 * `export.*` names where the words were already the Export menu's.
 *
 * "document", "page" and "space" appear inside whole sentences here, not as a
 * label for a kind token, so they are copy, not vocabulary
 * (`resolveObjectNoun` gives a bare noun, and French needs the article and
 * agreement each sentence carries: `rules/vocabulary`, "What does NOT
 * belong").
 */
import {
  ambientCatalogLocale,
  createT,
  type Catalog,
} from "@synap-core/types/i18n";

export const en = {
  "share.running": "Making the PDF…",
  "share.link.title": "Send a link",
  "share.link.audience.document":
    "Anyone who can already open this document can open the link. It gives no one new access.",
  "share.link.audience.page":
    "Anyone who can already open this page can open the link. It gives no one new access.",
  "share.link.copy": "Copy link",
  "share.link.copied": "Link copied",
  "share.link.copyFailed":
    "Couldn’t copy the link. Copy it from your browser’s address bar.",
  "share.download.title": "Download a copy",
  "download.pdf": "PDF",
  "download.pdf.pod":
    "Makes a PDF and keeps it with this document, for anyone who can read it.",
  "download.pdf.off":
    "PDFs aren’t made here, so this opens a print view, where your browser can save it as a PDF.",
  "download.pdf.down":
    "A PDF can’t be made here right now, so this opens a print view, where your browser can save it as a PDF.",
  "download.pdf.checking": "Checking whether a PDF can be made here…",
  "download.pdf.unchecked":
    "Couldn’t check whether a PDF can be made here, so this opens a print view, where your browser can save it as a PDF.",
  "download.pdf.readOnly":
    "You can read this document but can’t add to the space it’s kept in, so this opens a print view, where your browser can save it as a PDF.",
  "download.pdf.keepUnchecked":
    "Couldn’t check whether a PDF can be kept with this document, so this opens a print view, where your browser can save it as a PDF.",
  "download.pdf.running": "Making the PDF. It can take up to 3 minutes.",
  "download.markdown": "Markdown (.md)",
  "download.markdown.desc": "The document’s text, as a file on this computer.",
  "download.markdown.failed": "The Markdown copy couldn’t be made.",
  "download.print": "Print",
  "download.print.desc":
    "Opens a print view for paper or a PDF. Nothing is kept here.",
  "download.offReason": "{item}: {reason}",
  "export.page": "A web page can’t be downloaded or printed from here yet.",
  "export.notText":
    "Only a text document can be downloaded or printed from here.",
  "export.loading": "Reading the document…",
  "export.unread": "Couldn’t read the document, so no copy can be made.",
  "export.done": "PDF ready",
  "export.done.aria": "PDF ready: open {title}",
  "export.done.live": "PDF ready: {title}",
  "export.sent": "Sent for review",
  "export.sent.aria": "Sent for review: open the review of the PDF",
  "export.failed.engineOff":
    "PDFs aren’t made here, so no PDF was made. Use Print instead.",
  "export.failed.engineDown":
    "The PDF couldn’t be made right now. Try again in a few minutes.",
  "export.failed.timeout":
    "Making the PDF took too long, so none was made. Try again later, or use Print.",
  "export.failed.notReadable":
    "This document isn’t one you can read, so no PDF was made.",
  "export.failed.notKept":
    "You can read this document but can’t add to the space it’s kept in, so no PDF was made. Use Print instead.",
  "export.failed.notText":
    "Only a text document can be made into a PDF, so no PDF was made.",
  "export.failed.other": "The PDF couldn’t be made.",
  "print.bar.aria": "Print view",
  "print.print": "Print",
  "print.back": "Back to the document",
  "print.hint": "Your browser’s print dialog can save it as a PDF.",
  "print.loading": "Preparing the print view…",
  "print.failed": "This document couldn’t be read for printing.",
  "print.retry": "Try again",
  "print.untitled": "Untitled document",
} as const;

export const fr: Catalog<typeof en> = {
  "share.running": "Création du PDF…",
  "share.link.title": "Envoyer un lien",
  "share.link.audience.document":
    "Les personnes qui peuvent déjà ouvrir ce document peuvent ouvrir le lien. Il ne donne accès à personne d’autre.",
  "share.link.audience.page":
    "Les personnes qui peuvent déjà ouvrir cette page peuvent ouvrir le lien. Il ne donne accès à personne d’autre.",
  "share.link.copy": "Copier le lien",
  "share.link.copied": "Lien copié",
  "share.link.copyFailed":
    "Impossible de copier le lien. Copiez-le depuis la barre d’adresse de votre navigateur.",
  "share.download.title": "Télécharger une copie",
  "download.pdf": "PDF",
  "download.pdf.pod":
    "Crée un PDF et le garde avec ce document, lisible par toute personne qui peut lire ce document.",
  "download.pdf.off":
    "Les PDF ne sont pas créés ici : une vue d’impression s’ouvre, où votre navigateur peut l’enregistrer en PDF.",
  "download.pdf.down":
    "Impossible de créer un PDF ici pour l’instant : une vue d’impression s’ouvre, où votre navigateur peut l’enregistrer en PDF.",
  "download.pdf.checking": "Vérification : un PDF peut-il être créé ici ?",
  "download.pdf.unchecked":
    "Impossible de vérifier si un PDF peut être créé ici : une vue d’impression s’ouvre, où votre navigateur peut l’enregistrer en PDF.",
  "download.pdf.readOnly":
    "Vous pouvez lire ce document, mais pas ajouter à l’espace où il est gardé : une vue d’impression s’ouvre, où votre navigateur peut l’enregistrer en PDF.",
  "download.pdf.keepUnchecked":
    "Impossible de vérifier si un PDF peut être gardé avec ce document : une vue d’impression s’ouvre, où votre navigateur peut l’enregistrer en PDF.",
  "download.pdf.running":
    "Création du PDF en cours. Cela peut prendre jusqu’à 3 minutes.",
  "download.markdown": "Markdown (.md)",
  "download.markdown.desc":
    "Le texte du document, en fichier sur cet ordinateur.",
  "download.markdown.failed": "La copie Markdown n’a pas pu être créée.",
  "download.print": "Imprimer",
  "download.print.desc":
    "Ouvre une vue d’impression, sur papier ou en PDF. Rien n’est gardé ici.",
  "download.offReason": "{item} : {reason}",
  "export.page":
    "Une page web ne peut pas encore être téléchargée ni imprimée d’ici.",
  "export.notText":
    "Seul un document texte peut être téléchargé ou imprimé d’ici.",
  "export.loading": "Lecture du document…",
  "export.unread":
    "Impossible de lire le document : aucune copie ne peut être créée.",
  "export.done": "PDF prêt",
  "export.done.aria": "PDF prêt : ouvrir {title}",
  "export.done.live": "PDF prêt : {title}",
  "export.sent": "Envoyé pour validation",
  "export.sent.aria": "Envoyé pour validation : ouvrir la validation du PDF",
  "export.failed.engineOff":
    "Les PDF ne sont pas créés ici : aucun PDF n’a été créé. Utilisez plutôt Imprimer.",
  "export.failed.engineDown":
    "Le PDF n’a pas pu être créé pour l’instant. Réessayez dans quelques minutes.",
  "export.failed.timeout":
    "La création du PDF a pris trop de temps : aucun PDF n’a été créé. Réessayez plus tard, ou utilisez Imprimer.",
  "export.failed.notReadable":
    "Vous ne pouvez pas lire ce document : aucun PDF n’a été créé.",
  "export.failed.notKept":
    "Vous pouvez lire ce document, mais pas ajouter à l’espace où il est gardé : aucun PDF n’a été créé. Utilisez plutôt Imprimer.",
  "export.failed.notText":
    "Seul un document texte peut devenir un PDF : aucun PDF n’a été créé.",
  "export.failed.other": "Le PDF n’a pas pu être créé.",
  "print.bar.aria": "Vue d’impression",
  "print.print": "Imprimer",
  "print.back": "Retour au document",
  "print.hint":
    "La fenêtre d’impression de votre navigateur peut l’enregistrer en PDF.",
  "print.loading": "Préparation de la vue d’impression…",
  "print.failed": "Ce document n’a pas pu être lu pour l’impression.",
  "print.retry": "Réessayer",
  "print.untitled": "Document sans titre",
};

/** The Share popover's and print view's translator, in the ambient catalog locale. */
export function exportT() {
  return createT(ambientCatalogLocale(), { en, fr });
}

export type ExportCopyKey = keyof typeof en;
