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
 * (`automations.update`). A step the sentence cannot show is never claimed: the
 * page shows the part that fits and ONE line that says the rest is on the map.
 *
 * Pure: no React, no tRPC.
 */
import {
  BOOKKEEPING_KEYS,
  SentenceFitError,
  buildCronExpression,
  buildEventPattern,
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

/** The event a When listens to, as the trigger catalog names one. */
export interface EventChoice {
  pattern: string;
  /** The kind (or role) it is narrowed to, or null. */
  profileSlug: string | null;
}

/** The least of a trigger catalog option (`automations.availableTriggerEvents`). */
export interface EventOptionLike {
  pattern: string;
  label: string;
  profileSlug?: string | null;
}

/** One key per catalog option: the same event exists once per kind. */
export function eventOptionKey(o: {
  pattern: string;
  profileSlug?: string | null;
}): string {
  return `${o.pattern}|${o.profileSlug ?? ""}`;
}

/**
 * The catalog option as the rule grammar's WHEN, or null when the grammar
 * cannot spell it back (an observation like `dev.commit`, a pattern whose
 * phase is not `completed`): such an option would be saved as a different
 * event, so it is never offered.
 */
export function eventTrigger(o: {
  pattern: string;
  profileSlug?: string | null;
}): SentenceTrigger | null {
  const trigger = triggerToSentence("event", {
    eventPattern: o.pattern,
    ...(o.profileSlug ? { profileSlug: o.profileSlug } : {}),
  });
  return buildEventPattern(trigger) === o.pattern ? trigger : null;
}

/** Why part of the automation is only on the map. */
export type SentencePartial = "branches" | "steps";

export interface AutomationSentence {
  when: {
    words: string;
    /** The schedule, when the When is one the sentence can change. */
    schedule: ScheduleChoice | null;
    /** The event, when the When is one the sentence can change. */
    event: EventChoice | null;
  };
  /** The trigger's narrowing, in words; read-only in this slice. */
  onlyIf: string[];
  /** The Then steps the sentence shows, in line order. */
  then: ThenLine[];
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

function eventOf(
  triggerType: string,
  config: Record<string, unknown>
): EventChoice | null {
  if (triggerType !== "event") return null;
  const pattern = config.eventPattern;
  if (typeof pattern !== "string" || pattern === "") return null;
  const filters = (config.filters ?? {}) as Record<string, unknown>;
  const slug = config.profileSlug ?? filters.profileSlug;
  // A kind named any other way (a list, an operator) is not one catalog
  // option: shown, never offered to change.
  if (slug !== undefined && typeof slug !== "string") return null;
  const choice = { pattern, profileSlug: slug || null };
  return eventTrigger(choice) ? choice : null;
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

/** A step's words: the one THEN wording rule, its stored label as the prose. */
function thenWordsOf(node: {
  type: string;
  data: Record<string, unknown>;
}): string {
  const label =
    typeof node.data?.label === "string" ? node.data.label.trim() : "";
  return ruleThenWords({ nodes: [node] }, new Map(), label || null).text;
}

/** The automation as the sentence shows it. */
export function readAutomationSentence(
  source: AutomationSentenceSource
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
      words: thenWordsOf(node),
      fields: fieldsOf(action),
    });
  }
  const branched = fit.beyond.some(
    (s) => s.reason === "branch" || s.reason === "join"
  );
  return {
    when: {
      words: when.text,
      schedule: scheduleOf(source.triggerType, config),
      event: eventOf(source.triggerType, config),
    },
    onlyIf: when.onlyIf,
    then,
    partial: fit.beyond.length === 0 ? null : branched ? "branches" : "steps",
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
        triggerType?: "cron" | "event";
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

/**
 * Another event, saved as the When: the catalog option through the rule
 * grammar (`triggerToSentence` → `toBackendTrigger`), as the text door builds
 * one. Its "If" conditions were written for the old event, so they are not
 * carried over (the editor says so before Save).
 */
export function eventSave(
  id: string,
  source: AutomationSentenceSource,
  option: EventOptionLike
): SentenceSave {
  const current = eventOf(source.triggerType, source.triggerConfig ?? {});
  if (current && eventOptionKey(current) === eventOptionKey(option)) {
    return { ok: false, reason: "unchanged" };
  }
  const trigger = eventTrigger(option);
  if (!trigger) return { ok: false, reason: "not_a_sentence_edit" };
  const next = toBackendTrigger(trigger, []);
  return {
    ok: true,
    input: { id, triggerType: "event", triggerConfig: next.triggerConfig },
  };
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
