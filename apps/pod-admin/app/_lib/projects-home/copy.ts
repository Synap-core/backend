/**
 * The words of the projects Home (a pod admin's Home, decision 22027855), as
 * catalogs (`@synap-core/types/i18n`): English is the source and the type.
 * An admin's words (agents, sessions), so this catalog is not one a member
 * reads (`lib/member-console-catalogs.ts`); a member keeps the member Home
 * and its own catalog (`(admin)/home/_lib/copy.ts`). DRAFT French ("vous"),
 * awaiting the founder's review.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  description:
    "Open anything, start the next piece of work, and see what waits for you.",
  "pill.placeholder": "Find anything, start work or keep a note",
  "pill.label": "Find, start work or keep a note",
  "pill.results": "Results",
  "pill.send.open": "Open the first result",
  "pill.send.search": "Open search",
  "pill.send.take": "Take the highlighted route",
  "pill.searching": "Searching…",
  "pill.none": "No matches.",
  "pill.showAll": "Show all results for “{query}”",
  "pill.failed": "Couldn’t search your objects.",
  "pill.failedSome": "Couldn’t search: {names}.",
  "projects.title": "Projects",
  "projects.showAll":
    "{n, plural, one {Show the project} other {Show all # projects}}",
  "projects.row": "Your projects, the ones that need you first",
  "projects.failed": "Couldn’t load the projects.",
  "projects.none.title": "No project yet",
  "projects.none.body":
    "A project is something you commit to across your spaces: a client, a launch, a product. Its goals, what waits for you and the agents working on it show here.",
  "projects.none.door": "Open Projects",
  "projects.needs": "{n, plural, one {# needs you} other {# need you}}",
  "projects.needsFloor": "{n}+ need you",
  "projects.needsFailed": "Couldn’t count what needs you on these projects.",
  "projects.goal": "Goal: {name}",
  "projects.noGoal": "No goal yet",
  "projects.goalsClosed": "{closed} of {total} goals closed",
  "projects.pillars":
    "{n, plural, one {{moving} of # pillar moving} other {{moving} of # pillars moving}}",
  "projects.pillarsFailed": "Couldn’t read its pillars.",
  "needs.title": "Needs you",
  "needs.showAll": "Show all in Requests",
  "needs.none": "Nothing needs you.",
  "needs.failed": "Couldn’t load what needs you.",
  "needs.where": "{where} · asked by {who}",
  "agents.title": "Agents at work",
  "agents.live": "{n} live",
  "agents.showAll":
    "{n, plural, one {Show the agent} other {Show all # agents}}",
  "agents.failed": "Couldn’t load your agents.",
  "agents.none":
    "No agent is connected yet. Connect the AI you already use and give it a duty; its work shows here.",
  "agents.none.door": "Connect an agent",
  "agents.noDuty": "No duty yet",
  "agents.on": "on {name}",
  "agents.lastSeenOn": "last seen on {name}",
  "agents.doing": "Working on: {label}",
  "agents.state.live": "Live",
  "agents.state.notLive": "Not live",
  "agents.state.paused": "Paused",
  "agents.workFailed": "Couldn’t read what they are working on.",
  "stuck.more": "{n, plural, one {and # more check} other {and # more checks}}",
  "stuck.door": "See what is stuck",
  "stuck.failed": "Couldn’t check for stuck work.",
  retry: "Retry",
} as const;

export const fr: Catalog<typeof en> = {
  description:
    "Ouvrez n’importe quoi, démarrez le prochain travail, et voyez ce qui vous attend.",
  "pill.placeholder": "Trouver, démarrer un travail ou garder une note",
  "pill.label": "Trouver, démarrer un travail ou garder une note",
  "pill.results": "Résultats",
  "pill.send.open": "Ouvrir le premier résultat",
  "pill.send.search": "Ouvrir la recherche",
  "pill.send.take": "Prendre la route sélectionnée",
  "pill.searching": "Recherche…",
  "pill.none": "Aucun résultat.",
  "pill.showAll": "Afficher tous les résultats pour « {query} »",
  "pill.failed": "Impossible de chercher dans vos objets.",
  "pill.failedSome": "Impossible de chercher dans : {names}.",
  "projects.title": "Projets",
  "projects.showAll":
    "{n, plural, one {Afficher le projet} other {Afficher les # projets}}",
  "projects.row": "Vos projets, ceux qui vous attendent en premier",
  "projects.failed": "Impossible de charger les projets.",
  "projects.none.title": "Pas encore de projet",
  "projects.none.body":
    "Un projet est un engagement qui traverse vos espaces : un client, un lancement, un produit. Ses objectifs, ce qui vous attend et les agents qui y travaillent s’affichent ici.",
  "projects.none.door": "Ouvrir Projets",
  "projects.needs": "{n, plural, one {# vous attend} other {# vous attendent}}",
  "projects.needsFloor": "{n}+ vous attendent",
  "projects.needsFailed":
    "Impossible de compter ce qui vous attend sur ces projets.",
  "projects.goal": "Objectif : {name}",
  "projects.noGoal": "Pas encore d’objectif",
  "projects.goalsClosed": "{closed} objectifs clos sur {total}",
  "projects.pillars":
    "{n, plural, one {{moving} pilier sur # avance} other {{moving} sur # piliers avancent}}",
  "projects.pillarsFailed": "Impossible de lire ses piliers.",
  "needs.title": "Vous attend",
  "needs.showAll": "Tout afficher dans Demandes",
  "needs.none": "Rien ne vous attend.",
  "needs.failed": "Impossible de charger ce qui vous attend.",
  "needs.where": "{where} · demandé par {who}",
  "agents.title": "Agents au travail",
  "agents.live": "{n} en ligne",
  "agents.showAll":
    "{n, plural, one {Afficher l’agent} other {Afficher les # agents}}",
  "agents.failed": "Impossible de charger vos agents.",
  "agents.none":
    "Aucun agent n’est encore connecté. Connectez l’IA que vous utilisez déjà et donnez-lui une mission ; son travail s’affiche ici.",
  "agents.none.door": "Connecter un agent",
  "agents.noDuty": "Pas encore de mission",
  "agents.on": "sur {name}",
  "agents.lastSeenOn": "vu pour la dernière fois sur {name}",
  "agents.doing": "Travaille sur : {label}",
  "agents.state.live": "En ligne",
  "agents.state.notLive": "Hors ligne",
  "agents.state.paused": "En pause",
  "agents.workFailed": "Impossible de lire ce sur quoi ils travaillent.",
  "stuck.more":
    "{n, plural, one {et # autre contrôle} other {et # autres contrôles}}",
  "stuck.door": "Voir ce qui est bloqué",
  "stuck.failed": "Impossible de vérifier le travail bloqué.",
  retry: "Réessayer",
};

export const PROJECTS_HOME_CATALOGS = { en, fr };
