/**
 * Approvals › Limits (daily writes, read-only runs at once), as catalogs (`@synap-core/types/i18n`):
 * English is the source and the type. DRAFT French ("vous"), awaiting the
 * founder's review.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  title: "Limits",
  description:
    "How much an agent may do on its own before it asks you first: writes a day (none unless you add one, until midnight UTC) and read-only recipe runs at once (5 unless you change it).",
  back: "Approvals",
  add: "Add limit",
  "list.title": "Every limit",
  "list.failed": "Couldn’t load the limits.",
  "list.empty":
    "No limit. Agents run as many writes on their own as their approvals allow.",
  "row.perDay": "{count, plural, one {# write a day} other {# writes a day}}",
  "row.readsOpen":
    "{count, plural, one {# read-only run at once} other {# read-only runs at once}}",
  "row.other": "{name}: {count}",
  "row.default": "Default",
  "row.defaultHint": "Holds where no limit you added applies.",
  "who.any": "Every agent",
  "who.computers": "Every computer",
  "who.unnamed": "An agent",
  "where.pod": "Whole pod",
  "where.space": "A space",
  "row.perDayUntilMidnight":
    "{count, plural, one {# write a day} other {# writes a day}} until midnight (UTC)",
  "row.today": "{used} of {limit} today",
  "row.reached": "Reached today",
  "row.otherInForce": "Another limit applies: {limit} a day",
  "row.usageFailed": "Today’s use couldn’t be read",
  "takeBack.label": "Take back",
  "takeBack.aria": "Take back the limit for {who}",
  "takeBack.title": "Take back this limit?",
  "takeBack.consequence":
    "From now on {who} is no longer held to {limit} writes a day here. A broader limit, if one exists, applies instead.",
  "takeBack.consequenceReads":
    "From now on {who} is no longer held to {limit} read-only runs at once here. A broader limit applies instead, or the default.",
  "takeBack.consequenceOther":
    "From now on {who} is no longer held to this limit here. A broader limit, if one exists, applies instead.",
  "takeBack.done": "Limit taken back",
  "takeBack.failed": "Couldn’t take it back",
  "form.title": "Add a limit",
  "form.submit": "Add limit",
  "form.axis": "Limit",
  "form.axisWrites": "Writes a day",
  "form.axisReads": "Read-only runs at once",
  "form.axisReadsHint":
    "Read-only recipes an agent runs on a computer without asking. Past the limit, its next run asks you.",
  "form.who": "Applies to",
  "form.whoAny": "Every agent",
  "form.whoAgent": "One agent",
  "form.agent": "Agent",
  "form.agentsFailed": "Couldn’t load the agents.",
  "form.where": "Where",
  "form.wherePod": "Whole pod",
  "form.whereSpace": "One space",
  "form.space": "Space",
  "form.value": "Writes per day",
  "form.valueReads": "Runs at once",
  "form.valueHint": "A whole number from 1.",
  "form.done":
    "Limit added: {count, plural, one {# write a day} other {# writes a day}}",
  "form.doneReads":
    "Limit added: {count, plural, one {# read-only run at once} other {# read-only runs at once}}",
  "form.failed": "Couldn’t add the limit",
} as const;

export const fr: Catalog<typeof en> = {
  title: "Limites",
  description:
    "Ce qu’un agent peut faire seul avant de vous demander : des écritures par jour (aucune limite sauf si vous en ajoutez une, jusqu’à minuit UTC) et des exécutions de recettes en lecture seule en même temps (5 sauf si vous changez).",
  back: "Approbations",
  add: "Ajouter une limite",
  "list.title": "Toutes les limites",
  "list.failed": "Impossible de charger les limites.",
  "list.empty":
    "Aucune limite. Les agents exécutent seuls autant d’écritures que leurs approbations le permettent.",
  "row.perDay":
    "{count, plural, one {# écriture par jour} other {# écritures par jour}}",
  "row.readsOpen":
    "{count, plural, one {# exécution en lecture seule à la fois} other {# exécutions en lecture seule à la fois}}",
  "row.other": "{name} : {count}",
  "row.default": "Par défaut",
  "row.defaultHint": "S’applique là où aucune limite ajoutée ne s’applique.",
  "who.any": "Tous les agents",
  "who.computers": "Tous les ordinateurs",
  "who.unnamed": "Un agent",
  "where.pod": "Tout le serveur",
  "where.space": "Un espace",
  "row.perDayUntilMidnight":
    "{count, plural, one {# écriture par jour} other {# écritures par jour}} jusqu’à minuit (UTC)",
  "row.today": "{used} sur {limit} aujourd’hui",
  "row.reached": "Atteinte aujourd’hui",
  "row.otherInForce": "Une autre limite s’applique : {limit} par jour",
  "row.usageFailed": "Impossible de lire l’usage du jour",
  "takeBack.label": "Retirer",
  "takeBack.aria": "Retirer la limite de {who}",
  "takeBack.title": "Retirer cette limite ?",
  "takeBack.consequence":
    "Désormais {who} n’est plus tenu à {limit} écritures par jour ici. Une limite plus large, s’il en existe une, s’applique à la place.",
  "takeBack.consequenceReads":
    "Désormais {who} n’est plus tenu à {limit} exécutions en lecture seule à la fois ici. Une limite plus large s’applique à la place, sinon celle par défaut.",
  "takeBack.consequenceOther":
    "Désormais {who} n’est plus tenu à cette limite ici. Une limite plus large, s’il en existe une, s’applique à la place.",
  "takeBack.done": "Limite retirée",
  "takeBack.failed": "Impossible de la retirer",
  "form.title": "Ajouter une limite",
  "form.submit": "Ajouter la limite",
  "form.axis": "Limite",
  "form.axisWrites": "Écritures par jour",
  "form.axisReads": "Exécutions en lecture seule à la fois",
  "form.axisReadsHint":
    "Les recettes en lecture seule qu’un agent exécute sur un ordinateur sans demander. Au-delà, sa prochaine exécution vous demande.",
  "form.who": "S’applique à",
  "form.whoAny": "Tous les agents",
  "form.whoAgent": "Un agent",
  "form.agent": "Agent",
  "form.agentsFailed": "Impossible de charger les agents.",
  "form.where": "Où",
  "form.wherePod": "Tout le serveur",
  "form.whereSpace": "Un espace",
  "form.space": "Espace",
  "form.value": "Écritures par jour",
  "form.valueReads": "Exécutions à la fois",
  "form.valueHint": "Un nombre entier à partir de 1.",
  "form.done":
    "Limite ajoutée : {count, plural, one {# écriture par jour} other {# écritures par jour}}",
  "form.doneReads":
    "Limite ajoutée : {count, plural, one {# exécution en lecture seule à la fois} other {# exécutions en lecture seule à la fois}}",
  "form.failed": "Impossible d’ajouter la limite",
};
