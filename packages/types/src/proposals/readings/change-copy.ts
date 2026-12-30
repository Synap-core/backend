/**
 * The words of a request's changes: its fields (`./fields.ts`) and the one
 * sentence that says what approving does (`./change-sentence.ts`). English is
 * the source and the type; the French is a DRAFT awaiting the founder's review,
 * like the rest of the proposals catalog. A clause starts in lower case: the
 * sentence raises its first letter.
 */
import { ambientCatalogLocale } from "../../i18n/ambient.js";
import { createT, type Catalog } from "../../i18n/index.js";

const en = {
  // ── A field: before and after ──
  "field.set": "{label}: {after}",
  "field.moved": "{label}: {before} → {after}",
  "field.removed": "{label}: {before} → removed",
  "field.hidden": "{label}: changes, its value is hidden",
  "field.empty": "empty",
  "field.notRecorded": "not recorded",
  "field.leftOut": "a long text, not shown here",
  "field.yes": "Yes",
  "field.no": "No",
  "field.unnamed": "a record that can’t be named here",
  "field.unnamedMany":
    "{n, plural, one {# record} other {# records}} that can’t be named here",
  "field.items": "{n, plural, one {# item} other {# items}}",
  // ── What a clause is about ──
  "what.count": "{n, plural, one {# {obj}} other {# {objs}}}",
  "what.records": "{n, plural, one {# record} other {# records}}",
  "what.others": "{n, plural, one {# other record} other {# other records}}",
  "what.named": "the {obj} “{name}”",
  "what.namedRecord": "the record “{name}”",
  "list.and": "{head} and {last}",
  // ── The clauses ──
  "do.add": "adds {what}",
  "do.delete": "deletes {what}",
  "do.mark": "marks {what} as {status}",
  "do.set": "sets {field} to “{value}” on {what}",
  "do.clear": "clears {field} on {what}",
  "do.changeOne": "changes the {field} of {what}",
  "do.change": "changes {what}: {fields}",
  "do.file": "files {what} into the project “{name}”",
  "do.unfile": "takes {what} out of the project “{name}”",
  "do.enableIn": "turns on {what} of “{name}”",
  // ── The fields a change names ──
  "fields.cleared": "{field} (cleared)",
  "fields.hidden": "{field} (value hidden)",
  "fields.more": "{n, plural, one {# other field} other {# other fields}}",
  "fields.other": "other details",
  // ── Said after ──
  "after.recording": "{text}, from one recording",
  "after.file": "{text}, from one file",
  "after.final": "{text}: can’t be undone",
  "after.finalSome": "{text}: {n} can’t be undone",
  // ── When it cannot be said ──
  "rest.more":
    "makes {n, plural, one {# other change} other {# other changes}}",
  "rest.unread":
    "holds {n, plural, one {# change} other {# changes}} that can’t be read",
  "rest.requests": "{n, plural, one {# request} other {# requests}}: {what}",
  "rest.general": "{what}: {fields}",
  "rest.large": "{what}, a large request of {n} parts",
  "rest.cut": "{what}, with parts too long to show here",
  "rest.nothing": "changes nothing",
} as const;

/** "la note", "l’idée", "le projet"; a kind with no grammar stays neutral. */
const THE =
  "{objG, select, f {{objV, select, yes {l’{obj}} other {la {obj}}}} m {{objV, select, yes {l’{obj}} other {le {obj}}}} other {l’élément {Obj}}}";
const COUNT =
  "{n, plural, one {# {obj}} many {# de {objs}} other {# {objs}}}" as const;

const fr: Catalog<typeof en> = {
  "field.set": "{label}\u00a0: {after}",
  "field.moved": "{label}\u00a0: {before} → {after}",
  "field.removed": "{label}\u00a0: {before} → retiré",
  "field.hidden": "{label}\u00a0: change, sa valeur est masquée",
  "field.empty": "vide",
  "field.notRecorded": "non enregistré",
  "field.leftOut": "un long texte, non affiché ici",
  "field.yes": "Oui",
  "field.no": "Non",
  "field.unnamed": "une fiche qui ne peut pas être nommée ici",
  "field.unnamedMany":
    "{n, plural, one {# fiche qui ne peut pas être nommée} many {# de fiches qui ne peuvent pas être nommées} other {# fiches qui ne peuvent pas être nommées}} ici",
  "field.items":
    "{n, plural, one {# élément} many {# d’éléments} other {# éléments}}",
  "what.count": COUNT,
  "what.records":
    "{n, plural, one {# fiche} many {# de fiches} other {# fiches}}",
  "what.others":
    "{n, plural, one {# autre fiche} many {# d’autres fiches} other {# autres fiches}}",
  "what.named": `${THE} «\u00a0{name}\u00a0»`,
  "what.namedRecord": "la fiche «\u00a0{name}\u00a0»",
  "list.and": "{head} et {last}",
  "do.add": "ajoute {what}",
  "do.delete": "supprime {what}",
  "do.mark": "passe {what} au statut «\u00a0{status}\u00a0»",
  "do.set": "met {field} à «\u00a0{value}\u00a0» sur {what}",
  "do.clear": "vide {field} sur {what}",
  "do.changeOne": "modifie {what}\u00a0: {field}",
  "do.change": "modifie {what}\u00a0: {fields}",
  "do.file": "classe {what} dans le projet «\u00a0{name}\u00a0»",
  "do.unfile": "retire {what} du projet «\u00a0{name}\u00a0»",
  "do.enableIn": "active {what} de «\u00a0{name}\u00a0»",
  "fields.cleared": "{field} (vidé)",
  "fields.hidden": "{field} (valeur masquée)",
  "fields.more":
    "{n, plural, one {# autre champ} many {# d’autres champs} other {# autres champs}}",
  "fields.other": "d’autres détails",
  "after.recording": "{text}, à partir d’un seul enregistrement",
  "after.file": "{text}, à partir d’un seul fichier",
  "after.final": "{text}\u00a0: irréversible",
  "after.finalSome": "{text}\u00a0: irréversible pour {n}",
  "rest.more":
    "fait {n, plural, one {# autre changement} many {# d’autres changements} other {# autres changements}}",
  "rest.unread":
    "contient {n, plural, one {# changement illisible} many {# de changements illisibles} other {# changements illisibles}}",
  "rest.requests":
    "{n, plural, one {# demande} many {# de demandes} other {# demandes}}\u00a0: {what}",
  "rest.general": "{what}\u00a0: {fields}",
  "rest.large": "{what}, une grande demande de {n} parties",
  "rest.cut": "{what}, avec des parties trop longues pour être affichées ici",
  "rest.nothing": "ne change rien",
};

export const changeCopy = { en, fr } as const;

/** This reading's translator, in the ambient catalog locale. */
export const changeT = () => createT(ambientCatalogLocale(), changeCopy);
