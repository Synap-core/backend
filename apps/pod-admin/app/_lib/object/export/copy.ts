/**
 * The words of a document's Export menu (`export-menu.tsx`) and its print
 * view (`app/open/_views/document-print-view.tsx`), as catalogs
 * (`@synap-core/types/i18n`): English is the source and the type. DRAFT
 * French ("vous"), awaiting the founder's review.
 *
 * "document" and "space" appear inside whole sentences here, not as a label
 * for a kind token, so they are copy, not vocabulary (`resolveObjectNoun`
 * gives a bare noun, and French needs the article and agreement each
 * sentence carries: `rules/vocabulary`, "What does NOT belong").
 */
import {
  ambientCatalogLocale,
  createT,
  type Catalog,
} from "@synap-core/types/i18n";

export const en = {
  "export.trigger": "Export",
  "export.trigger.running": "Making the PDF…",
  "export.trigger.aria": "Export this document",
  "export.menu": "Export",
  "export.pod": "PDF on the pod",
  "export.pod.desc":
    "A PDF file kept on the pod, readable by whoever reads this document.",
  "export.pod.off": "The PDF engine is off on this pod. Use Print instead.",
  "export.pod.down":
    "The PDF engine isn’t answering right now. Use Print, or try again later.",
  "export.pod.checking": "Checking the PDF engine…",
  "export.pod.unchecked": "Couldn’t check the PDF engine. Use Print instead.",
  "export.pod.running": "Making the PDF. It can take up to 3 minutes.",
  "export.pod.readOnly":
    "You can read this document but can’t add to the space it’s kept in. Use Print instead.",
  "export.pod.keepUnchecked":
    "Couldn’t check whether a PDF can be kept with this document. Use Print instead.",
  "export.print": "Print or save as PDF",
  "export.print.desc":
    "Opens a print view; your browser saves it as a PDF on this computer. Nothing is written to the pod.",
  "export.page":
    "A web page runs in a sandboxed frame, which can’t be printed or made into a PDF from here.",
  "export.notText": "Only a text document can be exported from here.",
  "export.loading": "Reading the document…",
  "export.unread": "Couldn’t read the document, so it can’t be exported.",
  "export.done": "PDF ready",
  "export.done.aria": "PDF ready: open {title}",
  "export.done.live": "PDF ready: {title}",
  "export.sent": "Sent for review",
  "export.sent.aria": "Sent for review: open the review of the PDF",
  "export.failed.engineOff":
    "The PDF engine is off on this pod, so no PDF was made. Use Print instead.",
  "export.failed.engineDown":
    "The PDF engine isn’t answering, so no PDF was made. Try again in a few minutes.",
  "export.failed.timeout":
    "The PDF engine took too long, so no PDF was made. Try again later, or use Print.",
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
  "export.trigger": "Exporter",
  "export.trigger.running": "Création du PDF…",
  "export.trigger.aria": "Exporter ce document",
  "export.menu": "Exporter",
  "export.pod": "PDF sur le pod",
  "export.pod.desc":
    "Un fichier PDF gardé sur le pod, lisible par les personnes qui lisent ce document.",
  "export.pod.off":
    "Le moteur PDF est éteint sur ce pod. Utilisez plutôt Imprimer.",
  "export.pod.down":
    "Le moteur PDF ne répond pas pour l’instant. Utilisez Imprimer, ou réessayez plus tard.",
  "export.pod.checking": "Vérification du moteur PDF…",
  "export.pod.unchecked":
    "Impossible de vérifier le moteur PDF. Utilisez plutôt Imprimer.",
  "export.pod.running":
    "Création du PDF en cours. Cela peut prendre jusqu’à 3 minutes.",
  "export.pod.readOnly":
    "Vous pouvez lire ce document, mais pas ajouter à l’espace où il est gardé. Utilisez plutôt Imprimer.",
  "export.pod.keepUnchecked":
    "Impossible de vérifier si un PDF peut être gardé avec ce document. Utilisez plutôt Imprimer.",
  "export.print": "Imprimer ou enregistrer en PDF",
  "export.print.desc":
    "Ouvre une vue d’impression ; votre navigateur l’enregistre en PDF sur cet ordinateur. Rien n’est écrit sur le pod.",
  "export.page":
    "Une page web s’exécute dans un cadre isolé, qui ne peut être ni imprimé ni transformé en PDF d’ici.",
  "export.notText": "Seul un document texte peut être exporté d’ici.",
  "export.loading": "Lecture du document…",
  "export.unread":
    "Impossible de lire le document, il ne peut donc pas être exporté.",
  "export.done": "PDF prêt",
  "export.done.aria": "PDF prêt : ouvrir {title}",
  "export.done.live": "PDF prêt : {title}",
  "export.sent": "Envoyé pour validation",
  "export.sent.aria": "Envoyé pour validation : ouvrir la validation du PDF",
  "export.failed.engineOff":
    "Le moteur PDF est éteint sur ce pod : aucun PDF n’a été créé. Utilisez plutôt Imprimer.",
  "export.failed.engineDown":
    "Le moteur PDF ne répond pas : aucun PDF n’a été créé. Réessayez dans quelques minutes.",
  "export.failed.timeout":
    "Le moteur PDF a mis trop de temps : aucun PDF n’a été créé. Réessayez plus tard, ou utilisez Imprimer.",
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

/** The Export menu's and print view's translator, in the ambient catalog locale. */
export function exportT() {
  return createT(ambientCatalogLocale(), { en, fr });
}

export type ExportCopyKey = keyof typeof en;
