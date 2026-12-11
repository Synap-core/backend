/**
 * Know-how's words (the home `/knowhow`, Skills, Personalities, the parts a
 * skill's and a rule's page add, and the New picker), as catalogs
 * (`@synap-core/types/i18n`): English is the source and the type. The Rules
 * list keeps its own catalog (`rules/_lib/copy.ts`). One word per idea
 * (founder, 10 Dec 2026): "Everywhere", "Always" / "When it fits", "On" /
 * "Off". DRAFT French ("vous"), awaiting the founder's review.
 */
import {
  ambientCatalogLocale,
  createT,
  type Catalog,
} from "@synap-core/types/i18n";

export const en = {
  title: "Know-how",
  description:
    "Skills when the work calls for them, rules every time, personalities any agent can take on.",
  processes: "Processes live in Engine",
  new: "New",
  "new.aria": "Add to Know-how",
  "new.skill": "Skill",
  "new.skill.hint": "Know-how loaded when the work calls for it.",
  "new.rule": "Rule",
  "new.rule.hint": "Always or never, every time.",
  "section.skills": "Skills",
  "section.rules": "Rules",
  "section.personalities": "Personalities",
  showAll: "Show all {n}",
  "skills.description": "Know-how an agent loads when the work calls for it.",
  "skills.search": "Search skills",
  "skills.empty": "No skills yet",
  "skills.empty.hint": "Write down one thing you explain to every agent.",
  "skills.empty.member":
    "Know-how an agent loads when the work calls for it appears here once it is written.",
  "skills.write": "Write a skill",
  "skills.none": "No skill matches “{query}”.",
  "skills.noneHere": "No skill applies here.",
  "skills.failed": "Couldn’t load the skills.",
  "skills.partial":
    "Only the first {count} skills were read, so some may be missing.",
  "skills.list": "Every skill",
  "rules.failed": "Couldn’t load the rules.",
  "rules.empty": "No rules yet",
  "rules.empty.hint":
    "A rule is an always or a never every agent is held to wherever it applies.",
  "rules.write": "Write a rule",
  "personalities.description":
    "Ways of working any agent can take on. Never a change of access.",
  "personalities.empty":
    "No personalities yet. A personality is a way of working any agent can take on.",
  "personalities.failed": "Couldn’t load the personalities.",
  "filter.where": "Where",
  "filter.anywhere": "All",
  "where.everywhere": "Everywhere",
  "where.onlyYou": "Only you",
  "where.space": "A space",
  "reach.always": "Always",
  "reach.fits": "When it fits",
  "mark.off": "Off",
  "mark.draft": "Draft",
  "mark.reviewBy": "Review by {date}",
  "mark.skillOff": "Its skill is off",
  retry: "Try again",
  // A skill's page (the parts Know-how adds to `SkillObject`)
  "object.words": "Its words",
  "loading.skill": "Loading skill…",
  "loading.rule": "Loading rule…",
  "id.loadsBy": "Loads by",
  "fact.where": "Where",
  "fact.reaches": "Reaches an agent",
  "fact.agents": "Which agents",
  "skill.rules": "Rules that use it",
  "skill.personalities": "Personalities that load it",
  "skill.rulesFailed": "Couldn’t read which rules use it.",
  "skill.personalitiesFailed": "Couldn’t read which personalities load it.",
  // A rule's page
  "fact.reviewBy": "Review by",
  "rule.joins": "Agents know",
  "rule.runs": "Runs",
  "rule.automationGone": "An automation that was removed",
  "rule.automationFailed": "Couldn’t read this automation.",
  "rule.failed": "Couldn’t read what this rule joins and runs.",
  "rule.draftWhy":
    "A draft cannot run: it stays words until its holes are filled.",
  "rule.skillOffWhy":
    "Agents read the rule, not the skill it joins: that skill stays off until it is turned on.",
  "rule.exception":
    "To have the pod stop it, not only the agent, use an exception.",
  "rule.exceptionDoor": "Exceptions",
  // A personality's page
  "personality.lock": "Never changes access",
  "personality.roles": "Roles",
  "personality.words": "Its words",
  "personality.noWords": "It has no words yet.",
  "personality.skills": "Skills",
  "personality.rules": "Rules",
  "personality.readsFirst": "Reads first",
  "personality.prefers": "Prefers",
  "personality.thinking": "Thinking",
  "personality.unknown":
    "{n, plural, one {# skill it names is not on this pod} other {# skills it names are not on this pod}}",
  "personality.onlyYou": "Only you",
  "personality.notFound": "No such personality",
  "personality.notFound.hint": "It was archived, or it is someone else’s own.",
  "personality.loading": "Loading personality…",
  "personality.context.document": "A document",
  "personality.context.entity": "A record",
  "personality.context.space": "A space",
  "tier.free": "Quick",
  "tier.balanced": "Balanced",
  "tier.advanced": "Deep",
  "tier.complex": "Deepest",
  "personality.marks.skills": "{n, plural, one {# skill} other {# skills}}",
  "personality.marks.rules": "{n, plural, one {# rule} other {# rules}}",
  "personality.marks.agents":
    "{n, plural, one {# agent holds it} other {# agents hold it}}",
  "personality.usedBy": "Used by",
  "personality.steps": "Playbook steps",
  "personality.default": "Default",
  "personality.unnamedAgent": "An agent with no name",
  "personality.usageFailed": "Couldn’t read who uses it.",
  // The New forms
  "create.skill.title": "New skill",
  "create.rule.title": "New rule",
  "create.name": "Name",
  "create.skill.words": "Its words",
  "create.skill.wordsHint": "What an agent should know, in your words.",
  "create.rule.words": "The rule, in your words",
  "create.rule.wordsHint": "“Always…” or “Never…”",
  "create.where": "Where",
  "create.where.space": "Which space",
  "create.save": "Create",
  "create.cancel": "Cancel",
  "create.failed": "The pod didn’t create it.",
  "create.spacesFailed": "Couldn’t load your spaces.",
  "create.proposed": "Filed for approval. It appears here once it is approved.",
  "create.openRequests": "Open Requests",
} as const;

export const fr: Catalog<typeof en> = {
  title: "Savoir-faire",
  description:
    "Les compétences quand le travail en a besoin, les règles à chaque fois, les personnalités que tout agent peut adopter.",
  processes: "Les processus sont dans Moteur",
  new: "Nouveau",
  "new.aria": "Ajouter au savoir-faire",
  "new.skill": "Compétence",
  "new.skill.hint": "Un savoir-faire chargé quand le travail le demande.",
  "new.rule": "Règle",
  "new.rule.hint": "Toujours ou jamais, à chaque fois.",
  "section.skills": "Compétences",
  "section.rules": "Règles",
  "section.personalities": "Personnalités",
  showAll: "Tout afficher ({n})",
  "skills.description":
    "Le savoir-faire qu’un agent charge quand le travail le demande.",
  "skills.search": "Rechercher des compétences",
  "skills.empty": "Aucune compétence pour l’instant",
  "skills.empty.hint": "Notez une chose que vous expliquez à chaque agent.",
  "skills.empty.member":
    "Le savoir-faire qu’un agent charge quand le travail le demande apparaîtra ici une fois écrit.",
  "skills.write": "Écrire une compétence",
  "skills.none": "Aucune compétence ne correspond à « {query} ».",
  "skills.noneHere": "Aucune compétence ne s’applique ici.",
  "skills.failed": "Impossible de charger les compétences.",
  "skills.partial":
    "Seules les {count} premières compétences ont été lues : certaines peuvent manquer.",
  "skills.list": "Toutes les compétences",
  "rules.failed": "Impossible de charger les règles.",
  "rules.empty": "Aucune règle pour l’instant",
  "rules.empty.hint":
    "Une règle est un toujours ou un jamais auquel chaque agent est tenu là où elle s’applique.",
  "rules.write": "Écrire une règle",
  "personalities.description":
    "Des façons de travailler que tout agent peut adopter. Jamais un changement d’accès.",
  "personalities.empty":
    "Aucune personnalité pour l’instant. Une personnalité est une façon de travailler que tout agent peut adopter.",
  "personalities.failed": "Impossible de charger les personnalités.",
  "filter.where": "Où",
  "filter.anywhere": "Tous",
  "where.everywhere": "Partout",
  "where.onlyYou": "Vous seul",
  "where.space": "Un espace",
  "reach.always": "Toujours",
  "reach.fits": "Quand c’est utile",
  "mark.off": "Désactivée",
  "mark.draft": "Brouillon",
  "mark.reviewBy": "À revoir le {date}",
  "mark.skillOff": "Sa compétence est désactivée",
  retry: "Réessayer",
  "object.words": "Ses mots",
  "loading.skill": "Chargement de la compétence…",
  "loading.rule": "Chargement de la règle…",
  "id.loadsBy": "Chargée par",
  "fact.where": "Où",
  "fact.reaches": "Atteint un agent",
  "fact.agents": "Quels agents",
  "skill.rules": "Règles qui l’utilisent",
  "skill.personalities": "Personnalités qui la chargent",
  "skill.rulesFailed": "Impossible de lire quelles règles l’utilisent.",
  "skill.personalitiesFailed":
    "Impossible de lire quelles personnalités la chargent.",
  "fact.reviewBy": "À revoir le",
  "rule.joins": "Les agents savent",
  "rule.runs": "Lance",
  "rule.automationGone": "Une automatisation supprimée",
  "rule.automationFailed": "Impossible de lire cette automatisation.",
  "rule.failed": "Impossible de lire ce que cette règle rejoint et lance.",
  "rule.draftWhy":
    "Un brouillon ne peut pas s’exécuter : il reste des mots tant que ses trous ne sont pas comblés.",
  "rule.skillOffWhy":
    "Les agents lisent la règle, pas la compétence qu’elle rejoint : cette compétence reste désactivée tant qu’on ne l’active pas.",
  "rule.exception":
    "Pour que le pod l’arrête, et pas seulement l’agent, utilisez une exception.",
  "rule.exceptionDoor": "Exceptions",
  "personality.lock": "Ne change jamais l’accès",
  "personality.roles": "Rôles",
  "personality.words": "Ses mots",
  "personality.noWords": "Elle n’a pas encore de mots.",
  "personality.skills": "Compétences",
  "personality.rules": "Règles",
  "personality.readsFirst": "Lit d’abord",
  "personality.prefers": "Préfère",
  "personality.thinking": "Réflexion",
  "personality.unknown":
    "{n, plural, one {# compétence qu’elle nomme n’est pas sur ce pod} other {# compétences qu’elle nomme ne sont pas sur ce pod}}",
  "personality.onlyYou": "Vous seul",
  "personality.notFound": "Personnalité introuvable",
  "personality.notFound.hint":
    "Elle a été archivée, ou elle appartient à quelqu’un d’autre.",
  "personality.loading": "Chargement de la personnalité…",
  "personality.context.document": "Un document",
  "personality.context.entity": "Une fiche",
  "personality.context.space": "Un espace",
  "tier.free": "Rapide",
  "tier.balanced": "Équilibrée",
  "tier.advanced": "Approfondie",
  "tier.complex": "La plus approfondie",
  "personality.marks.skills":
    "{n, plural, one {# compétence} other {# compétences}}",
  "personality.marks.rules": "{n, plural, one {# règle} other {# règles}}",
  "personality.marks.agents":
    "{n, plural, one {# agent l’adopte} other {# agents l’adoptent}}",
  "personality.usedBy": "Utilisée par",
  "personality.steps": "Étapes de playbook",
  "personality.default": "Par défaut",
  "personality.unnamedAgent": "Un agent sans nom",
  "personality.usageFailed": "Impossible de lire qui l’utilise.",
  "create.skill.title": "Nouvelle compétence",
  "create.rule.title": "Nouvelle règle",
  "create.name": "Nom",
  "create.skill.words": "Ses mots",
  "create.skill.wordsHint": "Ce qu’un agent doit savoir, avec vos mots.",
  "create.rule.words": "La règle, avec vos mots",
  "create.rule.wordsHint": "« Toujours… » ou « Jamais… »",
  "create.where": "Où",
  "create.where.space": "Quel espace",
  "create.save": "Créer",
  "create.cancel": "Annuler",
  "create.failed": "Le pod ne l’a pas créée.",
  "create.spacesFailed": "Impossible de charger vos espaces.",
  "create.proposed":
    "Envoyée pour validation. Elle apparaîtra ici une fois validée.",
  "create.openRequests": "Ouvrir les demandes",
};

export const KNOWHOW_CATALOGS = { en, fr };

/** Know-how's translator in the ambient catalog locale, for the pure parts. */
export function knowhowT() {
  return createT(ambientCatalogLocale(), KNOWHOW_CATALOGS);
}
