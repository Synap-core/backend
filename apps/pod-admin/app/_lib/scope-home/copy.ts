/**
 * The words of a scope's Home on pod admin's space and project pages (wave
 * eb60e1fd lane H; decision 544dfb81): the invitation to make one, its
 * picker, Change Home and the receipts (`@synap-core/types/i18n` catalogs):
 * English is the source and the type. DRAFT French ("vous"), awaiting the
 * founder's review. What a Home draws is its own (a cell's, a view's), never
 * these words.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "home.tab": "Home",
  "home.tabs.label": "Project sections",
  "home.change": "Change Home",
  // The invitation: nothing is bound, so nothing is drawn (decision 544dfb81).
  "home.invite.title":
    "{kind, select, project {Give this project a Home} other {Give this space a Home}}",
  "home.invite.body":
    "{kind, select, project {Start with a whiteboard to think the project through. Nothing is drawn here until you make one.} other {Nothing is drawn here until you choose what this space opens on.}}",
  "home.pick.title": "Choose the Home of {name}",
  // A project's first Home (lane G2, founder 7 Dec 2026): a whiteboard.
  "home.pick.whiteboard.label": "A whiteboard",
  "home.pick.whiteboard.body":
    "Notes, records, views and ideas on one canvas. It becomes the project’s Home.",
  "home.pick.whiteboard.start": "Start with a whiteboard",
  "home.pick.view.label": "A page or a bento",
  "home.pick.view.placeholder": "Pick one",
  "home.pick.view.none":
    "{kind, select, project {This project’s space has no page or bento yet.} other {This space has no page or bento yet.}}",
  "home.pick.view.failed": "The pages and bentos couldn’t be loaded.",
  "home.pick.view.retry": "Try again",
  "home.pick.view.set": "Set as Home",
  "home.pick.map.label": "The space map",
  "home.pick.map.body":
    "{kind, select, project {What this project holds, runs, shows and connects to, across its spaces.} other {What this space holds, runs, shows and connects to.}}",
  "home.pick.map.use": "Use the map",
  "home.pick.ai.label": "Ask an AI to make one",
  "home.pick.ai.body":
    "Copy this request into your AI. What it builds is sent for your review.",
  "home.pick.ai.copy": "Copy the request",
  "home.pick.ai.copied": "Copied",
  "home.pick.close": "Close",
  // The request a person hands their AI: the doors an agent already has.
  "home.ai.request":
    "{kind, select, project {Make a Home for the project “{name}” (project {id}): start a whiteboard to think it through (its goals, the records and views that matter), made for the project in its detail slot with synap_create_surface (body whiteboard, slot detail).} other {Make a Home for the space “{name}” (workspace {id}): build a bento of what matters in it with synap_create_view, then set it as the space’s start page with synap_set_start_page.}}",
  // Receipts.
  "home.set": "Home set",
  "home.proposed": "Sent for review: the Home changes once it is approved.",
  "home.noSpace":
    "You are in no space this change could be sent from. Join one first.",
  "home.failed": "The Home couldn’t be changed.",
  // After a Home was sent for review: no second press files a twin request.
  "home.waiting.title": "Waiting for review",
  "home.waiting.body": "The Home appears here once the request is approved.",
  // A reader who cannot write into the space: how a Home is made, no act.
  "home.readOnly":
    "{kind, select, project {Someone who can edit this project’s space can give it a Home.} other {Someone who can edit this space can give it a Home.}}",
  // A Home that is set but cannot be drawn here (EXPLAIN, lane H3): said,
  // with ONE act to choose another, never a dead block.
  "home.undrawable.title":
    "{kind, select, project {This project’s Home can’t be shown here} other {This space’s Home can’t be shown here}}",
  "home.undrawable":
    "Its Home is a screen this pod can’t show here: it isn’t installed here, or it was made for another app. Choose a Home that works here.",
  "home.undrawable.choose": "Choose another Home",
  "home.failedRead": "The Home couldn’t be read.",
  "home.open": "Open {title}",
  "home.untitled": "the page",
  // The project filter of a space's Home (a menu in the page header).
  "home.filter.all": "All projects",
  "home.filter.label": "Show this space’s Home for one project",
  "home.filter.failed": "The projects couldn’t be loaded.",
  "home.filter.retry": "Try again",
  "home.filter.refused.title": "This view can’t be narrowed to a project",
  "home.filter.refused.body":
    "It only shows the whole space. Show all to see it again.",
  "home.filter.showAll": "Show all",
  "home.filter.mapNote": "The map below shows the whole space, not {project}.",
} as const;

export const fr: Catalog<typeof en> = {
  "home.tab": "Accueil",
  "home.tabs.label": "Sections du projet",
  "home.change": "Changer l’accueil",
  "home.invite.title":
    "{kind, select, project {Donnez un accueil à ce projet} other {Donnez un accueil à cet espace}}",
  "home.invite.body":
    "{kind, select, project {Commencez par un tableau blanc pour réfléchir au projet. Rien n’est affiché ici tant que vous n’en avez pas créé un.} other {Rien n’est affiché ici tant que vous n’avez pas choisi sur quoi cet espace s’ouvre.}}",
  "home.pick.title": "Choisir l’accueil de {name}",
  "home.pick.whiteboard.label": "Un tableau blanc",
  "home.pick.whiteboard.body":
    "Notes, fiches, vues et idées sur une même toile. Il devient l’accueil du projet.",
  "home.pick.whiteboard.start": "Commencer par un tableau blanc",
  "home.pick.view.label": "Une page ou un tableau de bord",
  "home.pick.view.placeholder": "Choisir",
  "home.pick.view.none":
    "{kind, select, project {L’espace de ce projet n’a encore ni page ni tableau de bord.} other {Cet espace n’a encore ni page ni tableau de bord.}}",
  "home.pick.view.failed":
    "Les pages et tableaux de bord n’ont pas pu être chargés.",
  "home.pick.view.retry": "Réessayer",
  "home.pick.view.set": "Définir comme accueil",
  "home.pick.map.label": "La carte de l’espace",
  "home.pick.map.body":
    "{kind, select, project {Ce que ce projet contient, exécute, affiche et relie, dans tous ses espaces.} other {Ce que cet espace contient, exécute, affiche et relie.}}",
  "home.pick.map.use": "Utiliser la carte",
  "home.pick.ai.label": "Demander à une IA d’en créer un",
  "home.pick.ai.body":
    "Copiez cette demande dans votre IA. Ce qu’elle crée vous est soumis pour validation.",
  "home.pick.ai.copy": "Copier la demande",
  "home.pick.ai.copied": "Copié",
  "home.pick.close": "Fermer",
  "home.ai.request":
    "{kind, select, project {Crée un accueil pour le projet « {name} » (project {id}) : un tableau blanc pour y réfléchir (ses objectifs, les fiches et vues qui comptent), créé pour le projet dans son emplacement detail avec synap_create_surface (body whiteboard, slot detail).} other {Crée un accueil pour l’espace « {name} » (workspace {id}) : un tableau de bord de ce qui compte avec synap_create_view, puis définis-le comme page de départ de l’espace avec synap_set_start_page.}}",
  "home.set": "Accueil défini",
  "home.proposed":
    "Envoyé pour validation : l’accueil change une fois la demande approuvée.",
  "home.noSpace":
    "Vous n’êtes dans aucun espace depuis lequel envoyer ce changement. Rejoignez-en un d’abord.",
  "home.failed": "L’accueil n’a pas pu être changé.",
  "home.waiting.title": "En attente de validation",
  "home.waiting.body":
    "L’accueil apparaîtra ici une fois la demande approuvée.",
  "home.readOnly":
    "{kind, select, project {Une personne qui peut modifier l’espace de ce projet peut lui donner un accueil.} other {Une personne qui peut modifier cet espace peut lui donner un accueil.}}",
  "home.undrawable.title":
    "{kind, select, project {L’accueil de ce projet ne peut pas être affiché ici} other {L’accueil de cet espace ne peut pas être affiché ici}}",
  "home.undrawable":
    "Son accueil est un écran que ce pod ne peut pas afficher ici : il n’y est pas installé, ou il a été conçu pour une autre application. Choisissez un accueil qui fonctionne ici.",
  "home.undrawable.choose": "Choisir un autre accueil",
  "home.failedRead": "L’accueil n’a pas pu être lu.",
  "home.open": "Ouvrir {title}",
  "home.untitled": "la page",
  "home.filter.all": "Tous les projets",
  "home.filter.label": "Afficher l’accueil de cet espace pour un seul projet",
  "home.filter.failed": "Les projets n’ont pas pu être chargés.",
  "home.filter.retry": "Réessayer",
  "home.filter.refused.title": "Cette vue ne peut pas être limitée à un projet",
  "home.filter.refused.body":
    "Elle n’affiche que l’espace entier. Affichez tout pour la retrouver.",
  "home.filter.showAll": "Tout afficher",
  "home.filter.mapNote":
    "La carte ci-dessous montre l’espace entier, pas seulement {project}.",
};

export const SCOPE_HOME_CATALOGS = { en, fr };
