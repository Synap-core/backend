/**
 * The console shell's words (side nav, phone drawer, top bar, shared row
 * states), as catalogs (`@synap-core/types/i18n`): English is the source and
 * the type. DRAFT French ("vous"), awaiting the founder's review.
 *
 * The sidebar's words (decision 8ec6b558): `nav.group.<id>` names a group,
 * `nav.section.<id>` a section, `nav.page.<id>` a page of a section's list
 * that is not a kind's noun (a kind-backed page says the vocabulary's
 * plural, `resolveObjectNounPlural`). Every English word equals
 * `lib/console-nav.ts`'s, pinned by `shell-copy.test.ts`.
 */
import {
  ambientCatalogLocale,
  createT,
  type Catalog,
} from "@synap-core/types/i18n";
import { resolveObjectNounPlural } from "@synap-core/types/vocabulary";
import { navItem, navLabel, type NavId } from "../../../lib/console-nav";

export const en = {
  "nav.group.work": "Your work",
  "nav.group.pod": "Your pod",
  "nav.group.team": "Team",
  "nav.group.network": "Your network",
  "nav.group.running": "Running the pod",
  "nav.section.home": "Home",
  "nav.section.display": "Display",
  "nav.section.data": "Data",
  "nav.section.engine": "Engine",
  "nav.section.knowhow": "Know-how",
  "nav.section.people": "People",
  "nav.section.permissions": "Permissions",
  "nav.section.apps": "Apps",
  "nav.section.devices": "Devices",
  "nav.section.aiProviders": "AI providers",
  "nav.section.marketplace": "Marketplace",
  "nav.section.status": "Status",
  "nav.section.safety": "Safety",
  "nav.section.updates": "Updates",
  "nav.section.show": "Show the pages in {section}",
  "nav.section.hide": "Hide the pages in {section}",
  "nav.page.home": "Home",
  "nav.page.permissions": "Permissions",
  "nav.page.computers": "Devices",
  "nav.page.marketplace": "Marketplace",
  "nav.page.kinds": "Kinds",
  "nav.page.views": "Views",
  "nav.page.pages": "Pages",
  "nav.page.buildingBlocks": "Building blocks",
  "nav.page.members": "People",
  "nav.page.whoCan": "Who can do what",
  "nav.page.permRoles": "Roles",
  "nav.page.approvals": "Exceptions",
  "nav.page.health": "Pod health",
  "nav.page.security": "Pod security",
  "nav.page.keys": "Keys",
  "nav.page.storage": "Storage",
  "nav.page.backups": "Backups",
  "nav.page.updates": "Pod updates",
  "nav.page.intelligence": "AI providers",
  "nav.page.errors": "Server errors",
  "nav.page.audit": "Audit log",
  // Pages with no sidebar row: ⌘K names them (`command-bar/host-pages.ts`).
  "nav.page.history": "History",
  "nav.page.settings": "Settings",
  "nav.page.writeLimits": "Limits",
  "nav.page.calibration": "To review",
  "nav.label": "Console",
  "nav.memberPreview": "Preview member menu",
  "nav.memberPreview.hint":
    "See the menu and Home a member sees. Your access does not change.",
  "memberPreview.title": "Preview of the member’s menu",
  "memberPreview.body":
    "Everything shown is your own data, never a member’s. Your access is unchanged.",
  "memberPreview.stop": "Stop preview",
  "nav.collapse": "Collapse",
  "nav.collapse.aria": "Collapse navigation",
  "nav.expand.aria": "Expand navigation",
  "nav.open.aria": "Open navigation",
  brand: "Synap",
  search: "Search…",
  "search.short": "Search",
  "search.aria": "Open search (⌘K)",
  "user.menu": "Account menu",
  "user.menu.keepAccess": "Account menu: keep your access",
  "user.signedIn": "Signed in",
  "role.admin": "Administrator",
  "role.member": "Member",
  "role.owner": "Owner",
  "operations.label": "Show pod operations",
  "operations.hint":
    "Adds the pages your administrator uses to run the pod. You can turn it off at any time.",
  "operations.failed": "Couldn’t change what you see",
  "operations.failedHint": "Nothing changed. Try again.",
  "user.security": "Security",
  "user.mark.keepAccess": "Keep your access",
  "user.connections": "My connections",
  "user.devices": "My devices",
  "user.notifications": "My notifications",
  "user.vault": "My secrets",
  "user.review": "How I review",
  "user.plan": "Plan",
  "user.billing": "Billing",
  "user.support": "Support",
  "user.docs": "Documentation",
  "user.signOut": "Sign out",
  "user.signOutFailed.title": "Couldn’t sign you out",
  "user.signOutFailed.hint":
    "The pod didn’t confirm. You’re still signed in. Try again.",
  retry: "Try again",
  "waiting.review": "Review",
  "listSearch.rules": "Search automations…",
  "rules.anyProcess": "In a process or not",
  "rules.outside": "Outside a process",
  "rules.outsideFailed":
    "Which automations belong to no process couldn’t be read.",
  "listSearch.templates": "Search templates…",
  "listSearch.members": "Search members…",
  "listSearch.agents": "Search agents…",
  "listSearch.none": "Nothing matches “{query}”.",
  "listSearch.partial.templates":
    "Searching the {n, plural, one {# template} other {# templates}} loaded so far. Load more to search further.",
  "listSearch.partial.rules":
    "Searching the {n, plural, one {# automation} other {# automations}} loaded (the 2,000 most recent at most).",
  "list.page": "Page {page} / {count}",
  "list.prev": "Previous page",
  "list.next": "Next page",
  "list.loadMore": "Load more",
  "filter.clear": "Clear {label}",
  // The "Continue setup" line above every console page while onboarding is
  // due (`continue-setup-line.tsx`). Each step's name is its own message.
  "setup.line": "Setup isn’t finished. Step {n} of {of}: {step}",
  "setup.step.intent": "Choose what Synap runs first",
  "setup.step.tools": "Add your tools",
  "setup.step.projects": "Start your first projects",
  "setup.step.apps": "The apps you can use now",
  "setup.step.ai": "Connect your AI",
  "setup.step.access": "Keep your access",
  "setup.continue": "Continue setup",
} as const;

export const fr: Catalog<typeof en> = {
  "nav.group.work": "Votre travail",
  "nav.group.pod": "Votre pod",
  "nav.group.team": "Équipe",
  "nav.group.network": "Votre réseau",
  "nav.group.running": "Faire tourner le pod",
  "nav.section.home": "Accueil",
  "nav.section.display": "Affichage",
  "nav.section.data": "Données",
  "nav.section.engine": "Moteur",
  "nav.section.knowhow": "Savoir-faire",
  "nav.section.people": "Personnes",
  "nav.section.permissions": "Autorisations",
  "nav.section.apps": "Applications",
  "nav.section.devices": "Appareils",
  "nav.section.aiProviders": "Fournisseurs d’IA",
  "nav.section.marketplace": "Catalogue",
  "nav.section.status": "État",
  "nav.section.safety": "Sécurité",
  "nav.section.updates": "Mises à jour",
  "nav.section.show": "Afficher les pages de {section}",
  "nav.section.hide": "Masquer les pages de {section}",
  "nav.page.home": "Accueil",
  "nav.page.permissions": "Autorisations",
  "nav.page.computers": "Appareils",
  "nav.page.marketplace": "Catalogue",
  "nav.page.kinds": "Types",
  "nav.page.views": "Vues",
  "nav.page.pages": "Pages",
  "nav.page.buildingBlocks": "Briques",
  "nav.page.members": "Personnes",
  "nav.page.whoCan": "Qui peut faire quoi",
  "nav.page.permRoles": "Rôles",
  "nav.page.approvals": "Exceptions",
  "nav.page.health": "Santé du pod",
  "nav.page.security": "Sécurité du pod",
  "nav.page.keys": "Clés",
  "nav.page.storage": "Stockage",
  "nav.page.backups": "Sauvegardes",
  "nav.page.updates": "Mises à jour du pod",
  "nav.page.intelligence": "Fournisseurs d’IA",
  "nav.page.errors": "Erreurs du serveur",
  "nav.page.audit": "Journal d’audit",
  "nav.page.history": "Historique",
  "nav.page.settings": "Réglages",
  "nav.page.writeLimits": "Limites",
  "nav.page.calibration": "À revoir",
  "nav.label": "Console",
  "nav.memberPreview": "Aperçu du menu membre",
  "nav.memberPreview.hint":
    "Voyez le menu et l’accueil d’un membre. Vos accès ne changent pas.",
  "memberPreview.title": "Aperçu du menu d’un membre",
  "memberPreview.body":
    "Tout ce qui s’affiche est à vous, jamais à un membre. Vos accès ne changent pas.",
  "memberPreview.stop": "Quitter l’aperçu",
  "nav.collapse": "Réduire",
  "nav.collapse.aria": "Réduire la navigation",
  "nav.expand.aria": "Déployer la navigation",
  "nav.open.aria": "Ouvrir la navigation",
  brand: "Synap",
  search: "Rechercher…",
  "search.short": "Rechercher",
  "search.aria": "Ouvrir la recherche (⌘K)",
  "user.menu": "Menu du compte",
  "user.menu.keepAccess": "Menu du compte : gardez votre accès",
  "user.signedIn": "Compte connecté",
  "role.admin": "Administrateur",
  "role.member": "Membre",
  "role.owner": "Propriétaire",
  "operations.label": "Afficher la gestion du pod",
  "operations.hint":
    "Ajoute les pages que votre administrateur utilise pour gérer le pod. Vous pouvez la masquer à tout moment.",
  "operations.failed": "Impossible de changer ce que vous voyez",
  "operations.failedHint": "Rien n’a changé. Réessayez.",
  "user.security": "Sécurité",
  "user.mark.keepAccess": "Gardez votre accès",
  "user.connections": "Mes connexions",
  "user.devices": "Mes appareils",
  "user.notifications": "Mes notifications",
  "user.vault": "Mes secrets",
  "user.review": "Ma façon de valider",
  "user.plan": "Abonnement",
  "user.billing": "Facturation",
  "user.support": "Assistance",
  "user.docs": "Documentation",
  "user.signOut": "Se déconnecter",
  "user.signOutFailed.title": "Impossible de vous déconnecter",
  "user.signOutFailed.hint":
    "Le pod n’a pas confirmé. Vous êtes toujours connecté. Réessayez.",
  retry: "Réessayer",
  "waiting.review": "Examiner",
  "listSearch.rules": "Rechercher une automatisation…",
  "rules.anyProcess": "Dans un processus ou non",
  "rules.outside": "Hors de tout processus",
  "rules.outsideFailed":
    "Impossible de lire quelles automatisations n’appartiennent à aucun processus.",
  "listSearch.templates": "Rechercher un modèle…",
  "listSearch.members": "Rechercher un membre…",
  "listSearch.agents": "Rechercher un agent…",
  "listSearch.none": "Aucun résultat pour « {query} ».",
  "listSearch.partial.templates":
    "Recherche parmi {n, plural, one {# modèle chargé} other {# modèles chargés}} pour l’instant. Chargez-en plus pour chercher plus loin.",
  "listSearch.partial.rules":
    "Recherche parmi {n, plural, one {# automatisation chargée} other {# automatisations chargées}} (2 000 au plus, les plus récentes).",
  "list.page": "Page {page} / {count}",
  "list.prev": "Page précédente",
  "list.next": "Page suivante",
  "list.loadMore": "Charger plus",
  "filter.clear": "Effacer {label}",
  "setup.line":
    "La configuration n’est pas terminée. Étape {n} sur {of}\u00a0: {step}",
  "setup.step.intent": "Choisir ce que Synap lance en premier",
  "setup.step.tools": "Ajouter vos outils",
  "setup.step.projects": "Lancer vos premiers projets",
  "setup.step.apps": "Les apps que vous pouvez utiliser maintenant",
  "setup.step.ai": "Connecter votre IA",
  "setup.step.access": "Garder votre accès",
  "setup.continue": "Reprendre la configuration",
};

/** The words' translator, in the ambient catalog locale. */
export function shellT() {
  return createT(ambientCatalogLocale(), { en, fr });
}

/**
 * A console page's name in the person's language: for a title, a crumb, a tab
 * or an "Open {page}" sentence. English is the nav table's word (`navLabel`);
 * otherwise what the side nav draws (the kind's plural, else `nav.page.<id>`).
 * Read it while drawing, never into a module constant.
 */
export function navWord(id: NavId): string {
  if (ambientCatalogLocale() === "en") return navLabel(id);
  const { kind } = navItem(id);
  return kind
    ? resolveObjectNounPlural(kind)
    : shellT()(`nav.page.${id}` as keyof typeof en);
}
