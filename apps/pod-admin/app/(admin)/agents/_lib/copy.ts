/**
 * Agents' words (a client place, audit a48761f2 PA-G-06), as catalogs
 * (`@synap-core/types/i18n`): English is the source and the type. The title
 * is the vocabulary's plural, the groups' names are the vocabulary's
 * (`resolveAgentRunsOnLabel`) and the exceptions' words its statuses
 * (`resolveStatusLabel`). DRAFT French ("vous"), awaiting the founder's
 * review.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  waiting:
    "{n, plural, one {# agent needs your OK} other {# agents need your OK}}",
  wakesFailed: "Couldn’t load whether these agents can start.",
  "list.failed": "Couldn’t load the other agents.",
  "list.noneFiltered": "No agent matches these filters.",
  "list.clearFilters": "Clear filters",
  "list.none":
    "No other agent yet. Run this once on a computer: it connects it and sets it up to start its agents.",
  "yourAi.title": "Your AI",
  "synapAi.name": "Synap AI",
  "synapAi.of": "{owner}’s Synap AI",
  "synapAi.failed": "Couldn’t read your Synap AI.",
  "group.managed.door": "AI providers",
  "group.computer.door": "Devices",
  "filter.worksFor": "Works for",
  "filter.status": "Status",
  "filter.worksFor.all": "Works for anyone",
  "filter.status.all": "Any status",
  "owner.pod": "The pod",
  "owner.you": "You",
  "owner.open": "Opens {owner} in People",
  "role.open": "Opens the role {role} in Permissions",
  "add.button": "Add agent",
  "add.menu": "How the new agent runs",
  "add.computer.description": "A program on a computer. Synap can start it.",
  "add.self.description": "Any AI app with a key. Synap cannot start it.",
  "add.computer.none.title": "Connect a computer first",
  "add.computer.none.body":
    "Run this once on the computer: it connects it and sets it up to start its agents. Then add the agent on its page.",
  "add.self.title": "Connect an AI app",
  "add.self.body":
    "Run this on the computer where the AI app runs. The agent then waits for your OK here.",
  "add.close": "Done",
  "add.title": "Add an agent",
  "add.custom": "Another kind of agent",
  "add.onComputer.title": "Where it runs",
  "add.onComputer.pick": "Computer",
  "add.onComputer.submit": "Add to {computer}",
  "add.onComputer.added":
    "Added. {computer} will start it, and it then waits for your OK in Requests.",
  "add.onComputer.failed": "Couldn’t add it to {computer}.",
  "add.onComputer.open": "Open {computer}",
  "add.onComputer.listFailed": "Couldn’t load your computers.",
  "member.description": "Your agents, and what they are doing.",
  "member.connect": "Connect your AI",
  "member.find": "Find an agent",
  "member.yours": "Your agents",
  "member.on": "On {computer}",
  "member.failed": "Couldn’t load your agents.",
  "member.empty":
    "No agent of yours yet. Connect your AI and it will show here.",
} as const;

export const fr: Catalog<typeof en> = {
  waiting:
    "{n, plural, one {# agent attend votre accord} other {# agents attendent votre accord}}",
  wakesFailed: "Impossible de savoir si ces agents peuvent démarrer.",
  "list.failed": "Impossible de charger les autres agents.",
  "list.noneFiltered": "Aucun agent ne correspond à ces filtres.",
  "list.clearFilters": "Effacer les filtres",
  "list.none":
    "Aucun autre agent pour l’instant. Exécutez ceci une fois sur un ordinateur : cela le connecte et le configure pour démarrer ses agents.",
  "yourAi.title": "Votre IA",
  "synapAi.name": "Synap AI",
  "synapAi.of": "Synap AI de {owner}",
  "synapAi.failed": "Impossible de lire votre Synap AI.",
  "group.managed.door": "Fournisseurs d’IA",
  "group.computer.door": "Appareils",
  "filter.worksFor": "Travaille pour",
  "filter.status": "État",
  "filter.worksFor.all": "Pour tout le monde",
  "filter.status.all": "Tous les états",
  "owner.pod": "Le pod",
  "owner.you": "Vous",
  "owner.open": "Ouvre {owner} dans Personnes",
  "role.open": "Ouvre le rôle {role} dans Permissions",
  "add.button": "Ajouter un agent",
  "add.menu": "Comment le nouvel agent fonctionne",
  "add.computer.description":
    "Un programme sur un ordinateur. Synap peut le démarrer.",
  "add.self.description":
    "Toute application d’IA munie d’une clé. Synap ne peut pas la démarrer.",
  "add.computer.none.title": "Connectez d’abord un ordinateur",
  "add.computer.none.body":
    "Exécutez ceci une fois sur l’ordinateur : cela le connecte et le configure pour démarrer ses agents. Ajoutez ensuite l’agent sur sa page.",
  "add.self.title": "Connecter une application d’IA",
  "add.self.body":
    "Exécutez ceci sur l’ordinateur où tourne l’application d’IA. L’agent attend ensuite votre accord ici.",
  "add.close": "Terminé",
  "add.title": "Ajouter un agent",
  "add.custom": "Un autre type d’agent",
  "add.onComputer.title": "Où il fonctionne",
  "add.onComputer.pick": "Ordinateur",
  "add.onComputer.submit": "Ajouter à {computer}",
  "add.onComputer.added":
    "Ajouté. {computer} va le démarrer, puis il attend votre accord dans Demandes.",
  "add.onComputer.failed": "Impossible de l’ajouter à {computer}.",
  "add.onComputer.open": "Ouvrir {computer}",
  "add.onComputer.listFailed": "Impossible de charger vos ordinateurs.",
  "member.description": "Vos agents, et ce qu’ils font.",
  "member.connect": "Connecter votre IA",
  "member.find": "Trouver un agent",
  "member.yours": "Vos agents",
  "member.on": "Sur {computer}",
  "member.failed": "Impossible de charger vos agents.",
  "member.empty":
    "Aucun agent à vous pour l’instant. Connectez votre IA et elle s’affichera ici.",
};
