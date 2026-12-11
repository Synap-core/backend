/**
 * Agents' header words (a client place, audit a48761f2 PA-G-06), as catalogs
 * (`@synap-core/types/i18n`): English is the source and the type. The title
 * is the vocabulary's plural; the roster below keeps its English words for
 * now. DRAFT French ("vous"), awaiting the founder's review.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  description:
    "Every AI that works with you, how it is doing, and who answers for it.",
  waiting:
    "{n, plural, one {# agent is waiting for your approval} other {# agents are waiting for your approval}}",
  wakesFailed: "Couldn’t load whether these agents can start.",
  "connected.title": "Connected agents",
  "connected.hint": "Agents people brought to this pod",
  "connected.failed": "Couldn't load agents.",
  "connected.none":
    "No agent is connected yet. Run this once on a computer: it connects it and sets it up to start its agents.",
  "own.title": "The pod's own agents",
  "own.hint": "The twin, capture agents and Intelligence personas",
  "synapAi.title": "Your Synap AI",
  "synapAi.hint": "The AI you talk to: it acts for you, within what you allow",
  "synapAi.name": "Synap AI",
  "synapAi.failed": "Couldn't read your Synap AI.",
} as const;

export const fr: Catalog<typeof en> = {
  description:
    "Chaque IA qui travaille avec vous, comment elle se porte, et qui en répond.",
  waiting:
    "{n, plural, one {# agent attend votre approbation} other {# agents attendent votre approbation}}",
  wakesFailed: "Impossible de savoir si ces agents peuvent démarrer.",
  "connected.title": "Agents connectés",
  "connected.hint": "Les agents que des personnes ont apportés à ce pod",
  "connected.failed": "Impossible de charger les agents.",
  "connected.none":
    "Aucun agent n’est encore connecté. Exécutez ceci une fois sur un ordinateur : cela le connecte et le configure pour démarrer ses agents.",
  "own.title": "Les agents du pod",
  "own.hint": "Le jumeau, les agents de capture et les personas d’Intelligence",
  "synapAi.title": "Votre Synap AI",
  "synapAi.hint":
    "L’IA à qui vous parlez : elle agit pour vous, dans ce que vous autorisez",
  "synapAi.name": "Synap AI",
  "synapAi.failed": "Impossible de lire votre Synap AI.",
};
