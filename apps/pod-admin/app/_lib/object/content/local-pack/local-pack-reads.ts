"use client";

/**
 * The local pack's reads, from the renderer dev server (never the pod):
 * its status and manifest checked with the install's own checks a browser
 * can run (`localPackProblems`, `unmetRendererBundleRequirements`), its
 * modules by sha256 with each one's hash and size checked
 * (`localPackModuleProblem`), and a cell's definition. Every read is plain
 * `fetch` with no credentials and no cache, and none of it is kept in the
 * persisted query cache (a non-tRPC key is never written to disk,
 * `lib/query-persist.ts`).
 *
 * Only a loopback http origin is read (`localPackAddress`): the caller's
 * address is checked again here, so no path reaches another origin.
 */

import {
  LOCAL_PACK_PATHS,
  localPackAddress,
  localPackManifestDigestText,
  localPackModuleProblem,
  localPackProblems,
  type LocalPackCell,
  type LocalPackManifest,
  type LocalPackStatus,
} from "@synap-core/types/renderables";
import { unmetRendererBundleRequirements } from "@synap-core/types/cell-bridge";
import { HostModuleFetchError } from "../host-module-fetch";
import type { LocalPackRead } from "./local-pack-model";

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/** The checked origin, or a thrown error naming why it is refused. */
export function checkedOrigin(url: string): string {
  const address = localPackAddress(url);
  if (!address.ok) {
    throw new Error(
      `A local pack is read only from http on this computer (localhost or 127.0.0.1): ${address.reason}.`
    );
  }
  return address.origin;
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text)
  );
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

const NO_CACHE: RequestInit = { credentials: "omit", cache: "no-store" };

async function getJson<T>(
  fetchImpl: FetchLike,
  url: string
): Promise<T | null> {
  const res = await fetchImpl(url, NO_CACHE);
  if (res.status === 503) return null;
  if (!res.ok) throw new HostModuleFetchError(res.status);
  return (await res.json()) as T;
}

export type LocalPackReadResult =
  | { kind: "read"; read: LocalPackRead; problems: string[] }
  /** The server answers but has no good build yet (its status says why). */
  | { kind: "not-built"; status: LocalPackStatus };

/**
 * Read and check the pack: its status, its manifest, the digest of the
 * manifest against its set identity. Throws when the server does not answer.
 */
export async function readLocalPack(
  url: string,
  fetchImpl: FetchLike = fetch
): Promise<LocalPackReadResult> {
  const origin = checkedOrigin(url);
  const status = await getJson<LocalPackStatus>(
    fetchImpl,
    `${origin}${LOCAL_PACK_PATHS.status}`
  );
  if (!status || typeof status !== "object" || !("build" in status)) {
    throw new Error("The address answered something that is not a local pack.");
  }
  if (!status.bundle) return { kind: "not-built", status };
  const manifest = await getJson<LocalPackManifest>(
    fetchImpl,
    `${origin}${LOCAL_PACK_PATHS.manifest}`
  );
  if (!manifest) return { kind: "not-built", status };
  const digest = await sha256Hex(localPackManifestDigestText(manifest));
  const problems = localPackProblems({
    status,
    manifest,
    manifestDigestSha256: digest,
  });
  const read: LocalPackRead = {
    status: status as LocalPackRead["status"],
    manifest,
    unmet: unmetRendererBundleRequirements({
      bundleApi: 1,
      requires: status.requires ?? undefined,
    }),
    builtAt: status.build.state === "ok" ? status.build.at : null,
  };
  return { kind: "read", read, problems };
}

/**
 * One local module by sha256, its bytes checked against that sha256 and the
 * pod's module ceiling before anything runs it. A mismatch is a failed
 * download (the frame shows it with Retry), never a drawn frame.
 */
export function localModuleFetcher(
  url: string,
  fetchImpl: FetchLike = fetch
): (sha256: string) => Promise<string> {
  const origin = checkedOrigin(url);
  return async (sha256) => {
    let res: Response;
    try {
      res = await fetchImpl(
        `${origin}${LOCAL_PACK_PATHS.modulePrefix}${sha256}`,
        { credentials: "omit" }
      );
    } catch (err) {
      throw new HostModuleFetchError(null, err);
    }
    if (!res.ok) throw new HostModuleFetchError(res.status);
    const source = await res.text();
    const problem = localPackModuleProblem({
      module: sha256.slice(0, 12),
      expectedSha256: sha256,
      actualSha256: await sha256Hex(source),
      source,
    });
    if (problem) throw new Error(problem);
    return source;
  };
}

/** One local cell's definition, as `widgetDefinitions.get` answers a frame cell. */
export async function readLocalCell(
  url: string,
  key: string,
  fetchImpl: FetchLike = fetch
): Promise<LocalPackCell> {
  const origin = checkedOrigin(url);
  const cell = await getJson<LocalPackCell>(
    fetchImpl,
    `${origin}${LOCAL_PACK_PATHS.cellPrefix}${encodeURIComponent(key)}`
  );
  if (!cell) throw new Error("The local pack is rebuilding.");
  return cell;
}

/**
 * A local cell as the frame host reads it: its writes dropped while the
 * person has not turned writes on for this tab, so a writing cell runs
 * read-only (it joins no live room: `roomTargetFor` reads `writes`).
 */
export function localCellAsDefinition(
  cell: LocalPackCell,
  writesOn: boolean
): LocalPackCell {
  if (writesOn || !cell.writes) return cell;
  const { writes: _dropped, ...readOnly } = cell;
  return readOnly;
}
