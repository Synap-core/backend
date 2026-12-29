/**
 * A RENDERER BUNDLE (decision c91d26dc): a set of frame cells that draw a
 * pod's objects (an entity card, an entity page, a board…) together with the
 * ONE host-module set they run on (React, react-dom, the JSX runtimes, the
 * kit and the tokens CSS, all from one build). A host with no renderers of
 * its own (pod admin) draws pod content through it, in sandboxed frames
 * (`@synap-core/types/cell-bridge`, `buildCellModuleFrameSrcdoc`).
 *
 * This file is the published definition's shape and its pure check
 * (`validateRendererBundleDefinition`). The pod re-hashes every source with
 * node crypto on install; the check here never trusts a declared hash, it
 * only checks the shape, the sizes, the kit imports and each cell's source
 * (`checkCellSource`, the same rule a single frame cell is defined under).
 */

import {
  CELL_FRAME_MAX_BYTES,
  htmlByteLength,
} from "../cell-bridge/frame-size.js";
import {
  parseCellPresentation,
  type CellPresentation,
} from "../cell-bridge/cell-presentation.js";
import { FRAME_ROOM_OP } from "../cell-bridge/live-room.js";
import {
  parseCellFrameInputs,
  type CellFrameInput,
} from "../cell-bridge/proposed-input.js";
import { checkCellSource } from "./cell-source-checks.js";

/** The bundle API this version of the contract reads. */
export const RENDERER_BUNDLE_API = 1 as const;

/** The package kind a renderer bundle is published under. */
export const RENDERER_BUNDLE_KIND = "renderer-bundle" as const;

/** The largest host module (React, the kit…): 4 MB of UTF-8. */
export const RENDERER_BUNDLE_MAX_MODULE_BYTES = 4 * 1024 * 1024;

/**
 * The KIT's working budget: 3.9 MiB of UTF-8, under the 4 MiB ceiling. Every
 * frame whose cell imports the kit carries it again (base64 in its srcdoc)
 * and parses it again, so the kit's size is every such frame's boot cost
 * (plan cb8470f2 §3). Synap's official build refuses a kit over it (app-bases
 * `build-renderer-bundle.mjs`, which reads this constant); the pod's install
 * check does not (another bundle may still use the whole ceiling). Raise it
 * on purpose, with the new measure, never to make a build pass.
 *
 * Raised from 3.2 MiB on 30 Nov 2026 (founder decision: shrink only where it
 * costs no feature, otherwise raise the limit; about 1 MB of headroom is
 * acceptable). Measured 30 Nov 2026 at app-bases 27bf767e: 3,362,097 bytes,
 * 6,654 over the old budget, which stopped the renderer bundle's publish.
 * The kit grew with features (2,864,519 bytes on 22 Nov; the bento cell
 * added about 350 KiB on 26 Nov). 3.9 MiB, not 3.2 + 1, because a kit over
 * the 4 MiB ceiling is refused by every pod's install check: this is the
 * most headroom (about 0.69 MiB) that stays installable, and leaves 0.1 MiB
 * between the build's refusal and the pod's.
 */
export const RENDERER_BUNDLE_KIT_BUDGET_BYTES = Math.floor(3.9 * 1024 * 1024);

/**
 * KIT LAYERS (frame contract v6, design 03ceae14 §1): extra host modules a
 * bundle may carry beside the base kit, each named `kit:<layer>` and imported
 * by a cell as `@synap/kit/<layer>`. Only a frame whose cell imports a layer
 * carries it (`buildCellModuleFrameSrcdoc`), so a heavy layer (the
 * whiteboard) costs nothing to the board and card frames. A layer is built
 * with React external, and either with the base kit external (it shares the
 * kit's one bridge link, and its frame carries the kit too) or
 * self-contained (it imports no `@synap/kit`, and its frame carries no kit).
 */
export const RENDERER_BUNDLE_KIT_LAYER = /^kit:([a-z][a-z0-9-]{0,31})$/;
/**
 * The most kit layers one bundle carries. 12 from frame contract 26 (6 before; 4 before 13):
 * a library the kit and the layers share goes in a layer of its own, grouped
 * by the modules that use it (kit+editor, editor+whiteboard, all three…), so
 * a frame never loads a library it does not use (founder default, 3 Dec
 * 2026). With the kit, the editor and the whiteboard that is up to 4 shared
 * layers beside 2 body layers; 12 leaves room for more body layers and stays
 * under the 16 modules one `renderers.hostModules` read may name.
 */
export const RENDERER_BUNDLE_MAX_KIT_LAYERS = 12;
/**
 * The most modules one `renderers.hostModules` read may name (its router's
 * input). A host reads each kit layer by name: every layer a bundle may carry
 * must fit in one read (`RENDERER_BUNDLE_MAX_KIT_LAYERS` is at most this,
 * pinned by a test).
 */
export const RENDERER_HOST_MODULES_READ_MAX = 16;
/**
 * The most code ONE FRAME can embed: 16 MB (founder, 14 Dec 2026, option A).
 * A frame's srcdoc carries the React modules and the tokens, the cell's code,
 * the base kit when it embeds it, and every kit layer it embeds
 * (`kitModulesEmbeddedBy`, transitive since frame contract 26). A layer a
 * frame asks for ON DEMAND through the module door (`synap:module:get`,
 * `kit:fences`) is in no srcdoc and does not count. Before frame contract 34
 * this was the limit of the whole bundle's code (16 MB, the control plane's
 * publish body then); the room cell's chat layer took the bundle past it
 * while no frame came near it.
 */
export const RENDERER_BUNDLE_MAX_VIEW_BYTES = 16 * 1024 * 1024;
/**
 * The most code one PACK carries in all, every host module (kit layers,
 * on-demand ones included) and every cell: 256 MB (founder, 14 Dec 2026). The
 * per-frame limit is `RENDERER_BUNDLE_MAX_VIEW_BYTES`. What one publish can
 * carry to the control plane is a separate, smaller limit, held by the build
 * (app-bases `definitionPublishSizeRefusal`).
 */
export const RENDERER_BUNDLE_MAX_PACK_BYTES = 256 * 1024 * 1024;
/**
 * A kit layer's working budget: 3 MiB of UTF-8, under the 4 MiB ceiling every
 * host module has. Like `RENDERER_BUNDLE_KIT_BUDGET_BYTES`, Synap's official
 * build refuses a layer over it; the pod's install check holds the ceiling.
 *
 * Raised from 2 MiB on 2 Dec 2026, on the measured build (devbox metafile):
 * the editor as a self-contained `kit:editor` layer is 2,814,113 bytes
 * (lucide-react 595 KiB, react-aria 261, highlight.js 187, the markdown
 * engine 160, ...), the `kit:whiteboard` layer about 1,364 KiB.
 *
 * Raised from 3 MiB to 3.9 MiB on 3 Dec 2026 (lead's decision, option A of
 * the whiteboard-parity lane, plan d8266f89 W3): pod admin's whiteboard frame
 * draws the browser's branded canvas (founder: "we still have the simple
 * whiteboard & not our branded one"). Measured at app-bases 049a5819 (devbox,
 * RENDERER_BUNDLE_SIZE_REPORT): the `kit:whiteboard` layer with the canvas is
 * 3,964,650 bytes (lucide-react 595 KiB for icons by name, tldraw's inlined
 * fonts 504, tldraw 391 + editor 256, @synap-core/types 242, highlight.js
 * 167, react-aria 158, ...). 3.9 MiB is the kit's rule: the most headroom
 * that stays installable under the 4 MiB ceiling every pod's install check
 * holds. Per-module delivery (plan fcd104ef: lucide as one shared module) is
 * how the size comes back down. Raise it on purpose, with the new measure,
 * never to make a build pass.
 */
export const RENDERER_BUNDLE_KIT_LAYER_BUDGET_BYTES = Math.floor(
  3.9 * 1024 * 1024
);

/**
 * An import of the base kit or of a kit layer: the quoted specifier right
 * after `from`, after a bare `import`, or in `import(` (minified or not). A
 * quoted "@synap/kit/x" anywhere else (an error message, a comment) is not an
 * import: frame contract 26 reads the kit's and the layers' sources too
 * (`cellModuleFrameKit`), and a published module may hold such a string.
 */
const IMPORT_OF = String.raw`(?:\bfrom|\bimport)\s*\(?\s*`;
const IMPORTS_BASE_KIT = new RegExp(`${IMPORT_OF}["']@synap/kit["']`);
const KIT_LAYER_SPECIFIER = new RegExp(
  `${IMPORT_OF}["']@synap/kit/([a-z][a-z0-9-]{0,31})["']`,
  "g"
);

/** Whether this code imports the base kit (`@synap/kit`), by import syntax only. */
export function importsBaseKit(code: string): boolean {
  return IMPORTS_BASE_KIT.test(code);
}

/** The host-module name of a kit layer (`editor` → `kit:editor`). */
export function rendererKitLayerModule(layer: string): `kit:${string}` {
  return `kit:${layer}`;
}

/** The layer a host-module name holds (`kit:editor` → `editor`), or null. */
export function rendererKitLayerOf(module: string): string | null {
  return RENDERER_BUNDLE_KIT_LAYER.exec(module)?.[1] ?? null;
}

/**
 * The kit layers a module's code imports (`@synap/kit/<layer>`), sorted, each
 * once. Read the way the base kit's import is read (`importsBaseKit`): an
 * import or export-from specifier, never a string that only names one.
 */
export function kitLayersImportedBy(code: string): string[] {
  const layers = new Set<string>();
  for (const m of code.matchAll(KIT_LAYER_SPECIFIER)) layers.add(m[1]!);
  return [...layers].sort();
}

/**
 * The kit modules a frame embeds (frame contract 26): the base kit when its
 * code imports it, the layers its code imports, and every layer or kit THOSE
 * import, read from the sources given, to a fixed point. A source that is not
 * given adds nothing. The one rule: the frame (`cellModuleFrameKit`) and the
 * per-frame size check (`validateRendererBundleDefinition`) both read it.
 */
export function kitModulesEmbeddedBy(
  code: string,
  kitSource: string | undefined,
  layerSource: (layer: string) => string | undefined
): { kit: boolean; layers: string[] } {
  let kit = importsBaseKit(code);
  const layers = new Set(kitLayersImportedBy(code));
  for (;;) {
    const before = `${kit} ${layers.size}`;
    const sources = [
      ...(kit && typeof kitSource === "string" ? [kitSource] : []),
      ...[...layers].map((layer) => layerSource(layer) ?? ""),
    ];
    for (const source of sources) {
      if (importsBaseKit(source)) kit = true;
      for (const layer of kitLayersImportedBy(source)) layers.add(layer);
    }
    if (`${kit} ${layers.size}` === before)
      return { kit, layers: [...layers].sort() };
  }
}

/** One host module's source and its declared sha256 (hex). */
export interface RendererBundleModule {
  source: string;
  sha256: string;
}

/** The host-module set: one build, one React. */
export interface RendererBundleHostModules {
  react: RendererBundleModule;
  reactDom: RendererBundleModule;
  reactDomClient: RendererBundleModule;
  jsxRuntime: RendererBundleModule;
  jsxDevRuntime?: RendererBundleModule;
  kit?: RendererBundleModule;
  tokensCss: RendererBundleModule;
  /** A kit layer (`kit:editor`), imported as `@synap/kit/<layer>` (contract v6). */
  [layer: `kit:${string}`]: RendererBundleModule | undefined;
}

/**
 * One write a bundle cell declares (`CellBridgeDeclaredWrite` in
 * `@synap-core/types/cell-bridge`, which this leaf may not import): its op is
 * checked against the write and live ceilings by the pod's install
 * (`parseDeclaredWrites`), this check reads its shape.
 */
export interface RendererBundleCellWrite {
  op: string;
}

/** One frame cell of the bundle (installed as `cell:<slug>:<key>`). */
export interface RendererBundleCell {
  key: string;
  name: string;
  /** The cell's ES module source. */
  code: string;
  sha256: string;
  /** The slot it draws (`entity-card`, `entity-detail`, `collection`, …). */
  contentKind: string;
  /** A view renderer's view types. */
  viewTypes?: string[];
  defaultSize?: { w: number; h: number };
  minSize?: { w: number; h: number };
  /** The kit names the cell imports: each must be in `kitExports`. */
  kitImports: string[];
  /**
   * The names it imports from each kit layer (`@synap/kit/<layer>`): each
   * layer must be in the bundle, each name in `kitLayerExports[layer]`, and
   * every layer its code imports must be named here (contract v6).
   */
  kitLayerImports?: Record<string, string[]>;
  /**
   * The writes its frame declares (e.g. `[{ op: "document.room" }]`, the
   * live room, `cell-bridge/live-room.ts`). Absent: it declares none.
   */
  writes?: RendererBundleCellWrite[];
  /**
   * The editor schema its editor writes (`EDITOR_SCHEMA_VERSION`), sent as
   * the room handshake's `editorSchema`. Required when it declares
   * `document.room`.
   */
  editorSchema?: number;
  /**
   * The inputs it draws beyond the object itself (frame contract v9,
   * `cell-bridge/proposed-input.ts`): `"proposed"` = it draws the object as
   * a pending request would leave it (`CellFrameInitContext.proposed`);
   * `"proposed-edit"` (contract 54) = it draws a document change over the
   * stored text, with the hunks (`content.before`, `content.hunks`). A
   * host passes an input ONLY to a cell that declares it. Absent: none.
   */
  inputs?: CellFrameInput[];
  /**
   * How a host presents it (`cell-bridge/cell-presentation.ts`): `content`
   * (the default, the host's card chrome), `control` (placed by the host,
   * no layout UI of its own) or `page` (the cell IS the object's page: the
   * host draws no object page around it, only its window controls). A pod
   * that does not know it draws `content`.
   */
  presentation?: CellPresentation;
}

/**
 * Which cell a host with no built-in draws when nothing is bound. Never a
 * renderer binding: a binding would beat the desktop's own adapters.
 */
export interface RendererBundleDefaults {
  "entity-card"?: string;
  "entity-detail"?: string;
  views?: Record<string, string>;
  /** The cell that draws a text document (`contentKind: "document"`, contract v6). */
  document?: string;
  /**
   * The cell a person edits slides in (`contentKind: "document"`, contract
   * 66). Its page keeps its own reader; without this cell it only reads.
   */
  slides?: string;
  /** The cell a person edits a made page in (`contentKind: "document"`, contract 67). */
  page?: string;
  /** The cells that draw an engine page (`ENGINE_PAGE_DEFAULT_SLOTS`, contract v16). */
  playbook?: string;
  automation?: string;
  run?: string;
  /**
   * The command bar (`HOST_SLOT_DEFAULT_SLOTS`, contract v22): a cell whose
   * contentKind is `command-bar`, opened by the host on ⌘K.
   */
  "command-bar"?: string;
}

/**
 * The defaults keys of the engine pages (a playbook, an automation, a run).
 * Each names a cell of the bundle whose contentKind is `entity-detail`, the
 * page slot the pod reads engine pages under. Part of the frame contract's
 * shape (contract 16).
 */
export const ENGINE_PAGE_DEFAULT_SLOTS = [
  "playbook",
  "automation",
  "run",
] as const;

/**
 * The defaults keys of the HOST's own slots (contract 22): what the host
 * draws on its own, not an object's page. Each names a cell of the bundle
 * whose contentKind is the slot's own name (`command-bar`: the bar ⌘K opens,
 * founder 7 Dec 2026). Part of the frame contract's shape.
 */
export const HOST_SLOT_DEFAULT_SLOTS = ["command-bar"] as const;

/**
 * What a bundle needs from the pod that runs it: the bundle is built against
 * backend `main`, while a `stable` pod runs an older release. Optional, every
 * field optional; absent = no requirement. A requirement this pod does not
 * know (a newer contract's) is unmet, never invalid: the bundle waits for the
 * pod to be updated instead of being refused.
 *
 *   bridgeContract — the frame contract version it was built against
 *               (`CELL_BRIDGE_CONTRACT_VERSION`): a param an op gained is not
 *               a new op name, so the version says it;
 *   bridgeOps — the cell-bridge operations its cells call (read ops of
 *               `CELL_BRIDGE_READ_OPS`, write ops of `CELL_BRIDGE_WRITE_OPS`).
 */
export interface RendererBundleRequires {
  bridgeContract?: number;
  bridgeOps?: string[];
}

/**
 * One release note of a bundle: what changed for a person, in one or two
 * plain sentences, on the day it was written (`YYYY-MM-DD`). The author
 * writes them in the manifest (app-bases
 * `renderer-bundles/<slug>.yaml` `spec.changes`, newest first); the build
 * carries the newest `RENDERER_BUNDLE_MAX_CHANGES` into the definition.
 */
export interface RendererBundleChange {
  date: string;
  summary: string;
}

/** How many notes a definition carries (the newest first). */
export const RENDERER_BUNDLE_MAX_CHANGES = 10;

/** The longest note a definition carries, in characters. */
export const RENDERER_BUNDLE_CHANGE_SUMMARY_MAX = 300;

const CHANGE_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The well-formed notes of `value` (a definition's `changes`, or the control
 * plane's copy of them), in the order given, at most
 * `RENDERER_BUNDLE_MAX_CHANGES`; a malformed entry is dropped, anything that
 * is not a list is none. Tolerant on purpose: a note never stops a bundle's
 * code from installing (`validateRendererBundleDefinition` does not read
 * them); the catalog's manifest schema is where an author's mistake is
 * refused.
 */
export function readRendererBundleChanges(
  value: unknown
): RendererBundleChange[] {
  if (!Array.isArray(value)) return [];
  const out: RendererBundleChange[] = [];
  for (const entry of value) {
    if (out.length >= RENDERER_BUNDLE_MAX_CHANGES) break;
    if (!isRecord(entry)) continue;
    const { date, summary } = entry;
    if (typeof date !== "string" || !CHANGE_DATE.test(date)) continue;
    if (typeof summary !== "string") continue;
    const text = summary.trim();
    if (text.length === 0 || text.length > RENDERER_BUNDLE_CHANGE_SUMMARY_MAX)
      continue;
    out.push({ date, summary: text });
  }
  return out;
}

/**
 * The notes of `latest` that `installed` does not carry (same date and
 * words), in `latest`'s order: what an update to `latest` brings.
 */
export function rendererBundleChangesSince(
  latest: readonly RendererBundleChange[],
  installed: readonly RendererBundleChange[]
): RendererBundleChange[] {
  const known = new Set(installed.map((c) => `${c.date}\n${c.summary}`));
  return latest.filter((c) => !known.has(`${c.date}\n${c.summary}`));
}

/** The published definition of a renderer bundle. */
export interface RendererBundleDefinition {
  _meta: { slug: string; version: string; kind: typeof RENDERER_BUNDLE_KIND };
  bundleApi: typeof RENDERER_BUNDLE_API;
  /** The React version every module was built against. */
  reactVersion: string;
  /** sha256 of `rendererSetDigestText` over the host modules' sha256s. */
  setSha256: string;
  /** Every name the kit exports. */
  kitExports: string[];
  /** Every name each kit layer exports, by layer (`editor`); one key per layer. */
  kitLayerExports?: Record<string, string[]>;
  hostModules: RendererBundleHostModules;
  cells: RendererBundleCell[];
  defaults: RendererBundleDefaults;
  /** What it needs from the pod; absent = nothing beyond `bundleApi`. */
  requires?: RendererBundleRequires;
  /**
   * Its release notes, newest first (`readRendererBundleChanges` reads them).
   * Absent = none; an older pod ignores the key.
   */
  changes?: RendererBundleChange[];
}

/**
 * Whether THIS pod meets a bundle's `requires` is answered by
 * `unmetRendererBundleRequirements` in `@synap-core/types/cell-bridge`
 * (`cell-bridge/bundle-requirements.ts`): it reads the op tables and the
 * contract version, which this leaf may not import.
 */

/**
 * The exact text whose sha256 is a host-module set's identity (`setSha256`):
 * one line `"<module> <sha256>\n"` per host module, sorted by module name
 * (JavaScript's default sort). The bundle build (app-bases
 * `build-renderer-bundle.mjs`, `rendererSetSha256`) and the pod's install
 * hash THIS text; it lives here so neither spells the formula alone. Pure:
 * the caller hashes it (node crypto, Web Crypto).
 */
export function rendererSetDigestText(hashes: Record<string, string>): string {
  return Object.keys(hashes)
    .sort()
    .map((name) => `${name} ${hashes[name]}\n`)
    .join("");
}

/** One reason a definition is refused, with where it is. */
export interface RendererBundleProblem {
  /** A dotted path into the definition (`cells[2].code`). */
  path: string;
  message: string;
}

/**
 * The host modules every bundle carries and every frame embeds (React, its
 * DOM, the JSX runtime and the tokens): the base of a frame's size
 * (`RENDERER_BUNDLE_MAX_VIEW_BYTES`).
 */
export const RENDERER_BUNDLE_REQUIRED_MODULES = [
  "react",
  "reactDom",
  "reactDomClient",
  "jsxRuntime",
  "tokensCss",
] as const;
const REQUIRED_MODULES = RENDERER_BUNDLE_REQUIRED_MODULES;
const OPTIONAL_MODULES = ["jsxDevRuntime", "kit"] as const;
const SHA256 = /^[0-9a-f]{64}$/;
/** A bundle's slug (`_meta.slug`), as every door that names a pack reads it. */
export const RENDERER_BUNDLE_SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;
const SLUG = RENDERER_BUNDLE_SLUG;
const CELL_KEY = /^[a-z0-9][a-z0-9-]{0,63}$/;

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}
const text = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const isSize = (v: unknown): boolean =>
  isRecord(v) &&
  Number.isInteger(v.w) &&
  Number.isInteger(v.h) &&
  (v.w as number) > 0 &&
  (v.h as number) > 0;
const isStringList = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((s) => typeof s === "string" && s.length > 0);

/**
 * Every reason `definition` cannot be installed, in definition order; empty
 * when it can. Pure: the same input always gives the same problems.
 */
export function validateRendererBundleDefinition(
  definition: unknown
): RendererBundleProblem[] {
  const problems: RendererBundleProblem[] = [];
  const add = (path: string, message: string) =>
    problems.push({ path, message });
  if (!isRecord(definition)) {
    add("", "The definition is not an object.");
    return problems;
  }
  const d = definition;

  const meta = d._meta;
  if (!isRecord(meta)) add("_meta", "_meta is missing.");
  else {
    if (!text(meta.slug) || !SLUG.test(meta.slug))
      add(
        "_meta.slug",
        "The slug must be lowercase letters, digits and dashes."
      );
    if (!text(meta.version)) add("_meta.version", "The version is missing.");
    if (meta.kind !== RENDERER_BUNDLE_KIND)
      add("_meta.kind", `The kind must be "${RENDERER_BUNDLE_KIND}".`);
  }
  if (d.bundleApi !== RENDERER_BUNDLE_API)
    add("bundleApi", `This pod reads bundle API ${RENDERER_BUNDLE_API} only.`);
  if (!text(d.reactVersion))
    add("reactVersion", "The React version is missing.");
  if (typeof d.setSha256 !== "string" || !SHA256.test(d.setSha256))
    add("setSha256", "setSha256 must be a sha256 in hex.");
  const kitExports = isStringList(d.kitExports) ? new Set(d.kitExports) : null;
  if (!kitExports) add("kitExports", "kitExports must be a list of names.");

  const modules = d.hostModules;
  const hasKit = isRecord(modules) && modules.kit !== undefined;
  /** The kit layers the bundle carries (`editor` for `kit:editor`). */
  const layers = new Set<string>();
  if (!isRecord(modules)) add("hostModules", "hostModules is missing.");
  else {
    for (const name of [...REQUIRED_MODULES, ...OPTIONAL_MODULES]) {
      const m = modules[name];
      const path = `hostModules.${name}`;
      if (m === undefined) {
        if ((REQUIRED_MODULES as readonly string[]).includes(name))
          add(path, `The ${name} module is missing.`);
        continue;
      }
      if (!isRecord(m) || !text(m.source)) {
        add(path, `The ${name} module has no source.`);
        continue;
      }
      if (typeof m.sha256 !== "string" || !SHA256.test(m.sha256))
        add(`${path}.sha256`, "sha256 must be a sha256 in hex.");
      if (htmlByteLength(m.source) > RENDERER_BUNDLE_MAX_MODULE_BYTES)
        add(path, `The ${name} module is larger than 4 MB.`);
    }
    for (const name of Object.keys(modules)) {
      if (
        (REQUIRED_MODULES as readonly string[]).includes(name) ||
        (OPTIONAL_MODULES as readonly string[]).includes(name)
      )
        continue;
      const path = `hostModules.${name}`;
      const layer = rendererKitLayerOf(name);
      if (layer === null) {
        add(
          path,
          name.startsWith("kit:")
            ? `"${name}" is not a kit layer name (kit:<lowercase letters, digits, dashes>).`
            : `"${name}" is not a host module.`
        );
        continue;
      }
      layers.add(layer);
      const m = modules[name];
      if (!isRecord(m) || !text(m.source)) {
        add(path, `The ${name} module has no source.`);
        continue;
      }
      if (typeof m.sha256 !== "string" || !SHA256.test(m.sha256))
        add(`${path}.sha256`, "sha256 must be a sha256 in hex.");
      if (htmlByteLength(m.source) > RENDERER_BUNDLE_MAX_MODULE_BYTES)
        add(path, `The ${name} module is larger than 4 MB.`);
      // A layer built with `@synap/kit` external needs the base kit; a
      // self-contained one does not (`cellModuleNeedsKitWith`, frame side).
      if (!hasKit && IMPORTS_BASE_KIT.test(m.source))
        add(
          path,
          `The ${name} layer imports @synap/kit, and the bundle has no kit module.`
        );
    }
    if (layers.size > RENDERER_BUNDLE_MAX_KIT_LAYERS)
      add(
        "hostModules",
        `A bundle carries at most ${RENDERER_BUNDLE_MAX_KIT_LAYERS} kit layers.`
      );
    // The kit and its layers may import a layer (a shared one, frame contract
    // 8): the frame embeds it with them (`cellModuleFrameKit`), so the bundle
    // must carry it.
    for (const name of ["kit", ...[...layers].map((l) => `kit:${l}`)]) {
      const m = modules[name];
      if (!isRecord(m) || !text(m.source)) continue;
      for (const layer of kitLayersImportedBy(m.source))
        if (!layers.has(layer))
          add(
            `hostModules.${name}`,
            `The ${name} module imports @synap/kit/${layer}, and the bundle has no kit:${layer} module.`
          );
    }
  }

  /** Each layer's exports, by layer (only the well-formed lists). */
  const layerExports = new Map<string, Set<string>>();
  if (d.kitLayerExports !== undefined) {
    if (!isRecord(d.kitLayerExports))
      add("kitLayerExports", "kitLayerExports must map a layer to its names.");
    else
      for (const [layer, names] of Object.entries(d.kitLayerExports)) {
        const path = `kitLayerExports.${layer}`;
        if (!layers.has(layer))
          add(path, `"${layer}" is not a kit layer of this bundle.`);
        else if (!isStringList(names))
          add(path, "A layer's exports must be a list of names.");
        else layerExports.set(layer, new Set(names));
      }
  }
  for (const layer of [...layers].sort()) {
    if (!isRecord(d.kitLayerExports) || !(layer in d.kitLayerExports))
      add(
        `kitLayerExports.${layer}`,
        `The ${layer} layer's exports are missing.`
      );
  }

  /** Each cell by its key (the first cell that holds a key). */
  const keys = new Map<string, Record<string, unknown>>();
  if (!Array.isArray(d.cells) || d.cells.length === 0)
    add("cells", "A bundle has at least one cell.");
  else {
    d.cells.forEach((cell: unknown, i: number) => {
      const path = `cells[${i}]`;
      if (!isRecord(cell)) {
        add(path, "The cell is not an object.");
        return;
      }
      if (!text(cell.key) || !CELL_KEY.test(cell.key))
        add(
          `${path}.key`,
          "The key must be lowercase letters, digits and dashes."
        );
      else if (keys.has(cell.key))
        add(`${path}.key`, `"${cell.key}" is used by another cell.`);
      else keys.set(cell.key, cell);
      if (!text(cell.name)) add(`${path}.name`, "The name is missing.");
      if (!text(cell.contentKind))
        add(`${path}.contentKind`, "The content kind is missing.");
      if (typeof cell.sha256 !== "string" || !SHA256.test(cell.sha256))
        add(`${path}.sha256`, "sha256 must be a sha256 in hex.");
      if (cell.viewTypes !== undefined && !isStringList(cell.viewTypes))
        add(`${path}.viewTypes`, "viewTypes must be a list of view types.");
      if (cell.defaultSize !== undefined && !isSize(cell.defaultSize))
        add(`${path}.defaultSize`, "defaultSize must be whole w and h.");
      if (cell.minSize !== undefined && !isSize(cell.minSize))
        add(`${path}.minSize`, "minSize must be whole w and h.");
      if (!isStringList(cell.kitImports))
        add(`${path}.kitImports`, "kitImports must be a list of names.");
      else if (cell.kitImports.length > 0 && !hasKit)
        add(
          `${path}.kitImports`,
          "The cell imports the kit, and the bundle has no kit module."
        );
      else if (kitExports) {
        const unknown = cell.kitImports.filter((n) => !kitExports.has(n));
        if (unknown.length > 0)
          add(
            `${path}.kitImports`,
            `The kit does not export ${unknown.join(", ")}.`
          );
      }
      const layerImports = cell.kitLayerImports;
      if (layerImports !== undefined) {
        if (!isRecord(layerImports))
          add(
            `${path}.kitLayerImports`,
            "kitLayerImports must map a kit layer to the names imported."
          );
        else
          for (const [layer, names] of Object.entries(layerImports)) {
            const at = `${path}.kitLayerImports.${layer}`;
            if (!isStringList(names))
              add(at, "kitLayerImports must be lists of names.");
            else if (!layers.has(layer))
              add(
                at,
                `The cell imports the ${layer} kit layer, and the bundle has no kit:${layer} module.`
              );
            else {
              const exported = layerExports.get(layer);
              const unknown = exported
                ? (names as string[]).filter((n) => !exported.has(n))
                : [];
              if (unknown.length > 0)
                add(
                  at,
                  `The ${layer} layer does not export ${unknown.join(", ")}.`
                );
            }
          }
      }
      if (cell.writes !== undefined) {
        if (
          !Array.isArray(cell.writes) ||
          cell.writes.length > 50 ||
          !cell.writes.every((w) => isRecord(w) && text(w.op))
        )
          add(
            `${path}.writes`,
            "writes must be a list of at most 50 { op } entries."
          );
      }
      const joinsRoom =
        Array.isArray(cell.writes) &&
        cell.writes.some((w) => isRecord(w) && w.op === FRAME_ROOM_OP);
      if (cell.editorSchema !== undefined) {
        if (
          !Number.isInteger(cell.editorSchema) ||
          (cell.editorSchema as number) <= 0
        )
          add(
            `${path}.editorSchema`,
            "editorSchema must be an editor schema version (a whole number above 0)."
          );
      } else if (joinsRoom)
        add(
          `${path}.editorSchema`,
          `A cell that declares ${FRAME_ROOM_OP} names the editor schema it writes.`
        );
      if (cell.inputs !== undefined) {
        const inputs = parseCellFrameInputs(cell.inputs);
        if (!inputs.ok) add(`${path}.inputs`, inputs.error);
      }
      if (cell.presentation !== undefined) {
        const presentation = parseCellPresentation(cell.presentation);
        if (!presentation.ok) add(`${path}.presentation`, presentation.error);
      }
      if (!text(cell.code)) {
        add(`${path}.code`, "The cell has no code.");
        return;
      }
      // Every layer the code imports is declared, so the frame carries it.
      const declaredLayers = isRecord(layerImports)
        ? new Set(Object.keys(layerImports))
        : new Set<string>();
      for (const layer of kitLayersImportedBy(cell.code)) {
        if (!declaredLayers.has(layer))
          add(
            `${path}.kitLayerImports`,
            `The cell's code imports @synap/kit/${layer}, which its kitLayerImports does not name.`
          );
      }
      if (htmlByteLength(cell.code) > CELL_FRAME_MAX_BYTES)
        add(`${path}.code`, "The cell is larger than a frame runs (2 MB).");
      const check = checkCellSource({ source: cell.code, mechanism: "frame" });
      for (const r of check.refusals)
        add(
          `${path}.code`,
          r.line ? `Line ${r.line}: ${r.message}` : r.message
        );
    });
  }

  if (d.requires !== undefined) {
    if (!isRecord(d.requires)) add("requires", "requires must be an object.");
    else {
      // An unknown requirement is unmet (`unmetRendererBundleRequirements`),
      // not invalid.
      if (
        d.requires.bridgeOps !== undefined &&
        !isStringList(d.requires.bridgeOps)
      )
        add("requires.bridgeOps", "bridgeOps must be a list of op names.");
      const contract = d.requires.bridgeContract;
      if (
        contract !== undefined &&
        !(Number.isInteger(contract) && (contract as number) > 0)
      )
        add(
          "requires.bridgeContract",
          "bridgeContract must be a contract version (a whole number)."
        );
    }
  }

  const defaults = d.defaults;
  if (!isRecord(defaults)) add("defaults", "defaults is missing.");
  else {
    /** A default names a cell of the bundle that draws its slot. */
    const names = (
      key: unknown,
      path: string,
      draws: (cell: Record<string, unknown>) => boolean,
      slot: string
    ) => {
      if (key === undefined) return;
      const cell = typeof key === "string" ? keys.get(key) : undefined;
      if (!cell) add(path, `"${String(key)}" is not a cell of this bundle.`);
      else if (!draws(cell)) add(path, `"${key}" does not draw ${slot}.`);
    };
    for (const slot of [
      "entity-card",
      "entity-detail",
      "document",
      ...HOST_SLOT_DEFAULT_SLOTS,
    ] as const)
      names(
        defaults[slot],
        `defaults.${slot}`,
        (cell) => cell.contentKind === slot,
        `the ${slot} slot`
      );
    for (const edits of ["slides", "page"] as const)
      names(
        defaults[edits],
        `defaults.${edits}`,
        (cell) => cell.contentKind === "document",
        `${edits} (a cell whose contentKind is "document")`
      );
    for (const slot of ENGINE_PAGE_DEFAULT_SLOTS)
      names(
        defaults[slot],
        `defaults.${slot}`,
        (cell) => cell.contentKind === "entity-detail",
        `the ${slot} page (a cell whose contentKind is "entity-detail")`
      );
    if (defaults.views !== undefined) {
      if (!isRecord(defaults.views))
        add("defaults.views", "views must map a view type to a cell.");
      else
        for (const [viewType, key] of Object.entries(defaults.views))
          names(
            key,
            `defaults.views.${viewType}`,
            (cell) =>
              Array.isArray(cell.viewTypes) &&
              cell.viewTypes.includes(viewType),
            `the ${viewType} view`
          );
    }
    for (const name of Object.keys(defaults)) {
      if (
        ![
          "entity-card",
          "entity-detail",
          "views",
          "document",
          "slides",
          "page",
          ...ENGINE_PAGE_DEFAULT_SLOTS,
          ...HOST_SLOT_DEFAULT_SLOTS,
        ].includes(name)
      )
        add(`defaults.${name}`, `"${name}" is not a default slot.`);
    }
  }
  // What one frame embeds (`RENDERER_BUNDLE_MAX_VIEW_BYTES`): the React
  // modules and the tokens, the cell, and the kit and layers it embeds. A
  // layer only fetched on demand counts toward the pack, never a frame.
  const moduleBytes = new Map<string, number>();
  if (isRecord(modules))
    for (const [name, m] of Object.entries(modules))
      if (isRecord(m) && text(m.source))
        moduleBytes.set(name, htmlByteLength(m.source));
  const sourceOf = (name: string): string | undefined => {
    if (
      !isRecord(modules) ||
      !Object.prototype.hasOwnProperty.call(modules, name)
    )
      return undefined;
    const m = modules[name];
    return isRecord(m) && text(m.source) ? m.source : undefined;
  };
  const frameBase = REQUIRED_MODULES.reduce(
    (sum, name) => sum + (moduleBytes.get(name) ?? 0),
    0
  );
  let total = [...moduleBytes.values()].reduce((sum, n) => sum + n, 0);
  if (Array.isArray(d.cells))
    d.cells.forEach((cell: unknown, i: number) => {
      if (!isRecord(cell) || !text(cell.code)) return;
      const cellBytes = htmlByteLength(cell.code);
      total += cellBytes;
      const embeds = kitModulesEmbeddedBy(cell.code, sourceOf("kit"), (l) =>
        sourceOf(rendererKitLayerModule(l))
      );
      const frame =
        frameBase +
        cellBytes +
        (embeds.kit ? (moduleBytes.get("kit") ?? 0) : 0) +
        embeds.layers.reduce(
          (sum, l) => sum + (moduleBytes.get(rendererKitLayerModule(l)) ?? 0),
          0
        );
      if (frame > RENDERER_BUNDLE_MAX_VIEW_BYTES)
        add(
          `cells[${i}]`,
          `The ${text(cell.key) ? cell.key : "cell"} frame embeds ${frame} bytes of code, more than ${RENDERER_BUNDLE_MAX_VIEW_BYTES / (1024 * 1024)} MB.`
        );
    });
  if (total > RENDERER_BUNDLE_MAX_PACK_BYTES)
    add(
      "hostModules",
      `The pack's code is larger than ${RENDERER_BUNDLE_MAX_PACK_BYTES / (1024 * 1024)} MB in all.`
    );
  return problems;
}
