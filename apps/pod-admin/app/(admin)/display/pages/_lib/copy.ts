/**
 * Display › Pages: its words, as catalogs (`@synap-core/types/i18n`).
 * English is the source and the type. DRAFT French ("vous"), awaiting the
 * founder's review.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "type.html": "HTML artifact",
  "type.document": "Document",
  "filter.attached": "Attached",
  "filter.attached.all": "Attached or not",
  "attached.yes": "Attached",
  "attached.no": "Not attached",
  "list.title": "Pages",
  "list.hint":
    "A page is a visual report of a document: open its source from its details. A page only reads what it declared.",
  "list.failed":
    "Couldn't read the pages. The pod did not answer. Your pages are not gone, and nothing was changed.",
  "list.empty":
    "No pages yet. An HTML artifact, or a document attached to an object as its surface, shows here.",
  "list.emptyFiltered": "No pages match these filters.",
  "row.untitled": "Untitled page",
  "row.podWide": "Pod-wide",
  "row.attachedTo":
    "{n, plural, one {attached to # object} other {attached to # objects}}",
  "row.notAttached": "not attached",
  "row.changed": "changed {when}",
  "mark.attached": "Attached",
  "view.preview": "Preview",
  "view.html": "HTML",
  "view.source": "Source",
  "tab.settings": "Settings",
  "tab.reads": "Reads",
  "tab.attached": "Attached to",
  "settings.about": "About",
  "settings.type": "Type",
  "settings.space": "Lives in",
  "settings.changed": "Changed",
  "reads.title": "What it can read",
  "reads.none": "No pod data: it reads nothing.",
  "reads.any": "Anything you can read",
  "reads.failed": "Couldn’t read what this page may read.",
  "row.spaceFailed": "Couldn’t read its space",
  "row.spaceUnknown": "A space you cannot see",
  "attached.title": "Objects that carry it",
  "attached.count":
    "{n, plural, =0 {Not attached to any object} one {Attached to # object} other {Attached to # objects}}",
  "attached.open": "See every attached surface",
  "source.title": "Source document",
  "source.none": "No source document is recorded for this page.",
  "source.missing":
    "A page records its source when it links its document and that document links back to it.",
  "source.failed": "Couldn’t check this page’s source document.",
  "source.untitled": "Untitled document",
  "source.hidden":
    "This page links a document you cannot open: its source may be that one.",
  "source.more":
    "This page links more documents than were checked: its source may be among them.",
} as const;

export const fr: Catalog<typeof en> = {
  "type.html": "Artefact HTML",
  "type.document": "Document",
  "filter.attached": "Attachée",
  "filter.attached.all": "Attachée ou non",
  "attached.yes": "Attachée",
  "attached.no": "Non attachée",
  "list.title": "Pages",
  "list.hint":
    "Une page est le rapport visuel d’un document : ouvrez sa source depuis ses détails. Une page ne lit que ce qu’elle a déclaré.",
  "list.failed":
    "Impossible de lire les pages. Le pod n’a pas répondu. Vos pages ne sont pas perdues, et rien n’a été modifié.",
  "list.empty":
    "Aucune page pour l’instant. Un artefact HTML, ou un document attaché à un objet comme surface, s’affiche ici.",
  "list.emptyFiltered": "Aucune page ne correspond à ces filtres.",
  "row.untitled": "Page sans titre",
  "row.podWide": "Tout le pod",
  "row.attachedTo":
    "{n, plural, one {attachée à # objet} other {attachée à # objets}}",
  "row.notAttached": "non attachée",
  "row.changed": "modifiée {when}",
  "mark.attached": "Attachée",
  "view.preview": "Aperçu",
  "view.html": "HTML",
  "view.source": "Source",
  "tab.settings": "Réglages",
  "tab.reads": "Lectures",
  "tab.attached": "Attachée à",
  "settings.about": "À propos",
  "settings.type": "Type",
  "settings.space": "Se trouve dans",
  "settings.changed": "Modifiée",
  "reads.title": "Ce qu’elle peut lire",
  "reads.none": "Aucune donnée du pod : elle ne lit rien.",
  "reads.any": "Tout ce que vous pouvez lire",
  "reads.failed": "Impossible de lire ce que cette page peut lire.",
  "row.spaceFailed": "Impossible de lire son espace",
  "row.spaceUnknown": "Un espace que vous ne voyez pas",
  "attached.title": "Objets qui la portent",
  "attached.count":
    "{n, plural, =0 {Attachée à aucun objet} one {Attachée à # objet} other {Attachée à # objets}}",
  "attached.open": "Voir toutes les surfaces attachées",
  "source.title": "Document source",
  "source.none": "Aucun document source n’est enregistré pour cette page.",
  "source.missing":
    "Une page enregistre sa source quand elle renvoie à son document et que ce document renvoie vers la page.",
  "source.failed": "Impossible de vérifier le document source de cette page.",
  "source.untitled": "Document sans titre",
  "source.hidden":
    "Cette page renvoie à un document que vous ne pouvez pas ouvrir : sa source est peut-être celui-ci.",
  "source.more":
    "Cette page renvoie à plus de documents que ceux vérifiés : sa source est peut-être parmi eux.",
};

export const CATALOGS = { en, fr };
