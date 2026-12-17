/**
 * The Engine's RIVER (founder, 17 Dec 2026: direction C validated, round 4
 * "Set 2"; preview document 9adbdc3e, sections "Engine round 3/4"): every
 * live automation read left to right in three counted columns,
 *
 *   When                  what wakes it (`engineRiverWhenOf`, its trigger),
 *   How far it goes alone  `EngineAutonomy`: acts on its own, waits for you
 *                         to press Run, proposes for your yes, only tells
 *                         you, or hands its work to a named agent,
 *   What it produces      `EngineProduces`: a process run, a report or
 *                         summary, a message, data in or out, a new record,
 *                         a record changed,
 *
 * with the processes a person starts (no automation in between) as one
 * ribbon from "A person starts it" to "A process run".
 *
 * ONE RULE, on the server: `classifyEngineFlow` reads an automation's STORED
 * flow (its trigger type and its steps), never a label a person gave it, and
 * the `engine.map` fold stamps its answer on each automation (frame contract
 * 41). A rule picks the first case that applies, so every automation lands in
 * exactly one box of each column. The frame's river and pod admin's panel
 * read the same columns, bands and members through `engineRiverModel`: no
 * surface forks the rule.
 *
 * Pure and dependency-free, like the rest of this leaf.
 */

import type {
  EngineMapAnswer,
  EngineMapNode,
  EngineMapTrigger,
} from "./graph-maps.js";

const recordOf = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

// ── The two columns an automation's flow decides ────────────────────────────

/** How far an automation goes on its own, in the order the river draws it. */
export const ENGINE_AUTONOMY = [
  "run",
  "tell",
  "propose",
  "alone",
  "agent",
] as const;
export type EngineAutonomy = (typeof ENGINE_AUTONOMY)[number];

/**
 * What an automation produces, in the order the river draws it; `nothing`
 * (an empty flow) is never drawn: the river names it under the columns.
 */
export const ENGINE_PRODUCES = [
  "written",
  "created",
  "changed",
  "message",
  "outside",
  "process",
  "nothing",
] as const;
export type EngineProduces = (typeof ENGINE_PRODUCES)[number];

/** The most kinds an automation's `creates` names. */
export const ENGINE_MAX_CREATES = 8;

export interface EngineFlowClass {
  autonomy: EngineAutonomy;
  produces: EngineProduces;
  /** The kinds its flow creates a record of (an `entity_create` naming none: `note`, the executor's default). */
  creates: string[];
}

/** The outputs that only tell someone. */
const MESSAGE_OUTPUTS = new Set(["notification", "channel_message"]);
/** The outputs that cross the pod's edge: an outside fact recorded, a webhook sent. */
const OUTSIDE_OUTPUTS = new Set(["record_observation", "webhook"]);
/** The capability verbs whose output is text an AI wrote. */
const AI_VERBS = new Set(["ai.generate"]);
/** The capability verbs that write a document. */
const DOCUMENT_WRITE_VERBS = new Set(["document.create", "document.update"]);
/** The pod's own verbs that take in what an outside service sent. */
const INTAKE_VERBS = new Set(["channel.ingest", "message.interpret"]);

/**
 * Whether a capability verb crosses the pod's edge: a connector's verb
 * (`<provider>_<action>`, no dot: `unipile_publish_post`, `gmail_search`), a
 * call to the web (`http.*`), or an intake verb.
 */
function crossesEdge(verb: string): boolean {
  return (
    verb.length > 0 &&
    (!verb.includes(".") || verb.startsWith("http.") || INTAKE_VERBS.has(verb))
  );
}

/**
 * An automation's place in the river's two right columns, from its stored
 * flow (`triggerType` as stored, `cron | event | webhook | manual`, or the
 * map's trigger type; `steps` its flow's nodes, the trigger node included or
 * not). The first case that applies wins.
 *
 * What it produces:
 *   1. a `playbook_run` step → `process` (a process takes the work over);
 *   2. a document written (`document.create` / `.update`), or a record
 *      created from text an AI step wrote (`ai.generate`, a `command`) →
 *      `written`;
 *   3. it only tells (every output a notification or a channel message,
 *      nothing crosses the pod's edge) → `message`;
 *   4. it crosses the pod's edge (a `fetch`, a webhook or an outside fact, a
 *      connector, web or intake verb) and creates nothing → `outside`;
 *   5. it creates a record → `created` (its kinds in `creates`);
 *   6. any other output (an update, a role, a link, a session move) →
 *      `changed`;
 *   7. a message beside it → `message`; else `nothing`.
 *
 * How far it goes alone:
 *   1. it runs only when someone presses Run (a `manual` trigger) → `run`;
 *   2. it only tells (as 3 above) → `tell`;
 *   3. a process it starts, or a tool it runs, waits for a person's yes
 *      (`mode: "propose"`, `execMode: "propose"`) → `propose`;
 *   4. a process it starts is handed to a named agent (`handToAgentId`) →
 *      `agent`;
 *   5. else it acts on its own → `alone`.
 */
export function classifyEngineFlow(
  triggerType: unknown,
  steps: readonly unknown[]
): EngineFlowClass {
  const outputs: string[] = [];
  const creates = new Set<string>();
  let processes = 0;
  let proposes = false;
  let handsToAgent = false;
  let aiWrites = false;
  let writesDocument = false;
  let crosses = false;
  for (const raw of steps) {
    const step = recordOf(raw);
    const data = recordOf(step.data);
    switch (step.type) {
      case "output": {
        const out = text(data.outputType) || text(step.outputType);
        if (!out) break;
        outputs.push(out);
        if (OUTSIDE_OUTPUTS.has(out)) crosses = true;
        if (out === "entity_create")
          creates.add(text(recordOf(data.config).profileSlug) || "note");
        break;
      }
      case "capability": {
        const verb = text(data.verbId);
        if (AI_VERBS.has(verb)) aiWrites = true;
        if (DOCUMENT_WRITE_VERBS.has(verb)) writesDocument = true;
        if (crossesEdge(verb)) crosses = true;
        if (data.execMode === "propose") proposes = true;
        break;
      }
      case "command":
        // A command step runs an AI command: its output is text an AI wrote.
        aiWrites = true;
        break;
      case "fetch":
        crosses = true;
        break;
      case "playbook_run":
        processes += 1;
        if (data.mode === "propose") proposes = true;
        if (text(data.handToAgentId)) handsToAgent = true;
        break;
    }
  }
  const created = creates.size > 0;
  const messages = outputs.filter((o) => MESSAGE_OUTPUTS.has(o)).length;
  const onlyTells =
    outputs.length > 0 &&
    messages === outputs.length &&
    processes === 0 &&
    !crosses;
  const changes = outputs.some(
    (o) =>
      !MESSAGE_OUTPUTS.has(o) &&
      !OUTSIDE_OUTPUTS.has(o) &&
      o !== "entity_create"
  );
  const produces: EngineProduces =
    processes > 0
      ? "process"
      : writesDocument || (created && aiWrites)
        ? "written"
        : onlyTells
          ? "message"
          : crosses && !created
            ? "outside"
            : created
              ? "created"
              : changes
                ? "changed"
                : messages > 0
                  ? "message"
                  : "nothing";
  const autonomy: EngineAutonomy =
    triggerType === "manual"
      ? "run"
      : onlyTells
        ? "tell"
        : proposes
          ? "propose"
          : handsToAgent
            ? "agent"
            : "alone";
  return {
    autonomy,
    produces,
    creates: [...creates].slice(0, ENGINE_MAX_CREATES),
  };
}

// ── The When column ─────────────────────────────────────────────────────────

/** What wakes an automation, as the river groups it; `person` holds the processes a person starts. */
export const ENGINE_RIVER_WHEN = [
  "schedule",
  "created",
  "changes",
  "outside",
  "hand",
  "person",
] as const;
export type EngineRiverWhen = (typeof ENGINE_RIVER_WHEN)[number];

/** The event patterns that say a record appeared (a record, or a role put on one). */
const CREATED_EVENTS = new Set([
  "entity.create.completed",
  "entity.created",
  "entity_facet.attach.completed",
]);

/**
 * An automation's When box, from its trigger: the clock, a person pressing
 * Run, an outside service (a webhook, a dev or message event), a record
 * created, else a record that changes.
 */
export function engineRiverWhenOf(
  trigger: EngineMapTrigger | null
): Exclude<EngineRiverWhen, "person"> {
  if (!trigger) return "changes";
  switch (trigger.type) {
    case "schedule":
      return "schedule";
    case "manual":
      return "hand";
    case "webhook":
      return "outside";
    case "event":
      break;
  }
  const ev = trigger.event ?? "";
  if (
    ev.startsWith("dev.") ||
    ev.startsWith("external_message") ||
    ev.startsWith("message.")
  )
    return "outside";
  if (CREATED_EVENTS.has(ev)) return "created";
  return "changes";
}

// ── Which automation needs you ──────────────────────────────────────────────

/** A share of failed runs at or above which an automation "fails often". */
export const ENGINE_FAILS_OFTEN_SHARE = 0.1;
/** The fewest failed runs before an automation can "fail often". */
export const ENGINE_FAILS_OFTEN_MIN = 3;

/**
 * Whether an automation needs a look: `error` (in error), `warning` (active
 * and failing at least `ENGINE_FAILS_OFTEN_MIN` runs and
 * `ENGINE_FAILS_OFTEN_SHARE` of them), else null.
 */
export function engineAttentionOf(
  node: Pick<EngineMapNode, "status" | "health" | "runs">
): "error" | "warning" | null {
  if (node.health === "error" || node.status === "error") return "error";
  const runs = node.runs;
  if (
    node.status === "active" &&
    runs &&
    runs.failed >= ENGINE_FAILS_OFTEN_MIN &&
    runs.failed / Math.max(runs.total, 1) >= ENGINE_FAILS_OFTEN_SHARE
  )
    return "warning";
  return null;
}

// ── The river, counted ──────────────────────────────────────────────────────

/** The river's three columns: 0 When, 1 how far alone, 2 what it produces. */
export type EngineRiverColumn = 0 | 1 | 2;

export interface EngineRiverBox {
  column: EngineRiverColumn;
  key: string;
  /** Automations in it; `process` also counts the processes a person starts (`person`). */
  count: number;
  /** Of `count`, processes a person starts (the When box `person`, the box `process`). */
  person: number;
  errors: number;
  warnings: number;
}

export interface EngineRiverBand {
  /** 0: When → how far alone; 1: how far alone → what it produces. */
  column: 0 | 1;
  source: string;
  target: string;
  count: number;
}

export interface EngineRiverModel {
  /** The three columns, each in the river's order, empty boxes left out. */
  columns: [EngineRiverBox[], EngineRiverBox[], EngineRiverBox[]];
  bands: EngineRiverBand[];
  /** The processes a person starts with no automation in between: When `person` → `process`. */
  skip: number;
  /** The live, classified automations it counts (archived ones left out); one that produces nothing sits in When and how far alone only. */
  automations: EngineMapNode[];
  /** Live automations the answer did not classify (a pod before frame contract 41): no river for them. */
  unclassified: number;
  /** Automations that produce nothing yet: named under the river, never drawn. */
  nothing: number;
}

const autonomyOf = (n: EngineMapNode): EngineAutonomy | null =>
  n.autonomy ?? null;
const producesOf = (n: EngineMapNode): EngineProduces | null =>
  n.produces ?? null;

/** The key an automation sits in, in one column. */
export function engineRiverKeyOf(
  node: EngineMapNode,
  column: EngineRiverColumn
): string | null {
  if (column === 0) return engineRiverWhenOf(node.trigger);
  if (column === 1) return autonomyOf(node);
  return producesOf(node);
}

/**
 * The river of an `engine.map` answer: its live, classified automations
 * counted per box and per band, and the processes a person starts.
 */
export function engineRiverModel(answer: EngineMapAnswer): EngineRiverModel {
  const live = answer.nodes.filter(
    (n) => n.type === "automation" && n.status !== "archived"
  );
  const automations = live.filter(
    (n) => autonomyOf(n) !== null && producesOf(n) !== null
  );
  const person = answer.nodes.filter(
    (n) => n.type === "playbook" && n.startedBy === "person"
  ).length;
  const order: [readonly string[], readonly string[], readonly string[]] = [
    ENGINE_RIVER_WHEN,
    ENGINE_AUTONOMY,
    ENGINE_PRODUCES.filter((p) => p !== "nothing"),
  ];
  const columns = order.map((keys, c) => {
    const column = c as EngineRiverColumn;
    return keys
      .map((key): EngineRiverBox => {
        const of = automations.filter(
          (n) => engineRiverKeyOf(n, column) === key
        );
        const extra =
          (column === 0 && key === "person") ||
          (column === 2 && key === "process")
            ? person
            : 0;
        return {
          column,
          key,
          count: of.length + extra,
          person: extra,
          errors: of.filter((n) => engineAttentionOf(n) === "error").length,
          warnings: of.filter((n) => engineAttentionOf(n) === "warning").length,
        };
      })
      .filter((b) => b.count > 0);
  }) as EngineRiverModel["columns"];
  const bands: EngineRiverBand[] = [];
  for (const column of [0, 1] as const)
    for (const s of columns[column])
      for (const t of columns[column + 1]) {
        const count = automations.filter(
          (n) =>
            engineRiverKeyOf(n, column) === s.key &&
            engineRiverKeyOf(n, (column + 1) as EngineRiverColumn) === t.key
        ).length;
        if (count > 0)
          bands.push({ column, source: s.key, target: t.key, count });
      }
  return {
    columns,
    bands,
    skip: person,
    automations,
    unclassified: live.length - automations.length,
    nothing: automations.filter((n) => producesOf(n) === "nothing").length,
  };
}

// ── What a person selects in the river ──────────────────────────────────────

/** One box, one band, or the person's ribbon, as a map selection's id (`type: "river"`). */
export type EngineRiverPick =
  | { kind: "box"; column: EngineRiverColumn; key: string }
  | { kind: "band"; column: 0 | 1; source: string; target: string }
  | { kind: "skip" };

/** A pick as a selection id: `box:<column>:<key>`, `band:<column>:<source>:<target>`, `skip`. */
export function engineRiverPickId(pick: EngineRiverPick): string {
  switch (pick.kind) {
    case "box":
      return `box:${pick.column}:${pick.key}`;
    case "band":
      return `band:${pick.column}:${pick.source}:${pick.target}`;
    case "skip":
      return "skip";
  }
}

/** A selection id → the pick it names; null for one that names none. */
export function parseEngineRiverPick(id: string): EngineRiverPick | null {
  if (id === "skip") return { kind: "skip" };
  const p = id.split(":");
  const column = Number(p[1]);
  if (p[0] === "box" && p.length === 3 && [0, 1, 2].includes(column) && p[2])
    return { kind: "box", column: column as EngineRiverColumn, key: p[2] };
  if (
    p[0] === "band" &&
    p.length === 4 &&
    (column === 0 || column === 1) &&
    p[2] &&
    p[3]
  )
    return { kind: "band", column, source: p[2], target: p[3] };
  return null;
}

/** The automations a pick holds, from the river (the person's processes are `model.skip`, not automations). */
export function engineRiverMembers(
  model: EngineRiverModel,
  pick: EngineRiverPick
): EngineMapNode[] {
  const drawn = model.automations;
  switch (pick.kind) {
    case "skip":
      return [];
    case "box":
      return drawn.filter((n) => engineRiverKeyOf(n, pick.column) === pick.key);
    case "band":
      return drawn.filter(
        (n) =>
          engineRiverKeyOf(n, pick.column) === pick.source &&
          engineRiverKeyOf(n, (pick.column + 1) as EngineRiverColumn) ===
            pick.target
      );
  }
}

/** Whether a pick holds the processes a person starts. */
export function engineRiverPickHoldsPerson(pick: EngineRiverPick): boolean {
  return (
    pick.kind === "skip" ||
    (pick.kind === "box" &&
      ((pick.column === 0 && pick.key === "person") ||
        (pick.column === 2 && pick.key === "process")))
  );
}

/**
 * Copies of one automation (the same name) read as one line: the first (in
 * error first, then the busiest) and how many there are.
 */
export function engineRiverFoldCopies(
  automations: readonly EngineMapNode[]
): Array<{ lead: EngineMapNode; copies: number }> {
  const rank = (n: EngineMapNode) => {
    const a = engineAttentionOf(n);
    return a === "error"
      ? 0
      : a === "warning"
        ? 1
        : n.status === "active"
          ? 2
          : 3;
  };
  const sorted = [...automations].sort(
    (x, y) =>
      rank(x) - rank(y) ||
      (y.runs?.total ?? 0) - (x.runs?.total ?? 0) ||
      x.name.localeCompare(y.name)
  );
  const by = new Map<string, { lead: EngineMapNode; copies: number }>();
  for (const n of sorted) {
    const seen = by.get(n.name);
    if (seen) seen.copies += 1;
    else by.set(n.name, { lead: n, copies: 1 });
  }
  return [...by.values()];
}

// ── The river's words ───────────────────────────────────────────────────────

type Words = { name: string; sub: string };
type Locale = "en" | "fr";

const COLUMN_WORDS: Record<Locale, [string, string, string]> = {
  en: ["When", "How far it goes alone", "What it produces"],
  fr: ["Quand", "Jusqu’où elle va seule", "Ce qu’elle produit"],
};

const BOX_WORDS: Record<Locale, Record<string, Words>> = {
  en: {
    "0:schedule": { name: "On a schedule", sub: "The clock wakes it" },
    "0:created": {
      name: "A record is created",
      sub: "A record or a role appears",
    },
    "0:changes": {
      name: "A record changes",
      sub: "A status, a field or a link moves",
    },
    "0:outside": {
      name: "An outside service calls",
      sub: "A webhook, GitHub or a message",
    },
    "0:hand": { name: "Run by hand", sub: "Someone presses Run" },
    "0:person": {
      name: "A person starts it",
      sub: "A process, no automation in between",
    },
    "1:run": {
      name: "Waits for you",
      sub: "Runs only when someone presses Run",
    },
    "1:tell": {
      name: "Only tells you",
      sub: "Sends a message, changes nothing",
    },
    "1:propose": {
      name: "Proposes, you accept",
      sub: "Files a proposal; nothing runs until a person accepts",
    },
    "1:alone": {
      name: "Acts on its own",
      sub: "Writes or starts work without asking anyone",
    },
    "1:agent": {
      name: "Hands to a named agent",
      sub: "Starts a process one agent runs",
    },
    "2:written": {
      name: "A report or summary",
      sub: "A report, briefing or post, or a document section",
    },
    "2:created": { name: "A new record", sub: "A record of a kind" },
    "2:changed": {
      name: "A record changed",
      sub: "A status, a role, a link or a session moved",
    },
    "2:message": {
      name: "A message to someone",
      sub: "A notification or a channel post",
    },
    "2:outside": {
      name: "Data in or out",
      sub: "What an outside service sent, or a post it published",
    },
    "2:process": {
      name: "A process run",
      sub: "A session of the started playbook",
    },
    "2:nothing": { name: "Nothing yet", sub: "An empty flow" },
  },
  fr: {
    "0:schedule": { name: "Selon un horaire", sub: "L’horloge la réveille" },
    "0:created": {
      name: "Une fiche est créée",
      sub: "Une fiche ou un rôle apparaît",
    },
    "0:changes": {
      name: "Une fiche change",
      sub: "Un statut, un champ ou un lien bouge",
    },
    "0:outside": {
      name: "Un service extérieur appelle",
      sub: "Un webhook, GitHub ou un message",
    },
    "0:hand": { name: "Lancée à la main", sub: "Quelqu’un appuie sur Lancer" },
    "0:person": {
      name: "Une personne le lance",
      sub: "Un processus, sans automatisation entre les deux",
    },
    "1:run": {
      name: "Vous attend",
      sub: "Ne tourne que quand quelqu’un appuie sur Lancer",
    },
    "1:tell": {
      name: "Vous prévient seulement",
      sub: "Envoie un message, ne change rien",
    },
    "1:propose": {
      name: "Propose, vous acceptez",
      sub: "Dépose une proposition ; rien ne tourne avant qu’une personne accepte",
    },
    "1:alone": {
      name: "Agit seule",
      sub: "Écrit ou lance du travail sans demander à personne",
    },
    "1:agent": {
      name: "Confie à un agent nommé",
      sub: "Lance un processus qu’un agent mène",
    },
    "2:written": {
      name: "Un rapport ou un résumé",
      sub: "Un rapport, un brief ou un post, ou une section de document",
    },
    "2:created": { name: "Une nouvelle fiche", sub: "Une fiche d’un type" },
    "2:changed": {
      name: "Une fiche modifiée",
      sub: "Un statut, un rôle, un lien ou une session a bougé",
    },
    "2:message": {
      name: "Un message à quelqu’un",
      sub: "Une notification ou un message de canal",
    },
    "2:outside": {
      name: "Des données entrent ou sortent",
      sub: "Ce qu’un service extérieur a envoyé, ou un post publié",
    },
    "2:process": {
      name: "Un processus lancé",
      sub: "Une session du playbook lancé",
    },
    "2:nothing": { name: "Rien encore", sub: "Un flux vide" },
  },
};

/** A column's title, the same in the frame and in pod admin's panel. */
export function engineRiverColumnWords(
  column: EngineRiverColumn,
  locale: Locale
): string {
  return COLUMN_WORDS[locale][column];
}

/**
 * A box's words (its name and the one line under it). `creates` (the kinds
 * the box's automations create, most first, already in the reader's words)
 * replaces the line under "A new record".
 */
export function engineRiverBoxWords(
  column: EngineRiverColumn,
  key: string,
  locale: Locale,
  creates: readonly string[] = []
): Words {
  const words = BOX_WORDS[locale][`${column}:${key}`] ?? { name: key, sub: "" };
  if (column === 2 && key === "created" && creates.length > 0)
    return {
      name: words.name,
      sub: `${locale === "fr" ? "Types" : "Kinds"}: ${creates.slice(0, 4).join(", ")}`,
    };
  return words;
}

/** The kinds the automations create, most first (for "A new record"'s line). */
export function engineRiverCreatedKinds(
  automations: readonly EngineMapNode[]
): string[] {
  const by = new Map<string, number>();
  for (const n of automations)
    for (const k of n.creates ?? []) by.set(k, (by.get(k) ?? 0) + 1);
  return [...by.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([k]) => k);
}
