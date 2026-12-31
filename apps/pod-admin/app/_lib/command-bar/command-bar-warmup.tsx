"use client";

/**
 * Reads the bar's parts together while its slot is still being resolved.
 *
 * Cold, the bar starts in a chain: which cell draws it, that cell's code, the
 * host modules, then the kit layers the code turns out to reach. Each step
 * names the next, so none can start early, except on a browser that already
 * drew the bar: the frame leaves the cell's key and its kit layers here when
 * it is ready (`rememberCommandBarParts`), and the next page load asks for
 * all of them at once.
 *
 * A hint, never a decision: the slot, the code and the layers are still
 * resolved as before (`resolved-command-bar.tsx`, `command-bar-frame.tsx`),
 * which find these reads already made or under way (the same query, the
 * page's shared downloads). A stale hint costs a spare read, nothing else.
 */

import { useEffect, useMemo } from "react";
import { readLocalPackCellKey } from "@synap-core/types/renderables";
import { trpc } from "../../../lib/trpc";
import {
  manifestFromWire,
  startHostModuleDownloads,
} from "../object/content/host-module-fetch";
import { useCellDefinition } from "../object/content/local-pack/local-pack-provider";
import {
  kitLayerModule,
  retryHostModulesRead,
} from "../object/content/use-host-modules";

/** What the last bar this browser drew was made of. */
export interface CommandBarParts {
  cellKey: string;
  kitLayers: readonly string[];
}

const KEY = "synap:command-bar-parts";

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** The parts the last ready bar left, or null (none, or not readable). */
export function rememberedCommandBarParts(
  store: Storage | null = storage()
): CommandBarParts | null {
  try {
    const parts = JSON.parse(store?.getItem(KEY) ?? "null") as {
      cellKey?: unknown;
      kitLayers?: unknown;
    } | null;
    if (!parts || typeof parts.cellKey !== "string" || !parts.cellKey)
      return null;
    if (!Array.isArray(parts.kitLayers)) return null;
    return {
      cellKey: parts.cellKey,
      kitLayers: parts.kitLayers.filter(
        (l): l is string => typeof l === "string"
      ),
    };
  } catch {
    return null;
  }
}

/** Leaves the parts of a bar that is ready; a local pack's cell is not kept. */
export function rememberCommandBarParts(
  parts: CommandBarParts,
  store: Storage | null = storage()
): void {
  if (readLocalPackCellKey(parts.cellKey) !== null) return;
  try {
    store?.setItem(KEY, JSON.stringify(parts));
  } catch {
    // A full or closed storage: the next load starts as a first one.
  }
}

/** Asks for every part at once; draws nothing. */
export function CommandBarWarmup({ parts }: { parts: CommandBarParts }) {
  useCellDefinition(parts.cellKey);
  // The read `useHostModules` makes, with its options: one request for both.
  const manifestQuery = trpc.renderers.hostModuleManifest.useQuery(undefined, {
    retry: retryHostModulesRead,
    staleTime: Infinity,
  });
  const manifest = useMemo(
    () => manifestFromWire(manifestQuery.data),
    [manifestQuery.data]
  );
  useEffect(() => {
    if (!manifest) return;
    startHostModuleDownloads(manifest, null);
    startHostModuleDownloads(manifest, parts.kitLayers.map(kitLayerModule));
  }, [manifest, parts]);
  return null;
}
