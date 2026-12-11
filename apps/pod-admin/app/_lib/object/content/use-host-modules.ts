"use client";

/**
 * The host modules a module frame runs on (React, its DOM, the JSX runtimes,
 * the kit and the tokens), read from the pod's installed renderer bundle
 * (decision c91d26dc). Pod admin never hands a frame its OWN React: the set
 * is one build, so the frame holds one React instance whatever version the
 * console runs.
 *
 * The set is megabytes, so it is read by sha (decision a2e3315c): the
 * manifest (`renderers.hostModuleManifest`: every module's name and sha256,
 * no source) once per page life, then each module a frame needs at its
 * immutable URL (`host-module-fetch.ts`), which the browser's HTTP cache
 * keeps across page loads. One download per module per page, shared by
 * every frame; a kit layer only when a cell imports it.
 *
 * States, never folded into each other:
 *   loading  the manifest or a module is in flight
 *   ready    the modules, from this answer or the cache it confirmed
 *   none     the pod has no renderer bundle (NOT_FOUND `NO_RENDERER_BUNDLE`
 *            on the manifest)
 *   failed   any other failure (a failed module download included: it is
 *            never "none"), or an answer that is not a usable set. It
 *            carries its cause (step `modules`, `draw-failure.ts`)
 *
 * A failure that looks transient (no answer, a 5xx, a busy pod) is read
 * again ONCE by itself before it shows (`HOST_MODULES_READ_RETRIES`); a
 * refusal is the same on every try, so it shows at once.
 */

import { useEffect, useMemo, useSyncExternalStore } from "react";
import {
  cellModuleFrameKit,
  type CellFrameHostModules,
} from "@synap-core/types/cell-bridge";
import { RENDERER_BUNDLE_MAX_KIT_LAYERS } from "@synap-core/types/renderables";
import { trpc } from "../../../../lib/trpc";
import { looksTransient, readFailure, type DrawFailure } from "./draw-failure";
import {
  HOST_MODULES_READ_RETRIES,
  hostModuleDownload,
  hostModuleDownloadsVersion,
  hostModulesRead,
  manifestFromWire,
  podHostModuleFetcher,
  startHostModuleDownloads,
  subscribeHostModuleDownloads,
  type HostModuleFetcher,
  type HostModuleManifest,
} from "./host-module-fetch";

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

export { HOST_MODULES_READ_RETRIES };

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

/**
 * The sets this page has read, by `setSha256` (module scope: shared by every
 * frame). Usually one, the pod's; a second while a local pack draws
 * (`local-pack/`): each frame keeps the ONE object of its own set, so the
 * two never rebuild each other's frames.
 */
const cached = new Map<string, HostModuleSet>();
let lastCached: HostModuleSet | null = null;

/** The set read last, if any (tests). */
export function cachedHostModules(): HostModuleSet | null {
  return lastCached;
}

/** Drop the cache (tests). */
export function forgetHostModules(): void {
  cached.clear();
  lastCached = null;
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
 * remembered (the cache), so every frame of one set draws from one object.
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
    | { setSha256?: unknown; modules?: unknown; kitExports?: unknown }
    | null
    | undefined;
  if (!answer || typeof answer.setSha256 !== "string") return unusable;
  const modules = hostModulesFromWire(answer.modules);
  if (!modules) return unusable;
  const kitExports = Array.isArray(answer.kitExports)
    ? answer.kitExports.filter((k): k is string => typeof k === "string")
    : [];
  let set = cached.get(answer.setSha256);
  if (!set) {
    set = { setSha256: answer.setSha256, modules, kitExports };
    cached.set(answer.setSha256, set);
  }
  lastCached = set;
  return { state: "ready", ...set };
}

/** The host module name of a kit layer (`editor` → `kit:editor`). */
export function kitLayerModule(layer: string): string {
  return `kit:${layer}`;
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
 * The base set with the kit LAYERS a cell imports (frame contract v6:
 * `@synap/kit/<layer>`, downloaded on demand through the manifest, so a
 * page that draws no editor never downloads it).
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

/** The manifest read, as `useQuery` hands it. */
export interface HostModuleManifestQuery {
  error: HostModulesQuery["error"];
  data: unknown;
  refetch: () => unknown;
}

const LOADING_READ: HostModulesQuery = {
  isLoading: true,
  error: null,
  data: undefined,
};

/**
 * The read of the modules `names` names (null = the base set), through the
 * manifest and the shared downloads, as `hostModulesState` and
 * `withKitLayers` take it:
 *   - the manifest failed: its error (NOT_FOUND → none, else failed), Retry
 *     reads the manifest again;
 *   - no manifest yet: loading;
 *   - an answer that is not a manifest: unusable (a broken set, not none);
 *   - else where the downloads stand (`hostModulesRead`); Retry asks the
 *     failed downloads again.
 */
export function hostModulesReadThroughManifest(
  manifestQuery: HostModuleManifestQuery,
  manifest: HostModuleManifest | null,
  names: readonly string[] | null,
  fetcher: HostModuleFetcher = podHostModuleFetcher
): HostModulesQuery {
  if (manifestQuery.error) {
    return {
      isLoading: false,
      error: manifestQuery.error,
      data: undefined,
      retry: () => void manifestQuery.refetch(),
    };
  }
  if (manifestQuery.data === undefined) return LOADING_READ;
  if (!manifest) {
    return {
      isLoading: false,
      error: null,
      data: null,
      retry: () => void manifestQuery.refetch(),
    };
  }
  return {
    ...hostModulesRead(manifest, names),
    retry: () => startHostModuleDownloads(manifest, names, true, fetcher),
  };
}

/**
 * Why a cell reaching `layers` cannot be drawn: more layers than a bundle may
 * carry (`RENDERER_BUNDLE_MAX_KIT_LAYERS`). Null when it can.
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
 * The kit layers to read for a cell (frame contract 26): the ones its code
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

/**
 * The layers a cell reaches given what is already read (`readLayer`: a
 * layer's source if this page holds it), to a fixed point: each layer read
 * adds the layers it imports. Pure; the hook feeds it the page's downloads.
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
 * Where a frame's host modules come from when they are NOT the pod's: a
 * local pack's manifest and its checked module reads (`local-pack/`).
 * Absent: the pod's installed set.
 */
export interface HostModuleSource {
  manifest: HostModuleManifest;
  fetchModule: HostModuleFetcher;
}

/**
 * The installed set's host modules, with every kit layer the cell's `code`
 * reaches (frame contract 26: the ones it names, and the ones its kit and
 * those layers import). `enabled: false` reads nothing (a cell that needs no
 * frame). The manifest is read once per page life; each module comes from the
 * page's shared downloads, started after the render that first needs it, the
 * layers once the base set is ready. A layer a downloaded layer imports is
 * started when that layer settles; the set is ready only once every layer
 * reached is read, never a ready set missing one. `source`: a local pack's
 * set (its manifest and checked fetcher), never the pod's, for its cells.
 */
export function useHostModules(
  enabled = true,
  code = "",
  source: HostModuleSource | null = null,
  /**
   * The installed pack that owns the cell (`packOfCell`, decision d69849d3):
   * its frame runs on that pack's own set. Absent: the default pack's.
   */
  bundleSlug?: string
): HostModulesState {
  const podManifestQuery = trpc.renderers.hostModuleManifest.useQuery(
    bundleSlug ? { bundleSlug } : undefined,
    {
      // A local pack's frame reads its own manifest, never the pod's.
      enabled: enabled && source === null,
      retry: retryHostModulesRead,
      staleTime: Infinity,
    }
  );
  const manifestQuery: HostModuleManifestQuery = source
    ? { error: null, data: source.manifest, refetch: () => undefined }
    : podManifestQuery;
  const fetcher = source?.fetchModule ?? podHostModuleFetcher;
  const manifest = useMemo(
    () => manifestFromWire(manifestQuery.data),
    [manifestQuery.data]
  );
  // A download that starts or settles re-renders (the reads below are
  // synchronous over the page's downloads).
  useSyncExternalStore(
    subscribeHostModuleDownloads,
    hostModuleDownloadsVersion,
    hostModuleDownloadsVersion
  );
  const base: HostModulesState = enabled
    ? hostModulesState(
        hostModulesReadThroughManifest(manifestQuery, manifest, null, fetcher)
      )
    : { state: "loading" };
  const baseReady = base.state === "ready";
  const baseKit = base.state === "ready" ? base.modules.kit : undefined;
  // The layers reached from what this page already downloaded.
  const layers = baseReady
    ? kitLayersReached(code, baseKit, (layer) => {
        const sha = manifest?.modules.find(
          (m) => m.module === kitLayerModule(layer)
        )?.sha256;
        const d = sha ? hostModuleDownload(sha) : undefined;
        return d?.state === "ready" ? d.source : undefined;
      })
    : [];
  const tooMany = kitLayersReadRefusal(layers);
  const layersKey = tooMany ? "" : layers.join(" ");
  const wanted = useMemo(
    () => (layersKey ? layersKey.split(" ").map(kitLayerModule) : []),
    [layersKey]
  );
  useEffect(() => {
    if (!enabled || !manifest) return;
    startHostModuleDownloads(manifest, null, false, fetcher);
    if (baseReady && wanted.length > 0) {
      startHostModuleDownloads(manifest, wanted, false, fetcher);
    }
  }, [enabled, manifest, baseReady, wanted, fetcher]);
  const baseSet = base.state === "ready" ? base : null;
  const layerRead = baseSet
    ? hostModulesReadThroughManifest(manifestQuery, manifest, wanted, fetcher)
    : LOADING_READ;
  // One object per answer: the frame's srcdoc is built from it once.
  const combined = useMemo(
    () => withKitLayers(base, layersKey ? layersKey.split(" ") : [], layerRead),
    // Only a READY base is memoised (below), and a ready base is its set:
    // stable from the cache. The layers' answer is one object per set and
    // names once settled (`hostModulesRead`), and a failure keeps its error,
    // so another frame's download never rebuilds this frame.
    [
      baseSet?.setSha256,
      baseSet?.modules,
      layersKey,
      layerRead.isLoading,
      layerRead.error,
      layerRead.data,
    ]
  );
  if (!baseSet) return base;
  if (tooMany) {
    return {
      state: "failed",
      failure: tooMany,
      retry: () => void manifestQuery.refetch(),
    };
  }
  return combined;
}
