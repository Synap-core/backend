/**
 * The words around a stored page's frame (`html-frame`) and a module
 * cell's frame (`module-frame`, `rendered-object`), as catalogs
 * (`@synap-core/types/i18n`): English is the source and the type. DRAFT
 * French ("vous"), awaiting the founder's review. The reason a page is not
 * run (`frameNetworkCodeRefusal`) is the author's technical sentence: it
 * stays in English, behind `refused.why`, never in the reader's line.
 */
import {
  ambientCatalogLocale,
  createT,
  type Catalog,
} from "@synap-core/types/i18n";

export const en = {
  "refused.mark": "Not run",
  "refused.line": "This page can’t run here.",
  "refused.why": "Why",
  "tooLarge.mark": "Too large",
  "tooLarge.here": "Too large to draw here",
  "tooLarge.line": "This page is {size}. The console runs pages up to {max}.",
  "left.line": "This page tried to open another address, so it was stopped.",
  // A page drawn from the answers this browser kept, while (or after) the
  // pod is asked again (`kept-page-reads.ts`). `{time}`: when the oldest
  // drawn answer was read.
  "kept.refreshing": "Updating · data from {time}",
  "kept.failed": "Couldn’t refresh · data from {time}",
  "kept.retry": "Retry",
  "kept.changed": "Newer data",
  "kept.show": "Show",
  // A link to another site: the console asks first (`frame-link-door`).
  "link.external.title": "Open a page on {host}?",
  "link.external.body":
    "This page asks to open another site in a new tab. Only this address opens: anything the page added after it is left out.",
  "link.external.open": "Open in a new tab",
  viewSource: "View source",
  "toggle.aria": "Show this page as",
  "toggle.page": "Page",
  "toggle.source": "Source",
  fullSize: "Full size",
  // The command bar drawn by a renderer cell (`command-bar-frame.tsx`).
  "commandBar.label": "Command bar",
  // While its cell starts (`command-bar-starting.tsx`): a field that keeps
  // what is typed, handed to the cell once it is ready.
  "commandBar.placeholder": "Search or ask…",
  "commandBar.starting": "Opening the command bar…",
  "preview.note": "Preview. It reads nothing from your pod until approved.",
  // What is drawn: a view, a record's card or detail, or any other cell.
  "renderer.loading":
    "{subject, select, view {Drawing this view…} entity {Drawing this record…} other {Drawing…}}",
  "renderer.notInstalled": "Synap’s renderers aren’t on this pod.",
  "renderer.failed":
    "{subject, select, view {Couldn’t draw this view} entity {Couldn’t draw this record} other {Couldn’t draw this}}",
  // Which step of a draw failed (`draw-failure.ts`): one quiet line under
  // `renderer.failed`; the pod's code, status or the frame's words go in
  // Details, never in the line.
  "renderer.failed.step.resolve": "Couldn’t read which renderer draws this.",
  "renderer.failed.step.cell": "Couldn’t load this renderer’s code.",
  "renderer.failed.step.modules": "Couldn’t load the renderer’s shared parts.",
  "renderer.failed.step.start":
    "The renderer didn’t start within {seconds} seconds.",
  "renderer.failed.step.stopped": "The renderer stopped.",
  "renderer.failed.step.context": "Couldn’t read what this shows.",
  "renderer.failed.details": "Details",
  "renderer.failed.detail.code": "Error code",
  "renderer.failed.detail.status": "HTTP status",
  "renderer.failed.detail.message": "Its message",
  "renderer.failed.detail.attempts": "Tries",
  // Which renderer failed and what it was opened on (lane H, 19 Dec 2026):
  // the cell's type key and the object's kind and id, so it can be named.
  "renderer.failed.detail.renderer": "Renderer",
  "renderer.failed.detail.on": "Opened on",
  "renderer.failed.detail.onNothing": "nothing",
  "renderer.failed.detail.unusable":
    "The pod answered, but not in a shape this page can use.",
  "renderer.declined.line": "This renderer doesn’t draw this.",
  // A cell opened without the record, view or document it draws (bridge
  // reason `needs-subject`): it needs input, nothing failed. No Retry.
  "renderer.needsInput":
    "This cell needs something to draw: pick a record or view",
  "renderer.partly": "Showing the default: couldn’t read this kind’s choice.",
  "renderer.partly.retry": "Try again",
  "renderer.needsKit": "This needs parts this pod doesn’t have.",
  "renderer.refused.mark": "Not drawn",
  // The websites an agent's cell needs, in place of the cell (`cell-sites`).
  "sites.mark": "Waiting",
  "sites.waitsForYou": "Waits for you to allow {sites}",
  "sites.waits": "Waits for an owner or admin of this space to allow {sites}",
  "sites.blocked": "Blocked for this cell: {sites}",
  "sites.allow": "Allow",
  "sites.failed":
    "Nothing was allowed. The cell may have changed: check the list and try again.",
  "sites.title": "Websites it can reach",
  "sites.takeBack": "Take back",
  "sites.takeBack.aria": "Take back {site}",
  "sites.readFailed": "Couldn’t read which websites it can reach.",
  "unsaved.title": "Your last changes are not saved",
  "unsaved.line":
    "If you leave now, what you changed last may be lost. Stay to go back to it.",
  "unsaved.leave": "Leave anyway",
  "unsaved.stay": "Stay",
  "renderer.refused.line": "This can’t run here.",
  "renderer.write.proposed": "Sent for review",
  "renderer.write.proposedBody": "The change waits for someone to approve it.",
  "renderer.write.review": "Review",
  "renderer.write.failed": "Couldn’t save this change",
  "renderer.write.failedHint": "Nothing changed. Try again.",
  // A live document (frame contract v6): the room its editor joins through
  // the page. When it cannot open, the saved text reads under it, read-only.
  "room.failed": "The live document couldn’t open",
  "room.failed.unauthorized":
    "You can’t open this document live. Its saved text is below, read-only.",
  "room.failed.notFound":
    "This document wasn’t found live. Its saved text is below, read-only.",
  "room.failed.failed":
    "The live connection failed. Its saved text is below, read-only.",
  "room.failed.violation":
    "The editor broke the live room’s rules, so it was stopped. Its saved text is below, read-only.",
} as const;

export const fr: Catalog<typeof en> = {
  "refused.mark": "Non lancée",
  "refused.line": "Cette page ne peut pas s’exécuter ici.",
  "refused.why": "Pourquoi",
  "tooLarge.mark": "Trop volumineuse",
  "tooLarge.here": "Trop volumineuse pour être dessinée ici",
  "tooLarge.line":
    "Cette page fait {size}. La console exécute les pages jusqu’à {max}.",
  "left.line":
    "Cette page a tenté d’ouvrir une autre adresse : elle a été arrêtée.",
  "kept.refreshing": "Mise à jour · données de {time}",
  "kept.failed": "Actualisation impossible · données de {time}",
  "kept.retry": "Réessayer",
  "kept.changed": "Données plus récentes",
  "kept.show": "Afficher",
  "link.external.title": "Ouvrir une page de {host} ?",
  "link.external.body":
    "Cette page demande à ouvrir un autre site dans un nouvel onglet. Seule cette adresse s’ouvre : ce que la page y avait ajouté est retiré.",
  "link.external.open": "Ouvrir dans un nouvel onglet",
  viewSource: "Voir la source",
  "toggle.aria": "Afficher cette page en tant que",
  "toggle.page": "Page",
  "toggle.source": "Source",
  fullSize: "Plein écran",
  "commandBar.label": "Barre de commandes",
  "commandBar.placeholder": "Rechercher ou demander…",
  "commandBar.starting": "Ouverture de la barre de commandes…",
  "preview.note": "Aperçu. Il ne lit rien de votre pod avant l’approbation.",
  "renderer.loading":
    "{subject, select, view {Affichage de cette vue…} entity {Affichage de cette fiche…} other {Affichage…}}",
  "renderer.notInstalled":
    "Les moteurs d’affichage de Synap ne sont pas sur ce pod.",
  "renderer.failed":
    "{subject, select, view {Impossible d’afficher cette vue} entity {Impossible d’afficher cette fiche} other {Impossible d’afficher cet élément}}",
  "renderer.failed.step.resolve":
    "Impossible de savoir quel moteur d’affichage dessine cet élément.",
  "renderer.failed.step.cell":
    "Impossible de charger le code de ce moteur d’affichage.",
  "renderer.failed.step.modules":
    "Impossible de charger les parties communes du moteur d’affichage.",
  "renderer.failed.step.start":
    "Le moteur d’affichage n’a pas démarré en {seconds} secondes.",
  "renderer.failed.step.stopped": "Le moteur d’affichage s’est arrêté.",
  "renderer.failed.step.context":
    "Impossible de lire ce que cet élément montre.",
  "renderer.failed.details": "Détails",
  "renderer.failed.detail.code": "Code d’erreur",
  "renderer.failed.detail.status": "Statut HTTP",
  "renderer.failed.detail.message": "Son message",
  "renderer.failed.detail.attempts": "Essais",
  "renderer.failed.detail.renderer": "Moteur d’affichage",
  "renderer.failed.detail.on": "Ouvert sur",
  "renderer.failed.detail.onNothing": "rien",
  "renderer.failed.detail.unusable":
    "Le pod a répondu, mais sous une forme que cette page ne peut pas utiliser.",
  "renderer.declined.line": "Ce moteur d’affichage ne dessine pas cet élément.",
  "renderer.needsInput":
    "Cette cellule a besoin de quelque chose à afficher : choisissez une fiche ou une vue",
  "renderer.partly":
    "Affichage par défaut : le choix de ce type n’a pas pu être lu.",
  "renderer.partly.retry": "Réessayer",
  "renderer.needsKit":
    "Cet élément a besoin de parties que ce pod ne possède pas.",
  "renderer.refused.mark": "Non affiché",
  "sites.mark": "En attente",
  "sites.waitsForYou": "Attend que vous autorisiez {sites}",
  "sites.waits":
    "Attend qu’un propriétaire ou un admin de cet espace autorise {sites}",
  "sites.blocked": "Bloqué pour cette cellule : {sites}",
  "sites.allow": "Autoriser",
  "sites.failed":
    "Rien n’a été autorisé. La cellule a peut-être changé : vérifiez la liste et réessayez.",
  "sites.title": "Sites qu’elle peut joindre",
  "sites.takeBack": "Retirer",
  "sites.takeBack.aria": "Retirer {site}",
  "sites.readFailed": "Impossible de lire les sites qu’elle peut joindre.",
  "unsaved.title": "Vos dernières modifications ne sont pas enregistrées",
  "unsaved.line":
    "Si vous quittez maintenant, vos dernières modifications risquent d’être perdues. Restez pour y revenir.",
  "unsaved.leave": "Quitter quand même",
  "unsaved.stay": "Rester",
  "renderer.refused.line": "Cet élément ne peut pas s’exécuter ici.",
  "renderer.write.proposed": "Envoyé pour validation",
  "renderer.write.proposedBody":
    "La modification attend que quelqu’un l’approuve.",
  "renderer.write.review": "Examiner",
  "renderer.write.failed": "Impossible d’enregistrer cette modification",
  "renderer.write.failedHint": "Rien n’a changé. Réessayez.",
  "room.failed": "Le document en direct n’a pas pu s’ouvrir",
  "room.failed.unauthorized":
    "Vous ne pouvez pas ouvrir ce document en direct. Son texte enregistré est ci-dessous, en lecture seule.",
  "room.failed.notFound":
    "Ce document est introuvable en direct. Son texte enregistré est ci-dessous, en lecture seule.",
  "room.failed.failed":
    "La connexion en direct a échoué. Son texte enregistré est ci-dessous, en lecture seule.",
  "room.failed.violation":
    "L’éditeur n’a pas respecté les règles du document en direct : il a été arrêté. Son texte enregistré est ci-dessous, en lecture seule.",
};

/** What a renderer draws, as the words choose (`renderer.loading`, `renderer.failed`). */
export type RendererWordSubject = "view" | "entity" | "cell";

/** The frame's translator, in the ambient catalog locale. */
export function frameT() {
  return createT(ambientCatalogLocale(), { en, fr });
}
