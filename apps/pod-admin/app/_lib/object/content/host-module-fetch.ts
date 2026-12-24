"use client";

/**
 * The renderer bundle's host modules, each read at its sha-addressed,
 * immutable URL (decision a2e3315c): `renderers.hostModuleManifest` names
 * every module of the active set with the sha256 its install recorded, and
 * `${POD_URL}/api/renderers/modules/<sha256>` answers that module's source
 * with `Cache-Control: immutable`. The browser's HTTP cache then serves a
 * later page load (a new tab, a reload) without a download.
 *
 * ONE module-level map of downloads by sha256: every frame of the page that
 * needs a module shares one request, pending or done. A failed download stays
 * failed (a frame shows it with Retry) until it is asked again by
 * {@link fetchHostModule}, which starts it anew; a transient failure (no
 * answer, a 5xx) is tried again ONCE by itself first, as the tRPC reads are
 * (`HOST_MODULES_READ_RETRIES`).
 *
 * The sandboxed frame never fetches these URLs: the console hands it the
 * sources, in its srcdoc or over the module door, as before.
 */

import { podUrl as readPodUrl } from "../../../../lib/pod-address";
import { looksTransient } from "./draw-failure";

/** How many times a transient failure of a read is tried again by itself. */
export const HOST_MODULES_READ_RETRIES = 1;

/** One module of the set, by name and sha256 (`renderers.hostModuleManifest`). */
export interface HostModuleManifest {
  setSha256: string;
  kitExports: readonly string[];
  modules: ReadonlyArray<{ module: string; sha256: string }>;
}

const SHA256 = /^[0-9a-f]{64}$/;

/**
 * The pod's manifest answer, or null when it is not a usable one (a module
 * without a name or a well-formed sha): a broken answer, never an empty set.
 */
export function manifestFromWire(data: unknown): HostModuleManifest | null {
  if (!data || typeof data !== "object") return null;
  const wire = data as {
    setSha256?: unknown;
    kitExports?: unknown;
    modules?: unknown;
  };
  if (typeof wire.setSha256 !== "string" || !Array.isArray(wire.modules)) {
    return null;
  }
  const modules: Array<{ module: string; sha256: string }> = [];
  for (const entry of wire.modules as unknown[]) {
    const e = entry as { module?: unknown; sha256?: unknown } | null;
    if (
      !e ||
      typeof e.module !== "string" ||
      typeof e.sha256 !== "string" ||
      !SHA256.test(e.sha256)
    ) {
      return null;
    }
    modules.push({ module: e.module, sha256: e.sha256 });
  }
  const kitExports = Array.isArray(wire.kitExports)
    ? wire.kitExports.filter((k): k is string => typeof k === "string")
    : [];
  return { setSha256: wire.setSha256, kitExports, modules };
}

/** The immutable URL of one module. */
export function hostModuleUrl(podUrl: string, sha256: string): string {
  return `${podUrl}/api/renderers/modules/${sha256}`;
}

/**
 * A failed module download, shaped like a failed tRPC read (`data.httpStatus`)
 * so `readFailure` and `looksTransient` read it the same way. It never
 * carries a code: a module the set no longer has (404, the bundle was
 * replaced) is a FAILED draw, never "no bundle installed".
 */
export class HostModuleFetchError extends Error {
  readonly data: { httpStatus: number } | undefined;
  constructor(httpStatus: number | null, cause?: unknown) {
    super(
      httpStatus === null
        ? "The renderer module could not be downloaded."
        : `The pod answered ${httpStatus} for a renderer module.`,
      cause === undefined ? undefined : { cause }
    );
    this.name = "HostModuleFetchError";
    this.data = httpStatus === null ? undefined : { httpStatus };
  }
}

type Download =
  | { state: "pending"; promise: Promise<string> }
  | { state: "ready"; promise: Promise<string>; source: string }
  | { state: "failed"; promise: Promise<string>; error: unknown };

/** Every download of this page, by sha256. */
const downloads = new Map<string, Download>();
/** The sets assembled from settled downloads: one object per set and names. */
const assembled = new Map<string, HostModulesAnswer>();
const listeners = new Set<() => void>();
let version = 0;

/** A download started or settled: every reader re-reads. */
function publish(sha256: string, next: Download): void {
  downloads.set(sha256, next);
  version += 1;
  for (const listener of listeners) listener();
}

/** Subscribe to every started or settled download (a `useSyncExternalStore` source). */
export function subscribeHostModuleDownloads(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Changes whenever a download starts or settles (a `useSyncExternalStore` snapshot). */
export function hostModuleDownloadsVersion(): number {
  return version;
}

/** Where one module's download stands, or undefined when never asked. */
export function hostModuleDownload(sha256: string): Download | undefined {
  return downloads.get(sha256);
}

/** Drop every download (tests). */
export function forgetHostModuleDownloads(): void {
  downloads.clear();
  assembled.clear();
  version += 1;
}

async function downloadOnce(
  url: string,
  fetchImpl: typeof fetch
): Promise<string> {
  let res: Response;
  try {
    res = await fetchImpl(url, { credentials: "include" });
  } catch (err) {
    throw new HostModuleFetchError(null, err);
  }
  if (!res.ok) throw new HostModuleFetchError(res.status);
  try {
    return await res.text();
  } catch (err) {
    throw new HostModuleFetchError(null, err);
  }
}

/**
 * One module's source by its sha256: the download already pending or done
 * for it, else a new one (a failed one is asked anew). With the reader's own
 * session (`credentials: "include"`, as every tRPC call this console makes to
 * `podUrl()`).
 */
export function fetchHostModule(
  sha256: string,
  podUrl: string = readPodUrl(),
  fetchImpl: typeof fetch = fetch
): Promise<string> {
  const url = hostModuleUrl(podUrl, sha256);
  return downloadHostModule(sha256, async () => {
    for (let failures = 0; ; failures++) {
      try {
        return await downloadOnce(url, fetchImpl);
      } catch (err) {
        if (failures < HOST_MODULES_READ_RETRIES && looksTransient(err)) {
          continue;
        }
        throw err;
      }
    }
  });
}

/** Where a module's bytes come from: the pod's module door, or a local pack's (`local-pack-reads.ts`). */
export type HostModuleFetcher = (sha256: string) => Promise<string>;

/** The pod's own module door, the default fetcher. */
export const podHostModuleFetcher: HostModuleFetcher = (sha256) =>
  fetchHostModule(sha256);

/**
 * One module's source by its sha256 through `load`, into the page's ONE map
 * of downloads: the download already pending or done for that sha256, else
 * a new one (a failed one is asked anew). A sha256 names the bytes, so two
 * sources of the same module share one download.
 */
export function downloadHostModule(
  sha256: string,
  load: () => Promise<string>
): Promise<string> {
  const held = downloads.get(sha256);
  if (held && held.state !== "failed") return held.promise;
  const promise = load();
  publish(sha256, { state: "pending", promise });
  promise.then(
    (source) => {
      if (downloads.get(sha256)?.promise === promise) {
        publish(sha256, { state: "ready", promise, source });
      }
    },
    (error: unknown) => {
      if (downloads.get(sha256)?.promise === promise) {
        publish(sha256, { state: "failed", promise, error });
      }
    }
  );
  return promise;
}

/** What `renderers.hostModules` answered: the set's sha, its sources by module name. */
export interface HostModulesAnswer {
  notModified: false;
  setSha256: string;
  modules: Record<string, string>;
  kitExports: readonly string[];
}

/**
 * The manifest's entries for `names` (a module the set lacks is left out),
 * or, with `names` null, the BASE set: every module but the kit layers
 * (`kit:<layer>`), as `renderers.hostModules` answered with no `modules`.
 */
export function manifestEntries(
  manifest: HostModuleManifest,
  names: readonly string[] | null
): ReadonlyArray<{ module: string; sha256: string }> {
  if (names === null) {
    return manifest.modules.filter((m) => !m.module.startsWith("kit:"));
  }
  const wanted = new Set(names);
  return manifest.modules.filter((m) => wanted.has(m.module));
}

/** A read as the host-module states take it (`HostModulesQuery`). */
export interface HostModulesRead {
  isLoading: boolean;
  error: { data?: { httpStatus?: number | null } | null } | null;
  data: HostModulesAnswer | undefined;
}

/**
 * Where the downloads of `names` stand, synchronously (a render reads it): a
 * failure wins, then loading (a module never asked or still pending), else
 * the answer, ONE object per set and names, so a frame built from it is
 * built once.
 */
export function hostModulesRead(
  manifest: HostModuleManifest,
  names: readonly string[] | null
): HostModulesRead {
  const entries = manifestEntries(manifest, names);
  let loading = false;
  const modules: Record<string, string> = {};
  for (const { module, sha256 } of entries) {
    const download = downloads.get(sha256);
    if (download?.state === "failed") {
      return {
        isLoading: false,
        error: download.error as HostModulesRead["error"],
        data: undefined,
      };
    }
    if (download?.state === "ready") modules[module] = download.source;
    else loading = true;
  }
  if (loading) return { isLoading: true, error: null, data: undefined };
  const key = `${manifest.setSha256} ${entries.map((e) => `${e.module}=${e.sha256}`).join(" ")}`;
  let answer = assembled.get(key);
  if (!answer) {
    answer = {
      notModified: false,
      setSha256: manifest.setSha256,
      modules,
      kitExports: manifest.kitExports,
    };
    assembled.set(key, answer);
  }
  return { isLoading: false, error: null, data: answer };
}

/**
 * Start every download `names` needs that was never asked, and, with
 * `again`, every one that failed (a person's Retry). A pending or done one is
 * left alone: concurrent frames share it.
 */
export function startHostModuleDownloads(
  manifest: HostModuleManifest,
  names: readonly string[] | null,
  again = false,
  fetcher: HostModuleFetcher = podHostModuleFetcher
): void {
  for (const { sha256 } of manifestEntries(manifest, names)) {
    const download = downloads.get(sha256);
    if (!download || (again && download.state === "failed")) {
      // Its outcome is read from the map; this promise is not awaited here.
      const started =
        fetcher === podHostModuleFetcher
          ? fetchHostModule(sha256)
          : downloadHostModule(sha256, () => fetcher(sha256));
      started.catch(() => {});
    }
  }
}

/**
 * The modules `names` names, read through the manifest and the shared
 * downloads (the module door's read). Throws on any failed download.
 */
export async function readHostModulesFromManifest(
  manifest: HostModuleManifest,
  names: readonly string[] | null,
  fetchModule: (sha256: string) => Promise<string> = (sha) =>
    fetchHostModule(sha)
): Promise<HostModulesAnswer> {
  const entries = manifestEntries(manifest, names);
  const sources = await Promise.all(
    entries.map(async (e) => [e.module, await fetchModule(e.sha256)] as const)
  );
  return {
    notModified: false,
    setSha256: manifest.setSha256,
    modules: Object.fromEntries(sources),
    kitExports: manifest.kitExports,
  };
}
