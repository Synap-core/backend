"use client";

/**
 * The local pack's ONE live state for every page of this tab (mounted once
 * in `providers.tsx`): the settings of this browser, the connection to the
 * renderer dev server (its status and manifest, read and checked again on
 * every `build-ok` from its `/events`), and what the frames read from it
 * (`useLocalPack`, `useCellDefinition`).
 *
 * POD ADMINS ONLY: for anyone else the provider holds nothing, opens no
 * connection, and every read stays the pod's. Nothing is written to the pod.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  LOCAL_PACK_PATHS,
  readLocalPackCellKey,
  type LocalPackCell,
  type LocalPackUse,
} from "@synap-core/types/renderables";
import { trpc } from "../../../../../lib/trpc";
import type { FrameSurface } from "../frame-read-door";
import type { HostModuleFetcher } from "../host-module-fetch";
import type { HostModuleSource } from "../use-host-modules";
import {
  drawnRead,
  localPackReducer,
  overlayOf,
  type LocalPackConnection,
  type LocalPackOverlay,
  type LocalPackSettings,
  type LocalPackTab,
} from "./local-pack-model";
import {
  checkedOrigin,
  localCellAsDefinition,
  localModuleFetcher,
  readLocalCell,
  readLocalPack,
} from "./local-pack-reads";
import {
  loadLocalPackSettings,
  loadLocalPackTab,
  localPackStoreVersion,
  saveLocalPackSettings,
  saveLocalPackTab,
  subscribeLocalPackStore,
} from "./local-pack-store";

export interface LocalPackContextValue {
  /** A pod admin, signed in: the local pack can be used here. */
  available: boolean;
  settings: LocalPackSettings | null;
  tab: LocalPackTab | null;
  connection: LocalPackConnection;
  /** Who draws what locally, for the overlay (null: nothing draws locally). */
  overlay: LocalPackOverlay | null;
  /** The frames' module source while the pack draws, else null. */
  modules: HostModuleSource | null;
  /** The last error the server or the checks gave, for Details. */
  detail: string | null;
  connect(url: string): void;
  setUse(use: LocalPackUse): void;
  setWrites(on: boolean): void;
  retry(): void;
  stop(): void;
}

const OFF: LocalPackContextValue = {
  available: false,
  settings: null,
  tab: null,
  connection: { state: "off" },
  overlay: null,
  modules: null,
  detail: null,
  connect: () => undefined,
  setUse: () => undefined,
  setWrites: () => undefined,
  retry: () => undefined,
  stop: () => undefined,
};

const LocalPackContext = createContext<LocalPackContextValue>(OFF);

/** The local pack as this tab sees it (`OFF` outside the provider or for a non-admin). */
export function useLocalPack(): LocalPackContextValue {
  return useContext(LocalPackContext);
}

export function LocalPackProvider({
  signedIn,
  isAdmin,
  children,
}: {
  signedIn: boolean;
  /**
   * The proxy found a pod admin (`x-pod-console-role`). On a page where it
   * did not ask (`/open/*`), the provider asks the pod's admin check itself,
   * and only when this browser holds a local pack.
   */
  isAdmin: boolean;
  children: ReactNode;
}) {
  const storeVersion = useSyncExternalStore(
    subscribeLocalPackStore,
    localPackStoreVersion,
    () => 0
  );
  const stored = useMemo(
    () => (signedIn ? loadLocalPackSettings() !== null : false),
    [signedIn, storeVersion]
  );
  // The same "may I admin?" read the proxy asks (`sync.getStatus`, admins only).
  const adminCheck = trpc.sync.getStatus.useQuery(undefined, {
    enabled: signedIn && !isAdmin && stored,
    retry: false,
    staleTime: 5 * 60_000,
  });
  const enabled =
    signedIn &&
    (isAdmin || (adminCheck.data !== undefined && !adminCheck.error));
  // Re-read on every store change (the version is the dependency).
  const settings = useMemo(
    () => (enabled ? loadLocalPackSettings() : null),
    [enabled, storeVersion]
  );
  const tab = useMemo(
    () => (enabled && settings ? loadLocalPackTab() : null),
    [enabled, settings, storeVersion]
  );
  const [connection, dispatch] = useReducer(localPackReducer, {
    state: "off",
  } as LocalPackConnection);
  const detailRef = useRef<string | null>(null);
  const url = settings?.url ?? null;
  const [attempt, bump] = useReducer((n: number) => n + 1, 0);

  useEffect(() => {
    if (!enabled || !url) {
      dispatch({ type: "stop" });
      return;
    }
    let live = true;
    dispatch({ type: "connect" });
    const readNow = async () => {
      try {
        const result = await readLocalPack(url);
        if (!live) return;
        if (result.kind === "not-built") {
          const b = result.status.build;
          if (b.state === "failed") {
            detailRef.current = b.error;
            dispatch({ type: "build-failed", error: b.error });
          }
          return;
        }
        detailRef.current = result.problems.join("\n") || null;
        dispatch({
          type: "read",
          read: result.read,
          problems: result.problems,
        });
      } catch (err) {
        if (!live) return;
        // raw-detail: behind the banner's Details disclosure only
        detailRef.current = err instanceof Error ? err.message : String(err);
        dispatch({ type: "unreachable" });
      }
    };
    void readNow();
    let events: EventSource | null = null;
    try {
      events = new EventSource(
        `${checkedOrigin(url)}${LOCAL_PACK_PATHS.events}`
      );
    } catch {
      dispatch({ type: "unreachable" });
    }
    const onStarted = () => dispatch({ type: "build-started" });
    const onOk = () => {
      dispatch({ type: "build-ok" });
      void readNow();
    };
    const onFailed = (e: Event) => {
      let error = "The build failed.";
      try {
        error = (JSON.parse((e as MessageEvent).data) as { error: string })
          .error;
      } catch {
        // A malformed event still says the build failed.
      }
      detailRef.current = error;
      dispatch({ type: "build-failed", error });
    };
    const onError = () => {
      detailRef.current = "The local pack stopped answering.";
      dispatch({ type: "unreachable" });
    };
    // The stream says where the build stands on (re)connect: `build-ok` reads it.
    events?.addEventListener("build-started", onStarted);
    events?.addEventListener("build-ok", onOk);
    events?.addEventListener("build-failed", onFailed);
    events?.addEventListener("error", onError);
    return () => {
      live = false;
      events?.close();
    };
  }, [enabled, url, attempt]);

  const read = drawnRead(connection);
  const modules = useMemo<HostModuleSource | null>(() => {
    if (!read || !url) return null;
    const fetchModule: HostModuleFetcher = localModuleFetcher(url);
    return { manifest: read.manifest, fetchModule };
  }, [read, url]);

  const connect = useCallback((next: string) => {
    const origin = checkedOrigin(next);
    const held = loadLocalPackSettings();
    saveLocalPackSettings({
      url: origin,
      use: held?.url === origin ? held.use : { mode: "everything" },
    });
  }, []);
  const setUse = useCallback(
    (use: LocalPackUse) => {
      if (settings) saveLocalPackSettings({ ...settings, use });
    },
    [settings]
  );
  const setWrites = useCallback((on: boolean) => {
    saveLocalPackTab({ ...loadLocalPackTab(), writes: on });
  }, []);
  const stop = useCallback(() => saveLocalPackSettings(null), []);

  const value = useMemo<LocalPackContextValue>(
    () =>
      enabled
        ? {
            available: true,
            settings,
            tab,
            connection,
            overlay: overlayOf(connection, settings),
            modules,
            detail: detailRef.current,
            connect,
            setUse,
            setWrites,
            retry: bump,
            stop,
          }
        : OFF,
    [
      enabled,
      settings,
      tab,
      connection,
      modules,
      connect,
      setUse,
      setWrites,
      stop,
    ]
  );
  return (
    <LocalPackContext.Provider value={value}>
      {children}
    </LocalPackContext.Provider>
  );
}

// ── Local cells: one read per cell per build, shared by the page ───────────

type LocalCellEntry =
  | { state: "pending" }
  | { state: "ready"; data: LocalPackCell }
  | { state: "failed"; error: Error };

/** By `<url> <key> <build version>`; the last ready one by `<url> <key>`. */
const localCells = new Map<string, LocalCellEntry>();
const lastReadyCell = new Map<string, LocalPackCell>();
const cellListeners = new Set<() => void>();
let cellVersion = 0;

function publishCell(id: string, entry: LocalCellEntry): void {
  localCells.set(id, entry);
  cellVersion += 1;
  for (const l of cellListeners) l();
}

function subscribeCells(listener: () => void): () => void {
  cellListeners.add(listener);
  return () => cellListeners.delete(listener);
}

/** Drop every local cell read (tests, Stop). */
export function forgetLocalCells(): void {
  localCells.clear();
  lastReadyCell.clear();
  cellVersion += 1;
}

/** Start the read of one local cell for one build, unless it is held (a failed one with `again`). */
function startLocalCell(
  url: string,
  key: string,
  version: string,
  again = false
) {
  const id = `${url} ${key} ${version}`;
  const held = localCells.get(id);
  if (held && !(again && held.state === "failed")) return;
  publishCell(id, { state: "pending" });
  readLocalCell(url, key).then(
    (data) => {
      lastReadyCell.set(`${url} ${key}`, data);
      publishCell(id, { state: "ready", data });
    },
    (err: unknown) =>
      publishCell(id, {
        state: "failed",
        error: err instanceof Error ? err : new Error(String(err)),
      })
  );
}

/** A cell definition read, as `CellByKey` takes it (the tRPC query's shape). */
export interface CellDefinitionRead {
  data: unknown;
  error: { message: string; data?: { code?: string | null } | null } | null;
  isLoading: boolean;
  refetch: () => unknown;
  /** Set for a local pack's cell: where its frame's modules and reads come from. */
  local: {
    modules: HostModuleSource;
    draftId: string;
    readOnly: boolean;
  } | null;
}

/**
 * How a local cell's frame host reads and writes: as the tab's draft (the
 * pod never stored its code), and nothing while the person has not turned
 * writes on for the tab. A pod cell (null): its own type, unchanged.
 */
export function localCellFrameHost(
  local: Pick<
    NonNullable<CellDefinitionRead["local"]>,
    "draftId" | "readOnly"
  > | null
): { readSurface?: FrameSurface; readOnly: boolean } {
  return local
    ? {
        readSurface: { kind: "draft", draftId: local.draftId },
        readOnly: local.readOnly,
      }
    : { readOnly: false };
}

/**
 * THE cell source read of a frame (the third read of the seam, beside the
 * status and the host modules): a `local:<slug>:<key>` cell from the local
 * pack (not kept on disk, read again on every build), any other from the
 * pod (`widgetDefinitions.get`, on the viewer's floor), unchanged.
 */
export function useCellDefinition(cellKey: string): CellDefinitionRead {
  const local = useLocalPack();
  const parts = readLocalPackCellKey(cellKey);
  const pod = trpc.widgetDefinitions.get.useQuery(
    { typeKey: cellKey },
    // "" names no cell (`useDrawsProposedEdit`): nothing is read.
    { retry: false, enabled: parts === null && cellKey !== "" }
  );
  const read = drawnRead(local.connection);
  const url = local.settings?.url ?? null;
  const version = read?.status.bundle.version ?? null;
  useSyncExternalStore(
    subscribeCells,
    () => cellVersion,
    () => 0
  );
  const key = parts?.key ?? null;
  useEffect(() => {
    if (key && url && version) startLocalCell(url, key, version);
  }, [key, url, version]);
  const entry =
    key && url && version
      ? localCells.get(`${url} ${key} ${version}`)
      : undefined;
  // The previous build's cell keeps drawing while the next one is read.
  const shown =
    entry?.state === "ready"
      ? entry.data
      : key && url
        ? lastReadyCell.get(`${url} ${key}`)
        : undefined;
  const writesOn = local.tab?.writes ?? false;
  // One object per build and writes setting: a frame builds its srcdoc from
  // it, so a new but equal object every render would reload the frame.
  const data = useMemo(
    () => (shown ? localCellAsDefinition(shown, writesOn) : undefined),
    [shown, writesOn]
  );
  if (parts === null) {
    return {
      data: pod.data,
      error: pod.error,
      isLoading: pod.isLoading,
      refetch: () => pod.refetch(),
      local: null,
    };
  }
  if (!url || !local.modules || !local.tab) {
    return {
      data: undefined,
      error: { message: "The local pack is not drawing in this tab." },
      isLoading: false,
      refetch: () => local.retry(),
      local: null,
    };
  }
  return {
    data,
    error:
      entry?.state === "failed" && !shown
        ? // raw-detail: the cell failure draws it behind Details only
          { message: entry.error.message }
        : null,
    isLoading: !shown && entry?.state !== "failed",
    refetch: () => {
      if (key && url && version) startLocalCell(url, key, version, true);
    },
    local: {
      modules: local.modules,
      draftId: local.tab.draftId,
      readOnly: !writesOn,
    },
  };
}
