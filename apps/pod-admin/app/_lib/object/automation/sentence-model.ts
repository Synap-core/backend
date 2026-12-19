/**
 * An automation read as a sentence (When / If / Then) and the edits its
 * Overview makes in place (founder, 18 Dec 2026, decision proposal 010b4e32;
 * plan f051d7d0, option A).
 *
 * The sentence is a VIEW of the stored steps, never a second copy: every word
 * and every edit goes through `@synap-core/types/automations` (`sentenceFit`,
 * `flowToSentenceActions`, `toFlowDefinition(actions, base)`, `toBackendTrigger`,
 * `ruleWhenWords`, `ruleThenWords`, `cronWords`). This file only picks what
 * the page shows and builds the ONE update the governed door takes
 * (`automations.update`).
 *
 * Its Then is the whole graph, read-only, as an outline (`outline`): each
 * condition an "If" with its "Otherwise", each switch one line per case, each
 * followed by its steps one level in, as deep as the graph goes within a cap
 * (`OUTLINE_MAX_DEPTH`, `OUTLINE_MAX_LINES`). Past the cap, or for a step no
 * path from the trigger reaches, the page says so in ONE line with a door to
 * the map, never claims it. A step that starts a process names it, through the
 * shared THEN rule (`ruleThenWords`) fed the names the page read: a stored
 * label ("Run process") never stands in for the name. Only the steps that are
 * one straight line (`then`) are edited in place; a branch never is.
 *
 * Pure: no React, no tRPC.
 */
import {
  BOOKKEEPING_KEYS,
  SentenceFitError,
  buildCronExpression,
  cronWords,
  flowToSentenceActions,
  isSentenceCron,
  ruleThenWords,
  ruleWhenWords,
  sentenceFit,
  toBackendTrigger,
  toFlowDefinition,
  triggerToSentence,
  type CronFrequency,
  type RuleFlowDefinition,
  type SentenceAction,
  type SentenceTrigger,
} from "@synap-core/types/automations";
import { resolveStepFieldLabel } from "@synap-core/types/vocabulary";

/** What the page reads off the automation row (`automations.get`). */
export interface AutomationSentenceSource {
  triggerType: string;
  triggerConfig: Record<string, unknown> | null;
  flowDefinition: unknown;
  description?: string | null;
}

/** One text field of a Then step the sentence lets the person change. */
export interface ThenField {
  key: string;
  /** Through the vocabulary (`resolveStepFieldLabel`), never a label map. */
  label: string;
  value: string;
  /** A long value or one with line breaks: a text area. */
  multiline: boolean;
}

/** One Then step the sentence shows. */
export interface ThenLine {
  nodeId: string;
  words: string;
  fields: ThenField[];
}

/** The schedule a When can be changed to, as the cron sentence's fields. */
export interface ScheduleChoice {
  frequency: Exclude<CronFrequency, "custom">;
  /** "HH:mm", 24 h; ignored hourly. */
  time: string;
  /** 0 = Sunday … 6 = Saturday; weekly only. */
  days: number[];
  /** 1–28; monthly only. */
  dayOfMonth: number;
}

/**
 * Why part of the automation is only on the map: the outline stopped at its
 * cap (`deeper`), or a step no path from the trigger reaches (`steps`).
 */
export type SentencePartial = "deeper" | "steps";

/**
 * The names of the processes the steps start, as the page read them: one
 * batched read, never one per step. A failed read is not an empty one.
 */
export type ProcessNames =
  | { state: "loading" }
  | { state: "failed" }
  | { state: "ready"; byId: ReadonlyMap<string, string> };

/** The process a step starts, and whether its name could be read. */
export interface StepProcess {
  id: string | null;
  /** Its name; null when it is not known (see `state`). */
  name: string | null;
  /**
   * `named`: read; `gone`: the read went through and no process the reader
   * can open has this id; `unread`: the names read failed; `loading`.
   */
  state: "named" | "gone" | "unread" | "loading";
}

/** One line of the Then outline, `depth` levels in. */
export type OutlineLine =
  | {
      kind: "step";
      depth: number;
      nodeId: string;
      /** Through the one THEN rule; with a process, its verb and name. */
      words: string;
      process: StepProcess | null;
      /** The step as the sentence edits it; null when it is not editable. */
      edit: ThenLine | null;
    }
  /** A condition: "If <label>"; its yes steps follow one level in. */
  | { kind: "if"; depth: number; nodeId: string; label: string | null }
  /** The condition's no steps follow one level in. */
  | { kind: "otherwise"; depth: number; nodeId: string }
  /** A switch: what it looks at; its cases follow at the same level. */
  | { kind: "switch"; depth: number; nodeId: string; label: string | null }
  /** One case of a switch: "When <label>"; its steps follow one level in. */
  | { kind: "case"; depth: number; nodeId: string; label: string }
  /** An arm with no step. */
  | { kind: "nothing"; depth: number }
  /** A step reached again (two arms meet): drawn once, named here. */
  | { kind: "again"; depth: number; nodeId: string; words: string };

/** How many levels in the outline goes before the map takes over. */
export const OUTLINE_MAX_DEPTH = 6;
/** How many lines the outline draws before the map takes over. */
export const OUTLINE_MAX_LINES = 40;

export interface AutomationSentence {
  when: {
    words: string;
    /** The schedule, when the When is one the sentence can change. */
    schedule: ScheduleChoice | null;
  };
  /** The trigger's narrowing, in words; read-only in this slice. */
  onlyIf: string[];
  /** The Then steps the sentence edits in place, in line order. */
  then: ThenLine[];
  /** The whole Then, read-only, as the outline the page draws. */
  outline: OutlineLine[];
  /**
   * Set when the stored steps hold more than the sentence shows: the page
   * says so in ONE line with a door to the map, never hides it.
   */
  partial: SentencePartial | null;
  /** The steps are ONE line the sentence shows whole: a step may be removed. */
  canRemoveSteps: boolean;
  /** Every stored step as the sentence holds it (the marked ones included). */
  actions: SentenceAction[];
}

/** The frequencies a schedule offers, in the order a person reads them. */
export const SCHEDULE_FREQUENCIES = [
  "hourly",
  "daily",
  "weekdays",
  "weekly",
  "monthly",
] as const satisfies readonly Exclude<CronFrequency, "custom">[];

function flowOf(source: AutomationSentenceSource): RuleFlowDefinition {
  const flow = (source.flowDefinition ?? {}) as Partial<RuleFlowDefinition>;
  return {
    nodes: Array.isArray(flow.nodes) ? flow.nodes : [],
    edges: Array.isArray(flow.edges) ? flow.edges : [],
  };
}

function cronOf(config: Record<string, unknown>): string {
  const expr = config.expression ?? config.cron;
  return typeof expr === "string" ? expr : "";
}

function scheduleOf(
  triggerType: string,
  config: Record<string, unknown>
): ScheduleChoice | null {
  if (triggerType !== "cron") return null;
  const cron = cronOf(config);
  // A schedule the grammar cannot spell (every 15 minutes, a list of hours)
  // would be saved as a different one: it is shown, never offered to change.
  if (!cron || !isSentenceCron(cron)) return null;
  const read = triggerToSentence("cron", config);
  if (!read.cronFrequency || read.cronFrequency === "custom") return null;
  return {
    frequency: read.cronFrequency,
    time: read.cronTime ?? "09:00",
    days: read.cronDays ?? [1],
    dayOfMonth: read.cronDayOfMonth ?? 1,
  };
}

const BOOKKEEPING: ReadonlySet<string> = new Set(BOOKKEEPING_KEYS);

/**
 * A param that NAMES something (a kind's slug, a record's or a channel's id, a
 * type token) is a reference, not words: typing over it would point the step
 * elsewhere. It is changed on the map, never as text here.
 */
function isReference(key: string): boolean {
  return key === "type" || /(Id|Ids|Slug)$/.test(key);
}

/** The text fields of a step: its own string params, bookkeeping and references left out. */
function fieldsOf(action: SentenceAction): ThenField[] {
  const fields: ThenField[] = [];
  for (const [key, value] of Object.entries(action.config ?? {})) {
    if (BOOKKEEPING.has(key) || isReference(key) || typeof value !== "string")
      continue;
    fields.push({
      key,
      label: resolveStepFieldLabel(key),
      value,
      multiline: value.length > 60 || value.includes("\n"),
    });
  }
  return fields;
}

/** A raw token (`notification`, `entity_create`): a stored label that is not words. */
const MACHINE_TOKEN = /^[a-z][a-z0-9]*([_.:-][a-z0-9]+)*$/;

/**
 * A step's words: the one THEN wording rule (`ruleThenWords`), its stored
 * label as the prose only when the label is words (a step written by the
 * sentence is labelled with its raw output type), and the title it gives
 * what it makes, when it gives one ("Notification “Your morning digest”").
 */
function thenWordsOf(
  node: { type: string; data: Record<string, unknown> },
  names: ReadonlyMap<string, string> = NO_NAMES
): { text: string; playbookId: string | null; isPlaybook: boolean } {
  const label =
    typeof node.data?.label === "string" ? node.data.label.trim() : "";
  const words = ruleThenWords(
    { nodes: [node] },
    names,
    label && !MACHINE_TOKEN.test(label) ? label : null
  );
  if (words.kind === "playbook") {
    return {
      text: words.text,
      playbookId: words.playbookId,
      isPlaybook: true,
    };
  }
  const config = node.data?.config;
  const title =
    config && typeof config === "object" && !Array.isArray(config)
      ? (config as Record<string, unknown>).title
      : undefined;
  return {
    text:
      words.kind === "other" && typeof title === "string" && title.trim()
        ? `${words.text} “${title.trim()}”`
        : words.text,
    playbookId: null,
    isPlaybook: false,
  };
}

const NO_NAMES: ReadonlyMap<string, string> = new Map();

/**
 * A step's words and the process it starts. The shared rule names the process
 * only from `names` or a name stored on the step, never from its label.
 */
function stepOf(
  node: { type: string; data: Record<string, unknown> },
  names: ProcessNames
): { words: string; process: StepProcess | null } {
  const byId = names.state === "ready" ? names.byId : NO_NAMES;
  const words = thenWordsOf(node, byId);
  if (!words.isPlaybook) return { words: words.text, process: null };
  const id = words.playbookId;
  const name = id ? (byId.get(id) ?? null) : null;
  const stored =
    typeof node.data?.playbookName === "string" && node.data.playbookName.trim()
      ? node.data.playbookName.trim()
      : null;
  const state: StepProcess["state"] =
    name || (!id && stored)
      ? "named"
      : names.state === "ready"
        ? "gone"
        : names.state === "failed"
          ? "unread"
          : "loading";
  if (state === "named") {
    return {
      words: words.text,
      process: { id, name: name ?? stored, state },
    };
  }
  // Not named: the rule's verb alone ("Run"), never a name stored on the step
  // that the read did not confirm.
  const verb = ruleThenWords(
    { nodes: [{ ...node, data: { ...node.data, playbookName: null } }] },
    NO_NAMES
  ).text;
  return { words: verb, process: { id, name: null, state } };
}

/** The label a condition or a switch carries, as words, or null. */
function labelOf(data: Record<string, unknown> | undefined): string | null {
  const label = typeof data?.label === "string" ? data.label.trim() : "";
  return label && !MACHINE_TOKEN.test(label) ? label : null;
}

/** A switch's cases as stored: a value and, when given, its label. */
function casesOf(
  data: Record<string, unknown> | undefined
): { value: string; label: string }[] {
  const raw = Array.isArray(data?.cases) ? (data!.cases as unknown[]) : [];
  const out: { value: string; label: string }[] = [];
  for (const c of raw) {
    if (!c || typeof c !== "object") continue;
    const { value, label } = c as { value?: unknown; label?: unknown };
    if (typeof value !== "string") continue;
    out.push({
      value,
      label:
        typeof label === "string" && label.trim() ? label.trim() : `“${value}”`,
    });
  }
  return out;
}

/**
 * The Then as an outline: a walk from the trigger along the stored edges, the
 * way the executor takes them (a condition leaves on `yes` / `no`, a switch on
 * its case's value, any other exit always). A step two arms reach is drawn
 * once, then named where it is reached again. Read-only: nothing here writes.
 */
function outlineOf(
  flow: RuleFlowDefinition,
  names: ProcessNames,
  editable: ReadonlyMap<string, ThenLine>
): { lines: OutlineLine[]; cut: boolean; unreached: boolean } {
  const byId = new Map(flow.nodes.map((n) => [n.id, n]));
  const outgoing = new Map<string, RuleFlowDefinition["edges"]>();
  const incoming = new Set<string>();
  for (const edge of flow.edges) {
    if (!byId.has(edge.source) || !byId.has(edge.target)) continue;
    outgoing.set(edge.source, [...(outgoing.get(edge.source) ?? []), edge]);
    incoming.add(edge.target);
  }
  const lines: OutlineLine[] = [];
  const drawn = new Set<string>();
  let cut = false;

  const room = (depth: number) => {
    if (depth > OUTLINE_MAX_DEPTH || lines.length >= OUTLINE_MAX_LINES) {
      cut = true;
      return false;
    }
    return true;
  };

  const walk = (nodeId: string, depth: number): void => {
    const node = byId.get(nodeId);
    if (!node || !room(depth)) return;
    const data = (node.data ?? {}) as Record<string, unknown>;
    if (drawn.has(nodeId)) {
      lines.push({
        kind: "again",
        depth,
        nodeId,
        words:
          node.type === "condition" || node.type === "switch"
            ? (labelOf(data) ?? stepOf(node, names).words)
            : stepOf(node, names).words,
      });
      return;
    }
    drawn.add(nodeId);
    const outs = outgoing.get(nodeId) ?? [];
    const arm = (edges: typeof outs, at: number) => {
      if (edges.length === 0) {
        if (room(at)) lines.push({ kind: "nothing", depth: at });
        return;
      }
      for (const edge of edges) walk(edge.target, at);
    };

    if (node.type === "condition") {
      lines.push({ kind: "if", depth, nodeId, label: labelOf(data) });
      arm(
        outs.filter((e) => e.sourceHandle === "yes"),
        depth + 1
      );
      const no = outs.filter((e) => e.sourceHandle === "no");
      if (no.length > 0 && room(depth)) {
        lines.push({ kind: "otherwise", depth, nodeId });
        arm(no, depth + 1);
      }
      // An exit with no arm runs either way: it goes on at this level.
      for (const edge of outs) {
        if (edge.sourceHandle !== "yes" && edge.sourceHandle !== "no")
          walk(edge.target, depth);
      }
      return;
    }

    if (node.type === "switch") {
      lines.push({ kind: "switch", depth, nodeId, label: labelOf(data) });
      const cases = casesOf(data);
      const values = new Set(cases.map((c) => c.value));
      for (const c of cases) {
        const edges = outs.filter((e) => e.sourceHandle === c.value);
        // A case with no step does nothing: it is not a line.
        if (edges.length === 0 || !room(depth)) continue;
        lines.push({ kind: "case", depth, nodeId, label: c.label });
        arm(edges, depth + 1);
      }
      for (const edge of outs) {
        if (!edge.sourceHandle || !values.has(edge.sourceHandle))
          walk(edge.target, depth);
      }
      return;
    }

    const step = stepOf(node, names);
    lines.push({
      kind: "step",
      depth,
      nodeId,
      words: step.words,
      process: step.process,
      edit: editable.get(nodeId) ?? null,
    });
    for (const edge of outs) walk(edge.target, depth);
  };

  const triggers = flow.nodes.filter((n) => n.type === "trigger");
  const roots =
    triggers.length > 0
      ? triggers.flatMap((t) => (outgoing.get(t.id) ?? []).map((e) => e.target))
      : flow.nodes.filter((n) => !incoming.has(n.id)).map((n) => n.id);
  for (const t of triggers) drawn.add(t.id);
  for (const root of roots) walk(root, 0);

  const unreached = flow.nodes.some((n) => !drawn.has(n.id));
  return { lines, cut, unreached };
}

/** The automation as the sentence shows it. */
export function readAutomationSentence(
  source: AutomationSentenceSource,
  names: ProcessNames = { state: "loading" }
): AutomationSentence {
  const config = source.triggerConfig ?? {};
  const flow = flowOf(source);
  const fit = sentenceFit(flow, source.triggerType);
  const when = ruleWhenWords(source.triggerType, config, source.description);
  const actions = flowToSentenceActions(flow);
  const byId = new Map(flow.nodes.map((n) => [n.id, n]));
  const then: ThenLine[] = [];
  for (const action of actions) {
    if (action.beyond || !action.nodeId) continue;
    const node = byId.get(action.nodeId);
    if (!node) continue;
    then.push({
      nodeId: action.nodeId,
      words: stepOf(node, names).words,
      fields: fieldsOf(action),
    });
  }
  const outline = outlineOf(
    flow,
    names,
    new Map(then.map((line) => [line.nodeId, line]))
  );
  return {
    when: {
      words: when.text,
      schedule: scheduleOf(source.triggerType, config),
    },
    onlyIf: when.onlyIf,
    then,
    outline: outline.lines,
    partial: outline.cut ? "deeper" : outline.unreached ? "steps" : null,
    canRemoveSteps: fit.stepsFit,
    actions,
  };
}

/** A schedule's words, through the one schedule wording (`cronWords`). */
export function scheduleWords(
  choice: ScheduleChoice,
  timezone?: string | null
): string {
  const expr = buildCronExpression(scheduleTrigger(choice));
  return cronWords(expr, timezone) ?? expr;
}

function scheduleTrigger(
  choice: ScheduleChoice,
  timezone?: string
): SentenceTrigger {
  return {
    triggerType: "cron",
    cronFrequency: choice.frequency,
    cronTime: choice.time,
    cronDays: [...choice.days].sort((a, b) => a - b),
    cronDayOfMonth: choice.dayOfMonth,
    ...(timezone ? { cronTimezone: timezone } : {}),
  };
}

/** Is this schedule complete (a time, at least one day for a weekly one)? */
export function scheduleIsValid(choice: ScheduleChoice): boolean {
  if (choice.frequency === "hourly") return true;
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(choice.time)) return false;
  if (choice.frequency === "weekly" && choice.days.length === 0) return false;
  if (
    choice.frequency === "monthly" &&
    !(choice.dayOfMonth >= 1 && choice.dayOfMonth <= 28)
  )
    return false;
  return true;
}

/** The actions with one step's text field set. */
export function withField(
  actions: SentenceAction[],
  nodeId: string,
  key: string,
  value: string
): SentenceAction[] {
  return actions.map((a) =>
    a.nodeId === nodeId && !a.beyond
      ? { ...a, config: { ...a.config, [key]: value } }
      : a
  );
}

/** The actions without one step (only when `canRemoveSteps`). */
export function withoutStep(
  actions: SentenceAction[],
  nodeId: string
): SentenceAction[] {
  return actions.filter((a) => a.nodeId !== nodeId);
}

/** What one save changes: the input `automations.update` takes, or why not. */
export type SentenceSave =
  | {
      ok: true;
      input: {
        id: string;
        triggerType?: "cron";
        triggerConfig?: Record<string, unknown>;
        flowDefinition?: RuleFlowDefinition;
      };
    }
  | { ok: false; reason: "unchanged" | "not_a_sentence_edit"; detail?: string };

/** A new schedule, saved over the stored trigger (its other keys kept). */
export function scheduleSave(
  id: string,
  source: AutomationSentenceSource,
  choice: ScheduleChoice
): SentenceSave {
  const stored = source.triggerConfig ?? {};
  const timezone =
    typeof stored.timezone === "string" && stored.timezone
      ? stored.timezone
      : undefined;
  const next = toBackendTrigger(scheduleTrigger(choice, timezone), []);
  const triggerConfig: Record<string, unknown> = {
    ...stored,
    ...next.triggerConfig,
  };
  // No zone stored: the row keeps its owner's zone (the door stamps it).
  if (!timezone) delete triggerConfig.timezone;
  if (cronOf(triggerConfig) === cronOf(stored)) {
    return { ok: false, reason: "unchanged" };
  }
  return { ok: true, input: { id, triggerType: "cron", triggerConfig } };
}

/** The sentence's steps saved over the stored ones (the one Then writer). */
export function stepsSave(
  id: string,
  source: AutomationSentenceSource,
  actions: SentenceAction[]
): SentenceSave {
  const base = flowOf(source);
  let flowDefinition: RuleFlowDefinition;
  try {
    flowDefinition = toFlowDefinition(actions, base);
  } catch (error) {
    if (error instanceof SentenceFitError) {
      return {
        ok: false,
        reason: "not_a_sentence_edit",
        detail: error.message,
      };
    }
    throw error;
  }
  // Keep whatever else the stored flow carries (a precondition) beside its steps.
  const stored = (source.flowDefinition ?? {}) as Record<string, unknown>;
  const merged = { ...stored, ...flowDefinition } as RuleFlowDefinition;
  if (JSON.stringify(merged) === JSON.stringify(stored)) {
    return { ok: false, reason: "unchanged" };
  }
  return { ok: true, input: { id, flowDefinition: merged } };
}
