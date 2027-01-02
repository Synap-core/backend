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
 * (decision 4). One record per unit (decision 2), except a unit whose label
 * says it only continues the idea of an earlier unit under the same headings
 * (`joins`): it joins that unit's record (one record per idea, founder,
 * round 37). This file holds the parts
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
import {
  collapse,
  type KindField,
  type KindShape,
} from "./extracted-records.js";
import type { ImportEngineName } from "./import-engines.js";
import {
  mergeStructureRunMeta,
  type StructureRunMeta,
} from "../services/intake/record-session-run-manifest.js";

export type ImportEngine = ImportEngineName;

/** Most units in one label call (the route refuses more; the caller batches). */
export const LABEL_BATCH_MAX = 40;

/** Most characters of a neighbouring unit sent with a unit as its context. */
export const LABEL_NEIGHBOUR_MAX = 200;

/** What the route answers when it does not have the label route (an older IS). */
export const LABEL_ROUTE_MISSING = "is_route_missing";

/** What the route answers when the pinned model cannot be served. */
export const LABEL_MODEL_UNAVAILABLE = "MODEL_UNAVAILABLE";

/**
 * What the route answers when every provider of the pinned model failed for
 * now (HTTP 503): the model is not gone, so the same batch is asked again.
 */
export const LABEL_MODEL_BUSY = "MODEL_BUSY";

/**
 * One label call's time limit: the IS makes two model calls per request (the
 * labels, then a stronger model's grouping).
 */
export const LABEL_CALL_TIMEOUT_MS = 150_000;

/** The IS refused for lack of credits (HTTP 402): no later call can succeed. */
export const LABEL_OUT_OF_CREDITS = "is_out_of_credits";

/** Why the notes left are not labelled then. */
export const LABEL_OUT_OF_CREDITS_REASON =
  "the AI service refused: the account is out of credits";

/** The waits before the two more tries of a batch the model was busy for. */
export const LABEL_BUSY_BACKOFF_MS: ReadonlyArray<number> = [2_000, 8_000];

/** Why a note is not structured when the model stayed busy. */
export const LABEL_BUSY_REASON = "the model was busy";

/** The label route's limits on a field's closed list (more is a 400). */
const LABEL_OPTIONS_MAX = 50;
const LABEL_OPTION_CHARS_MAX = 200;

export type Sleep = (ms: number) => Promise<void>;

const sleepFor: Sleep = (ms) =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** Said in the run's facts when the units engine was asked for and could not run. */
export const UNITS_ENGINE_FALLBACK =
  "the Intelligence Service has no import label route (found before any note was labelled): the notes were read with the draw engine";

/** What a batch the model answered short, or not at all, is called. */
export const LABEL_INVALID_RESPONSE = "is_invalid_response";

/**
 * One import's engine state, owned by the caller and handed to every chunk
 * (`DeepStructureOptions.unitsRun`): one engine and one model for the whole
 * import, never one per chunk.
 */
export interface UnitsRun {
  /** The model of the import's first answered batch: every later call asks for it. */
  pin: { model?: string };
  /** Notes (with units) labelled so far, across chunks. */
  labelled: number;
  /**
   * An earlier chunk called the label route, answered or not: the engine is
   * decided, and a route found missing later does not switch to draw.
   */
  engaged?: boolean;
  /**
   * Set once, before any note was labelled, when the label route is missing:
   * the whole import is read with the draw engine.
   */
  fallback?: string;
  /**
   * Set when the model (or the route) is gone AFTER notes were labelled: the
   * import is not switched to another engine or model; the notes left are not
   * labelled and each is listed with this reason.
   */
  stopped?: string;
}

export const createUnitsRun = (): UnitsRun => ({ pin: {}, labelled: 0 });

/**
 * A unit with no label in a note whose batches all came back complete: not
 * reachable through `labelNote` (a short batch fails the note); kept as the
 * reason a missing label would be listed with, never a silent skip.
 */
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
   * another record (of the run or of the pod), skipped and listed with its
   * reason (`extractedFolded`, reason "skipped"), or joined to the record of
   * the earlier unit whose idea it continues (`joined`).
   */
  units: number;
  skipped: number;
  /** Units whose text joined the record of an earlier unit they continue (`joins`). */
  joined: number;
  /**
   * Joins not honoured: refused by the pod (a later unit, one not made a
   * record, other headings, an unknown unit), or dropped by the IS (its
   * `join_dropped` flag). Each such unit is made as its own record.
   */
  joinRefused: number;
  /** Notes short enough to stay a note: no unit was labelled (decision 3). */
  stubNotes: number;
  /** Label calls answered. */
  batches: number;
  /** Notes not labelled because the pinned model or the route went away (`stopped`). */
  notLabelled: number;
  /** Labelled notes the IS could not group related passages for, in any batch. */
  groupingFailed: number;
  /** Labels naming a kind the model was not offered: made as a note. */
  invalidKinds: number;
  /** Records whose kind the evidence table changed from a kind the model did offer (decision 8). */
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
  joined: 0,
  joinRefused: 0,
  stubNotes: 0,
  batches: 0,
  notLabelled: 0,
  groupingFailed: 0,
  invalidKinds: 0,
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
      fields: (shape?.fields ?? []).map((f: KindField) => {
        // An option too long to send is left out, never cut into another value.
        const options = (f.options ?? [])
          .filter((o) => o.length <= LABEL_OPTION_CHARS_MAX)
          .slice(0, LABEL_OPTIONS_MAX);
        return {
          key: f.slug,
          type: f.valueType ?? "text",
          ...(options.length ? { options } : {}),
        };
      }),
    });
  }
  return out;
}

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
      /** The IS's grouping pass failed for at least one batch. */
      groupingFailed: boolean;
    }
  | { ok: false; code: string; error: string };

/**
 * Label a note's units, batch after batch. `pin` holds the model of the
 * import's first answered batch: every later call asks for it (the run is
 * read by one model), and an answer from another model counts as
 * MODEL_UNAVAILABLE. A busy model (MODEL_BUSY) is asked again after
 * `LABEL_BUSY_BACKOFF_MS`; a 400 (the same request is refused again) and a
 * 402 (`LABEL_OUT_OF_CREDITS`) are not retried; any other failed call is tried
 * once more; a missing route or an unavailable pinned model is not retried, and
 * the CALLER decides: a route
 * missing before any note was labelled makes the run fall back to the draw
 * engine, but once notes were labelled neither a missing route nor a model
 * that is gone switches the engine or the model: the notes left are not
 * labelled, each listed as not structured with that reason. A batch answered
 * with fewer units than asked is a failed read (`is_invalid_response`), never a
 * set of skipped units. Each unit keeps its first label; a label for a unit
 * not in its batch is ignored.
 */
export async function labelNote(
  client: LabelCapableClient,
  base: Omit<ImportLabelRequest, "units" | "model">,
  units: ReadonlyArray<NoteUnit>,
  pin: { model?: string },
  timeoutMs: number,
  sleep: Sleep = sleepFor
): Promise<NoteLabels> {
  const labels = new Map<number, ImportUnitLabel>();
  let targetWorkspaceId: string | null = null;
  let targetProjectId: string | null = null;
  let meta: StructureRunMeta | null = null;
  let batches = 0;
  let groupingFailed = false;
  for (const batch of labelBatches(units)) {
    const asked = new Set(batch.map((u: { n: number }) => u.n));
    const call = async (): Promise<ImportLabelOutcome> => {
      const out = await client.importLabel(
        { ...base, units: batch, ...(pin.model ? { model: pin.model } : {}) },
        { timeoutMs }
      );
      if (!out.ok) return out;
      const answered = out.answer.meta?.model;
      if (pin.model && answered && answered !== pin.model)
        return {
          ok: false,
          status: 0,
          code: LABEL_MODEL_UNAVAILABLE,
          error: `answered by ${answered}, not the pinned ${pin.model}`,
        };
      const got = new Set<number>();
      for (const l of out.answer.units ?? [])
        if (l && asked.has(l.n)) got.add(l.n);
      if (got.size < asked.size)
        return {
          ok: false,
          status: 0,
          code: LABEL_INVALID_RESPONSE,
          error: `the model labelled ${got.size} of ${asked.size} units`,
        };
      return out;
    };
    let out = await call();
    let busy = 0;
    let retried = false;
    while (!out.ok) {
      if (out.status === 402)
        return { ok: false, code: LABEL_OUT_OF_CREDITS, error: out.error };
      if (out.status === 400) break;
      if (out.code === LABEL_MODEL_BUSY) {
        if (busy >= LABEL_BUSY_BACKOFF_MS.length) break;
        await sleep(LABEL_BUSY_BACKOFF_MS[busy++]!);
      } else if (
        retried ||
        out.code === LABEL_ROUTE_MISSING ||
        out.code === LABEL_MODEL_UNAVAILABLE
      )
        break;
      else retried = true;
      out = await call();
    }
    if (!out.ok) return { ok: false, code: out.code, error: out.error };
    batches++;
    const answer = out.answer;
    if (!pin.model && answer.meta?.model) pin.model = answer.meta.model;
    meta = mergeStructureRunMeta(meta, metaOf(answer.meta));
    if (answer.meta?.grouping?.status === "failed") groupingFailed = true;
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
    groupingFailed,
  };
}
