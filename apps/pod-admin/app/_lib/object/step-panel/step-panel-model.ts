/**
 * The step panel's model (founder, 9 Dec 2026: "when I click on a step on
 * the map, it don't open a sidebar"): ONE step of the object its page draws,
 * read from the page's own query. Pure: the views and tests drive it.
 *
 * The flow frame says only WHICH step (`MapSelection` `step`: a process's
 * stage `key`, an automation's flow node `id`); everything shown comes from
 * what the page already read (`playbooks.process`, `automations.get`). The
 * one field that read does not carry, what a process step MAKES (a stage's
 * `expectedOutputs`), is read from `playbooks.get` through the frame's own
 * lean shape (`playbookGetAnswer`), only while a step is selected.
 *
 * A selection that names no step of this object (another type, a key the
 * read does not hold) is no panel: `null`, never a step drawn from nothing.
 */

import {
  playbookGetAnswer,
  type MapSelection,
} from "@synap-core/types/cell-bridge";
import type { ProcessRead, ProcessStep } from "@synap-core/types/processes";
import { actionPhrase } from "@synap-core/types/automations";
import { humanizeToken } from "@synap-core/types/vocabulary";
import { isSpaceWriteRole } from "@synap-core/types/workspaces";
import { needEntryLabel } from "../../../(admin)/processes/_lib/process-page";
import { BESIDE_PARAM } from "../../beside/beside-model";

/** The step a selection names inside its page's object, or null. */
export function selectedStepKey(selection: MapSelection | null): string | null {
  return selection && selection.type === "step" ? selection.id : null;
}

/**
 * Whether selecting `next` must first close the object open beside the page
 * (`search`: the page's address query): the step panel and the beside panel
 * are both the page's ONE side, so a step selected while an object is open
 * beside takes its place. Clearing a step closes nothing.
 */
export function stepClosesBeside(
  next: MapSelection | null,
  search: string
): boolean {
  return (
    selectedStepKey(next) !== null &&
    new URLSearchParams(search).has(BESIDE_PARAM)
  );
}

export interface ProcessStepDetail {
  step: ProcessStep;
  /** Its place among the process's steps, from 1. */
  index: number;
  total: number;
  /** What it uses (its tools, then its own requires), in a person's words. */
  uses: Array<{ key: string; label: string; command: boolean }>;
  /** The status entering it moves the subject to, in the kind's words. */
  movesTo: string | null;
  /** The status its approved work reaches. */
  onceApproved: string | null;
}

/** One step of a process, from its one read. */
export function processStepDetail(
  read: Pick<ProcessRead, "steps" | "moves">,
  selection: MapSelection | null
): ProcessStepDetail | null {
  const key = selectedStepKey(selection);
  if (key === null) return null;
  const at = read.steps.findIndex((s) => s.key === key);
  if (at < 0) return null;
  const step = read.steps[at]!;
  // The kind's own word for a status; a status the lifecycle read does not
  // name (or a failed lifecycle read) humanizes, never leaks a token.
  const statusWords = (status: string | null): string | null =>
    status === null
      ? null
      : (read.moves?.states.find((s) => s.key === status)?.label ??
        humanizeToken(status));
  return {
    step,
    index: at + 1,
    total: read.steps.length,
    uses: [...step.tools, ...step.requires].map((slug) => ({
      key: slug,
      ...needEntryLabel(slug),
    })),
    movesTo: statusWords(step.subjectStatus),
    onceApproved: statusWords(step.onApproved),
  };
}

/** What a step makes: out, failed, or its outputs (none is a fact: omit). */
export type StepMakes =
  | { state: "loading" }
  | { state: "failed" }
  | {
      state: "ready";
      outputs: Array<{ key: string; label: string; kind: string | null }>;
    };

/**
 * What the step `stepKey` makes, from a `playbooks.get` read. A failed read,
 * or an answer that is not a playbook, is `failed` (never "makes nothing").
 */
export function stepMakesOf(
  read: { data: unknown; isError: boolean },
  stepKey: string
): StepMakes {
  if (read.isError) return { state: "failed" };
  if (read.data === undefined) return { state: "loading" };
  let playbook: ReturnType<typeof playbookGetAnswer>;
  try {
    playbook = playbookGetAnswer(read.data);
  } catch {
    return { state: "failed" };
  }
  const stage = playbook.stages.find((s) => s.key === stepKey);
  return {
    state: "ready",
    outputs: (stage?.expectedOutputs ?? []).map((o, i) => ({
      key: o.key ?? `${i}:${o.label}`,
      label: o.label,
      // "output" is the read's word for "no kind said": nothing to add.
      kind: o.kind === "output" ? null : humanizeToken(o.kind),
    })),
  };
}

/**
 * What one field of an automation step holds, ready to draw. `hidden` is a
 * value that is set and never drawn (a secret); a row whose `value` is null
 * is the same inside a group.
 */
export type StepFactValue =
  | { kind: "text"; text: string; mono: boolean }
  | {
      kind: "rows";
      rows: Array<{ key: string; label: string; value: string | null }>;
    }
  | { kind: "list"; items: string[] }
  | { kind: "hidden" }
  | {
      kind: "door";
      object: "playbook" | "automation";
      id: string;
      /** Its name as the flow stored it; null: the flow holds only the id. */
      name: string | null;
    };

/** One labelled field of a step; `field` is its vocabulary key (`stepField.*`). */
export interface StepFact {
  field: string;
  value: StepFactValue;
}

export interface AutomationStepDetail {
  id: string;
  /** Its label as the flow draws it (`data.label`, else its kind's word). */
  title: string;
  /** Its kind, in words ("Switch", "Condition"). */
  kind: string;
  /**
   * Its place among the automation's steps, from 1, in stored order; null
   * for what starts it (a trigger is not counted as a step).
   */
  index: number | null;
  total: number;
  /** What it looks at (`data.expression`). */
  looksAt: string | null;
  /** Its branches (`data.cases`). */
  branches: Array<{ value: string; label: string }>;
  /**
   * What it does: every other field its node holds (founder, 14 Dec 2026:
   * "the sidebar opening don't render any data"), in the node kind's order,
   * then whatever else it holds. A kind this page does not know still shows
   * its data; a secret is named and never drawn.
   */
  facts: StepFact[];
}

type Row = Record<string, unknown>;
const isRow = (v: unknown): v is Row =>
  !!v && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v.trim() : null;

/** What stands where a secret sits inside a value drawn as one text. */
export const HIDDEN_MARK = "•••";

/**
 * A field that holds a secret by its NAME: its value is never drawn, whatever
 * it is (a literal, a template naming a secret). A connection id is a
 * `secrets` row id: named, not drawn.
 */
const SECRET_KEY =
  /secret|token|passw(or)?d|authori[sz]ation|api[-_ ]?key|credential|cookie|bearer|signature|private[-_ ]?key|^connection(id)?$/i;
/** A value that IS a secret whatever its field is called. */
const SECRET_VALUE =
  /^(bearer|basic)\s+[\w.~+/=-]{12,}$|\b(sk|pk|rk)[-_][\w-]{16,}|\b(ghp|gho|ghs|ghu|github_pat|glpat)[-_][\w-]{16,}|\bxox[abprs]-[\w-]{10,}|\bAKIA[0-9A-Z]{16}\b/i;

export function isSecretField(key: string): boolean {
  return SECRET_KEY.test(key);
}
const isSecretValue = (v: unknown): boolean =>
  typeof v === "string" && SECRET_VALUE.test(v.trim());
/**
 * Whether `value` under `key` is never drawn. A number or a yes/no is a
 * setting whatever its field is called (`maxTokens: 2000`), never a secret.
 */
const isSecret = (key: string, value: unknown): boolean =>
  isSecretValue(value) ||
  (isSecretField(key) &&
    typeof value !== "number" &&
    typeof value !== "boolean");

/** A URL without what it may carry of a secret (its sign-in part, secret query values). */
function safeUrl(url: string): string {
  return url
    .replace(/(\/\/)[^/@\s]+@/, `$1${HIDDEN_MARK}@`)
    .replace(/([?&]([^=&#\s]+)=)([^&#\s]*)/g, (all, lead, key, value) =>
      isSecret(String(key), decodeSafe(String(value)))
        ? `${lead}${HIDDEN_MARK}`
        : all
    );
}
function decodeSafe(v: string): string {
  try {
    return decodeURIComponent(v);
  } catch {
    return v;
  }
}

const isScalar = (v: unknown): v is string | number | boolean =>
  typeof v === "string" || typeof v === "number" || typeof v === "boolean";
const isEmpty = (v: unknown): boolean =>
  v === null ||
  v === undefined ||
  (typeof v === "string" && !v.trim()) ||
  (Array.isArray(v) && v.length === 0) ||
  (isRow(v) && Object.keys(v).length === 0);

/** A token, a path or a template reads as code; a sentence as words. */
const isCode = (s: string): boolean => s.includes("{{") || !/\s/.test(s);

/** A value as one text with every secret inside it replaced by the mark. */
function redacted(value: unknown, key: string): unknown {
  if (isEmpty(value)) return value;
  if (isSecret(key, value)) return HIDDEN_MARK;
  if (Array.isArray(value)) return value.map((v) => redacted(v, key));
  if (isRow(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, redacted(v, k)])
    );
  }
  return value;
}

/** One field's value, or null when it holds nothing to say. */
function factValue(
  key: string,
  value: unknown,
  opts: { hideValues?: boolean } = {}
): StepFactValue | null {
  if (isEmpty(value)) return null;
  if (isSecret(key, value)) return { kind: "hidden" };
  if (typeof value === "string") {
    const said = key === "url" ? safeUrl(value.trim()) : value.trim();
    return { kind: "text", text: said, mono: isCode(said) };
  }
  if (isScalar(value)) {
    return { kind: "text", text: String(value), mono: true };
  }
  if (Array.isArray(value) && value.every(isScalar)) {
    return {
      kind: "list",
      items: value.map((v) => (isSecretValue(v) ? HIDDEN_MARK : String(v))),
    };
  }
  if (
    isRow(value) &&
    Object.values(value).every((v) => isScalar(v) || v === null)
  ) {
    return {
      kind: "rows",
      rows: Object.entries(value).map(([k, v]) => ({
        key: k,
        // A header's name is itself; a property or a parameter is a token.
        label: opts.hideValues ? k : humanizeToken(k),
        value:
          opts.hideValues || isSecret(k, v)
            ? null
            : v === null
              ? ""
              : String(v),
      })),
    };
  }
  // A shape this page does not know (a nested list, a mixed object): its
  // data as stored, secrets replaced, rather than nothing.
  return {
    kind: "text",
    text: JSON.stringify(redacted(value, key), null, 2),
    mono: true,
  };
}

/** A guard's checks, each as the sentence it gives when it stops the run. */
function guardChecks(checks: unknown): StepFactValue | null {
  if (!Array.isArray(checks)) return factValue("checks", checks);
  const items = checks.filter(isRow).flatMap((c) => {
    const said = text(c.message) ?? text(c.path);
    return said === null ? [] : [said];
  });
  return items.length > 0 ? { kind: "list", items } : null;
}

/**
 * The fields of a node drawn elsewhere (its head, "Looks at", "Branches"),
 * the names a door or a title already says, and what is no fact of the step.
 */
const NOT_A_FACT = new Set([
  "label",
  "expression",
  "cases",
  "playbookName",
  "automationName",
  "skillTitle",
  "verbLabel",
  "commandTitle",
  "promptOverride",
  "granted",
]);

/** A field another fact already says: held so the walk does not add it. */
const SAID: StepFactValue = { kind: "hidden" };

/** The order a kind's fields read in; a field not named comes after, as stored. */
const FIELD_ORDER: Readonly<Record<string, readonly string[]>> = {
  command: ["prompt", "inputMapping"],
  delay: ["duration"],
  output: [
    "outputType",
    "profileSlug",
    "entityId",
    "title",
    "dedupeBy",
    "properties",
  ],
  query: ["profileSlug", "filter", "limit"],
  select: ["when", "ifTrue", "ifFalse"],
  guard: ["checks"],
  fetch: ["method", "url", "headers", "body"],
  capability: ["verbId", "inputMapping"],
  skill: ["skillId", "inputMapping"],
  playbook_run: ["playbookId", "mode", "paramsMapping", "goalOverride"],
  sub_automation: ["automationId", "payloadMapping"],
};

/**
 * What a node does, from its `data`: the fields of its kind first, then
 * every other field it holds, each labelled by its key.
 */
export function automationStepFacts(type: string, data: Row): StepFact[] {
  const fields = new Map<string, StepFactValue>();
  const put = (field: string, value: StepFactValue | null) => {
    if (value && !fields.has(field)) fields.set(field, value);
  };
  // A write's settings live one level down (`config`): they are its fields.
  const config = type === "output" && isRow(data.config) ? data.config : null;
  const held: Row = config ? { ...data, ...config } : data;

  if (type === "output") {
    const outputType = text(data.outputType);
    if (outputType) {
      // "Create a change", "Update a record": the rule sentence's own words.
      const slug = text(held.profileSlug);
      const said =
        outputType === "entity_create"
          ? actionPhrase("create", slug)
          : outputType === "entity_update"
            ? actionPhrase("update", null)
            : humanizeToken(outputType);
      put("outputType", { kind: "text", text: said, mono: false });
      // The kind is in the sentence: not said twice.
      if (outputType === "entity_create" && slug)
        fields.set("profileSlug", SAID);
    }
  }
  if (type === "command") {
    put(
      "prompt",
      factValue("prompt", text(data.promptOverride) ?? text(data.commandTitle))
    );
  }
  if (type === "capability") {
    const verb = text(data.verbLabel) ?? text(data.verbId);
    if (verb)
      put("verbId", { kind: "text", text: verb, mono: !data.verbLabel });
  }
  if (type === "skill") {
    const skill = text(data.skillTitle) ?? text(data.skillId);
    if (skill) {
      put("skillId", { kind: "text", text: skill, mono: !data.skillTitle });
    }
  }
  for (const [field, object, nameKey] of [
    ["playbookId", "playbook", "playbookName"],
    ["automationId", "automation", "automationName"],
  ] as const) {
    const id = text(held[field]);
    const name = text(held[nameKey]);
    if (id) put(field, { kind: "door", object, id, name });
    else if (name) put(field, { kind: "text", text: name, mono: false });
  }
  if (type === "guard") put("checks", guardChecks(data.checks));
  // A header's value is a credential more often than not: names only.
  if (isRow(held.headers)) {
    put("headers", factValue("headers", held.headers, { hideValues: true }));
  }

  for (const [key, value] of Object.entries(held)) {
    if (NOT_A_FACT.has(key) || (config && key === "config")) continue;
    put(key, factValue(key, value));
  }

  const order = FIELD_ORDER[type] ?? [];
  const rank = (field: string) => {
    const at = order.indexOf(field);
    return at < 0 ? order.length : at;
  };
  return [...fields.entries()]
    .filter(([, value]) => value !== SAID)
    .map(([field, value], i) => ({ field, value, i }))
    .sort((a, b) => rank(a.field) - rank(b.field) || a.i - b.i)
    .map(({ field, value }) => ({ field, value }));
}

/** One node of an automation's flow (`automations.get` `flowDefinition`). */
export function automationStepDetail(
  flowDefinition: unknown,
  selection: MapSelection | null
): AutomationStepDetail | null {
  const id = selectedStepKey(selection);
  if (id === null || !isRow(flowDefinition)) return null;
  const nodes = (
    Array.isArray(flowDefinition.nodes) ? flowDefinition.nodes : []
  ).filter((n): n is Row => isRow(n) && typeof n.id === "string");
  const node = nodes.find((n) => n.id === id);
  if (!node) return null;
  const type = text(node.type) ?? "command";
  const data = isRow(node.data) ? node.data : {};
  const steps = nodes.filter((n) => n.type !== "trigger");
  const at = steps.indexOf(node);
  return {
    id,
    // The flow's own order of names (`fromAutomation` `labelOf`).
    title:
      text(data.label) ??
      text(data.playbookName) ??
      text(data.name) ??
      humanizeToken(type),
    kind: humanizeToken(type),
    index: at < 0 ? null : at + 1,
    total: steps.length,
    looksAt: text(data.expression),
    branches: (Array.isArray(data.cases) ? data.cases : [])
      .filter(isRow)
      .flatMap((c) => {
        const value = text(c.value);
        return value === null ? [] : [{ value, label: text(c.label) ?? value }];
      }),
    facts: automationStepFacts(type, data),
  };
}

// ── Editing a process step (the approved mockup's states 3 and 4) ──────────

/** What the person may change of a step in the panel: its name, its instruction. */
export interface StepEdit {
  name: string;
  goal: string;
}

/** The form a step opens on. */
export function stepEditOf(step: Pick<ProcessStep, "name" | "goal">): StepEdit {
  return { name: step.name, goal: step.goal ?? "" };
}

/** Whether the form holds a change worth saving (a name is required). */
export function stepEditSavable(
  step: Pick<ProcessStep, "name" | "goal">,
  edit: StepEdit
): boolean {
  const name = edit.name.trim();
  return (
    name.length > 0 &&
    (name !== step.name.trim() || edit.goal.trim() !== (step.goal ?? "").trim())
  );
}

/**
 * What a save stands on: the stored stages as `playbooks.get` returned them
 * (whole and raw: `playbooks.update` `stages` REPLACES the list, so nothing
 * of a stage may be dropped on the way) and the definition version they were
 * read at (the door's compare-and-set, `expectedVersion`).
 */
export type StepEditSource =
  | { state: "loading" }
  | { state: "failed" }
  | { state: "ready"; stages: Row[]; version: number };

export function stepEditSourceOf(read: {
  data: unknown;
  isError: boolean;
}): StepEditSource {
  if (read.isError) return { state: "failed" };
  if (read.data === undefined) return { state: "loading" };
  const row = read.data;
  if (
    !isRow(row) ||
    !Array.isArray(row.stages) ||
    !row.stages.every(isRow) ||
    typeof row.version !== "number"
  ) {
    return { state: "failed" };
  }
  return { state: "ready", stages: row.stages, version: row.version };
}

/**
 * The `playbooks.update` input of one step's edit: the WHOLE stored list with
 * this one stage's `name` and `goal` changed (an emptied instruction removes
 * the key), every other stage and every other field as stored, under the
 * version it was read at. Null when the stored list no longer holds the step.
 */
export function stepEditInput(
  playbookId: string,
  source: { stages: Row[]; version: number },
  stepKey: string,
  edit: StepEdit
): { id: string; expectedVersion: number; stages: Row[] } | null {
  if (!source.stages.some((s) => s.key === stepKey)) return null;
  const goal = edit.goal.trim();
  return {
    id: playbookId,
    expectedVersion: source.version,
    stages: source.stages.map((stage) => {
      if (stage.key !== stepKey) return stage;
      const { goal: _stored, ...rest } = stage;
      return { ...rest, name: edit.name.trim(), ...(goal ? { goal } : {}) };
    }),
  };
}

/** How a save ended. `proposed` is a success: the change waits for approval. */
export type StepSaveOutcome =
  | { state: "saved" }
  | { state: "proposed"; proposalId: string }
  | { state: "conflict" }
  | { state: "refused" }
  | { state: "signed-out" }
  | { state: "failed"; detail: string | null };

/** The door's answer, read: applied, or sent for review. */
export function stepSaveAnswer(out: unknown): StepSaveOutcome {
  if (isRow(out) && out.status === "proposed" && text(out.proposalId)) {
    return { state: "proposed", proposalId: text(out.proposalId)! };
  }
  if (isRow(out) && out.status === "updated") return { state: "saved" };
  // An answer this page does not know is never shown as saved.
  return { state: "failed", detail: null };
}

/** The door's refusal, read: a conflict and a refusal are said as what they are. */
export function stepSaveFailure(err: unknown): StepSaveOutcome {
  const code = isRow(err) && isRow(err.data) ? text(err.data.code) : null;
  if (code === "CONFLICT") return { state: "conflict" };
  if (code === "FORBIDDEN") return { state: "refused" };
  if (code === "UNAUTHORIZED") return { state: "signed-out" };
  return {
    state: "failed",
    detail: err instanceof Error ? text(err.message) : null,
  };
}

/**
 * Whether the reader may change this process, as the door decides it
 * (`assertWorkspaceWrite`): a space's process, by a member holding a writing
 * role there. A pod-wide process (no space) is refused by the door for
 * everyone ("system-managed"). `role` undefined: the reader's spaces could
 * not be read, or they hold no seat there: no Edit is drawn (the door would
 * refuse, or nobody can tell).
 */
export function mayEditProcess(
  workspaceId: string | null,
  role: string | null | undefined
): boolean {
  return workspaceId !== null && isSpaceWriteRole(role);
}
