/**
 * Tools' words — the one list (`/tools`) and the tool pages
 * (`/open/capability/:id`, `/open/skill/:id`) — as catalogs
 * (`@synap-core/types/i18n`): English is the source and the type. "Action"
 * means a capability's verb, and only that (decision 79f5b7a2). DRAFT French
 * ("vous"), awaiting the founder's review.
 */
import {
  ambientCatalogLocale,
  createT,
  type Catalog,
} from "@synap-core/types/i18n";

export const en = {
  title: "Tools",
  description:
    "Everything this pod can do. Open a tool to see whether it is on, what is running and what it ran.",
  "search.placeholder": "Search tools…",
  "search.aria": "Search tools",
  "type.aria": "Type",
  "type.all": "All types",
  "type.capabilities": "Capabilities",
  "type.code": "Code",
  "chip.capability": "Capability",
  "chip.code": "Code",
  "view.aria": "View",
  "view.list": "List",
  "view.gallery": "Gallery",
  "header.add": "Add a tool",
  "header.find": "Find a tool",
  "empty.none": "Nothing is installed yet.",
  "empty.browse": "Browse the Marketplace",
  "empty.type": "No tool of this type yet.",
  "empty.search": "No tool matches “{query}”.",
  "failed.capabilities": "Couldn’t load the capabilities.",
  "failed.skills": "Couldn’t load the code skills.",
  "failed.catalog":
    "Couldn’t read which actions are on: the marks below may be incomplete.",
  "skills.capped":
    "Only the first {n} skills were read: some code skills may be missing.",
  "removed.fold": "Removed ({n})",
  "removed.failed": "Couldn’t read which built-in tools were removed.",
  "removed.done": "{name} is back, and on.",
  "removed.notDone": "{name} isn’t on",
  "where.pod": "Everywhere",
  "where.you": "Only me",
  "where.space": "A space",
  "row.actionsOn": "{on} of {total} actions on",
  "row.lastRan": "last ran {when}",
  "addOns.title": "Add-ons",
  "addOns.why":
    "Each add-on is its own tool, with its own actions and approvals. It runs through {base}’s access and stops when that is off.",
  "addOn.why":
    "It runs through {base}’s access: when that is off, its actions don’t run.",
  "card.noDescription": "No description.",
  "status.on": "On",
  "status.off": "Off",
  "status.someOff": "Some actions off",
  "status.actionsOff": "Actions off",
  "status.accessOff": "Access off",
  "access.title": "Access",
  "access.row": "Access to {service}",
  "access.off": "Off",
  "access.why":
    "Its actions reach {service} only while this is on. It is off, so every run is refused.",
  "access.whyShared":
    "It uses a shared key, and its address needs a pod admin’s check. Until then every run is refused.",
  "access.sendsTo": "Sends its key to {hosts}.",
  "access.turnOn": "Turn on access to {service}",
  "access.notChanged": "The pod didn’t turn it on.",
  "access.who": "A pod admin turns it on.",
  "access.whoSpace": "An owner of {space} turns it on.",
  "status.needsAccount": "Needs an account",
  "status.notOffered": "Not offered",
  "status.notInstalled": "Not installed",
  "status.unknown": "State unknown",
  "status.failedRuns": "{n, plural, one {# failed run} other {# failed runs}}",
  "status.stuckRuns": "{n, plural, one {# stuck run} other {# stuck runs}}",
  "running.title": "Running now",
  "running.failed": "Couldn’t check what is running.",
  "running.started": "Started {when}",
  "history.title": "History",
  "history.empty": "It hasn’t run yet.",
  "history.failed": "Couldn’t load its runs.",
  "history.latest": "Its latest {n} runs.",
  loading: "Loading tool…",
  "skill.instructions": "Instructions",
  "skill.inDocument": "Its instructions are kept in a document.",
  "skill.readDocument": "Read its instructions",
  "skill.noBody": "It has no instructions yet.",
  "skill.silence":
    "Instructions don’t run: an agent reads them when they apply. The pod doesn’t record when they are read, so there is no history to show.",
  "skill.readAndTurnOn": "Read and turn on",
  "skill.turnOnConsequence":
    "From now on agents load these instructions when the skill applies. It runs nothing on its own.",
  "skill.notTurnedOn": "The pod didn’t turn it on.",
  "skill.turnOnTitle": "Turn on “{name}”?",
  "tool.usedBy": "Used by",
  "tool.unused": "No skill uses it yet.",
  "tool.noSwitch":
    "This tool isn’t part of a capability, so it has no switch of its own. In the desktop app, add it to a capability; then a pod admin checks its address and turns it on from that capability’s page.",
  "fact.space": "Space",
  "fact.webhook": "Webhook",
  "webhook.yours": "Connected by you",
  "webhook.by": "Connected by {name}. Ask them for its address.",
  "webhook.byUnknown": "Connected by another person. Ask them for its address.",
  "webhook.itsPerson": "the person who connected it",
  "webhook.noSecret":
    "This tool can’t receive yet: its signing secret is missing.",
  "webhook.held.away":
    "Deliveries are being kept, not used, because {name} no longer has access. This tool has to be connected again before they can be used.",
  "webhook.held.person":
    "Deliveries are being kept, not used, because they are set to arrive as somebody other than {name}. This tool has to be connected again before they can be used.",
  "webhook.held.space":
    "Deliveries are being kept, not used, because they are set to arrive in a space {name} did not connect this tool to. This tool has to be connected again before they can be used.",
  "fact.kind": "Kind",
  "fact.loadsBy": "Loads by",
  "fact.added": "Added",
  "id.tool": "Tool id",
  "id.space": "Space id",
} as const;

export const fr: Catalog<typeof en> = {
  title: "Outils",
  description:
    "Tout ce que ce serveur sait faire. Ouvrez un outil pour voir s’il est activé, ce qui tourne et ce qu’il a fait.",
  "search.placeholder": "Rechercher un outil…",
  "search.aria": "Rechercher un outil",
  "type.aria": "Type",
  "type.all": "Tous les types",
  "type.capabilities": "Capacités",
  "type.code": "Code",
  "chip.capability": "Capacité",
  "chip.code": "Code",
  "view.aria": "Affichage",
  "view.list": "Liste",
  "view.gallery": "Galerie",
  "header.add": "Ajouter un outil",
  "header.find": "Trouver un outil",
  "empty.none": "Rien n’est encore installé.",
  "empty.browse": "Parcourir la Marketplace",
  "empty.type": "Aucun outil de ce type pour l’instant.",
  "empty.search": "Aucun outil ne correspond à « {query} ».",
  "failed.capabilities": "Impossible de charger les capacités.",
  "failed.skills": "Impossible de charger les compétences en code.",
  "failed.catalog":
    "Impossible de lire quelles actions sont activées : les états ci-dessous peuvent être incomplets.",
  "skills.capped":
    "Seules les {n} premières compétences ont été lues : des compétences en code peuvent manquer.",
  "removed.fold": "Retirés ({n})",
  "removed.failed": "Impossible de lire quels outils intégrés ont été retirés.",
  "removed.done": "{name} est remis, et activé.",
  "removed.notDone": "{name} n’est pas activé",
  "where.pod": "Partout",
  "where.you": "Moi seul",
  "where.space": "Un espace",
  "row.actionsOn": "{on} actions activées sur {total}",
  "row.lastRan": "dernière exécution {when}",
  "addOns.title": "Extensions",
  "addOns.why":
    "Chaque extension est un outil à part, avec ses propres actions et validations. Elle passe par l’accès de {base} et s’arrête quand il est désactivé.",
  "addOn.why":
    "Elle passe par l’accès de {base} : quand il est désactivé, ses actions ne tournent pas.",
  "card.noDescription": "Pas de description.",
  "status.on": "Activé",
  "status.off": "Désactivé",
  "status.someOff": "Actions en partie désactivées",
  "status.actionsOff": "Actions désactivées",
  "status.accessOff": "Accès désactivé",
  "access.title": "Accès",
  "access.row": "Accès à {service}",
  "access.off": "Désactivé",
  "access.why":
    "Ses actions n’atteignent {service} que lorsque cet accès est activé. Il est désactivé : toute exécution est refusée.",
  "access.whyShared":
    "Il utilise une clé partagée, et un administrateur du pod doit vérifier son adresse. D’ici là, toute exécution est refusée.",
  "access.sendsTo": "Envoie sa clé à {hosts}.",
  "access.turnOn": "Activer l’accès à {service}",
  "access.notChanged": "Le pod ne l’a pas activé.",
  "access.who": "Un administrateur du pod l’active.",
  "access.whoSpace": "Un propriétaire de {space} l’active.",
  "status.needsAccount": "Compte à connecter",
  "status.notOffered": "Non proposé",
  "status.notInstalled": "Non installé",
  "status.unknown": "État inconnu",
  "status.failedRuns":
    "{n, plural, one {# exécution échouée} other {# exécutions échouées}}",
  "status.stuckRuns":
    "{n, plural, one {# exécution bloquée} other {# exécutions bloquées}}",
  "running.title": "En cours",
  "running.failed": "Impossible de vérifier ce qui tourne.",
  "running.started": "Démarré {when}",
  "history.title": "Historique",
  "history.empty": "Il n’a encore jamais tourné.",
  "history.failed": "Impossible de charger ses exécutions.",
  "history.latest": "Ses {n} dernières exécutions.",
  loading: "Chargement de l’outil…",
  "skill.instructions": "Instructions",
  "skill.inDocument": "Ses instructions sont dans un document.",
  "skill.readDocument": "Lire ses instructions",
  "skill.noBody": "Il n’a pas encore d’instructions.",
  "skill.silence":
    "Des instructions ne tournent pas : un agent les lit quand elles s’appliquent. Le serveur n’enregistre pas ces lectures, il n’y a donc pas d’historique à afficher.",
  "skill.readAndTurnOn": "Lire et activer",
  "skill.turnOnConsequence":
    "Désormais, les agents chargent ces instructions quand la compétence s’applique. Elle n’exécute rien d’elle-même.",
  "skill.notTurnedOn": "Le serveur ne l’a pas activée.",
  "skill.turnOnTitle": "Activer « {name} » ?",
  "tool.usedBy": "Utilisé par",
  "tool.unused": "Aucune compétence ne l’utilise encore.",
  "tool.noSwitch":
    "Cet outil ne fait partie d’aucune capacité : il n’a donc pas d’interrupteur à lui. Dans l’application de bureau, ajoutez-le à une capacité ; un admin du pod vérifie ensuite son adresse et l’active depuis la page de cette capacité.",
  "fact.space": "Espace",
  "fact.webhook": "Webhook",
  "webhook.yours": "Connecté par vous",
  "webhook.by": "Connecté par {name}. Demandez-lui son adresse.",
  "webhook.byUnknown":
    "Connecté par une autre personne. Demandez-lui son adresse.",
  "webhook.itsPerson": "la personne qui l’a connecté",
  "webhook.noSecret":
    "Cet outil ne peut pas encore recevoir : son secret de signature manque.",
  "webhook.held.away":
    "Les envois reçus sont gardés, sans être utilisés, car {name} n’a plus accès. Il faut reconnecter cet outil pour pouvoir les utiliser.",
  "webhook.held.person":
    "Les envois reçus sont gardés, sans être utilisés, car ils sont réglés pour arriver au nom d’une autre personne que {name}. Il faut reconnecter cet outil pour pouvoir les utiliser.",
  "webhook.held.space":
    "Les envois reçus sont gardés, sans être utilisés, car ils sont réglés pour arriver dans un espace où {name} n’a pas connecté cet outil. Il faut reconnecter cet outil pour pouvoir les utiliser.",
  "fact.kind": "Type",
  "fact.loadsBy": "Chargée par",
  "fact.added": "Ajoutée",
  "id.tool": "Identifiant de l’outil",
  "id.space": "Identifiant de l’espace",
};

export const TOOLS_CATALOGS = { en, fr };

/** Tools' translator in the ambient catalog locale, for the pure models. */
export function toolsT() {
  return createT(ambientCatalogLocale(), TOOLS_CATALOGS);
}
