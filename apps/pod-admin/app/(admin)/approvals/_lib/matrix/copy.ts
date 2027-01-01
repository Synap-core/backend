/**
 * Exceptions › By work's words (grid, list of agents, why-drawer), as catalogs
 * (`@synap-core/types/i18n`): English is the source and the type. A mode's
 * name comes from THE list (`AGENT_WRITE_MODE_CHOICES`, @synap-core/types/agents), its
 * sentence from the pod (`agentUsers.governance` `line`). DRAFT French ("vous"), awaiting the
 * founder's review.
 */
import {
  ambientCatalogLocale,
  createT,
  type Catalog,
} from "@synap-core/types/i18n";

export const en = {
  "podDefault.on":
    "Pod default: agents act directly on what can be undone, each change with Undo.",
  "podDefault.off": "Pod default: agents ask before every change.",
  "podDefault.change": "Change in Settings",
  "podDefault.failed": "Couldn’t read the pod default.",
  failed: "Couldn’t load the agents and their work.",
  "row.paused": "Paused",
  "row.writesFailed": "Couldn’t read how its writes land.",
  "row.writesHidden": "Only its owner or a pod admin can see this.",
  "row.computerDecides": "Set by its computer, {computer}",
  "row.why": "Why, per space",
  "row.why.aria": "What {name} may do in each space, and why",
  showAll: "Show all {count} agents",
  "agent.missing": "This agent is not in the grid",
  "agent.missingHint":
    "It was removed, or the pod has more agents than the grid holds.",
  "agent.page": "Its page",
  "grid.aria": "Agents and work",
  "grid.agent": "Agent",
  "grid.locked": "Locked",
  "grid.platform": "Platform",
  // What a `partial` read left out, each line only when it left some out. A
  // column is a space's process or its Other work (`readColumns`, space by
  // space in name order, after the platform limits).
  "partial.agents":
    "{n, plural, one {# agent is left out} other {# agents are left out}}: the grid shows the first {max}.",
  "partial.columns":
    "{n, plural, one {# column of work is left out} other {# columns of work are left out}}: the grid shows the first {max}, space by space in name order. A column is one process in a space, or that space’s Other work.",
  showAllTypes: "Show all {n} agent types",
  "legend.aria": "Marks",
  "legend.platform": "Platform limit",
  "none.title": "No agents yet",
  "none.body":
    "Connect one from a computer. Each agent it sets up shows here with what it may do in every space.",
  "none.command": "synap init",
  "noProcesses.title": "No processes yet",
  "noProcesses.body":
    "A process is a playbook that works a kind's lifecycle; each gets its own column here. Until then, Other work shows what each agent may do in each space.",
  "noProcesses.browse": "Browse templates",
  "why.paused": "Paused — it takes no work until someone resumes it.",
  "why.floors": "Platform limits. No exception can widen them.",
  "why.decidedBy": "Decided by: {rung}",
  "why.computerAsks": "Its computer asks first here too.",
  "why.openApproval": "Open exception",
  "why.takeBack": "Remove",
  "why.heldBy":
    "An agent never does more than the computer it runs on, so an exception for this agent alone would change nothing here.",
  "why.openComputer": "Open its computer",
  "why.takeBack.title": "Remove this exception?",
  "why.takeBack.body":
    "The agent asks first again for everything this exception allowed, in every cell it decided. You can widen it again later.",
  "why.takenBack": "Exception removed",
  "why.takeBackFailed": "Couldn’t remove the exception",
  "why.showAll": "Show all {n}",
} as const;

export const fr: Catalog<typeof en> = {
  "podDefault.on":
    "Par défaut : les agents agissent directement sur ce qui peut être annulé, chaque modification avec Annuler.",
  "podDefault.off":
    "Par défaut : les agents demandent avant chaque modification.",
  "podDefault.change": "Changer dans Réglages",
  "podDefault.failed": "Impossible de lire le réglage par défaut du pod.",
  failed: "Impossible de charger les agents et leur travail.",
  "row.paused": "En pause",
  "row.writesFailed": "Impossible de lire comment s’appliquent ses écritures.",
  "row.writesHidden":
    "Seul son propriétaire ou un administrateur du pod peut voir ceci.",
  "row.computerDecides": "Réglé par son ordinateur, {computer}",
  "row.why": "Pourquoi, par espace",
  "row.why.aria": "Ce que {name} peut faire dans chaque espace, et pourquoi",
  showAll: "Afficher les {count} agents",
  "agent.missing": "Cet agent n’est pas dans la grille",
  "agent.missingHint":
    "Il a été retiré, ou le pod compte plus d’agents que la grille n’en contient.",
  "agent.page": "Sa page",
  "grid.aria": "Agents et travail",
  "grid.agent": "Agent",
  "grid.locked": "Verrouillé",
  "grid.platform": "Plateforme",
  "partial.agents":
    "{n, plural, one {# agent est laissé de côté} other {# agents sont laissés de côté}}\u00a0: la grille affiche les {max} premiers.",
  "partial.columns":
    "{n, plural, one {# colonne de travail est laissée de côté} other {# colonnes de travail sont laissées de côté}}\u00a0: la grille affiche les {max} premières, espace par espace, par ordre de nom. Une colonne est un processus d’un espace, ou son « Autre travail ».",
  showAllTypes: "Voir les {n} types d’agents",
  "legend.aria": "Repères",
  "legend.platform": "Limite de la plateforme",
  "none.title": "Aucun agent pour l’instant",
  "none.body":
    "Connectez-en un depuis un ordinateur. Chaque agent qu’il configure apparaît ici avec ce qu’il peut faire dans chaque espace.",
  "none.command": "synap init",
  "noProcesses.title": "Aucun processus pour l’instant",
  "noProcesses.body":
    "Un processus est un playbook qui fait vivre le cycle d’un type ; chacun a sa propre colonne ici. D’ici là, « Autre travail » montre ce que chaque agent peut faire dans chaque espace.",
  "noProcesses.browse": "Parcourir les modèles",
  "why.paused":
    "En pause — il n’accepte aucun travail tant que quelqu’un ne le relance pas.",
  "why.floors":
    "Limites de la plateforme. Aucune exception ne peut les élargir.",
  "why.decidedBy": "Décidé par : {rung}",
  "why.computerAsks": "Son ordinateur demande aussi d’abord ici.",
  "why.openApproval": "Ouvrir l’exception",
  "why.takeBack": "Retirer",
  "why.heldBy":
    "Un agent ne fait jamais plus que l’ordinateur sur lequel il tourne : une exception pour cet agent seul ne changerait rien ici.",
  "why.openComputer": "Ouvrir son ordinateur",
  "why.takeBack.title": "Retirer cette exception ?",
  "why.takeBack.body":
    "L’agent demande de nouveau d’abord pour tout ce que cette exception autorisait, dans chaque case qu’elle décidait. Vous pourrez élargir de nouveau plus tard.",
  "why.takenBack": "Exception retirée",
  "why.takeBackFailed": "Impossible de retirer l’exception",
  "why.showAll": "Voir les {n}",
};

/** The words' translator, in the ambient catalog locale. */
export function matrixT() {
  return createT(ambientCatalogLocale(), { en, fr });
}
