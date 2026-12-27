/**
 * The units engine of a deep import (plan 4ad38d8f "segment first, the AI
 * labels", founder decisions of 27 Dec 2026), behind a switch: today's engine
 * (`draw`: the AI draws records out of a note, the import's rules fold them)
 * stays the default; `units` is chosen by the import's `engine` option.
 *
 * With `units`, the pod cuts each prose note into units (`noteUnits`), the
 * Intelligence Service labels each one through its import label route
 * (`POST /api/import/label`, decision 7: capture's `structure` route is not
 * touched), and every unit ends made, merged or skipped with its reason
 * (decision 4). One record per unit (decision 2). This file holds the parts
 * that need no pod: the batches and their context, the kinds offered, the
 * label calls with the model pinned, and the checks on what a label says.
 * `import-deep.ts` turns labels into records.
 */
import type {
  ImportLabelAnswer,
  ImportLabelOutcome,
  ImportLabelRequest,
  ImportUnitLabel,
} from "@synap/intelligence-client";
import type { NoteUnit } from "./note-units.js";
import type { KindField, KindShape } from "./extracted-records.js";
import {
  mergeStructureRunMeta,
  type ImportEngineName,
  type StructureRunMeta,
} from "../services/intake/record-session-run-manifest.js";

export type ImportEngine = ImportEngineName;

/** The engines an import may be asked to read prose with; the first is the default. */
export const IMPORT_ENGINES: ReadonlyArray<ImportEngine> = ["draw", "units"];

/** Most units in one label call (the route refuses more; the caller batches). */
export const LABEL_BATCH_MAX = 40;

/** Most characters of a neighbouring unit sent with a unit as its context. */
export const LABEL_NEIGHBOUR_MAX = 200;

/** What the route answers when it does not have the label route (an older IS). */
export const LABEL_ROUTE_MISSING = "is_route_missing";

/** What the route answers when the pinned model cannot be served. */
export const LABEL_MODEL_UNAVAILABLE = "MODEL_UNAVAILABLE";

/** Said in the run's facts when the units engine was asked for and could not run. */
export const UNITS_ENGINE_FALLBACK =
  "the Intelligence Service has no import label route: the notes were read with the draw engine";

/** A unit the model gave no label for: skipped, with this reason. */
export const UNIT_UNANSWERED_REASON = "the model gave no label for it";

/** The minimal client the units engine needs (`IntelligenceHubClient.importLabel`). */
export interface LabelCapableClient {
  importLabel(
    input: ImportLabelRequest,
    options?: { timeoutMs?: number }
  ): Promise<ImportLabelOutcome>;
}

/** Does the client have the label call at all? An older client is an IS without the route. */
export function canLabel(client: unknown): client is LabelCapableClient {
  return (
    typeof (client as Partial<LabelCapableClient> | null)?.importLabel ===
    "function"
  );
}

/** What the units engine counted over a run (`DeepStructureStats.units`). */
export interface UnitsEngineStats {
  /**
   * Units of the notes the model answered for: each is made, merged into
   * another record (of the run or of the pod), or skipped and listed with its
   * reason (`extractedFolded`, reason "skipped").
   */
  units: number;
  skipped: number;
  /** Notes short enough to stay a note: no unit was labelled (decision 3). */
  stubNotes: number;
  /** Label calls answered. */
  batches: number;
  /** Records whose kind the evidence table changed from the label's (decision 8). */
  kindDisagreements: number;
  /** Claims left out: not found in their unit. */
  claimsDropped: number;
  /** People and organisations named in a unit made as records (decision 1). */
  namesMade: number;
  /** Names the identity rules refused: not a name, no evidence, or not in the unit. */
  namesRefused: number;
}

export const emptyUnitsEngineStats = (): UnitsEngineStats => ({
  units: 0,
  skipped: 0,
  stubNotes: 0,
  batches: 0,
  kindDisagreements: 0,
  claimsDropped: 0,
  namesMade: 0,
  namesRefused: 0,
});

/** Two runs' (chunks') counts as one. */
export function mergeUnitsEngineStats(
  a: UnitsEngineStats | undefined,
  b: UnitsEngineStats | undefined
): UnitsEngineStats | undefined {
  if (!a || !b) return a ?? b;
  const out = emptyUnitsEngineStats();
  for (const k of Object.keys(out) as Array<keyof UnitsEngineStats>)
    out[k] = a[k] + b[k];
  return out;
}

/** The units as the label route reads them, in batches of at most `max`. Pure. */
export function labelBatches(
  units: ReadonlyArray<NoteUnit>,
  max = LABEL_BATCH_MAX
): Array<ImportLabelRequest["units"]> {
  const sent = units.map((u: NoteUnit, k: number) => {
    const prev = units[k - 1]?.text;
    const next = units[k + 1]?.text;
    return {
      n: u.n,
      text: u.text,
      headingPath: u.headingPath,
      ...(prev ? { prev: prev.slice(-LABEL_NEIGHBOUR_MAX) } : {}),
      ...(next ? { next: next.slice(0, LABEL_NEIGHBOUR_MAX) } : {}),
    };
  });
  const batches: Array<ImportLabelRequest["units"]> = [];
  for (let k = 0; k < sent.length; k += max)
    batches.push(sent.slice(k, k + max));
  return batches;
}

/**
 * The kinds a label may pick: the pod's kinds as they declare themselves
 * (`buildKindShapes`) that the run can create, else the profiles offered to
 * the model, without fields. Pure.
 */
export function labelKinds(
  validSlugs: ReadonlySet<string>,
  kindShapes?: ReadonlyMap<string, KindShape>,
  availableProfiles?: ReadonlyArray<{
    slug: string;
    displayName: string;
    description?: string;
  }>
): ImportLabelRequest["kinds"] {
  const out: ImportLabelRequest["kinds"] = [];
  for (const slug of validSlugs) {
    const shape = kindShapes?.get(slug);
    const profile = availableProfiles?.find(
      (p: { slug: string }) => p.slug === slug
    );
    const description = shape?.description ?? profile?.description;
    out.push({
      slug,
      label: shape?.displayName ?? profile?.displayName ?? slug,
      ...(description ? { description } : {}),
      fields: (shape?.fields ?? []).map((f: KindField) => ({
        key: f.slug,
        type: f.valueType ?? "text",
      })),
    });
  }
  return out;
}

/** Whitespace of any kind is one space. */
const collapse = (text: string): string =>
  text.normalize("NFC").replace(/\s+/g, " ").trim();

/**
 * The label's claim when it is a span of its unit (whitespace aside), else
 * undefined: a claim the unit does not say is dropped (rule 19, stricter
 * under segment-first: the claim is in ITS unit). Pure.
 */
export function claimInUnit(
  claim: unknown,
  unitText: string
): string | undefined {
  if (typeof claim !== "string") return undefined;
  const flat = collapse(claim);
  if (!flat) return undefined;
  return collapse(unitText).includes(flat) ? flat : undefined;
}

/** A label's run facts as the run's (the IS `meta`); null when it sent none. */
function metaOf(meta: ImportLabelAnswer["meta"]): StructureRunMeta | null {
  if (!meta) return null;
  return {
    engine: "structure",
    model: meta.model ?? null,
    provider: meta.provider ?? null,
    promptVersion: meta.promptVersion,
  };
}

/** A note's labels, or why it has none. */
export type NoteLabels =
  | {
      ok: true;
      /** Each unit's label by its `n`; a unit with none was not answered. */
      labels: Map<number, ImportUnitLabel>;
      /** The first space and project the answers suggested. */
      targetWorkspaceId: string | null;
      targetProjectId: string | null;
      meta: StructureRunMeta | null;
      batches: number;
    }
  | { ok: false; code: string; error: string };

/**
 * Label a note's units, batch after batch. `pin` holds the model of the
 * import's first answered batch: every later call asks for it (the run is
 * read by one model). A failed call is tried once more; a missing route or
 * an unavailable pinned model is not retried (the caller decides: the run
 * falls back, or the note is not structured). Each unit keeps its first
 * label; a label for a unit not in its batch is ignored.
 */
export async function labelNote(
  client: LabelCapableClient,
  base: Omit<ImportLabelRequest, "units" | "model">,
  units: ReadonlyArray<NoteUnit>,
  pin: { model?: string },
  timeoutMs: number
): Promise<NoteLabels> {
  const labels = new Map<number, ImportUnitLabel>();
  let targetWorkspaceId: string | null = null;
  let targetProjectId: string | null = null;
  let meta: StructureRunMeta | null = null;
  let batches = 0;
  for (const batch of labelBatches(units)) {
    const call = () =>
      client.importLabel(
        { ...base, units: batch, ...(pin.model ? { model: pin.model } : {}) },
        { timeoutMs }
      );
    let out = await call();
    if (
      !out.ok &&
      out.code !== LABEL_ROUTE_MISSING &&
      out.code !== LABEL_MODEL_UNAVAILABLE
    )
      out = await call();
    if (!out.ok) return { ok: false, code: out.code, error: out.error };
    batches++;
    const answer = out.answer;
    if (!pin.model && answer.meta?.model) pin.model = answer.meta.model;
    meta = mergeStructureRunMeta(meta, metaOf(answer.meta));
    const asked = new Set(batch.map((u: { n: number }) => u.n));
    for (const label of answer.units ?? []) {
      if (!label || !asked.has(label.n) || labels.has(label.n)) continue;
      labels.set(label.n, label);
    }
    if (!targetWorkspaceId)
      targetWorkspaceId = answer.note?.targetWorkspaceId ?? null;
    if (!targetProjectId)
      targetProjectId = answer.note?.targetProjectId ?? null;
  }
  return {
    ok: true,
    labels,
    targetWorkspaceId,
    targetProjectId,
    meta,
    batches,
  };
}
