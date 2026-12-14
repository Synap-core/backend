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
import { humanizeToken } from "@synap-core/types/vocabulary";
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
}

type Row = Record<string, unknown>;
const isRow = (v: unknown): v is Row =>
  !!v && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v.trim() : null;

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
  };
}
