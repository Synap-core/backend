/**
 * Display › Cells words (`/display/cells`), as catalogs
 * (`@synap-core/types/i18n`): English is the source and the type. DRAFT
 * French ("vous"), awaiting the founder's review. "Retire" is the
 * vocabulary's (`resolveActionLabel`), not here.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "cells.title": "Cells",
  "cells.hint": "What draws each block of a board, a view or a page",
  "cells.noDescription": "No description.",
  "cells.filter.origin": "Origin",
  "cells.filter.anyOrigin": "Any origin",
  "cells.origin.built-in": "Built-in",
  "cells.origin.custom": "Custom",
  "cells.space.pod": "Every space",
  "cells.space.one": "One space",
  "cells.space.unread": "Space not read",
  "cells.used": "Used in {names}",
  "cells.used.more": "Used in {names} and {more} more",
  "cells.unused": "Not used",
  "cells.mark.used": "In use",
  "cells.unused.partial": "Not used where it could be checked",
  "cells.empty": "No cells on this pod.",
  "cells.noMatch": "No cell matches these filters.",
  "cells.custom.failed":
    "Couldn’t read this pod’s custom cells. Built-in cells are listed.",
  "cells.custom.failed.only": "Couldn’t read this pod’s custom cells.",
  "cells.usage.failed": "Couldn’t read where cells are used.",
  "cells.retire.title": "Retire {name}?",
  "cells.retire.consequence":
    "Boards, views and pages that use it say the cell is unavailable in its place. Nothing else changes, and it stays on the pod, retired.",
  "cells.retire.done": "{name} was retired.",
  "cells.retire.failed": "Couldn’t retire {name}. Nothing changed.",
  "cells.view.preview": "Preview",
  "cells.view.code": "Code",
  "cells.tab.settings": "Settings",
  "cells.tab.props": "Props & reads",
  "cells.settings.about": "About",
  "cells.settings.origin": "Origin",
  "cells.settings.space": "Lives in",
  "cells.settings.key": "Key",
  "cells.props.props": "Settings it takes",
  "cells.props.none": "None",
  "cells.props.failed": "Couldn’t read this cell.",
  "cells.use.open": "Use it for…",
  "cells.code.none": "No source to show here: the app draws this cell.",
  "cells.version.state.live": "Live v{n}",
  "cells.version.state.draft": "Draft v{n}",
  "cells.version.state.in_review": "In review v{n}",
  "cells.version.state.approved": "Approved v{n}",
  "cells.version.state.superseded": "Earlier v{n}",
  "cells.move.save": "Save draft v{n}",
  "cells.move.saveAny": "Save draft",
  "cells.move.send": "Send v{n} for review",
  "cells.move.approve": "Approve v{n}",
  "cells.move.approveNow": "Approve v{n} without review",
  "cells.move.openReview": "Open the review",
  "cells.waits.space": "Only an owner or admin of {space} can approve it.",
  "cells.waits.pod": "Only a pod admin can approve a cell every space draws.",
  "cells.waits.unknown": "Couldn’t read your role in this space.",
  "cells.waits.retry": "Try again",
  "cells.done.saved":
    "Draft v{n} saved. Nothing changes for anyone until it is approved.",
  "cells.done.sent": "v{n} sent for review.",
  "cells.done.alreadySent": "v{n} was already in review.",
  "cells.done.live": "v{n} is live.",
  "cells.done.noEffect": "Nothing changed: v{n} was already decided.",
  "cells.done.revised": "Draft v{n} started from v{from}.",
  "cells.failed.save": "Couldn’t save the draft. Nothing was kept.",
  "cells.failed.send": "Couldn’t send v{n} for review.",
  "cells.failed.approve": "Couldn’t approve v{n}. Nothing was made live.",
  "cells.failed.revise": "Couldn’t start a draft from v{n}.",
  "cells.versions.title": "Versions",
  "cells.versions.failed": "Couldn’t read this cell’s versions.",
  "cells.versions.none":
    "No version kept yet. Saving a draft keeps the first one.",
  "cells.versions.revise": "Revise as new draft",
  "cells.versions.showAll": "Show all {n}",
  "cells.versions.unsaved":
    "Save or discard your changes to open another version.",
  "cells.versions.readFailed": "Couldn’t read v{n}.",
  "cells.form.description": "Description",
  "cells.form.descriptionHint":
    "Say what it shows, for whom, and what matters most.",
  "cells.form.descriptionNote":
    "Describes the cell for the people who use it. Its code is changed in Code.",
  "cells.form.name": "Name",
  "cells.form.fromVersion":
    "Saving keeps a new draft from v{n}. Nothing changes for anyone until it is approved.",
  "cells.form.first":
    "Saving keeps a draft. Nothing changes for anyone until it is approved.",
  "cells.form.readOnly":
    "You can read this cell. Only its space’s editors change it.",
  "cells.form.discard": "Discard changes",
  "cells.form.source": "Source",
  "cells.form.advanced": "Advanced",
  "cells.form.propsJson": "Props (JSON Schema)",
  "cells.form.readsJson": "Declared reads (JSON)",
  "cells.form.required.name": "Enter a name",
  "cells.form.required.source": "Enter the cell’s source",
  "cells.form.json": "Enter valid JSON",
  "cells.form.object": "Enter a JSON object",
  "cells.form.unsavedPreview":
    "The preview shows v{n} as saved. Save the draft to preview your changes.",
  "cells.preview.sample": "v{n} on sample data",
  "cells.preview.mine": "v{n} on your data, read only",
  "cells.preview.optIn": "Run with my data…",
  "cells.preview.backToSample": "Back to sample data",
  "cells.preview.permissions.title": "Run v{n} with your data?",
  "cells.preview.permissions.reads": "It will read, as you:",
  "cells.preview.permissions.readOnly":
    "Read only: it cannot change anything, open links or reach other sites.",
  "cells.preview.permissions.run": "Run with my data",
  "cells.preview.permissions.cancel": "Cancel",
} as const;

export const fr: Catalog<typeof en> = {
  "cells.title": "Cellules",
  "cells.hint":
    "Ce qui dessine chaque bloc d’un tableau, d’une vue ou d’une page",
  "cells.noDescription": "Pas de description.",
  "cells.filter.origin": "Origine",
  "cells.filter.anyOrigin": "Toute origine",
  "cells.origin.built-in": "Intégrée",
  "cells.origin.custom": "Sur mesure",
  "cells.space.pod": "Tous les espaces",
  "cells.space.one": "Un espace",
  "cells.space.unread": "Espace non lu",
  "cells.used": "Utilisée dans {names}",
  "cells.used.more": "Utilisée dans {names} et {more} autres",
  "cells.unused": "Inutilisée",
  "cells.mark.used": "Utilisée",
  "cells.unused.partial": "Inutilisée là où on a pu vérifier",
  "cells.empty": "Aucune cellule sur ce pod.",
  "cells.noMatch": "Aucune cellule ne correspond à ces filtres.",
  "cells.custom.failed":
    "Impossible de lire les cellules sur mesure de ce pod. Les cellules intégrées sont listées.",
  "cells.custom.failed.only":
    "Impossible de lire les cellules sur mesure de ce pod.",
  "cells.usage.failed": "Impossible de lire où les cellules sont utilisées.",
  "cells.retire.title": "Retirer {name} ?",
  "cells.retire.consequence":
    "Les tableaux, vues et pages qui l’utilisent indiquent à sa place que la cellule est indisponible. Rien d’autre ne change, et elle reste sur le pod, retirée.",
  "cells.retire.done": "{name} a été retirée.",
  "cells.retire.failed": "Impossible de retirer {name}. Rien n’a changé.",
  "cells.view.preview": "Aperçu",
  "cells.view.code": "Code",
  "cells.tab.settings": "Réglages",
  "cells.tab.props": "Propriétés et lectures",
  "cells.settings.about": "À propos",
  "cells.settings.origin": "Origine",
  "cells.settings.space": "Se trouve dans",
  "cells.settings.key": "Clé",
  "cells.props.props": "Réglages qu’elle accepte",
  "cells.props.none": "Aucun",
  "cells.props.failed": "Impossible de lire cette cellule.",
  "cells.use.open": "L’utiliser pour…",
  "cells.code.none":
    "Aucune source à montrer ici : l’app dessine cette cellule.",
  "cells.version.state.live": "En ligne v{n}",
  "cells.version.state.draft": "Brouillon v{n}",
  "cells.version.state.in_review": "En revue v{n}",
  "cells.version.state.approved": "Approuvée v{n}",
  "cells.version.state.superseded": "Ancienne v{n}",
  "cells.move.save": "Enregistrer le brouillon v{n}",
  "cells.move.saveAny": "Enregistrer le brouillon",
  "cells.move.send": "Envoyer la v{n} en revue",
  "cells.move.approve": "Approuver la v{n}",
  "cells.move.approveNow": "Approuver la v{n} sans revue",
  "cells.move.openReview": "Ouvrir la revue",
  "cells.waits.space":
    "Seul un propriétaire ou un administrateur de {space} peut l’approuver.",
  "cells.waits.pod":
    "Seul un administrateur du pod peut approuver une cellule que tous les espaces dessinent.",
  "cells.waits.unknown": "Impossible de lire votre rôle dans cet espace.",
  "cells.waits.retry": "Réessayer",
  "cells.done.saved":
    "Brouillon v{n} enregistré. Rien ne change pour personne tant qu’il n’est pas approuvé.",
  "cells.done.sent": "v{n} envoyée en revue.",
  "cells.done.alreadySent": "La v{n} était déjà en revue.",
  "cells.done.live": "La v{n} est en ligne.",
  "cells.done.noEffect": "Rien n’a changé : la v{n} était déjà décidée.",
  "cells.done.revised": "Brouillon v{n} commencé à partir de la v{from}.",
  "cells.failed.save":
    "Impossible d’enregistrer le brouillon. Rien n’a été gardé.",
  "cells.failed.send": "Impossible d’envoyer la v{n} en revue.",
  "cells.failed.approve":
    "Impossible d’approuver la v{n}. Rien n’a été mis en ligne.",
  "cells.failed.revise":
    "Impossible de commencer un brouillon à partir de la v{n}.",
  "cells.versions.title": "Versions",
  "cells.versions.failed": "Impossible de lire les versions de cette cellule.",
  "cells.versions.none":
    "Aucune version gardée pour l’instant. Enregistrer un brouillon garde la première.",
  "cells.versions.revise": "Réviser en nouveau brouillon",
  "cells.versions.showAll": "Tout afficher ({n})",
  "cells.versions.unsaved":
    "Enregistrez ou abandonnez vos modifications pour ouvrir une autre version.",
  "cells.versions.readFailed": "Impossible de lire la v{n}.",
  "cells.form.description": "Description",
  "cells.form.descriptionHint":
    "Dites ce qu’elle montre, pour qui, et ce qui compte le plus.",
  "cells.form.descriptionNote":
    "Décrit la cellule pour ceux qui l’utilisent. Son code se modifie dans Code.",
  "cells.form.name": "Nom",
  "cells.form.fromVersion":
    "Enregistrer garde un nouveau brouillon à partir de la v{n}. Rien ne change pour personne tant qu’il n’est pas approuvé.",
  "cells.form.first":
    "Enregistrer garde un brouillon. Rien ne change pour personne tant qu’il n’est pas approuvé.",
  "cells.form.readOnly":
    "Vous pouvez lire cette cellule. Seuls les éditeurs de son espace la modifient.",
  "cells.form.discard": "Abandonner les modifications",
  "cells.form.source": "Source",
  "cells.form.advanced": "Avancé",
  "cells.form.propsJson": "Propriétés (JSON Schema)",
  "cells.form.readsJson": "Lectures déclarées (JSON)",
  "cells.form.required.name": "Saisissez un nom",
  "cells.form.required.source": "Saisissez la source de la cellule",
  "cells.form.json": "Saisissez un JSON valide",
  "cells.form.object": "Saisissez un objet JSON",
  "cells.form.unsavedPreview":
    "L’aperçu montre la v{n} telle qu’enregistrée. Enregistrez le brouillon pour voir vos modifications.",
  "cells.preview.sample": "v{n} sur des données d’exemple",
  "cells.preview.mine": "v{n} sur vos données, en lecture seule",
  "cells.preview.optIn": "Lancer avec mes données…",
  "cells.preview.backToSample": "Revenir aux données d’exemple",
  "cells.preview.permissions.title": "Lancer la v{n} avec vos données ?",
  "cells.preview.permissions.reads": "Elle lira, en votre nom :",
  "cells.preview.permissions.readOnly":
    "Lecture seule : elle ne peut rien modifier, ni ouvrir de lien, ni joindre d’autres sites.",
  "cells.preview.permissions.run": "Lancer avec mes données",
  "cells.preview.permissions.cancel": "Annuler",
};

export const CATALOGS = { en, fr };
