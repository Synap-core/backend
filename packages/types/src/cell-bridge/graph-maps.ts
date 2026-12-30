/**
 * The three pod-wide MAPS a frame may draw (frame contract 17, graph
 * consolidation step 7, inventory 4049a8d4): what the pod holds as kinds
 * (`kinds.map`), its things and how they link (`data.map`), and what runs
 * (`engine.map`). Each answer is a lean NETWORK, the shape headless
 * `NetworkGraph` is built from: nodes with a type the cell colours by, edges
 * between two returned nodes only, and a `cut` that says when a cap dropped
 * part of it.
 *
 * Each fold is an ALLOWLIST over rows the server already read as the viewer
 * (like `automationsListAnswer`): a column added to a table later reaches no
 * frame until it is named here. An edge whose end is not a returned node is
 * dropped: an edge is never a way to learn that a hidden thing exists. A part
 * that is not a list was not that read: the fold throws, so the frame gets an
 * error, never an empty map.
 *
 * Pure and dependency-free, like the rest of this leaf.
 */

import { classifyStepRunner } from "../processes/steps.js";
import {
  classifyEngineFlow,
  type EngineAutonomy,
  type EngineProduces,
} from "./engine-river.js";

const recordOf = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
const textOrNull = (v: unknown, max: number): string | null =>
  typeof v === "string" && v.length > 0 ? v.slice(0, max) : null;
const countOrNull = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : null;
function listOf(value: unknown, what: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`${what} could not be read.`);
  return value;
}

/** The most kinds a `kinds.map` answer carries. */
export const KINDS_MAP_MAX_KINDS = 300;
/** The most links a `kinds.map` answer carries. */
export const KINDS_MAP_MAX_LINKS = 1000;
/** The most things a `data.map` answer carries (the server's own cap). */
export const DATA_MAP_MAX_NODES = 250;
/** The most of each machinery type an `engine.map` answer carries. */
export const ENGINE_MAP_MAX_PER_TYPE = 300;
/** The most tools an `engine.map` answer carries. */
export const ENGINE_MAP_MAX_TOOLS = 200;
/** The most edges an `engine.map` answer carries. */
export const ENGINE_MAP_MAX_EDGES = 1000;

// ── kinds.map ───────────────────────────────────────────────────────────────

export interface KindsMapKind {
  id: string;
  slug: string;
  name: string;
  /** A kind is what a thing IS; a role is a hat it wears. */
  profileKind: "kind" | "role";
  /** The icon name the kind declares (`uiHints.icon`), else null. */
  icon: string | null;
  /** How many things of it the viewer reads; null when not counted. */
  count: number | null;
  /** The kind's space; null = pod-wide. */
  workspaceId: string | null;
}

export interface KindsMapLink {
  id: string;
  /** Kind slugs, both in `kinds`. */
  source: string;
  target: string;
  /** The relation's slug, or `applies_to` for a role's kinds. */
  relation: string;
  label: string | null;
  directional: boolean;
  /** `relation`: a declared relation between kinds; `role`: a role that applies to a kind. */
  via: "relation" | "role";
}

export interface KindsMapAnswer {
  kinds: KindsMapKind[];
  links: KindsMapLink[];
  /** True when a cap dropped kinds or links. */
  cut: boolean;
}

export interface KindsMapParts {
  /** `profiles.list`'s rows, as the viewer reads them. */
  profiles: unknown;
  /** `entities.countByProfileAll`'s `counts` (slug → count); null: not counted. */
  counts: unknown;
  /** `profile_relations` rows whose two kinds the viewer reads. */
  relations: unknown;
  /** `relationDefs.list`'s rows, as the viewer reads them (labels). */
  relationDefs: unknown;
}

/**
 * The `kinds.map` answer: every kind and role the viewer reads, with the
 * relations declared between kinds (`profile_relations`) and the kinds each
 * role applies to. A relation to a kind the viewer does not read is dropped.
 */
export function kindsMapAnswer(parts: KindsMapParts): KindsMapAnswer {
  const profiles = listOf(recordOf(parts.profiles).profiles, "The kinds");
  const relations = listOf(parts.relations, "The kinds' relations");
  const defs = listOf(
    recordOf(parts.relationDefs).relationDefs,
    "The relation types"
  );
  const counts =
    parts.counts === null ? null : recordOf(recordOf(parts.counts).counts);

  const rows = profiles
    .map(recordOf)
    .filter((p) => typeof p.id === "string" && typeof p.slug === "string");
  const kept = rows.slice(0, KINDS_MAP_MAX_KINDS);
  const slugById = new Map<string, string>();
  const kinds: KindsMapKind[] = kept.map((p) => {
    const slug = String(p.slug).slice(0, 100);
    slugById.set(String(p.id), slug);
    return {
      id: String(p.id),
      slug,
      name: textOrNull(p.displayName, 200) ?? slug,
      profileKind: p.profileKind === "role" ? "role" : "kind",
      icon: textOrNull(recordOf(p.uiHints).icon, 64),
      count: counts ? (countOrNull(counts[slug]) ?? 0) : null,
      workspaceId: textOrNull(p.workspaceId, 64),
    };
  });
  const slugs = new Set(kinds.map((k) => k.slug));

  const defById = new Map(
    defs
      .map(recordOf)
      .filter((d) => typeof d.id === "string")
      .map((d) => [String(d.id), d] as const)
  );

  const links: KindsMapLink[] = [];
  const seen = new Set<string>();
  const push = (link: KindsMapLink) => {
    const key = `${link.via}:${link.source}:${link.target}:${link.relation}`;
    if (seen.has(key)) return;
    seen.add(key);
    links.push(link);
  };
  for (const r of relations.map(recordOf)) {
    const source = slugById.get(String(r.sourceProfileId));
    const target = slugById.get(String(r.targetProfileId));
    if (!source || !target) continue;
    const def = defById.get(String(r.relationDefId));
    // A relation type the viewer does not read names nothing: dropped.
    if (!def) continue;
    const relation = textOrNull(def.slug, 100) ?? "related";
    // A profile relation's key is its three ids (composite primary key).
    push({
      id: `relation:${source}:${target}:${relation}`,
      source,
      target,
      relation,
      label: textOrNull(def.displayName, 200),
      directional: def.isDirectional !== false,
      via: "relation",
    });
  }
  for (const p of kept) {
    if (p.profileKind !== "role" || !Array.isArray(p.applicableKinds)) continue;
    const role = slugById.get(String(p.id));
    if (!role) continue;
    for (const kind of p.applicableKinds) {
      if (typeof kind !== "string" || !slugs.has(kind) || kind === role)
        continue;
      push({
        id: `role:${role}:${kind}`,
        source: role,
        target: kind,
        relation: "applies_to",
        label: null,
        directional: true,
        via: "role",
      });
    }
  }
  return {
    kinds,
    links: links.slice(0, KINDS_MAP_MAX_LINKS),
    cut:
      rows.length > KINDS_MAP_MAX_KINDS || links.length > KINDS_MAP_MAX_LINKS,
  };
}

// ── data.map ────────────────────────────────────────────────────────────────

export interface DataMapNode {
  id: string;
  /** The thing's kind slug. */
  kind: string;
  title: string | null;
  /** The roles it wears that the viewer reads. */
  roles: string[];
  workspaceId: string | null;
}

export interface DataMapEdge {
  id: string;
  source: string;
  target: string;
  /** The relation type, or the property slug of a structural link. */
  relation: string;
  /** `relation`: a link a person or agent made; `property`: a field that names the other thing. */
  via: "relation" | "property";
}

export interface DataMapAnswer {
  nodes: DataMapNode[];
  edges: DataMapEdge[];
  /** How many things match, before the cap. */
  total: number;
  hasMore: boolean;
  /** True when a cap or an offset left part of the graph out. */
  cut: boolean;
}

/**
 * The `data.map` answer: the System Map's bounded entity graph
 * (`graph.getSystemMapEntityGraph`) without previews: id, kind, title, roles
 * and space per thing; each edge between two returned things.
 */
export function dataMapAnswer(answer: unknown): DataMapAnswer {
  const read = recordOf(answer);
  const rawNodes = listOf(read.nodes, "The things");
  const rawEdges = listOf(read.edges, "The links");
  const nodes: DataMapNode[] = rawNodes
    .map(recordOf)
    .filter((n) => typeof n.id === "string" && typeof n.type === "string")
    .slice(0, DATA_MAP_MAX_NODES)
    .map((n) => ({
      id: String(n.id),
      kind: String(n.type).slice(0, 100),
      title: textOrNull(n.title, 200),
      roles: Array.isArray(n.facetSlugs)
        ? n.facetSlugs
            .filter((s): s is string => typeof s === "string")
            .slice(0, 20)
        : [],
      workspaceId: textOrNull(n.workspaceId, 64),
    }));
  const ids = new Set(nodes.map((n) => n.id));
  const edges: DataMapEdge[] = [];
  for (const e of rawEdges.map(recordOf)) {
    const source = String(e.sourceEntityId);
    const target = String(e.targetEntityId);
    if (!ids.has(source) || !ids.has(target)) continue;
    const structural = e.edgeClass === "structural";
    const relation =
      textOrNull(structural ? e.propertySlug : e.type, 100) ?? "related";
    edges.push({
      id: `${structural ? "p" : "r"}:${source}:${target}:${relation}`,
      source,
      target,
      relation,
      via: structural ? "property" : "relation",
    });
  }
  const pagination = recordOf(read.pagination);
  return {
    nodes,
    edges,
    total: countOrNull(read.total) ?? nodes.length,
    hasMore: pagination.hasMore === true,
    cut: read.complete !== true || rawNodes.length > nodes.length,
  };
}

// ── engine.map ──────────────────────────────────────────────────────────────

/**
 * What the engine map draws, left to right (founder, 9 Dec 2026, decision
 * 5e8b28d8; the Reaction model, decision document 1a016724): an `event` (what
 * wakes it: something happens, the clock, an outside service, a person), the
 * `automation` that reacts, the `playbook` (a process) it starts, the `tool`
 * a step or a process uses.
 */
export type EngineMapNodeType = "event" | "playbook" | "automation" | "tool";

/**
 * Each engine family's colour, the SAME in the map's frame and in pod
 * admin's panel: a hue offset from the host's primary token, drawn as
 * `oklch(from var(--synap-primary) 0.74 0.12 calc(h + <offset>))` (the
 * validated preview, decision 5e8b28d8: automations olive, processes blue,
 * tools pink; events green). Never a colour of its own: the token carries it.
 */
export const ENGINE_MAP_FAMILY_HUE: Readonly<
  Record<EngineMapNodeType, number>
> = { event: 110, automation: 40, playbook: 180, tool: 270 };

/** A family's colour as CSS (`ENGINE_MAP_FAMILY_HUE`), or a hue offset's. */
export function engineMapFamilyColor(
  family: EngineMapNodeType | number
): string {
  const offset =
    typeof family === "number" ? family : ENGINE_MAP_FAMILY_HUE[family];
  return `oklch(from var(--synap-primary) 0.74 0.12 calc(h + ${offset}))`;
}

/** The most steps an automation of an `engine.map` answer carries. */
export const ENGINE_MAP_MAX_STEPS = 12;
/** The most stages a process of an `engine.map` answer carries. */
export const ENGINE_MAP_MAX_STAGES = 12;
/** The most kinds an automation's `writes` names. */
export const ENGINE_MAP_MAX_WRITES = 8;

/** How an automation (or a process) is started. */
export type EngineMapTriggerType = "event" | "schedule" | "webhook" | "manual";

/**
 * When a schedule runs, in words a person reads: a daily schedule by its part
 * of the day (`morning` 05:00-11:59, `afternoon` 12:00-17:59, `evening`
 * 18:00-22:59, `night` the rest), else how often.
 */
export const ENGINE_MAP_EVERY = [
  "morning",
  "afternoon",
  "evening",
  "night",
  "hourly",
  "weekly",
  "monthly",
  "other",
] as const;
export type EngineMapEvery = (typeof ENGINE_MAP_EVERY)[number];

/**
 * What starts an automation or a process (frame contract 25): the When
 * column's source. Lean: the event's pattern and the two filters a person
 * reads (the kind, the status it enters), the schedule, the webhook source;
 * never a filter's whole object or a payload.
 */
export interface EngineMapTrigger {
  type: EngineMapTriggerType;
  /** The event pattern (`entity.create.completed`, `relation.create.completed`), an event only. */
  event: string | null;
  /** The kind the event is about (`filters.profileSlug` / `lifecycleProfile`), an event only. */
  kind: string | null;
  /** The status it waits for (`filters.to` / `toStatus` / `status`), an event only. */
  status: string | null;
  /** The cron expression, a schedule only (an event node: null, its `every` groups them). */
  schedule: string | null;
  /** When a schedule runs (`engineMapEveryOf`), a schedule only. */
  every: EngineMapEvery | null;
  /** The webhook source's name, or the connector's provider. */
  source: string | null;
  /** The zone a schedule's hours are in (`triggerConfig.timezone`); null = UTC, the scheduler's default. */
  timezone: string | null;
  /**
   * The words its author gave it: the automation's trigger step label (frame
   * contract 27). A catalog automation declares its event and names it there
   * ("A pull request is merged"), so a domain's words live in its catalog,
   * never in this generic fold; `engineMapWhenWords` says them first. An
   * event node carries the first of its automations' labels. Null when none.
   */
  label: string | null;
}

/** One step of an automation's own flow, read top to bottom. */
export interface EngineMapStep {
  /** The flow step's type (`command`, `capability`, `output`...). */
  type: string;
  label: string | null;
  /** The tool node it calls (`step:<type>:<ref>`) when the answer holds it. */
  tool: string | null;
}

/** One stage of a process, with who does it. */
export interface EngineMapStage {
  label: string;
  /** `person`: a person does it (a `human` gate, `classifyStepRunner`, the one rule every process view reads); else an agent. */
  who: "person" | "agent";
}

/** An automation's runs, as its row counts them. */
export interface EngineMapRuns {
  total: number;
  failed: number;
  /** ISO time of the last run, null when it never ran. */
  lastAt: string | null;
}

export interface EngineMapNode {
  /**
   * A row's id; a tool an automation's flow calls by name (a `capability`,
   * `skill` or `tool` step) is `step:<step type>:<its verb, skill or tool>`,
   * one node however many automations call it; an event is `when:<key>`
   * (`engineMapEventId`), one node however many automations react to it.
   */
  id: string;
  type: EngineMapNodeType;
  /** A row's name; an event's is empty: its words are `engineMapWhenWords`'. */
  name: string;
  status: string | null;
  /**
   * A tool's kind: a tool row's (`mcp`, `api`...), `capability` for a granted
   * capability, or the flow step's type (`capability`, `skill`, `tool`) for a
   * tool an automation calls; an event's trigger type; null for the others.
   */
  subtype: string | null;
  workspaceId: string | null;
  /** An automation's trigger, an event's (grouped) trigger; else null. */
  trigger: EngineMapTrigger | null;
  /** An automation's first condition (its If), by its label; else null. */
  condition: string | null;
  /** An automation's steps (capped at `ENGINE_MAP_MAX_STEPS`); else empty. */
  steps: EngineMapStep[];
  /** A process's stages (capped at `ENGINE_MAP_MAX_STAGES`); else empty. */
  stages: EngineMapStage[];
  /** The kinds an automation's steps create or update; else empty. */
  writes: string[];
  /** An automation's runs; else null. */
  runs: EngineMapRuns | null;
  /** `error`: an automation in error; `warning`: a tool whose check needs a look; else null. */
  health: "error" | "warning" | null;
  /**
   * What starts a process: an automation (a scheduled process is started by
   * its activator's automation, `playbook_automations`), or a person (no
   * automation starts it); null for the others, or when a cut answer cannot
   * say (an automation left out might start it).
   */
  startedBy: "automation" | "person" | null;
  /**
   * How far an automation goes on its own, from its stored flow
   * (`classifyEngineFlow`, frame contract 42: the river's middle column);
   * null for the other parts. Absent from a pod before 42.
   */
  autonomy?: EngineAutonomy | null;
  /** What an automation produces, from its stored flow (contract 42: the river's right column); null for the other parts. */
  produces?: EngineProduces | null;
  /** The kinds an automation's flow creates a record of (contract 42); else empty. */
  creates?: string[];
}

export interface EngineMapEdge {
  id: string;
  source: string;
  target: string;
  /**
   * `runs`: an automation starts the playbook; `grants`: the playbook may use
   * the tool; `uses`: an automation's flow calls the tool (a step);
   * `reacts_to`: an event wakes the automation; `starts`: an event (the
   * clock, a person) starts the process.
   */
  relation: "runs" | "grants" | "uses" | "reacts_to" | "starts";
}

/** The flow step types that call a tool by name, and the data key(s) naming it. */
const TOOL_STEP_KEYS: Record<string, readonly string[]> = {
  capability: ["verbId"],
  skill: ["skillName", "skillId"],
  tool: ["toolName", "toolId"],
};

/** The `output` step types that write a thing of a kind. */
const WRITE_OUTPUT_TYPES = new Set([
  "entity_create",
  "entity_update",
  "facet_attach",
  "facet_update",
]);

/** The step types read as an automation's If. */
const CONDITION_STEP_TYPES = new Set(["condition", "guard", "switch"]);

/** A flow step that calls a tool: its node id and the name a person reads; null for any other step. */
function toolStepOf(
  step: Record<string, unknown>
): { id: string; name: string; subtype: string } | null {
  const type = typeof step.type === "string" ? step.type : "";
  const keys = TOOL_STEP_KEYS[type];
  if (!keys) return null;
  const data = recordOf(step.data);
  for (const key of keys) {
    const ref = textOrNull(data[key], 200);
    if (!ref) continue;
    // A skill or tool named only by its id reads by the step's label.
    const name =
      key === "skillId" || key === "toolId"
        ? (textOrNull(data.label, 200) ?? ref)
        : ref;
    return { id: `step:${type}:${ref}`, name, subtype: type };
  }
  return null;
}

/**
 * When a cron expression runs, in a person's words (`EngineMapEvery`). A
 * daily schedule (one hour, every day) by its part of the day; else how
 * often; `other` for what it cannot read.
 */
export function engineMapEveryOf(expression: unknown): EngineMapEvery {
  if (typeof expression !== "string") return "other";
  const f = expression.trim().split(/\s+/);
  if (f.length < 5) return "other";
  const [min, hour, dom, mon, dow] = f as [
    string,
    string,
    string,
    string,
    string,
  ];
  const one = (v: string) => /^\d+$/.test(v);
  if (hour === "*" || hour.startsWith("*/"))
    return one(min) || min === "*" ? "hourly" : "other";
  if (mon !== "*") return "other";
  if (dom !== "*") return dow === "*" ? "monthly" : "other";
  if (dow !== "*") return "weekly";
  if (!one(hour)) return "other";
  const h = Number(hour);
  if (h >= 5 && h < 12) return "morning";
  if (h >= 12 && h < 18) return "afternoon";
  if (h >= 18 && h < 23) return "evening";
  return "night";
}

/** A filter's literal, or its `$eq`'s: a string a person reads; else null. */
function filterText(v: unknown, max = 100): string | null {
  const direct = textOrNull(v, max);
  if (direct) return direct;
  return textOrNull(recordOf(v).$eq, max);
}

/**
 * An automation's trigger, from its `triggerType` and the projected keys of
 * its `triggerConfig`; null when it has no trigger type the map knows.
 */
export function engineMapTriggerOf(
  triggerType: unknown,
  triggerConfig: unknown,
  /** The trigger step's label, as its author wrote it. */
  label: unknown = null
): EngineMapTrigger | null {
  const config = recordOf(triggerConfig);
  const filters = recordOf(config.filters);
  const base: EngineMapTrigger = {
    type: "manual",
    event: null,
    kind: null,
    status: null,
    schedule: null,
    every: null,
    source: null,
    timezone: null,
    label: textOrNull(typeof label === "string" ? label.trim() : null, 120),
  };
  switch (triggerType) {
    case "event":
      return {
        ...base,
        type: "event",
        event: textOrNull(config.eventPattern, 120),
        kind:
          filterText(filters.profileSlug) ??
          filterText(filters.lifecycleProfile) ??
          textOrNull(config.profileSlug, 100),
        status:
          filterText(filters.to) ??
          filterText(filters.toStatus) ??
          filterText(filters.status),
        source: textOrNull(config.provider, 100),
      };
    case "cron": {
      const schedule = textOrNull(config.expression, 120);
      return {
        ...base,
        type: "schedule",
        schedule,
        every: engineMapEveryOf(schedule),
        timezone: textOrNull(config.timezone, 64),
      };
    }
    case "webhook":
      return {
        ...base,
        type: "webhook",
        source:
          textOrNull(recordOf(config.webhookSource).name, 100) ??
          textOrNull(config.provider, 100),
      };
    case "manual":
      return base;
    default:
      return null;
  }
}

/** The event node an automation's or a process's trigger hangs off (`when:<key>`). */
export function engineMapEventId(trigger: EngineMapTrigger): string {
  switch (trigger.type) {
    // Each piece capped, so an id stays a map selection (`parseMapSelection`: at most 200).
    case "event":
      return `when:event:${(trigger.event ?? "*").slice(0, 80)}:${(trigger.kind ?? "*").slice(0, 50)}:${(trigger.status ?? "*").slice(0, 50)}`;
    case "schedule":
      return `when:schedule:${trigger.every ?? "other"}`;
    case "webhook":
      return `when:webhook:${(trigger.source ?? "*").slice(0, 80)}`;
    case "manual":
      return ENGINE_MAP_PERSON_EVENT;
  }
}

/** The one event "A person starts it": hand-started automations and processes hang off it. */
export const ENGINE_MAP_PERSON_EVENT = "when:person";

/** An event node's own trigger: what its automations share (a schedule's expression is theirs, not its). */
function eventTriggerOf(trigger: EngineMapTrigger): EngineMapTrigger {
  return trigger.type === "schedule" ? { ...trigger, schedule: null } : trigger;
}

/**
 * A process's stage, from a stage row (projected or whole): its name and who
 * does it, by the ONE rule every process view reads (`classifyStepRunner`: a
 * `human` gate is a person's; any other gate is a mark, the runner an agent).
 */
function stageOf(raw: Record<string, unknown>): EngineMapStage | null {
  const label = textOrNull(raw.name, 200) ?? textOrNull(raw.label, 200);
  if (!label) return null;
  return {
    label,
    who:
      classifyStepRunner({ gate: raw.gate }) === "person" ? "person" : "agent",
  };
}

function isoOrNull(v: unknown): string | null {
  if (v instanceof Date)
    return Number.isNaN(v.getTime()) ? null : v.toISOString();
  if (typeof v === "string" && v.length > 0 && !Number.isNaN(Date.parse(v)))
    return new Date(v).toISOString();
  return null;
}

/** The fields every node carries, empty. */
const BLANK = {
  trigger: null,
  condition: null,
  steps: [] as EngineMapStep[],
  stages: [] as EngineMapStage[],
  writes: [] as string[],
  runs: null,
  health: null,
  startedBy: null,
  autonomy: null,
  produces: null,
  creates: [] as string[],
} satisfies Partial<EngineMapNode>;

export interface EngineMapAnswer {
  nodes: EngineMapNode[];
  edges: EngineMapEdge[];
  /** True when a cap dropped machinery or edges. */
  cut: boolean;
}

export interface EngineMapParts {
  /** `playbooks.listAllPage`'s answer, as the viewer reads it (rows may carry `stages`). */
  playbooks: unknown;
  /** `automations.list`'s answer, as the viewer reads it (rows may carry `triggerType`, `triggerConfig`, run counts). */
  automations: unknown;
  /** `playbook_automations` rows of the playbooks read. */
  joins: unknown;
  /** `links` rows `playbook --grants--> tool | capability` of the playbooks read. */
  grants: unknown;
  /** The granted `tools` rows the viewer reads. */
  tools: unknown;
  /** The granted `capabilities` rows the viewer reads. */
  capabilities: unknown;
  /**
   * The space read; null or absent = the pod. In a space, an automation of
   * another space may start a pod-wide or shared process: "a person starts
   * it" is said only of a process homed in that space.
   */
  space?: string | null;
}

/**
 * The `engine.map` answer: what wakes each automation (its event, one node
 * per distinct trigger), the playbooks, automations and tools the viewer
 * reads, an automation linked to each playbook it runs (its flow's
 * `playbook_run` steps, the playbook's own flow automation, or a
 * `playbook_automations` row), each automation to the tools its steps call,
 * each playbook to the tools and capabilities it is granted, and a process no
 * automation starts to its schedule or to "A person starts it" (only when no
 * automation was left out: a cut answer cannot say nothing starts it). Each
 * automation carries what the panel reads top to bottom (When, If, Steps,
 * Writes, Runs), each process its stages and who does each.
 */
export function engineMapAnswer(parts: EngineMapParts): EngineMapAnswer {
  const playbookRows = listOf(
    recordOf(parts.playbooks).playbooks,
    "The playbooks"
  ).map(recordOf);
  const automationRows = (
    Array.isArray(parts.automations)
      ? parts.automations
      : listOf(recordOf(parts.automations).automations, "The automations")
  ).map(recordOf);
  const joins = listOf(parts.joins, "The playbooks' automations").map(recordOf);
  const grants = listOf(parts.grants, "The playbooks' tools").map(recordOf);
  const toolRows = listOf(parts.tools, "The tools").map(recordOf);
  const capabilityRows = listOf(parts.capabilities, "The capabilities").map(
    recordOf
  );

  const nodes: EngineMapNode[] = [];
  const ids = new Set<string>();
  const add = (n: EngineMapNode) => {
    if (ids.has(n.id)) return;
    ids.add(n.id);
    nodes.push(n);
  };
  const playbooks = playbookRows
    .filter((p) => typeof p.id === "string")
    .slice(0, ENGINE_MAP_MAX_PER_TYPE);
  const automations = automationRows
    .filter((a) => typeof a.id === "string")
    .slice(0, ENGINE_MAP_MAX_PER_TYPE);
  const automationsCut = automationRows.length > ENGINE_MAP_MAX_PER_TYPE;
  const stepsOf = (a: Record<string, unknown>) => {
    const flowNodes = recordOf(a.flowDefinition).nodes;
    return Array.isArray(flowNodes) ? flowNodes.map(recordOf) : [];
  };

  // Each automation's trigger, and the events they hang off. A process has
  // no trigger of its own: its schedule is an activator, compiled into an
  // automation that runs it (`playbook_automations`), drawn as such.
  const triggers = new Map<string, EngineMapTrigger | null>();
  for (const a of automations)
    triggers.set(
      String(a.id),
      engineMapTriggerOf(
        a.triggerType,
        a.triggerConfig,
        // Projected by the server (`triggerLabel`), else the flow's own trigger step.
        a.triggerLabel ??
          recordOf(stepsOf(a).find((s) => s.type === "trigger")?.data).label
      )
    );

  const events = new Map<string, EngineMapTrigger>();
  const eventFor = (t: EngineMapTrigger) => {
    const id = engineMapEventId(t);
    if (!events.has(id)) events.set(id, eventTriggerOf(t));
    return id;
  };
  for (const t of triggers.values()) if (t) eventFor(t);

  for (const p of playbooks) {
    const rawStages = Array.isArray(p.stages) ? p.stages.map(recordOf) : [];
    add({
      ...BLANK,
      id: String(p.id),
      type: "playbook",
      name: textOrNull(p.name, 200) ?? "",
      status: textOrNull(p.status, 32),
      subtype: null,
      workspaceId: textOrNull(p.workspaceId, 64),
      stages: rawStages
        .map(stageOf)
        .filter((s): s is EngineMapStage => s !== null)
        .slice(0, ENGINE_MAP_MAX_STAGES),
    });
  }
  for (const a of automations) {
    const id = String(a.id);
    const steps = stepsOf(a);
    const writes = new Set<string>();
    for (const s of steps) {
      if (s.type !== "output") continue;
      const data = recordOf(s.data);
      const config = recordOf(data.config);
      const out =
        textOrNull(data.outputType, 40) ?? textOrNull(s.outputType, 40);
      // A `move_named` step moves records of the kinds it lists.
      if (out === "move_named" && Array.isArray(config.kinds)) {
        for (const k of config.kinds) {
          const kind = textOrNull(k, 100);
          if (kind) writes.add(kind);
        }
        continue;
      }
      if (!out || !WRITE_OUTPUT_TYPES.has(out)) continue;
      // A facet step names its role (`facetSlug`); a create naming no kind writes a note (the executor's default).
      const kind =
        textOrNull(config.profileSlug, 100) ??
        textOrNull(config.facetSlug, 100) ??
        (out === "entity_create" ? "note" : null);
      if (kind) writes.add(kind);
    }
    const condition = steps.find((s) =>
      CONDITION_STEP_TYPES.has(String(s.type))
    );
    const runCount = countOrNull(a.runCount);
    // Its place in the river, from its stored flow (one rule,
    // `classifyEngineFlow`); a folded row that names the processes it runs
    // but no steps starts a process.
    const runsPlaybooks = Array.isArray(a.runsPlaybooks) ? a.runsPlaybooks : [];
    const river = classifyEngineFlow(
      a.triggerType,
      steps.length > 0 || runsPlaybooks.length === 0
        ? steps
        : runsPlaybooks.map(() => ({ type: "playbook_run" }))
    );
    add({
      ...BLANK,
      id,
      type: "automation",
      name: textOrNull(a.name, 200) ?? "",
      status: textOrNull(a.status, 32),
      subtype: null,
      workspaceId: textOrNull(a.workspaceId, 64),
      trigger: triggers.get(id) ?? null,
      condition: condition
        ? textOrNull(recordOf(condition.data).label, 200)
        : null,
      // Tools are resolved once the tool nodes are known (below).
      steps: steps
        .filter((s) => typeof s.type === "string" && s.type !== "trigger")
        .slice(0, ENGINE_MAP_MAX_STEPS)
        .map((s) => ({
          type: String(s.type).slice(0, 40),
          label: textOrNull(recordOf(s.data).label, 200),
          tool: toolStepOf(s)?.id ?? null,
        })),
      writes: [...writes].slice(0, ENGINE_MAP_MAX_WRITES),
      runs:
        runCount === null
          ? null
          : {
              total: runCount,
              failed: countOrNull(a.failureCount) ?? 0,
              lastAt: isoOrNull(a.lastRunAt),
            },
      health: a.status === "error" ? "error" : null,
      autonomy: river.autonomy,
      produces: river.produces,
      creates: river.creates,
    });
  }
  const tools = [
    ...toolRows
      .filter((t) => typeof t.id === "string")
      .map((t) => ({
        id: String(t.id),
        name: textOrNull(t.name, 200) ?? "",
        status: textOrNull(t.status, 32),
        subtype: textOrNull(t.kind, 32),
        workspaceId: textOrNull(t.workspaceId, 64),
      })),
    ...capabilityRows
      .filter((c) => typeof c.id === "string")
      .map((c) => ({
        id: String(c.id),
        name: textOrNull(c.name, 200) ?? "",
        status: null,
        subtype: "capability",
        workspaceId: textOrNull(c.workspaceId, 64),
      })),
  ];
  // The tools the automations' flows call by name (a `capability`, `skill`
  // or `tool` step): one node per tool, after the granted ones.
  const toolSteps = new Map<
    string,
    { id: string; name: string; subtype: string }
  >();
  for (const a of automations) {
    for (const step of stepsOf(a)) {
      const t = toolStepOf(step);
      if (t && !toolSteps.has(t.id)) toolSteps.set(t.id, t);
    }
  }
  tools.push(
    ...[...toolSteps.values()].map((t) => ({
      ...t,
      status: null,
      workspaceId: null,
    }))
  );
  for (const t of tools.slice(0, ENGINE_MAP_MAX_TOOLS)) {
    add({
      ...BLANK,
      ...t,
      type: "tool",
      health: t.status === "error" ? "warning" : null,
    });
  }
  // A step names its tool only when the answer holds that tool.
  for (const n of nodes)
    if (n.type === "automation")
      n.steps = n.steps.map((s) =>
        s.tool && !ids.has(s.tool) ? { ...s, tool: null } : s
      );

  const edges: EngineMapEdge[] = [];
  const seen = new Set<string>();
  const edge = (
    source: unknown,
    target: unknown,
    relation: EngineMapEdge["relation"]
  ) => {
    if (typeof source !== "string" || typeof target !== "string") return;
    if (!ids.has(source) || !ids.has(target)) return;
    const id = `${relation}:${source}:${target}`;
    if (seen.has(id)) return;
    seen.add(id);
    edges.push({ id, source, target, relation });
  };
  for (const a of automations) {
    for (const n of stepsOf(a)) {
      if (n.type === "playbook_run") {
        edge(a.id, recordOf(n.data).playbookId, "runs");
        continue;
      }
      const t = toolStepOf(n);
      if (t) edge(a.id, t.id, "uses");
    }
    // Already-folded rows (`automationsListAnswer`) carry the same steps.
    if (Array.isArray(a.runsPlaybooks)) {
      for (const r of a.runsPlaybooks.map(recordOf))
        edge(a.id, r.playbookId, "runs");
    }
  }
  for (const p of playbooks) edge(p.flowAutomationId, p.id, "runs");
  for (const j of joins) edge(j.automationId, j.playbookId, "runs");
  for (const g of grants) {
    if (g.linkType !== "grants" || g.fromType !== "playbook") continue;
    edge(g.fromId, g.toId, "grants");
  }

  // What starts each process: an automation, else a person (said only when
  // no automation was left out, and in a space only of its own processes).
  const startedByAutomation = new Set(
    edges.filter((e) => e.relation === "runs").map((e) => e.target)
  );
  for (const n of nodes) {
    if (n.type !== "playbook") continue;
    const space = parts.space ?? null;
    n.startedBy = startedByAutomation.has(n.id)
      ? "automation"
      : automationsCut || (space !== null && n.workspaceId !== space)
        ? null
        : "person";
  }
  const needsPerson = nodes.some(
    (n) =>
      n.startedBy === "person" ||
      (n.type === "automation" && n.trigger?.type === "manual")
  );
  if (needsPerson && !events.has(ENGINE_MAP_PERSON_EVENT))
    events.set(ENGINE_MAP_PERSON_EVENT, {
      type: "manual",
      event: null,
      kind: null,
      status: null,
      schedule: null,
      every: null,
      source: null,
      timezone: null,
      label: null,
    });
  // The events, before the machinery in the answer's order (the When column).
  const eventNodes: EngineMapNode[] = [...events.entries()]
    .slice(0, ENGINE_MAP_MAX_PER_TYPE)
    .map(([id, trigger]) => ({
      ...BLANK,
      id,
      type: "event",
      name: "",
      status: null,
      subtype: trigger.type,
      workspaceId: null,
      trigger,
    }));
  for (const e of eventNodes) ids.add(e.id);
  nodes.unshift(...eventNodes);
  for (const n of nodes) {
    if (n.type === "automation" && n.trigger)
      edge(engineMapEventId(n.trigger), n.id, "reacts_to");
    if (n.type === "playbook" && n.startedBy === "person")
      edge(ENGINE_MAP_PERSON_EVENT, n.id, "starts");
  }
  // An event that wakes nothing drawn (its automations past the cap) is not
  // drawn either.
  const fires = new Set(edges.map((e) => e.source));
  for (let i = nodes.length - 1; i >= 0; i--)
    if (nodes[i]!.type === "event" && !fires.has(nodes[i]!.id)) {
      ids.delete(nodes[i]!.id);
      nodes.splice(i, 1);
    }

  return {
    nodes,
    edges: edges.slice(0, ENGINE_MAP_MAX_EDGES),
    cut:
      playbookRows.length > ENGINE_MAP_MAX_PER_TYPE ||
      automationsCut ||
      tools.length > ENGINE_MAP_MAX_TOOLS ||
      events.size > ENGINE_MAP_MAX_PER_TYPE ||
      edges.length > ENGINE_MAP_MAX_EDGES ||
      recordOf(parts.playbooks).nextCursor != null,
  };
}

// ── Engine's words for an event (frame contract 25) ─────────────────────────

/**
 * An event's words, the SAME in the map's frame and in pod admin's panel:
 * its name ("A Pensée is created", "Each morning", "A person starts it") and
 * one line under it (where it comes from). `kindName` words a kind slug in
 * the reader's language (the host's vocabulary); the rest is here, en and fr.
 */
export function engineMapWhenWords(
  trigger: EngineMapTrigger,
  locale: "en" | "fr",
  kindName: (slug: string) => string = (s) => s
): { name: string; sub: string } {
  const words = genericWhenWords(trigger, locale, kindName);
  // The author's words first (a catalog's trigger label), the generic sub under it.
  return trigger.label ? { name: trigger.label, sub: words.sub } : words;
}

function genericWhenWords(
  trigger: EngineMapTrigger,
  locale: "en" | "fr",
  kindName: (slug: string) => string
): { name: string; sub: string } {
  const fr = locale === "fr";
  const kind = trigger.kind ? kindName(trigger.kind) : null;
  switch (trigger.type) {
    case "manual":
      return fr
        ? { name: "Une personne le lance", sub: "À la main" }
        : { name: "A person starts it", sub: "By hand" };
    case "schedule": {
      const every = trigger.every ?? "other";
      const en: Record<EngineMapEvery, string> = {
        morning: "Each morning",
        afternoon: "Each afternoon",
        evening: "Each evening",
        night: "Each night",
        hourly: "Every hour",
        weekly: "Each week",
        monthly: "Each month",
        other: "On a schedule",
      };
      const frw: Record<EngineMapEvery, string> = {
        morning: "Chaque matin",
        afternoon: "Chaque après-midi",
        evening: "Chaque soir",
        night: "Chaque nuit",
        hourly: "Toutes les heures",
        weekly: "Chaque semaine",
        monthly: "Chaque mois",
        other: "Selon un horaire",
      };
      return {
        name: (fr ? frw : en)[every],
        sub: fr ? "Horloge" : "Clock",
      };
    }
    case "webhook": {
      const src = trigger.source;
      return fr
        ? {
            name: src ? `${src} appelle` : "Un service appelle",
            sub: "Webhook",
          }
        : {
            name: src ? `${src} calls in` : "An outside service calls in",
            sub: "Webhook",
          };
    }
    case "event":
      break;
  }
  const ev = trigger.event ?? "";
  // "A post", "An idea".
  const a = (word: string) =>
    /^[aeiou]/i.test(word) ? `An ${word}` : `A ${word}`;
  // A status slug in words: `in_review` → "In review".
  const said = (s: string) => {
    const w = s.replace(/[_-]+/g, " ").trim();
    return w.charAt(0).toUpperCase() + w.slice(1);
  };
  const status = trigger.status;
  if (
    ev.startsWith("entity.transition") ||
    (status && ev.startsWith("entity."))
  )
    return fr
      ? {
          name: `${status ? `Passage à ${said(status)}` : "Changement de statut"}${kind ? ` : ${kind}` : ""}`,
          sub: "Un statut change",
        }
      : {
          name: `${kind ? a(kind) : "A thing"} enters ${status ? said(status) : "another status"}`,
          sub: "A status moves",
        };
  if (ev.startsWith("entity.create") || ev === "entity.created")
    return fr
      ? {
          name: kind ? `Création : ${kind}` : "Une chose est créée",
          sub: "Une chose apparaît",
        }
      : {
          name: `${kind ? a(kind) : "A thing"} is created`,
          sub: "A record appears",
        };
  if (ev.startsWith("entity.update"))
    return fr
      ? {
          name: kind ? `Modification : ${kind}` : "Une chose change",
          sub: "Une chose change",
        }
      : {
          name: `${kind ? a(kind) : "A thing"} changes`,
          sub: "A record changes",
        };
  if (ev.startsWith("relation.") || ev.startsWith("link."))
    return fr
      ? { name: "Deux choses sont liées", sub: "Un lien change" }
      : { name: "Two things are linked", sub: "A link changes" };
  if (ev.includes("message"))
    return fr
      ? { name: "Un message arrive", sub: trigger.source ?? "Messages" }
      : { name: "A message arrives", sub: trigger.source ?? "Messages" };
  if (ev.startsWith("focus_session"))
    return fr
      ? { name: "Une session avance", sub: "Sessions" }
      : { name: "A session moves", sub: "Sessions" };
  if (ev.startsWith("proposal."))
    return fr
      ? { name: "Une proposition est décidée", sub: "Propositions" }
      : { name: "A proposal is decided", sub: "Proposals" };
  // Any other event: its pattern in words (`acme.order_shipped` → "Acme:
  // order shipped"), never a domain spelled out here (rules/agnostic-backend).
  const parts = ev
    .replace(/\.(?:completed|\*)$/, "")
    .split(".")
    .filter(Boolean)
    .map((p) => p.replace(/[_-]+/g, " ").trim());
  const worded =
    parts.length > 1
      ? `${said(parts[0]!)}: ${parts.slice(1).join(" ")}`
      : parts[0]
        ? said(parts[0])
        : "";
  return fr
    ? { name: worded || "Un évènement", sub: trigger.source ?? "Évènement" }
    : { name: worded || "An event", sub: trigger.source ?? "Event" };
}

// ── data.kinds ──────────────────────────────────────────────────────────────

/** The most kinds a `data.kinds` answer carries. */
export const DATA_KINDS_MAX_KINDS = 300;
/** The most kind-to-kind links a `data.kinds` answer carries. */
export const DATA_KINDS_MAX_LINKS = 1000;

export interface DataKindsKind {
  /** The kind's slug. */
  kind: string;
  /** How many things of it the viewer reads. */
  count: number;
}

export interface DataKindsLink {
  id: string;
  /** Kind slugs, both in `kinds`. */
  source: string;
  target: string;
  /** The relation type, or the property slug of a structural link. */
  relation: string;
  /** `relation`: links a person or agent made; `property`: fields that name the other thing. */
  via: "relation" | "property";
  /** How many links of this relation join a thing of `source` to a thing of `target`. */
  count: number;
}

export interface DataKindsAnswer {
  /** The kinds that hold things, most things first. */
  kinds: DataKindsKind[];
  /** How the things of two kinds link, most links first. */
  links: DataKindsLink[];
  /** How many things the viewer reads in all. */
  total: number;
  /** True when a cap dropped kinds or links. */
  cut: boolean;
}

/**
 * The `data.kinds` answer: what the pod holds, by kind. The System Map's
 * overview (`graph.getSystemMapOverview`, already folded over the things the
 * viewer reads): each kind with its count, and each relation type (or
 * property) that joins things of two kinds, with how many links. A link to a
 * kind not kept is dropped; a part that is not a list was not read: throws.
 */
export function dataKindsAnswer(answer: unknown): DataKindsAnswer {
  const read = recordOf(answer);
  const clusters = listOf(read.kindClusters, "The kinds")
    .map(recordOf)
    .filter((c) => typeof c.kind === "string" && c.kind.length > 0)
    .map((c) => ({
      kind: String(c.kind).slice(0, 100),
      count: countOrNull(c.count) ?? 0,
    }))
    .sort((a, b) => b.count - a.count || a.kind.localeCompare(b.kind));
  const bundles = listOf(read.relationBundles, "The links between kinds");
  const kinds = clusters.slice(0, DATA_KINDS_MAX_KINDS);
  const kept = new Set(kinds.map((k) => k.kind));
  const links: DataKindsLink[] = [];
  for (const b of bundles.map(recordOf)) {
    const source = textOrNull(b.sourceKind, 100);
    const target = textOrNull(b.targetKind, 100);
    if (!source || !target || !kept.has(source) || !kept.has(target)) continue;
    const via = b.edgeClass === "structural" ? "property" : "relation";
    const relation = textOrNull(b.type, 100) ?? "related";
    links.push({
      id: `${via === "property" ? "p" : "r"}:${source}:${target}:${relation}`,
      source,
      target,
      relation,
      via,
      count: countOrNull(b.count) ?? 0,
    });
  }
  links.sort((a, b) => b.count - a.count || a.id.localeCompare(b.id));
  const totals = recordOf(read.totals);
  return {
    kinds,
    links: links.slice(0, DATA_KINDS_MAX_LINKS),
    total:
      countOrNull(totals.entities) ??
      clusters.reduce((sum, k) => sum + k.count, 0),
    cut:
      clusters.length > DATA_KINDS_MAX_KINDS ||
      links.length > DATA_KINDS_MAX_LINKS,
  };
}

// ── What the data map draws at rest (frame contract 25) ────────────────────

/** The most kinds the data map draws at rest; the rest are "linked, not drawn". */
export const DATA_KINDS_AT_REST = 40;

/**
 * Which kinds the data map draws at rest, the SAME choice in the map's frame
 * and in pod admin's panel (decision 5e8b28d8: the panel counts "Linked, not
 * drawn" and "Linked to nothing" once, the frame draws the rest): the kinds
 * holding things that link to another kind, most things first, at most
 * `cap`, then pruned until every kind drawn links to another drawn one.
 * `notDrawn`: linked kinds left out; `unlinked`: kinds whose things link to
 * no other kind. A cut answer cannot say a kind links to nothing: `unlinked`
 * is empty then.
 */
export function dataKindsDrawn(
  answer: DataKindsAnswer,
  cap: number = DATA_KINDS_AT_REST
): { drawn: string[]; notDrawn: string[]; unlinked: string[] } {
  const counts = new Map<string, number>();
  for (const k of answer.kinds)
    if (k.count > 0 && !counts.has(k.kind)) counts.set(k.kind, k.count);
  const pairs = new Set<string>();
  const edges: Array<{ source: string; target: string }> = [];
  for (const l of answer.links) {
    if (l.source === l.target) continue;
    if (!counts.has(l.source) || !counts.has(l.target)) continue;
    const key =
      l.source < l.target
        ? `${l.source}|${l.target}`
        : `${l.target}|${l.source}`;
    if (pairs.has(key)) continue;
    pairs.add(key);
    edges.push({ source: l.source, target: l.target });
  }
  const degree = new Map<string, number>();
  for (const e of edges) {
    degree.set(e.source, (degree.get(e.source) ?? 0) + 1);
    degree.set(e.target, (degree.get(e.target) ?? 0) + 1);
  }
  const ranked = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([kind]) => kind);
  const linked = ranked.filter((k) => (degree.get(k) ?? 0) > 0);
  let drawn = linked.slice(0, Math.max(0, cap));
  for (;;) {
    const ids = new Set(drawn);
    const touched = new Set<string>();
    for (const e of edges)
      if (ids.has(e.source) && ids.has(e.target)) {
        touched.add(e.source);
        touched.add(e.target);
      }
    const kept = drawn.filter((k) => touched.has(k));
    if (kept.length === drawn.length) break;
    drawn = kept;
  }
  const kept = new Set(drawn);
  return {
    drawn,
    notDrawn: linked.filter((k) => !kept.has(k)),
    unlinked: answer.cut ? [] : ranked.filter((k) => !degree.get(k)),
  };
}

// ── data.spaces (frame contract 40) ────────────────────────────────────────

/** The most spaces a `data.spaces` answer carries. */
export const DATA_SPACES_MAX_SPACES = 200;
/** The most kinds one space of a `data.spaces` answer carries. */
export const DATA_SPACES_MAX_KINDS = 100;
/** The most space-to-space links a `data.spaces` answer carries. */
export const DATA_SPACES_MAX_LINKS = 1000;

export interface DataSpacesSpace {
  /** The space's id; null = the things filed in no space (pod-wide). */
  id: string | null;
  /**
   * The space's name, read on the viewer's floor; null for the pod-wide
   * things, and for a space the viewer does not read whose things they read
   * through a role they wear there (the frame words both).
   */
  name: string | null;
  /** The space is archived. */
  archived: boolean;
  /** How many things filed in it the viewer reads. */
  count: number;
  /** Its kinds, most things first. */
  kinds: DataKindsKind[];
}

export interface DataSpacesLink {
  /** A space id of `spaces` (null = the pod-wide things); `source` sorts first. */
  source: string | null;
  target: string | null;
  /** How many links (relations and fields that name a thing) join a thing of one to a thing of the other. */
  count: number;
}

export interface DataSpacesAnswer {
  /** Every space the viewer reads, the empty ones too, most things first. */
  spaces: DataSpacesSpace[];
  /** How the things of two spaces link, most links first; never a space to itself. */
  links: DataSpacesLink[];
  /** How many things the viewer reads in all. */
  total: number;
  /** True when a cap dropped spaces, kinds or links, or the links read was cut. */
  cut: boolean;
}

/** One `(space, kind, count)` row as the server counted it (already floored). */
export interface DataSpacesCountRow {
  workspaceId: string | null;
  kind: string;
  count: number;
}

/** One space as the server read it. */
export interface DataSpacesSpaceRow {
  id: string;
  name: string | null;
  archived: boolean;
}

/** The home spaces of a link's two ends (both floored things), and how many links share them (default 1). */
export interface DataSpacesPairRow {
  source: string | null;
  target: string | null;
  count?: number;
}

export interface DataSpacesParts {
  /** The things the viewer reads, counted by home space and kind. */
  counts: readonly DataSpacesCountRow[];
  /** The spaces the viewer reads (named), the empty ones too. */
  spaces: readonly DataSpacesSpaceRow[];
  /** The home spaces of the links' two ends, counted. */
  pairs: readonly DataSpacesPairRow[];
  /** The links were not all read (a ceiling). */
  pairsCut?: boolean;
}

const spaceKey = (id: string | null): string => id ?? "";

/**
 * The `data.spaces` answer (frame contract 40, the Data map's bubbles,
 * founder 17 Dec 2026): what the pod holds BY SPACE, each space with its
 * kinds, and how many links join the things of two spaces. Pure: the server
 * hands in counts and pairs it read on the viewer's floor. A space the viewer
 * reads with nothing in it is kept (count 0); a home space they do not read
 * (a thing they read through a role it wears elsewhere) is kept unnamed. A
 * pair inside one space is no link between spaces: dropped.
 */
export function dataSpacesAnswer(parts: DataSpacesParts): DataSpacesAnswer {
  const counts = listOf(parts.counts, "The counts").map(recordOf);
  const named = listOf(parts.spaces, "The spaces").map(recordOf);
  const pairs = listOf(parts.pairs, "The links between spaces").map(recordOf);
  const byKey = new Map<string, DataSpacesSpace>();
  for (const s of named) {
    const id = textOrNull(s.id, 64);
    if (!id || byKey.has(id)) continue;
    byKey.set(id, {
      id,
      name: textOrNull(s.name, 200),
      archived: s.archived === true,
      count: 0,
      kinds: [],
    });
  }
  let total = 0;
  for (const c of counts) {
    const kind = textOrNull(c.kind, 100);
    const n = countOrNull(c.count) ?? 0;
    if (!kind || n <= 0) continue;
    const id = c.workspaceId == null ? null : textOrNull(c.workspaceId, 64);
    const key = spaceKey(id);
    let space = byKey.get(key);
    if (!space) {
      space = { id, name: null, archived: false, count: 0, kinds: [] };
      byKey.set(key, space);
    }
    space.count += n;
    total += n;
    const had = space.kinds.find((k) => k.kind === kind);
    if (had) had.count += n;
    else space.kinds.push({ kind, count: n });
  }
  let cut = parts.pairsCut === true;
  const all = [...byKey.values()].sort(
    (a, b) =>
      b.count - a.count ||
      (a.name ?? "").localeCompare(b.name ?? "") ||
      spaceKey(a.id).localeCompare(spaceKey(b.id))
  );
  if (all.length > DATA_SPACES_MAX_SPACES) cut = true;
  const spaces = all.slice(0, DATA_SPACES_MAX_SPACES).map((s) => {
    const kinds = s.kinds.sort(
      (a, b) => b.count - a.count || a.kind.localeCompare(b.kind)
    );
    if (kinds.length > DATA_SPACES_MAX_KINDS) cut = true;
    return { ...s, kinds: kinds.slice(0, DATA_SPACES_MAX_KINDS) };
  });
  const kept = new Set(spaces.map((s) => spaceKey(s.id)));
  const linkCounts = new Map<
    string,
    { source: string | null; target: string | null; count: number }
  >();
  for (const p of pairs) {
    const a = p.source == null ? null : textOrNull(p.source, 64);
    const b = p.target == null ? null : textOrNull(p.target, 64);
    const ka = spaceKey(a);
    const kb = spaceKey(b);
    if (ka === kb || !kept.has(ka) || !kept.has(kb)) continue;
    const [source, target] = ka < kb ? [a, b] : [b, a];
    const key = `${spaceKey(source)}|${spaceKey(target)}`;
    const n = p.count === undefined ? 1 : (countOrNull(p.count) ?? 0);
    if (n <= 0) continue;
    const had = linkCounts.get(key);
    if (had) had.count += n;
    else linkCounts.set(key, { source, target, count: n });
  }
  const links = [...linkCounts.values()].sort(
    (a, b) =>
      b.count - a.count ||
      spaceKey(a.source).localeCompare(spaceKey(b.source)) ||
      spaceKey(a.target).localeCompare(spaceKey(b.target))
  );
  if (links.length > DATA_SPACES_MAX_LINKS) cut = true;
  return {
    spaces,
    links: links.slice(0, DATA_SPACES_MAX_LINKS),
    total,
    cut,
  };
}

/**
 * A `data.spaces` answer as a frame reads it. One that is not one (a part
 * that is not a list, a space with no count) THROWS: the frame says the read
 * failed, never draws an empty pod.
 */
export function parseDataSpaces(answer: unknown): DataSpacesAnswer {
  const read = recordOf(answer);
  const spaces = listOf(read.spaces, "The spaces").map((raw) => {
    const s = recordOf(raw);
    const count = countOrNull(s.count);
    if (count === null) throw new Error("The spaces could not be read.");
    return {
      id: s.id == null ? null : textOrNull(s.id, 64),
      name: textOrNull(s.name, 200),
      archived: s.archived === true,
      count,
      kinds: listOf(s.kinds, "A space's kinds")
        .map(recordOf)
        .filter((k) => typeof k.kind === "string" && k.kind.length > 0)
        .map((k) => ({
          kind: String(k.kind).slice(0, 100),
          count: countOrNull(k.count) ?? 0,
        })),
    };
  });
  const links = listOf(read.links, "The links between spaces")
    .map(recordOf)
    .map((l) => ({
      source: l.source == null ? null : textOrNull(l.source, 64),
      target: l.target == null ? null : textOrNull(l.target, 64),
      count: countOrNull(l.count) ?? 0,
    }));
  return {
    spaces,
    links,
    total: countOrNull(read.total) ?? spaces.reduce((n, s) => n + s.count, 0),
    cut: read.cut === true,
  };
}

// ── The selected node of a map (frame → host) ──────────────────────────────

/**
 * A map page whose host shows the selected node beside the map (pod admin's
 * Data and Engine, decision 573c6a88): the frame tells the host which node
 * the person selected with the bridge's `updateContext` (`synap:context-update`,
 * "what the person is looking at now"; an MCP host reads the same call as
 * `ui/update-model-context`), under this one key of `meta`. No new message:
 * the host reads the key, and a host that does not read it loses nothing.
 *
 *   frame → host   `synap:context-update` { meta: { mapSelection: { type, id } } }
 *                  `{ mapSelection: null }` = the person cleared it
 *
 * The host says it shows the selection with its filters (`MAP_HOST_SELECTS`,
 * on `synap:init` `filters`): a map frame that sees it posts the selection
 * on a node's click instead of opening or drilling; without it the frame
 * keeps its own click (an older host, or a host with no panel).
 */
export const MAP_SELECTION_META_KEY = "mapSelection" as const;

/**
 * What a map node is: a kind of the data map, a part of the engine (an
 * event from frame contract 25: `when:<key>`, `engineMapEventId`), a thing
 * of the whole graph (`graph.skeleton`, its entity id), a space of the data
 * map's bubbles (`data.spaces`, frame contract 40: its id), or ONE STEP of the
 * engine object a flow frame draws (a process page, an automation page:
 * founder, 9 Dec 2026). A step is named inside its object, which the host
 * already knows (the page's own): a process's step by its stage `key`, an
 * automation's by its flow node `id`. A `river` selection (frame contract
 * 42) is a box, a band or the person's ribbon of the Engine's river, its id
 * `engineRiverPickId`'s.
 */
export const MAP_SELECTION_TYPES = [
  "kind",
  // A space of the data map's bubbles (frame contract 40): its id.
  "space",
  "event",
  "playbook",
  "automation",
  "tool",
  "entity",
  "step",
  "river",
] as const;
export type MapSelectionType = (typeof MAP_SELECTION_TYPES)[number];

export interface MapSelection {
  type: MapSelectionType;
  /**
   * A kind's slug, the engine part's id as `engine.map` names it, a thing's
   * id, a space's id, a step's name inside the page's object (a stage `key`,
   * a flow node `id`), or a river pick (`engineRiverPickId`).
   */
  id: string;
}

/** The host filter that says the host shows the selected node. */
export const MAP_HOST_SELECTS = { selection: "host" } as const;

/** Whether a frame's init `filters` say the host shows the selected node. */
export function hostShowsMapSelection(filters: unknown): boolean {
  return recordOf(filters).selection === MAP_HOST_SELECTS.selection;
}

/** The context-update meta a map frame posts for `selection`. */
export function mapSelectionMeta(
  selection: MapSelection | null
): Record<string, unknown> {
  return {
    [MAP_SELECTION_META_KEY]: selection
      ? { type: selection.type, id: selection.id }
      : null,
  };
}

/**
 * A context-update's meta → the selection it carries: the node, `null` when
 * the person cleared it, or `undefined` when the meta says nothing about a
 * selection (another key, or a selection that is not one: an unknown type,
 * an id that is not a short string). A malformed one is ignored, never read
 * as "cleared".
 */
export function parseMapSelection(
  meta: unknown
): MapSelection | null | undefined {
  const read = recordOf(meta);
  if (!Object.prototype.hasOwnProperty.call(read, MAP_SELECTION_META_KEY))
    return undefined;
  const value = read[MAP_SELECTION_META_KEY];
  if (value === null) return null;
  const sel = recordOf(value);
  const type = sel.type;
  const id = sel.id;
  if (
    typeof type !== "string" ||
    !(MAP_SELECTION_TYPES as readonly string[]).includes(type) ||
    typeof id !== "string" ||
    id.length === 0 ||
    id.length > 200
  ) {
    return undefined;
  }
  return { type: type as MapSelectionType, id };
}

// ── Engine's map across a project's spaces (decision 573c6a88) ─────────────

/**
 * Engine's map of a project: the `engine.map` answers of each of its
 * spaces as ONE answer. A pod-wide part (a playbook or a tool with no
 * space) shows in every space's read: kept once, by id, and so is each
 * edge. Cut when any was.
 */
export function mergeEngineMaps(
  answers: readonly EngineMapAnswer[],
  opts: { cut?: boolean } = {}
): EngineMapAnswer {
  const nodes = new Map<string, EngineMapNode>();
  const edges = new Map<string, EngineMapEdge>();
  // Spaces left out (past the cap) cut the merged map before it is folded.
  let cut = opts.cut === true;
  for (const a of answers) {
    for (const n of a.nodes) if (!nodes.has(n.id)) nodes.set(n.id, n);
    for (const e of a.edges) if (!edges.has(e.id)) edges.set(e.id, e);
    cut = cut || a.cut;
  }
  // The one-space caps hold for the merged map too.
  const kept: EngineMapNode[] = [];
  const perType = new Map<EngineMapNodeType, number>();
  for (const n of nodes.values()) {
    const max =
      n.type === "tool" ? ENGINE_MAP_MAX_TOOLS : ENGINE_MAP_MAX_PER_TYPE;
    const count = perType.get(n.type) ?? 0;
    if (count >= max) {
      cut = true;
      continue;
    }
    perType.set(n.type, count + 1);
    kept.push(n);
  }
  // A process one space says a person starts may be started by an
  // automation of another space: once merged, an automation wins. "A person
  // starts it" holds only when every answer that holds the process says so
  // and nothing was cut (a space or an automation left out might start it).
  const startedByAutomation = new Set(
    [...edges.values()]
      .filter((e) => e.relation === "runs")
      .map((e) => e.target)
  );
  const unknown = new Set<string>();
  for (const a of answers)
    for (const n of a.nodes)
      if (n.type === "playbook" && n.startedBy === null) unknown.add(n.id);
  for (const [i, n] of kept.entries()) {
    if (n.type !== "playbook") continue;
    if (startedByAutomation.has(n.id))
      kept[i] = { ...n, startedBy: "automation" };
    else if (n.startedBy === "person" && (cut || unknown.has(n.id)))
      kept[i] = { ...n, startedBy: null };
  }
  const byPerson = new Set(
    kept
      .filter((n) => n.type === "playbook" && n.startedBy === "person")
      .map((n) => n.id)
  );
  for (const [id, e] of edges)
    if (
      e.source === ENGINE_MAP_PERSON_EVENT &&
      e.relation === "starts" &&
      !byPerson.has(e.target)
    )
      edges.delete(id);
  const fires = new Set([...edges.values()].map((e) => e.source));
  const merged = kept.filter((n) => n.type !== "event" || fires.has(n.id));
  kept.length = 0;
  kept.push(...merged);
  const ids = new Set(kept.map((n) => n.id));
  const edgeRows = [...edges.values()].filter(
    (e) => ids.has(e.source) && ids.has(e.target)
  );
  return {
    nodes: kept,
    edges: edgeRows.slice(0, ENGINE_MAP_MAX_EDGES),
    cut: cut || edgeRows.length > ENGINE_MAP_MAX_EDGES,
  };
}

// ── relations.from ──────────────────────────────────────────────────────────

/** The most edges one `relations.from` page carries (`relations.list`'s own cap). */
export const RELATIONS_FROM_PAGE_MAX = 500;

/** The most members one `relations.members` page carries (frame contract 70). */
export const RELATIONS_MEMBERS_PAGE_MAX = 100;

/** One link leaving one of the things asked: its id, both ends, its relation type. */
export interface RelationsFromEdge {
  id: string;
  source: string;
  target: string;
  relation: string;
}

/** The `relations.from` answer: one page of the links leaving the things asked. */
export interface RelationsFromAnswer {
  edges: RelationsFromEdge[];
  /** True when the page was full: a next page (`offset`) may hold more. */
  hasMore: boolean;
}

/**
 * A `relations.list` page read with `sourceIds` → the lean edges a graph
 * view's frame draws (frame contract 32): id, both ends and the relation type
 * only, never a relation's metadata or who wrote it. A row with no end (a
 * dependency edge with no entity on one side) is dropped; `hasMore` is true
 * when the page held `limit` rows. An answer without its list was not that
 * read: it throws, so the frame gets an error, never "no links".
 */
export function relationsFromAnswer(
  answer: unknown,
  limit: number
): RelationsFromAnswer {
  const rows = listOf(recordOf(answer).relations, "The links");
  const edges: RelationsFromEdge[] = [];
  for (const r of rows.slice(0, RELATIONS_FROM_PAGE_MAX).map(recordOf)) {
    const id = textOrNull(r.id, 100);
    const source = textOrNull(r.sourceEntityId, 64);
    const target = textOrNull(r.targetEntityId, 64);
    if (!id || !source || !target) continue;
    edges.push({
      id,
      source,
      target,
      relation: textOrNull(r.type, 100) ?? "related",
    });
  }
  return { edges, hasMore: rows.length >= limit };
}
