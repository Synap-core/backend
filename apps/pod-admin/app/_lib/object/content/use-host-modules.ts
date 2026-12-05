"use client";

/**
 * The host modules a module frame runs on (React, its DOM, the JSX runtimes,
 * the kit and the tokens), read from the pod's installed renderer bundle
 * (`renderers.hostModules`, decision c91d26dc). Pod admin never hands a frame
 * its OWN React: the set is one build, so the frame holds one React instance
 * whatever version the console runs.
 *
 * The set is megabytes, so it is read once per page life and kept in a
 * module-level cache keyed by its `setSha256`. Every later read sends that
 * sha (`knownSetSha256`) and the pod answers `notModified` while the set is
 * the same: a round trip, not a download.
 *
 * States, never folded into each other:
 *   loading  the read is in flight
 *   ready    the modules, from this answer or the cache it confirmed
 *   none     the pod has no renderer bundle (NOT_FOUND `NO_RENDERER_BUNDLE`)
 *   failed   any other failure, or an answer that is not a usable set: a
 *            failed read is never "none". It carries its cause (step
 *            `modules`, `draw-failure.ts`)
 *
 * A failure that looks transient (no answer, a 5xx, a busy pod) is read
 * again ONCE by itself before it shows (`HOST_MODULES_READ_RETRIES`); a
 * refusal is the same on every try, so it shows at once.
 */

import { useMemo, useState } from "react";
import {
  cellModuleFrameKit,
  type CellFrameHostModules,
} from "@synap-core/types/cell-bridge";
import { RENDERER_BUNDLE_MAX_KIT_LAYERS } from "@synap-core/types/renderables";
import { trpc } from "../../../../lib/trpc";
import { looksTransient, readFailure, type DrawFailure } from "./draw-failure";

export interface HostModuleSet {
  setSha256: string;
  modules: CellFrameHostModules;
  kitExports: readonly string[];
}

export type HostModulesState =
  | { state: "loading" }
  | ({ state: "ready" } & HostModuleSet)
  | { state: "none" }
  | { state: "failed"; failure: DrawFailure; retry?: () => void };

/** How many times a transient failure of the read is tried again by itself. */
export const HOST_MODULES_READ_RETRIES = 1;

/**
 * The read's `retry` (TanStack Query: `failureCount` is 0 at the first
 * failure): again only while it looks transient, and at most
 * `HOST_MODULES_READ_RETRIES` times. Never a loop.
 */
export function retryHostModulesRead(
  failureCount: number,
  error: unknown
): boolean {
  return failureCount < HOST_MODULES_READ_RETRIES && looksTransient(error);
}

/** The one set this page has read (module scope: shared by every frame). */
let cached: HostModuleSet | null = null;

/** The cached set, if any (tests and the read's `knownSetSha256`). */
export function cachedHostModules(): HostModuleSet | null {
  return cached;
}

/** Drop the cache (tests). */
export function forgetHostModules(): void {
  cached = null;
}

const REQUIRED = [
  "react",
  "reactDom",
  "reactDomClient",
  "jsxRuntime",
  "tokensCss",
] as const;
const OPTIONAL = ["jsxDevRuntime", "kit"] as const;

/** One module's source: a string, or `{ source }` (the stored row's shape). */
function sourceOf(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (value && typeof value === "object") {
    const source = (value as { source?: unknown }).source;
    if (typeof source === "string") return source;
  }
  return undefined;
}

/**
 * The pod's `modules` as the frame's host modules, or null when a required
 * one is missing: a set without React cannot draw anything, and is a broken
 * answer, not an empty one.
 */
export function hostModulesFromWire(
  modules: unknown
): CellFrameHostModules | null {
  if (!modules || typeof modules !== "object") return null;
  const wire = modules as Record<string, unknown>;
  const out: Partial<CellFrameHostModules> = {};
  for (const key of REQUIRED) {
    const source = sourceOf(wire[key]);
    if (!source) return null;
    out[key] = source;
  }
  for (const key of OPTIONAL) {
    const source = sourceOf(wire[key]);
    if (source) out[key] = source;
  }
  return out as CellFrameHostModules;
}

/** A failed read's `data`, as tRPC hands it: its code and HTTP status. */
type ReadErrorData = { code?: string | null; httpStatus?: number | null };

/** The read's own state, as `useQuery` hands it. */
export interface HostModulesQuery {
  isLoading: boolean;
  error: { data?: ReadErrorData | null } | null | undefined;
  data: unknown;
  retry?: () => void;
}

/**
 * The read's answer → the state a frame draws from. A full answer is
 * remembered (the cache); `notModified` is answered from the cache only when
 * it names the cached set.
 */
export function hostModulesState(query: HostModulesQuery): HostModulesState {
  const failed = (failure: DrawFailure): HostModulesState => ({
    state: "failed",
    failure,
    ...(query.retry ? { retry: query.retry } : {}),
  });
  const unusable = failed({ step: "modules", unusable: true });
  if (query.error) {
    return query.error.data?.code === "NOT_FOUND"
      ? { state: "none" }
      : failed(readFailure("modules", query.error));
  }
  if (query.isLoading) return { state: "loading" };
  const answer = query.data as
    | {
        notModified?: unknown;
        setSha256?: unknown;
        modules?: unknown;
        kitExports?: unknown;
      }
    | null
    | undefined;
  if (!answer || typeof answer.setSha256 !== "string") return unusable;
  if (answer.notModified === true) {
    return cached && cached.setSha256 === answer.setSha256
      ? { state: "ready", ...cached }
      : unusable;
  }
  const modules = hostModulesFromWire(answer.modules);
  if (!modules) return unusable;
  const kitExports = Array.isArray(answer.kitExports)
    ? answer.kitExports.filter((k): k is string => typeof k === "string")
    : [];
  if (!cached || cached.setSha256 !== answer.setSha256) {
    cached = { setSha256: answer.setSha256, modules, kitExports };
  }
  return { state: "ready", ...cached };
}

/** The host module name of a kit layer (`editor` → `kit:editor`). */
export function kitLayerModule(layer: string): string {
  return `kit:${layer}`;
}

/**
 * The base set with the kit LAYERS a cell imports (frame contract v6:
 * `@synap/kit/<layer>`, read on demand with `renderers.hostModules`
 * `modules`, so a page that draws no editor never downloads it).
 *
 *   - the base set not ready: its own state;
 *   - no layer asked: the base set;
 *   - the layer read failed: failed (step `modules`), or `none` when the pod
 *     has no bundle at all;
 *   - the layers answered for ANOTHER set than the base (the bundle was
 *     replaced between the two reads): unusable, never a mix of two sets;
 *   - a layer the set lacks is left out: the frame then refuses to run the
 *     cell and names it (`cellModuleHostModulesRefusal`).
 */
export function withKitLayers(
  base: HostModulesState,
  layers: readonly string[],
  query: HostModulesQuery
): HostModulesState {
  if (base.state !== "ready" || layers.length === 0) return base;
  const failed = (failure: DrawFailure): HostModulesState => ({
    state: "failed",
    failure,
    ...(query.retry ? { retry: query.retry } : {}),
  });
  if (query.error) {
    return query.error.data?.code === "NOT_FOUND"
      ? { state: "none" }
      : failed(readFailure("modules", query.error));
  }
  if (query.isLoading) return { state: "loading" };
  const answer = query.data as
    { setSha256?: unknown; modules?: unknown } | null | undefined;
  if (
    !answer ||
    answer.setSha256 !== base.setSha256 ||
    !answer.modules ||
    typeof answer.modules !== "object"
  ) {
    return failed({ step: "modules", unusable: true });
  }
  const wire = answer.modules as Record<string, unknown>;
  const kitLayers: Record<string, string> = {};
  for (const layer of layers) {
    const source = ownSourceOf(wire, kitLayerModule(layer));
    if (source) kitLayers[layer] = source;
  }
  return {
    ...base,
    modules: { ...base.modules, kitLayers },
  };
}

/** A module's source from an answer, only as the answer's OWN property. */
function ownSourceOf(
  wire: Record<string, unknown>,
  module: string
): string | undefined {
  return Object.prototype.hasOwnProperty.call(wire, module)
    ? sourceOf(wire[module])
    : undefined;
}

/**
 * The base set with every kit layer a cell reaches, each read on its own
 * (frame contract 10): a failure wins (none when the pod has no bundle), then
 * loading; otherwise the layers join the base set, each checked against the
 * base's set (`withKitLayers`).
 */
export function withKitLayerReads(
  base: HostModulesState,
  layers: readonly string[],
  reads: readonly HostModulesQuery[]
): HostModulesState {
  if (base.state !== "ready" || layers.length === 0) return base;
  const each = layers.map((layer, i) =>
    withKitLayers(
      base,
      [layer],
      reads[i] ?? { isLoading: true, error: null, data: undefined }
    )
  );
  const notReady =
    each.find((s) => s.state === "failed" || s.state === "none") ??
    each.find((s) => s.state === "loading");
  if (notReady) return notReady;
  const kitLayers: Record<string, string> = {};
  for (const s of each)
    if (s.state === "ready") Object.assign(kitLayers, s.modules.kitLayers);
  return { ...base, modules: { ...base.modules, kitLayers } };
}

/**
 * Why a cell reaching `layers` cannot be drawn: more layers than a bundle may
 * carry (`RENDERER_BUNDLE_MAX_KIT_LAYERS`, itself at most what one read may
 * name, `RENDERER_HOST_MODULES_READ_MAX`). Null when it can.
 */
export function kitLayersReadRefusal(
  layers: readonly string[]
): DrawFailure | null {
  return layers.length > RENDERER_BUNDLE_MAX_KIT_LAYERS
    ? {
        step: "modules",
        unusable: true,
        message: `This view needs ${layers.length} kit layers; a bundle carries at most ${RENDERER_BUNDLE_MAX_KIT_LAYERS}.`,
      }
    : null;
}

/**
 * The kit layers to read for a cell (frame contract 10): the ones its code
 * names, and every one the base kit or a layer already read imports, by the
 * frame's own rule (`cellModuleFrameKit`). A layer that imports another is
 * known only once it is read.
 */
export function kitLayersToRead(
  code: string,
  kit: string | undefined,
  kitLayers: Readonly<Record<string, string>> = {}
): string[] {
  return cellModuleFrameKit(code, { kit, kitLayers }).layers;
}

/** The layer sources an answer carries, by layer name (own properties only). */
export function layerSourcesOf(
  data: unknown,
  layers: readonly string[]
): Record<string, string> {
  const wire = (data as { modules?: unknown } | null | undefined)?.modules;
  const out: Record<string, string> = {};
  if (!wire || typeof wire !== "object") return out;
  for (const layer of layers) {
    const source = ownSourceOf(
      wire as Record<string, unknown>,
      kitLayerModule(layer)
    );
    if (source) out[layer] = source;
  }
  return out;
}

/**
 * The layers a cell reaches given what is already read (`readLayer`: a
 * layer's source if this page holds it), to a fixed point: each layer read
 * adds the layers it imports. Pure; the hook feeds it the query cache.
 */
export function kitLayersReached(
  code: string,
  kit: string | undefined,
  readLayer: (layer: string) => string | undefined
): string[] {
  const read: Record<string, string> = {};
  let layers = kitLayersToRead(code, kit, read);
  for (;;) {
    let grew = false;
    for (const layer of layers) {
      if (Object.prototype.hasOwnProperty.call(read, layer)) continue;
      const source = readLayer(layer);
      if (source === undefined) continue;
      read[layer] = source;
      grew = true;
    }
    if (!grew) return layers;
    layers = kitLayersToRead(code, kit, read);
  }
}

/**
 * The installed set's host modules, with every kit layer the cell's `code`
 * reaches (frame contract 10: the ones it names, and the ones its kit and
 * those layers import). Each layer is its own read (`useQueries`), cached
 * for the page: a layer one cell read is never read again for another. The
 * set is ready only once every layer the reads reveal is read too, never a
 * ready set missing one. `enabled: false` reads nothing (a cell that needs no
 * frame). The base read sends the sha cached when this frame mounted, so its
 * key stays the same for its life.
 */
export function useHostModules(enabled = true, code = ""): HostModulesState {
  const [known] = useState(() => cached?.setSha256);
  const utils = trpc.useUtils();
  const query = trpc.renderers.hostModules.useQuery(
    known ? { knownSetSha256: known } : {},
    { enabled, retry: retryHostModulesRead, staleTime: Infinity }
  );
  const base: HostModulesState = enabled
    ? hostModulesState({
        isLoading: query.isLoading,
        error: query.error,
        data: query.data,
        retry: () => void query.refetch(),
      })
    : { state: "loading" };
  const baseSet = base.state === "ready" ? base : null;
  const baseKit = baseSet?.modules.kit;
  // The layers reached from what this page already read (the query cache).
  const layers = baseSet
    ? kitLayersReached(
        code,
        baseKit,
        (layer) =>
          layerSourcesOf(
            utils.renderers.hostModules.getData({
              modules: [kitLayerModule(layer)],
            }),
            [layer]
          )[layer]
      )
    : [];
  const tooMany = kitLayersReadRefusal(layers);
  const reads = trpc.useQueries((q) =>
    (tooMany ? [] : layers).map((layer) =>
      q.renderers.hostModules(
        { modules: [kitLayerModule(layer)] },
        { retry: retryHostModulesRead, staleTime: Infinity }
      )
    )
  );
  const layersKey = layers.join(" ");
  const readsKey = reads
    .map((r) => `${r.status}:${r.dataUpdatedAt}:${r.errorUpdatedAt}`)
    .join(" ");
  // One object per answer: the frame's srcdoc is built from it once.
  const combined = useMemo(
    () =>
      withKitLayerReads(
        base,
        layers,
        reads.map((r) => ({
          isLoading: r.isLoading,
          error: r.error,
          data: r.data,
          retry: () => {
            void query.refetch();
            void r.refetch();
          },
        }))
      ),
    // Only a READY base is memoised (below), and a ready base is its set:
    // stable from the cache; the reads by their status and update times.
    [baseSet?.setSha256, baseSet?.modules, layersKey, readsKey]
  );
  if (!baseSet) return base;
  if (tooMany)
    return {
      state: "failed",
      failure: tooMany,
      retry: () => void query.refetch(),
    };
  return combined;
}
