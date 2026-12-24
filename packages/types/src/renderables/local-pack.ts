/**
 * The LOCAL PACK contract (decision d983fb6d, plan a12d63d3 §5, phase P3):
 * a renderer pack served from the person's own computer by the renderer dev
 * server (app-bases `packages/workspace-templates/scripts/dev-renderer-bundle.mjs`,
 * `127.0.0.1:4777`), drawn by pod admin in that browser only, layered over
 * the pod's own choices. Never installed, never stored on the pod.
 *
 * The dev server answers the SAME shapes the pod answers, so pod admin reads
 * a local pack with the parsers it reads the pod with:
 *
 *   GET /status                   `renderers.status`, plus `build`, `session`, `requires`
 *   GET /manifest                 `renderers.hostModuleManifest`
 *   GET /api/renderers/modules/:sha256   one host module's source (the pod's own
 *                                 path, so `hostModuleUrl(base, sha)` serves both)
 *   GET /cells/:key               a cell as `widgetDefinitions.get` gives a frame
 *                                 what it needs (`key` = the bundle key `board`
 *                                 or the full type key `cell:<slug>:board`)
 *   GET /cells/by-sha/:sha256     the same, by the cell code's sha256
 *   GET /events                   server-sent `build-started`, `build-ok`, `build-failed`
 *   GET /harness                  a page drawing any cell against the sample world
 *
 * Both sides read this module: the dev server builds its answers with the
 * `localPack*Of` functions, pod admin checks them with `localPackAddress`,
 * `localPackProblems` and `localPackModuleProblem`.
 *
 * Browser access (spike, 9 Dec 2026, Chromium 158): an https pod page may
 * fetch `http://localhost` / `http://127.0.0.1` with no mixed-content block
 * once the person allowed the site's local network access (Chrome's Local
 * Network Access prompt, asked once per site). The server then needs only
 * `Access-Control-Allow-Origin` for simple GETs (no custom request header,
 * so no preflight); it also answers `Access-Control-Allow-Private-Network`
 * for older Chromes that preflight. Safari was not tested; the fallback is
 * https on the loopback with a local certificate.
 *
 * LEAF: type-only imports outside `renderables` and `cell-bridge`'s pure files.
 */

import type { InstalledRenderer } from "../renderer-resolution/index.js";
import { CELL_FRAME_MAX_BYTES } from "../cell-bridge/frame-size.js";
import { CELL_FRAME_INPUTS_CONFIG_KEY } from "../cell-bridge/proposed-input.js";
import {
  packCellForContentType,
  type RendererContentType,
} from "./content-types.js";
import {
  RENDERER_BUNDLE_MAX_MODULE_BYTES,
  rendererSetDigestText,
  type RendererBundleDefaults,
  type RendererBundleDefinition,
  type RendererBundleRequires,
} from "./renderer-bundle.js";

/** The dev server's port and host (it listens on the loopback only). */
export const LOCAL_PACK_PORT = 4777;
export const LOCAL_PACK_HOST = "127.0.0.1";
/** The address pod admin offers by default. */
export const LOCAL_PACK_DEFAULT_URL = `http://localhost:${LOCAL_PACK_PORT}`;

/** The dev server's paths (module header). */
export const LOCAL_PACK_PATHS = {
  status: "/status",
  manifest: "/manifest",
  /** The pod's own module path (`/api/renderers/modules/<sha256>`). */
  modulePrefix: "/api/renderers/modules/",
  cellPrefix: "/cells/",
  cellByShaPrefix: "/cells/by-sha/",
  events: "/events",
  harness: "/harness",
} as const;

/** The server-sent events of `/events` (the event name is `type`). */
export const LOCAL_PACK_EVENT_TYPES = [
  "build-started",
  "build-ok",
  "build-failed",
] as const;
export type LocalPackEventType = (typeof LOCAL_PACK_EVENT_TYPES)[number];

export type LocalPackEvent =
  | { type: "build-started"; at: string }
  | { type: "build-ok"; version: string; at: string; warnings: string[] }
  | { type: "build-failed"; error: string; at: string };

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set([
  "localhost",
  "127.0.0.1",
  "[::1]",
]);

export type LocalPackAddress =
  | { ok: true; origin: string }
  | {
      ok: false;
      reason: "not-a-url" | "not-http" | "not-loopback" | "has-credentials";
    };

/**
 * The address a local pack may be read from: plain `http` on the loopback
 * (`localhost`, `127.0.0.1`, `[::1]`), any port, no credentials. Anything
 * else is refused: a local pack is code from the person's own computer, and
 * no other origin may stand in for it. A bare `localhost:4777` is read as
 * `http://localhost:4777`. Answers the origin (no path, no trailing slash).
 */
export function localPackAddress(input: string): LocalPackAddress {
  const raw = input.trim();
  if (!raw) return { ok: false, reason: "not-a-url" };
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw)
    ? raw
    : `http://${raw}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return { ok: false, reason: "not-a-url" };
  }
  if (url.protocol !== "http:") return { ok: false, reason: "not-http" };
  if (url.username || url.password)
    return { ok: false, reason: "has-credentials" };
  if (!LOOPBACK_HOSTS.has(url.hostname.toLowerCase()))
    return { ok: false, reason: "not-loopback" };
  return { ok: true, origin: url.origin };
}

/** The pack's identity, as `renderers.status` names the pod's (`bundle`). */
export interface LocalPackBundleMeta {
  slug: string;
  version: string;
  setSha256: string;
  reactVersion: string;
}

/** Where the dev server's build stands. `lastOk` = the drawing kept meanwhile. */
export type LocalPackBuild =
  | {
      state: "building";
      since: string;
      lastOk: { version: string; at: string } | null;
    }
  | { state: "ok"; version: string; at: string; warnings: string[] }
  | {
      state: "failed";
      error: string;
      at: string;
      lastOk: { version: string; at: string } | null;
    };

/**
 * `GET /status`: `renderers.status`'s shape (`bundle`, `defaults`,
 * `installed`, its cells keyed `cell:<slug>:<key>` as the pod keys them),
 * plus what only a local pack has. `bundle` is null until a first build
 * succeeded.
 */
export interface LocalPackStatus {
  bundle: LocalPackBundleMeta | null;
  defaults: RendererBundleDefaults;
  installed: InstalledRenderer[];
  /** What the pack needs from the pod (the definition's `requires`). */
  requires: RendererBundleRequires | null;
  build: LocalPackBuild;
  /** The work session the server was started for (`--session`), for Comment (P4). */
  session: { id: string } | null;
}

/** `GET /manifest`: `renderers.hostModuleManifest`'s shape. */
export interface LocalPackManifest {
  setSha256: string;
  kitExports: string[];
  modules: Array<{ module: string; sha256: string }>;
}

/**
 * `GET /cells/:key`: what `widgetDefinitions.get` answers for an installed
 * bundle cell, the fields a frame host reads (`moduleCellSource`,
 * `roomTargetFor`, `cellDeclaresInput`), plus the checks' inputs.
 */
export interface LocalPackCell {
  typeKey: string;
  name: string;
  rendererType: "frame";
  rendererSource: string;
  sha256: string;
  contentKind: string;
  viewRendererViewTypes: string[];
  workspaceId: null;
  kitImports: string[];
  kitLayerImports?: Record<string, string[]>;
  writes?: Array<{ op: string }>;
  defaultConfig: Record<string, unknown>;
}

/** A bundle cell's type key, as the pod installs it. */
function podCellKey(slug: string, key: string): string {
  return `cell:${slug}:${key}`;
}

/** `GET /status` from a built definition. */
export function localPackStatusOf(
  definition: RendererBundleDefinition | null,
  extras: { build: LocalPackBuild; session: string | null }
): LocalPackStatus {
  const session = extras.session ? { id: extras.session } : null;
  if (!definition) {
    return {
      bundle: null,
      defaults: {},
      installed: [],
      requires: null,
      build: extras.build,
      session,
    };
  }
  const slug = definition._meta.slug;
  return {
    bundle: {
      slug,
      version: definition._meta.version,
      setSha256: definition.setSha256,
      reactVersion: definition.reactVersion,
    },
    defaults: definition.defaults ?? {},
    installed: definition.cells
      .map((c) => ({
        key: podCellKey(slug, c.key),
        runtime: "frame" as const,
        contentKind: c.contentKind ?? null,
        viewTypes: c.viewTypes ?? [],
      }))
      .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)),
    requires: definition.requires ?? null,
    build: extras.build,
    session,
  };
}

/** `GET /manifest` from a built definition: every module, by name, sorted. */
export function localPackManifestOf(
  definition: RendererBundleDefinition
): LocalPackManifest {
  const modules = Object.entries(definition.hostModules)
    .filter(
      (e): e is [string, { source: string; sha256: string }] =>
        e[1] !== undefined
    )
    .map(([module, m]) => ({ module, sha256: m.sha256 }))
    .sort((a, b) => (a.module < b.module ? -1 : a.module > b.module ? 1 : 0));
  return {
    setSha256: definition.setSha256,
    kitExports: [...definition.kitExports],
    modules,
  };
}

/**
 * `GET /cells/:key` from a built definition: `key` is the bundle key
 * (`board`) or the pod's type key (`cell:<slug>:board`); null when the pack
 * has no such cell. `defaultConfig` carries what install writes there
 * (`editorSchema`, the declared inputs), so a host reads it as it reads an
 * installed cell.
 */
export function localPackCellOf(
  definition: RendererBundleDefinition,
  key: string
): LocalPackCell | null {
  const slug = definition._meta.slug;
  const prefix = `cell:${slug}:`;
  const bare = key.startsWith(prefix) ? key.slice(prefix.length) : key;
  const cell = definition.cells.find((c) => c.key === bare);
  if (!cell) return null;
  return {
    typeKey: podCellKey(slug, cell.key),
    name: cell.name,
    rendererType: "frame",
    rendererSource: cell.code,
    sha256: cell.sha256,
    contentKind: cell.contentKind,
    viewRendererViewTypes: cell.viewTypes ?? [],
    workspaceId: null,
    kitImports: [...cell.kitImports],
    ...(cell.kitLayerImports ? { kitLayerImports: cell.kitLayerImports } : {}),
    ...(cell.writes && cell.writes.length > 0
      ? { writes: cell.writes.map((w) => ({ op: w.op })) }
      : {}),
    defaultConfig: {
      ...(cell.editorSchema !== undefined
        ? { editorSchema: cell.editorSchema }
        : {}),
      ...(cell.inputs && cell.inputs.length > 0
        ? { [CELL_FRAME_INPUTS_CONFIG_KEY]: [...cell.inputs] }
        : {}),
      // A map cell's tile grant (`mapTiles: true`, lane map), where install
      // stores it and every host reads it (`cellFrameImageHosts`: the one
      // tile origin of `SYNAP_MAP_TILES` added to the frame's img-src). The
      // key is `CELL_FRAME_MAP_TILES_CONFIG_KEY`; spelled here until that
      // lane's `cell-bridge/map-tiles.ts` is on this branch's base. A local
      // pack is the person's own build on their own computer: it gets the
      // same grant as Synap's installed pack (agent default, session
      // d0c9ff29).
      ...((cell as { mapTiles?: unknown }).mapTiles === true
        ? { mapTiles: true }
        : {}),
    },
  };
}

/** The same cell by its code's sha256, or null. */
export function localPackCellBySha(
  definition: RendererBundleDefinition,
  sha256: string
): LocalPackCell | null {
  const cell = definition.cells.find((c) => c.sha256 === sha256);
  return cell ? localPackCellOf(definition, cell.key) : null;
}

/** What a person chose a local pack for, in that browser: everything, or these types. */
export type LocalPackUse =
  { mode: "everything" } | { mode: "types"; types: string[] };

/**
 * The local pack's cell key (its bundle key, `board`) that draws
 * `contentType` under `use`, or null: not chosen for it, or the pack does
 * not declare it (then the pod's resolution stands).
 */
export function localPackCellFor(
  use: LocalPackUse,
  defaults: RendererBundleDefaults,
  contentType: RendererContentType | string | null
): string | null {
  if (!contentType) return null;
  if (use.mode === "types" && !use.types.includes(contentType)) return null;
  return packCellForContentType(defaults, contentType) ?? null;
}

// ── A local cell's key in the host ─────────────────────────────────────────

/**
 * The host's key for a local pack's cell: `local:<slug>:<key>`, never the
 * pod's `cell:<slug>:<key>`, so a local cell can never be read, cached or
 * bound as the pod's cell of the same name.
 */
export const LOCAL_PACK_CELL_PREFIX = "local:" as const;

export function localPackCellKey(slug: string, key: string): string {
  return `${LOCAL_PACK_CELL_PREFIX}${slug}:${key}`;
}

/** `local:<slug>:<key>` → its parts, or null for any other key. */
export function readLocalPackCellKey(
  cellKey: string
): { slug: string; key: string } | null {
  if (!cellKey.startsWith(LOCAL_PACK_CELL_PREFIX)) return null;
  const rest = cellKey.slice(LOCAL_PACK_CELL_PREFIX.length);
  const at = rest.indexOf(":");
  if (at <= 0 || at === rest.length - 1) return null;
  return { slug: rest.slice(0, at), key: rest.slice(at + 1) };
}

// ── The install's checks a browser can run ─────────────────────────────────

/**
 * What is wrong with a local pack before anything of it runs, in words
 * (empty = nothing). The install's own checks that need no hashing: the
 * set's identity is the digest of the manifest's modules (`setSha256`), the
 * manifest is the status's set, every cell asked for imports only names the
 * kit exports, and fits the frame's size cap. A module's own hash and size
 * are checked when it is downloaded (`localPackModuleProblem`); the bridge
 * ops the pod lacks by `unmetRendererBundleRequirements`
 * (`@synap-core/types/cell-bridge`) over `status.requires`.
 */
export function localPackProblems(input: {
  status: LocalPackStatus;
  manifest: LocalPackManifest;
  /** The digest's sha256, computed by the caller (Web Crypto, node crypto). */
  manifestDigestSha256: string;
  cells?: readonly LocalPackCell[];
}): string[] {
  const problems: string[] = [];
  const { status, manifest } = input;
  if (!status.bundle) {
    problems.push("The local pack has not built yet.");
    return problems;
  }
  if (manifest.setSha256 !== status.bundle.setSha256) {
    problems.push(
      "The local pack's modules are from another build than its status (it rebuilt between the two reads)."
    );
  }
  if (input.manifestDigestSha256 !== manifest.setSha256) {
    problems.push(
      "The local pack's module list does not match its set identity."
    );
  }
  if (!manifest.modules.some((m) => m.module === "react")) {
    problems.push("The local pack has no React module.");
  }
  const exported = new Set(manifest.kitExports);
  for (const cell of input.cells ?? []) {
    const unknown = cell.kitImports.filter((n) => !exported.has(n));
    if (unknown.length > 0) {
      problems.push(
        `The cell ${cell.name} imports ${unknown.join(", ")}, which the local kit does not export.`
      );
    }
    if (utf8Bytes(cell.rendererSource) > CELL_FRAME_MAX_BYTES) {
      problems.push(
        `The cell ${cell.name} is over the ${CELL_FRAME_MAX_BYTES}-byte frame cap.`
      );
    }
  }
  return problems;
}

/** The text a manifest's set identity is the sha256 of (`rendererSetDigestText`). */
export function localPackManifestDigestText(
  manifest: LocalPackManifest
): string {
  return rendererSetDigestText(
    Object.fromEntries(manifest.modules.map((m) => [m.module, m.sha256]))
  );
}

/**
 * What is wrong with one downloaded module, or null: over the pod's module
 * ceiling, or its bytes do not hash to the sha256 it was asked by.
 */
export function localPackModuleProblem(input: {
  module: string;
  expectedSha256: string;
  actualSha256: string;
  source: string;
}): string | null {
  if (utf8Bytes(input.source) > RENDERER_BUNDLE_MAX_MODULE_BYTES) {
    return `The module ${input.module} is over the ${RENDERER_BUNDLE_MAX_MODULE_BYTES}-byte ceiling.`;
  }
  if (input.actualSha256 !== input.expectedSha256) {
    return `The module ${input.module} does not match its hash (it changed while it was downloaded).`;
  }
  return null;
}

function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length;
}
