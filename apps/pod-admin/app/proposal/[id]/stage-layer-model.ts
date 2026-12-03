/**
 * A pending process update drawn ON its steps (wave 7 slice 3, design
 * fe9803a4 §2.6): the process's steps in order, as its own page lists them
 * (`ProcessObject`, "1. Name"), each step the request adds, rewrites or
 * removes marked where it is, its changed fields (name, goal, description,
 * tools, lessons) before → after; unchanged steps fold to their names. PURE.
 *
 * SOURCES. The after side is the request's `stages` (an update REPLACES the
 * list: `playbooks.update` writes `input.stages` whole). The before side is
 * the viewer's own read of the process (`playbooks.get`, floored like its
 * page), so a viewer who may not read it never gets a before (F7). Steps are
 * matched by KEY (decision D1), never by name or position.
 */

import { humanizeToken } from "@synap-core/types/vocabulary";
import { proposalPageT } from "./copy";

export type StageFieldKey =
  "name" | "goal" | "description" | "tools" | "lessons";

/** The fields a step shows, in the order it shows them. */
const STAGE_FIELDS: readonly StageFieldKey[] = [
  "name",
  "goal",
  "description",
  "tools",
  "lessons",
];

export interface StageFieldChange {
  key: StageFieldKey;
  label: string;
  mark: "add" | "change" | "remove";
  before: string | null;
  after: string | null;
}

export interface StageLayerRow {
  key: string;
  /** Its name as it will read (as it read, for a removed step). */
  name: string;
  mark: "same" | "add" | "change" | "remove";
  /** Only the fields that change (a new step: every field it sets). */
  fields: StageFieldChange[];
}

export interface StageLayerView {
  rows: StageLayerRow[];
  /** How many steps change, for the corner mark. */
  changes: number;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj =>
  !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v.trim() : null;

/** A step's field as words: text as written, a list one item per line. */
function fieldText(stage: Obj, key: StageFieldKey): string | null {
  const v = stage[key];
  if (key === "tools" || key === "lessons") {
    if (!Array.isArray(v)) return null;
    const items = v.map(str).filter((x): x is string => !!x);
    if (items.length === 0) return null;
    return key === "tools" ? items.join(", ") : items.join("\n");
  }
  return str(v);
}

/** A request's or a process's `stages`, keyed; anything unreadable is left out. */
export function readStages(value: unknown): { key: string; stage: Obj }[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: { key: string; stage: Obj }[] = [];
  for (const raw of value) {
    if (!isObj(raw)) continue;
    const key = str(raw.key);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push({ key, stage: raw });
  }
  return out;
}

const nameOf = (key: string, stage: Obj) =>
  str(stage.name) ?? humanizeToken(key);

/** The step's field labels, from the page's catalog. */
export function stageFieldLabel(key: StageFieldKey): string {
  return proposalPageT()(`stage.${key}`);
}

/**
 * The steps as they will read, each marked against the process now. With no
 * readable before (`before` null), every step is only what the request sets:
 * plain, unmarked (F7, or a failed read).
 */
export function stageLayer(
  before: unknown | null,
  after: unknown
): StageLayerView {
  const next = readStages(after);
  if (before === null) {
    return {
      rows: next.map(({ key, stage }) => ({
        key,
        name: nameOf(key, stage),
        mark: "same",
        fields: [],
      })),
      changes: 0,
    };
  }
  const now = readStages(before);
  const nowByKey = new Map(now.map((s) => [s.key, s.stage]));
  const nextKeys = new Set(next.map((s) => s.key));

  const rows: StageLayerRow[] = next.map(({ key, stage }) => {
    const was = nowByKey.get(key);
    const fields: StageFieldChange[] = [];
    for (const f of STAGE_FIELDS) {
      const a = fieldText(stage, f);
      const b = was ? fieldText(was, f) : null;
      if (a === b) continue;
      fields.push({
        key: f,
        label: stageFieldLabel(f),
        mark: b === null ? "add" : a === null ? "remove" : "change",
        before: b,
        after: a,
      });
    }
    return {
      key,
      name: nameOf(key, stage),
      mark: !was ? "add" : fields.length > 0 ? "change" : "same",
      // A new step: its fields as it sets them, its name already the row's.
      fields: !was ? fields.filter((x) => x.key !== "name") : fields,
    };
  });

  // A removed step stays where it was: after the step that preceded it.
  now.forEach(({ key, stage }, i) => {
    if (nextKeys.has(key)) return;
    const removed: StageLayerRow = {
      key,
      name: nameOf(key, stage),
      mark: "remove",
      fields: [],
    };
    let at = 0;
    for (let j = i - 1; j >= 0; j--) {
      const prev = rows.findIndex((r) => r.key === now[j]!.key);
      if (prev >= 0) {
        at = prev + 1;
        break;
      }
    }
    rows.splice(at, 0, removed);
  });

  return { rows, changes: rows.filter((r) => r.mark !== "same").length };
}
