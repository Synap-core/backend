/**
 * The space page's Extensions tab, as catalogs (`@synap-core/types/i18n`):
 * English is the source and the type. DRAFT French ("vous"), awaiting the
 * founder's review. A switch's answer (`message`, `warnings`, `skipped`), a
 * refusal and the note on what stays are the pod's own sentences, shown as
 * they come.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "ext.title": "Extensions",
  "ext.hint": "Templates added onto this space",
  "ext.failed": "Couldn’t load this space’s extensions.",
  "ext.noAccess":
    "You don’t have access to this space’s extensions. Ask one of its admins.",
  "ext.none":
    "No extensions here yet. An extension is a template added onto a space: it brings more types, views and processes.",
  "ext.none.door": "Open the Marketplace",
  "ext.add": "Add an extension",
  "state.on": "On",
  "state.off": "Off",
  "state.offSince": "Off since {date}",
  "adds.types": "{n, plural, one {# type} other {# types}}",
  "adds.views": "{n, plural, one {# view} other {# views}}",
  "adds.processes": "{n, plural, one {# process} other {# processes}}",
  "adds.automations": "{n, plural, one {# automation} other {# automations}}",
  "adds.homeBlocks": "{n, plural, one {# home block} other {# home blocks}}",
  "adds.sidebarItems":
    "{n, plural, one {# sidebar item} other {# sidebar items}}",
  "adds.actionButtons":
    "{n, plural, one {# action button} other {# action buttons}}",
  "adds.none": "Adds nothing to this space",
  "names.more": "{n, plural, one {and # more} other {and # more}}",
  "part.adds": "What it adds",
  "part.hidden": "Hidden and paused",
  "part.hides": "Will be hidden",
  "part.pauses": "Will be paused",
  "part.idle": "Not running now, left as they are",
  "part.unseen": "Paused if running, not named by your access",
  "part.stays": "What stays",
  "part.sessions": "Open sessions",
  "part.requiredBy": "Templates that require it",
  "part.byName": "Matched by name",
  "stays.records":
    "{n, plural, =0 {Every record and link stays.} one {# record and its links stay.} other {# records and their links stay.}}",
  "sessions.continue":
    "{n, plural, one {# open session continues.} other {# open sessions continue.}}",
  "requiredBy.item": "{name} (in {space})",
  "byName.why":
    "These items share a name with ones this extension brings, but may be your own. They stay as they are:",
  "notAdded.title":
    "{n, plural, one {# part was not added} other {# parts were not added}}",
  "notAdded.fix": "Fix what the reason names, then try again.",
  "notAdded.setup": "Set up what it asks for, then try again.",
  "notAdded.others":
    "Only the person who last installed or updated it sees which. If you try again, you see yours.",
  "notAdded.reinstall": "To try again, install it again where it came from.",
  "notAdded.door": "Try again",
  "notAdded.all": "Show all",
  "off.title": "Switch off {name}?",
  "off.undo": "You can switch it back on at any time.",
  "off.nothing": "It has nothing to hide or pause here.",
  "off.confirm": "Switch off",
  "off.cancel": "Cancel",
  "act.offFailed": "Couldn’t switch off {name}.",
  "act.onFailed": "Couldn’t switch on {name}.",
  "act.forbidden": "You don’t have permission to switch {name} here.",
  "act.proposed": "{name}: your request waits for approval.",
} as const;

export const fr: Catalog<typeof en> = {
  "ext.title": "Extensions",
  "ext.hint": "Les modèles ajoutés à cet espace",
  "ext.failed": "Les extensions de cet espace n’ont pas pu être chargées.",
  "ext.noAccess":
    "Vous n’avez pas accès aux extensions de cet espace. Demandez à l’un de ses administrateurs.",
  "ext.none":
    "Aucune extension ici pour le moment. Une extension est un modèle ajouté à un espace : elle apporte d’autres types, vues et processus.",
  "ext.none.door": "Ouvrir le Marketplace",
  "ext.add": "Ajouter une extension",
  "state.on": "Activée",
  "state.off": "Désactivée",
  "state.offSince": "Désactivée depuis le {date}",
  "adds.types": "{n, plural, one {# type} other {# types}}",
  "adds.views": "{n, plural, one {# vue} other {# vues}}",
  "adds.processes": "{n, plural, one {# processus} other {# processus}}",
  "adds.automations":
    "{n, plural, one {# automatisation} other {# automatisations}}",
  "adds.homeBlocks":
    "{n, plural, one {# bloc d’accueil} other {# blocs d’accueil}}",
  "adds.sidebarItems":
    "{n, plural, one {# élément de barre latérale} other {# éléments de barre latérale}}",
  "adds.actionButtons":
    "{n, plural, one {# bouton d’action} other {# boutons d’action}}",
  "adds.none": "N’ajoute rien à cet espace",
  "names.more": "{n, plural, one {et # autre} other {et # autres}}",
  "part.adds": "Ce qu’elle ajoute",
  "part.hidden": "Masqué et mis en pause",
  "part.hides": "Sera masqué",
  "part.pauses": "Sera mis en pause",
  "part.idle": "Déjà à l’arrêt, laissés tels quels",
  "part.unseen": "En pause si en cours, sans nom avec votre accès",
  "part.stays": "Ce qui reste",
  "part.sessions": "Sessions ouvertes",
  "part.requiredBy": "Modèles qui en ont besoin",
  "part.byName": "Reconnus par leur nom",
  "stays.records":
    "{n, plural, =0 {Toutes les fiches et tous les liens restent.} one {# fiche et ses liens restent.} other {# fiches et leurs liens restent.}}",
  "sessions.continue":
    "{n, plural, one {# session ouverte continue.} other {# sessions ouvertes continuent.}}",
  "requiredBy.item": "{name} (dans {space})",
  "byName.why":
    "Ces éléments portent le même nom que ceux de cette extension, mais sont peut-être à vous. Ils ne changent pas :",
  "notAdded.title":
    "{n, plural, one {# élément n’a pas été ajouté} other {# éléments n’ont pas été ajoutés}}",
  "notAdded.fix": "Corrigez ce que la raison indique, puis réessayez.",
  "notAdded.setup": "Configurez ce qui est demandé, puis réessayez.",
  "notAdded.others":
    "Seule la personne qui l’a installée ou mise à jour en dernier voit lesquels. Si vous réessayez, vous voyez les vôtres.",
  "notAdded.reinstall":
    "Pour réessayer, installez-la de nouveau depuis sa source.",
  "notAdded.door": "Réessayer",
  "notAdded.all": "Tout afficher",
  "off.title": "Désactiver {name} ?",
  "off.undo": "Vous pourrez la réactiver à tout moment.",
  "off.nothing": "Elle n’a rien à masquer ni à mettre en pause ici.",
  "off.confirm": "Désactiver",
  "off.cancel": "Annuler",
  "act.offFailed": "{name} n’a pas pu être désactivée.",
  "act.onFailed": "{name} n’a pas pu être activée.",
  "act.forbidden":
    "Vous n’avez pas le droit d’activer ou de désactiver {name} ici.",
  "act.proposed": "{name} : votre demande attend une approbation.",
};

export const EXTENSIONS_CATALOGS = { en, fr };
