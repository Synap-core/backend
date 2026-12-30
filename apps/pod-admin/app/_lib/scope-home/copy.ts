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
  "home.isPage":
    "Its Home is its own page: the button at the bottom right opens it.",
  "home.tab": "Home",
  "home.tabs.label": "Project sections",
  "home.change": "Change Home",
  // The invitation: nothing is bound, so nothing is drawn (decision 544dfb81).
  "home.invite.title":
    "{kind, select, project {Give this project a Home} goal {Give this goal a Home} other {Give this space a Home}}",
  "home.invite.body":
    "{kind, select, project {Start with a whiteboard to think the project through, or pick a view or a page it already has. You will see it before you set it.} goal {Choose what this goal opens on: a page, a document, a view or a whiteboard. You will see it before you set it.} other {Choose what this space opens on: a bento, a board, a page, a whiteboard or the space map. You will see it before you set it.}}",
  "home.invite.choose": "Choose a Home",
  "home.invite.map": "Or open the map",
  "home.pick.title": "Choose the Home of {name}",
  "home.pick.list.label": "Choices for the Home",
  "home.pick.search": "Search the views of {name}",
  "home.pick.group.views":
    "{kind, select, project {In this project’s space} profile {Views of this pod} goal {In this goal’s space} other {In this space}}",
  "home.pick.group.pages":
    "{kind, select, project {Pages and documents in this project’s space} goal {Pages and documents in this goal’s space} other {Pages and documents in this space}}",
  "home.pick.group.new": "Something new",
  // A kind's Home: who it is for (founder, 22 Dec 2026).
  "home.audience.label": "Who sees it",
  "home.audience.pod": "Everyone on the pod",
  "home.audience.user": "Just me",
  "home.pick.current": "Current Home: {name}",
  "home.pick.pages.failed": "The pages couldn’t be loaded.",
  "home.pick.pages.more":
    "{n, plural, one {Show the # page} other {Show all # pages}}",
  "home.pick.page.html": "Page",
  "home.pick.page.document": "Document",
  // A project's views, under the name of the space they are in.
  "home.pick.group.viewsIn": "In {space}",
  // The tag on the row that is the Home now.
  "home.pick.currentTag": "Current",

  "home.pick.current.map": "the map",
  "home.pick.current.cell": "a custom screen",
  "home.pick.current.undrawable": "a screen this pod can’t show",
  "home.pick.more":
    "{n, plural, one {Show the # view} other {Show all # views}}",
  "home.pick.views.none":
    "{kind, select, project {This project’s space has no page or bento yet.} profile {No view to choose from yet. Make one in Views, or ask the AI.} goal {This goal’s space has no page or bento yet.} other {This space has no page or bento yet.}}",
  "home.pick.views.noMatch": "No view of this space matches “{query}”.",
  "home.pick.views.truncated":
    "{total, plural, one {Showing {shown} of # view} other {Showing {shown} of # views}}",
  "home.pick.views.all": "See all views",
  "home.pick.views.failed": "The views couldn’t be loaded.",
  "home.pick.suggested": "Suggested",
  // A Home the space's template declares: offered, never set by itself.
  "home.pick.fromTemplate": "From the template",
  "home.pick.fromTemplate.meta": "The screen this space’s template opens on.",
  "home.pick.live": "live preview",
  "home.pick.hint":
    "Pick a choice on the left to see it here, as it will open.",
  "home.pick.back": "← All choices",
  "home.pick.cancel": "Cancel",
  "home.pick.set": "Set as Home",
  "home.pick.why.set": "Anyone who opens {name} sees this first.",
  // What a new choice replaces; a view stays where views are kept.
  "home.pick.why.replace":
    "{kept, select, views {Replaces {current} for everyone who opens {name}; {current} stays in Views.} other {Replaces {current} for everyone who opens {name}.}}",
  "home.pick.why.isCurrent": "{name} already opens on this.",
  "home.pick.why.ai": "Nothing changes until you approve what the AI makes.",
  "home.pick.whiteboard.name": "New whiteboard",
  "home.pick.whiteboard.meta": "A blank canvas made for {name}",
  "home.pick.whiteboard.body":
    "{kind, select, project {Notes, records, views and ideas on one canvas. It is made for the project and opens as its Home.} goal {Notes, records, views and ideas on one canvas. It is made for the goal and opens as its Home.} other {Notes, records, views and ideas on one canvas. It is made for the space and opens as its Home.}}",
  "home.pick.whiteboard.start": "Start the whiteboard",
  "home.pick.map.name":
    "{kind, select, project {The project map} other {The space map}}",
  "home.pick.map.meta":
    "{kind, select, project {What this project holds, runs, shows and connects to, across its spaces.} other {What this space holds, runs, shows and connects to.}}",
  "home.pick.ai.name": "Ask an AI to make one",
  "home.pick.ai.meta": "What it builds comes to you for review",
  "home.pick.ai.label": "The request you copy into your AI",
  "home.pick.ai.copy": "Copy the request",
  "home.pick.ai.copied": "Copied",
  "home.pick.close": "Close",
  // The request a person hands their AI: the doors an agent already has.
  "home.ai.request":
    "{kind, select, project {Make a Home for the project “{name}” (project {id}): start a whiteboard to think it through (its goals, the records and views that matter), made for the project in its detail slot with synap_create_surface (body whiteboard, slot detail).} profile {Make a Home for the kind “{name}” (kind {id}): a view of its records, set as its entity-profile renderer with synap_create_view then synap_promote_cell_to_renderer, or propose it as a Home for the kind.} goal {Make a Home for the goal “{name}” (track {id}): a page that shows what it is making, what is live and what blocks it, made for the goal in its detail slot with synap_create_surface (anchor kind track, body html, slot detail), or put a view or a document that exists there with synap_set_start_page (trackId).} other {Make a Home for the space “{name}” (workspace {id}): build a bento of what matters in it, made for the space in its detail slot with synap_create_surface (body bento, slot detail), or put a view the space already has there with synap_attach_surface (slot detail).}}",
  // Receipts.
  "home.set": "Home set",
  "home.proposed": "Sent for review: the Home changes once it is approved.",
  "home.failed": "The Home couldn’t be changed.",
  // After a Home was sent for review: no second press files a twin request.
  "home.waiting.title": "Waiting for review",
  "home.waiting.body": "The Home appears here once the request is approved.",
  // A reader who cannot write into the space: how a Home is made, no act.
  "home.readOnly":
    "{kind, select, project {Someone who can edit this project’s space can give it a Home.} profile {Someone who can edit a space this kind lives in can give it a Home.} goal {Someone who can edit this goal’s space can give it a Home.} other {Someone who can edit this space can give it a Home.}}",
  // A Home that is set but cannot be drawn here (EXPLAIN, lane H3): said,
  // with ONE act to choose another, never a dead block.
  "home.undrawable.title":
    "{kind, select, project {This project’s Home can’t be shown here} goal {This goal’s Home can’t be shown here} other {This space’s Home can’t be shown here}}",
  "home.undrawable":
    "{name} is a screen this pod can’t show here: it isn’t installed here, or it was made for another app. Choose a Home that works here.",
  "home.undrawable.titled": "“{title}”",
  "home.undrawable.neutral": "The current Home",
  "home.undrawable.choose": "Choose another Home",
  "home.hidden.title":
    "{kind, select, project {This project has a Home you can’t open} goal {This goal has a Home you can’t open} other {This space has a Home you can’t open}}",
  "home.hidden.body":
    "Someone chose it, and it isn’t shared with you. Ask them for access, or choose another one for everyone.",
  "home.hidden.replace.title": "Replace a Home you can’t open?",
  "home.hidden.replace.body":
    "You can’t see what {name} opens on now. Your choice replaces it for everyone. What it was is not deleted.",
  "home.hidden.replace.confirm": "Replace the Home",
  "home.pick.current.hidden": "one you can’t open",
  "home.failedRead": "The Home couldn’t be read.",
  "home.copyDetails": "Copy details",
  "home.open": "Open {title}",
  "home.untitled": "the page",
  // The project filter of a space's Home (a menu in the page header).
  "home.filter.all": "All projects",
  "home.filter.label": "Show this space’s Home for one project",
  "home.filter.failed": "The projects couldn’t be loaded.",
  "home.filter.refused.title": "This view can’t be narrowed to a project",
  "home.filter.refused.body":
    "It only shows the whole space. Show all to see it again.",
  "home.filter.showAll": "Show all",
  "home.filter.mapNote": "The map below shows the whole space, not {project}.",
} as const;

export const fr: Catalog<typeof en> = {
  "home.isPage":
    "Son accueil est sa propre page : le bouton en bas à droite l’ouvre.",
  "home.tab": "Accueil",
  "home.tabs.label": "Sections du projet",
  "home.change": "Changer l’accueil",
  "home.invite.title":
    "{kind, select, project {Donnez un accueil à ce projet} goal {Donnez un accueil à cet objectif} other {Donnez un accueil à cet espace}}",
  "home.invite.body":
    "{kind, select, project {Commencez par un tableau blanc pour réfléchir au projet, ou choisissez une vue ou une page qu’il a déjà. Vous la verrez avant de la définir.} goal {Choisissez sur quoi cet objectif s’ouvre : une page, un document, une vue ou un tableau blanc. Vous le verrez avant de le définir.} other {Choisissez sur quoi cet espace s’ouvre : un tableau de bord, un tableau, une page, un tableau blanc ou la carte de l’espace. Vous le verrez avant de le définir.}}",
  "home.invite.choose": "Choisir un accueil",
  "home.invite.map": "Ou ouvrir la carte",
  "home.pick.title": "Choisir l’accueil de {name}",
  "home.pick.list.label": "Choix pour l’accueil",
  "home.pick.search": "Rechercher dans les vues de {name}",
  "home.pick.group.views":
    "{kind, select, project {Dans l’espace de ce projet} profile {Vues de ce pod} goal {Dans l’espace de cet objectif} other {Dans cet espace}}",
  "home.pick.group.pages":
    "{kind, select, project {Pages et documents de l’espace de ce projet} goal {Pages et documents de l’espace de cet objectif} other {Pages et documents de cet espace}}",
  "home.pick.group.new": "Quelque chose de nouveau",
  "home.audience.label": "Qui le voit",
  "home.audience.pod": "Tout le monde sur le pod",
  "home.audience.user": "Moi seulement",
  "home.pick.current": "Accueil actuel : {name}",
  "home.pick.pages.failed": "Les pages n’ont pas pu être chargées.",
  "home.pick.pages.more":
    "{n, plural, one {Voir la # page} other {Voir les # pages}}",
  "home.pick.page.html": "Page",
  "home.pick.page.document": "Document",
  "home.pick.group.viewsIn": "Dans {space}",
  "home.pick.currentTag": "Actuel",

  "home.pick.current.map": "la carte",
  "home.pick.current.cell": "un écran personnalisé",
  "home.pick.current.undrawable": "un écran que ce pod ne peut pas afficher",
  "home.pick.more": "{n, plural, one {Voir la # vue} other {Voir les # vues}}",
  "home.pick.views.none":
    "{kind, select, project {L’espace de ce projet n’a encore ni page ni tableau de bord.} profile {Aucune vue à choisir pour l’instant. Créez-en une dans Vues, ou demandez à l’IA.} goal {L’espace de cet objectif n’a encore ni page ni tableau de bord.} other {Cet espace n’a encore ni page ni tableau de bord.}}",
  "home.pick.views.noMatch":
    "Aucune vue de cet espace ne correspond à « {query} ».",
  "home.pick.views.truncated":
    "{total, plural, one {Affichage de {shown} sur # vue} other {Affichage de {shown} sur # vues}}",
  "home.pick.views.all": "Voir toutes les vues",
  "home.pick.views.failed": "Les vues n’ont pas pu être chargées.",
  "home.pick.suggested": "Suggéré",
  "home.pick.fromTemplate": "Fourni par le modèle",
  "home.pick.fromTemplate.meta":
    "L’écran sur lequel s’ouvre le modèle de cet espace.",
  "home.pick.live": "aperçu en direct",
  "home.pick.hint":
    "Choisissez à gauche pour le voir ici, tel qu’il s’ouvrira.",
  "home.pick.back": "← Tous les choix",
  "home.pick.cancel": "Annuler",
  "home.pick.set": "Définir comme accueil",
  "home.pick.why.set": "Toute personne qui ouvre {name} le voit en premier.",
  "home.pick.why.replace":
    "{kept, select, views {Remplace {current} pour toute personne qui ouvre {name} ; {current} reste dans Vues.} other {Remplace {current} pour toute personne qui ouvre {name}.}}",
  "home.pick.why.isCurrent": "{name} s’ouvre déjà sur ce choix.",
  "home.pick.why.ai":
    "Rien ne change tant que vous n’avez pas approuvé ce que l’IA crée.",
  "home.pick.whiteboard.name": "Nouveau tableau blanc",
  "home.pick.whiteboard.meta": "Une toile vierge créée pour {name}",
  "home.pick.whiteboard.body":
    "{kind, select, project {Notes, fiches, vues et idées sur une même toile. Il est créé pour le projet et s’ouvre comme son accueil.} goal {Notes, fiches, vues et idées sur une même toile. Il est créé pour l’objectif et s’ouvre comme son accueil.} other {Notes, fiches, vues et idées sur une même toile. Il est créé pour l’espace et s’ouvre comme son accueil.}}",
  "home.pick.whiteboard.start": "Créer le tableau blanc",
  "home.pick.map.name":
    "{kind, select, project {La carte du projet} other {La carte de l’espace}}",
  "home.pick.map.meta":
    "{kind, select, project {Ce que ce projet contient, exécute, affiche et relie, dans tous ses espaces.} other {Ce que cet espace contient, exécute, affiche et relie.}}",
  "home.pick.ai.name": "Demander à une IA d’en créer un",
  "home.pick.ai.meta": "Ce qu’elle crée vous est soumis pour validation",
  "home.pick.ai.label": "La demande à copier dans votre IA",
  "home.pick.ai.copy": "Copier la demande",
  "home.pick.ai.copied": "Copié",
  "home.pick.close": "Fermer",
  "home.ai.request":
    "{kind, select, project {Crée un accueil pour le projet « {name} » (project {id}) : un tableau blanc pour y réfléchir (ses objectifs, les fiches et vues qui comptent), créé pour le projet dans son emplacement detail avec synap_create_surface (body whiteboard, slot detail).} profile {Crée un accueil pour le type « {name} » (kind {id}) : une vue de ses fiches, définie comme son rendu entity-profile avec synap_create_view puis synap_promote_cell_to_renderer, ou proposée comme accueil du type.} goal {Crée un accueil pour l’objectif « {name} » (track {id}) : une page qui montre ce qu’il produit, ce qui est en ligne et ce qui le bloque, créée pour l’objectif dans son emplacement detail avec synap_create_surface (anchor kind track, body html, slot detail), ou place là une vue ou un document qui existe déjà avec synap_set_start_page (trackId).} other {Crée un accueil pour l’espace « {name} » (workspace {id}) : un tableau de bord de ce qui compte, créé pour l’espace dans son emplacement detail avec synap_create_surface (body bento, slot detail), ou place là une vue que l’espace a déjà avec synap_attach_surface (slot detail).}}",
  "home.set": "Accueil défini",
  "home.proposed":
    "Envoyé pour validation : l’accueil change une fois la demande approuvée.",
  "home.failed": "L’accueil n’a pas pu être changé.",
  "home.waiting.title": "En attente de validation",
  "home.waiting.body":
    "L’accueil apparaîtra ici une fois la demande approuvée.",
  "home.readOnly":
    "{kind, select, project {Une personne qui peut modifier l’espace de ce projet peut lui donner un accueil.} profile {Une personne qui peut modifier un espace où vit ce type peut lui donner un accueil.} goal {Une personne qui peut modifier l’espace de cet objectif peut lui donner un accueil.} other {Une personne qui peut modifier cet espace peut lui donner un accueil.}}",
  "home.undrawable.title":
    "{kind, select, project {L’accueil de ce projet ne peut pas être affiché ici} goal {L’accueil de cet objectif ne peut pas être affiché ici} other {L’accueil de cet espace ne peut pas être affiché ici}}",
  "home.undrawable":
    "{name} est un écran que ce pod ne peut pas afficher ici : il n’y est pas installé, ou il a été conçu pour une autre application. Choisissez un accueil qui fonctionne ici.",
  "home.undrawable.titled": "« {title} »",
  "home.undrawable.neutral": "L’accueil actuel",
  "home.undrawable.choose": "Choisir un autre accueil",
  "home.hidden.title":
    "{kind, select, project {Ce projet a un accueil que vous ne pouvez pas ouvrir} goal {Cet objectif a un accueil que vous ne pouvez pas ouvrir} other {Cet espace a un accueil que vous ne pouvez pas ouvrir}}",
  "home.hidden.body":
    "Quelqu’un l’a choisi, et il n’est pas partagé avec vous. Demandez-lui l’accès, ou choisissez-en un autre pour tout le monde.",
  "home.hidden.replace.title":
    "Remplacer un accueil que vous ne pouvez pas ouvrir ?",
  "home.hidden.replace.body":
    "Vous ne voyez pas sur quoi {name} s’ouvre aujourd’hui. Votre choix le remplace pour tout le monde. Ce qu’il était n’est pas supprimé.",
  "home.hidden.replace.confirm": "Remplacer l’accueil",
  "home.pick.current.hidden": "un accueil que vous ne pouvez pas ouvrir",
  "home.failedRead": "L’accueil n’a pas pu être lu.",
  "home.copyDetails": "Copier les détails",
  "home.open": "Ouvrir {title}",
  "home.untitled": "la page",
  "home.filter.all": "Tous les projets",
  "home.filter.label": "Afficher l’accueil de cet espace pour un seul projet",
  "home.filter.failed": "Les projets n’ont pas pu être chargés.",
  "home.filter.refused.title": "Cette vue ne peut pas être limitée à un projet",
  "home.filter.refused.body":
    "Elle n’affiche que l’espace entier. Affichez tout pour la retrouver.",
  "home.filter.showAll": "Tout afficher",
  "home.filter.mapNote":
    "La carte ci-dessous montre l’espace entier, pas seulement {project}.",
};

export const SCOPE_HOME_CATALOGS = { en, fr };
