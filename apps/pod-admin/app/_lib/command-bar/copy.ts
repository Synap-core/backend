/**
 * The words of the pod's one input (Home's pill and the ⌘K bar): the routes
 * under what was typed and what each answers. Catalogs
 * (`@synap-core/types/i18n`): English is the source and the type. DRAFT
 * French ("vous"), awaiting the founder's review.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "group.startWork": "Start work",
  "process.run": "Run {name}",
  "process.open": "Open {name}",
  "process.asks": "{reason} · Asks for: {inputs}",
  "process.page": "{reason} · It is started from its page",
  "session.row": "Start work on: {text}",
  "session.line": "A session on this goal; no process is run",
  "session.matchFailed":
    "A session on this goal. Couldn’t look for a matching process.",
  "note.row": "Keep as a note: {text}",
  "note.line": "Saved to your pod as a note",
  working: "Working…",
  "route.run.proposed":
    "Running {name} waits for approval. Nothing runs until it is approved.",
  "route.run.failed": "Couldn’t run the process.",
  "route.session.failed": "Couldn’t start the session.",
  "route.keep.done": "Kept as a note in your pod.",
  "route.keep.already": "Already in your pod: it matched a note you kept.",
  "route.keep.proposed": "The note waits for approval before it is saved.",
  "route.keep.none": "The note was not saved.",
  "route.keep.failed": "Couldn’t keep the note.",
  "route.door.request": "Open the request",
  "route.door.session": "Open the session",
  "route.door.note": "Open the note",
  "ask.title": "{name} needs",
  "ask.run": "Run",
  "ask.back": "Back",
} as const;

export const fr: Catalog<typeof en> = {
  "group.startWork": "Démarrer un travail",
  "process.run": "Lancer {name}",
  "process.open": "Ouvrir {name}",
  "process.asks": "{reason} · Demande : {inputs}",
  "process.page": "{reason} · Se lance depuis sa page",
  "session.row": "Démarrer un travail sur : {text}",
  "session.line": "Une session sur cet objectif ; aucun processus n’est lancé",
  "session.matchFailed":
    "Une session sur cet objectif. Impossible de chercher un processus correspondant.",
  "note.row": "Garder comme note : {text}",
  "note.line": "Enregistrée dans votre pod comme note",
  working: "En cours…",
  "route.run.proposed":
    "Le lancement de {name} attend une approbation. Rien ne démarre avant.",
  "route.run.failed": "Impossible de lancer le processus.",
  "route.session.failed": "Impossible de démarrer la session.",
  "route.keep.done": "Gardée comme note dans votre pod.",
  "route.keep.already":
    "Déjà dans votre pod : elle correspond à une note que vous avez gardée.",
  "route.keep.proposed":
    "La note attend une approbation avant d’être enregistrée.",
  "route.keep.none": "La note n’a pas été enregistrée.",
  "route.keep.failed": "Impossible de garder la note.",
  "route.door.request": "Ouvrir la demande",
  "route.door.session": "Ouvrir la session",
  "route.door.note": "Ouvrir la note",
  "ask.title": "{name} a besoin de",
  "ask.run": "Lancer",
  "ask.back": "Retour",
};

/** A key of this catalog: what the rules may name (checked by the build). */
export type CommandBarCopyKey = keyof typeof en;

export const COMMAND_BAR_CATALOGS = { en, fr };
