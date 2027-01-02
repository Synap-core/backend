/**
 * The frame a MODULE cell runs in (an ES module, usually a React component):
 * its sandbox, its timeouts, the host modules it needs, and the srcdoc that
 * puts the policy FIRST. The page frame's sibling (`frame.ts`, an HTML page):
 * same policy family (`buildCellModuleFrameCsp`), same bridge, one more power
 * (governed writes, `write-ops.ts`).
 *
 * Moved from synap-app `packages/web/src/cell-runtime/ViewFrame.tsx`
 * (`buildViewFrameSrcdoc`, `viewFrameNetworkRefusal`) and
 * `frame-react-modules.ts` (`frameNeeds*`), so every host builds the SAME
 * frame: the desktop's ViewFrame and pod admin's module frame. The host only
 * supplies its own React build and tokens (`CellFrameHostModules`), never its
 * own srcdoc.
 *
 * Pure: no DOM, no fetch. The base64 the frame decodes is computed here
 * without `btoa`, so it runs in any realm.
 */

import { buildCellModuleFrameCsp } from "./frame.js";
import { frameEsmShAt } from "./network-loads.js";
import {
  FRAME_BLOB_URLS_SCRIPT,
  FRAME_IMPORT_MAP_SCRIPT,
  FRAME_INIT_QUEUE_SCRIPT,
} from "./frame-scripts.js";
import { SYNAP_VIEW_SDK, SYNAP_WIDGET_SDK } from "./frame-sdks.js";
import { CELL_FRAME_CHANNEL_SCRIPT } from "./frame-channel.js";
import { CELL_FRAME_HOTKEY_SCRIPT } from "./frame-hotkeys.js";
import { CELL_MODULE_FRAME_LINK_DOOR } from "./frame-links.js";
import { isHostProvidedFrameSpecifier } from "../renderables/cell-source-checks.js";
import {
  importsBaseKit,
  kitLayersImportedBy,
  kitModulesEmbeddedBy,
} from "../renderables/renderer-bundle.js";
import type { Locale } from "../i18n/locale.js";
import type { CellFrameProposed } from "./proposed-input.js";
import type { CellFrameViewNarrow } from "./read-ops.js";
import type { CellFrameHostInset, CellFramePlacement } from "./page-cell.js";
import {
  frameTokensWithBrand,
  type SurfaceContextAnchor,
  type SurfaceContextBrand,
} from "./surface-context.js";

/**
 * The iframe `sandbox` value of a module frame, exactly: scripts and modal
 * dialogs (`alert`, `confirm`). NEVER `allow-same-origin`, and NEVER
 * `allow-popups`: removed 2026-09-07, `window.open` was an exfiltration
 * channel (the desktop opens any http(s) URL in an in-app tab).
 */
export const CELL_MODULE_FRAME_SANDBOX = "allow-scripts allow-modals";

/** A frame that never says `synap:ready` within this is failed. */
export const CELL_FRAME_READY_TIMEOUT_MS = 5_000;
/** A frame that said ready but never `synap:mounted` within this is failed. */
export const CELL_FRAME_MOUNT_TIMEOUT_MS = 15_000;

/**
 * The modules the HOST hands a frame, as source text from one build: React,
 * react-dom, react-dom/client, the JSX runtimes and the kit must come from the
 * SAME build (one React instance in the frame). `tokensCss` is the host's
 * `--synap-*` tokens in the reader's theme, written as the frame's first style.
 */
export type CellFrameHostModules = {
  react: string;
  /** `react-dom` (portals, flushSync), built against the frame's `react`. */
  reactDom: string;
  /** `react-dom/client`, built against the frame's `react` and `react-dom`. */
  reactDomClient: string;
  /** `react/jsx-runtime`, against the frame's `react`. */
  jsxRuntime: string;
  /** `react/jsx-dev-runtime` (development builds only). */
  jsxDevRuntime?: string;
  /** `@synap/kit`: the shared components a space package imports. */
  kit?: string;
  /**
   * Kit LAYERS by layer name (`editor` → its source), each imported as
   * `@synap/kit/<layer>` (frame contract v6). A frame embeds only the layers
   * its code imports and, from contract 26, the layers those modules import
   * (`cellModuleFrameKit`), so a host may pass every layer it holds, or only
   * the ones it read for this frame.
   */
  kitLayers?: Readonly<Record<string, string>>;
  /** The host's design tokens as CSS, in the reader's theme. */
  tokensCss: string;
};

/** What a host passes to build one frame: the tokens always, the modules a react frame needs. */
export type CellFrameModuleInputs = Pick<CellFrameHostModules, "tokensCss"> &
  Partial<Omit<CellFrameHostModules, "tokensCss">>;

/** Where the init context says the frame reads, mirrored from synap-app's `WorkspaceScope`. */
export type CellFrameWorkspaceScope =
  | { type: "active" }
  | { type: "workspace"; workspaceId: string }
  | { type: "multi"; workspaceIds?: string[] }
  | { type: "pod" }
  | { type: "workspaceType"; kind: string; capability?: string };

/** A bound view's query hint (synap-app `SynapQueryHint`): only what `entities.list` serves. */
export interface CellFrameQueryHint {
  profileSlug?: string;
  filters?: Record<string, unknown>;
  limit?: number;
  offset?: number;
}

/**
 * The context `synap:init` carries into the frame (synap-app
 * `SynapWidgetInitContext`). Only non-secret identifiers, all host-stamped:
 * never a token, a pod URL or a key.
 */
export interface CellFrameInitContext {
  workspaceId: string;
  /** The space's display name, stamped by the host from its own read. */
  workspaceName?: string;
  workspaceScope?: CellFrameWorkspaceScope;
  viewId?: string;
  profileSlug?: string;
  entityId?: string;
  /** The bound view's query hint, host-derived from the view's stored query. */
  query?: CellFrameQueryHint;
  sdkVersion?: "1" | "2";
  /** Active host theme; the frame applies it to `<html data-theme>`. */
  theme?: "light" | "dark";
  /**
   * The language the host's chrome speaks (`@synap-core/types/i18n`
   * `Locale`, the reader's own setting as the host resolved it): the frame's
   * words follow it. Absent from an older host: the frame keeps its default.
   */
  locale?: Locale;
  /*
   * Frame contract v3 (`SurfaceContext`, `surfaceContextInitFields`): what
   * the frame is about. Absent from an older host; `null` when there is none.
   */
  /** The object the frame is anchored to. */
  anchor?: SurfaceContextAnchor | null;
  /** The project the anchor belongs to. */
  projectId?: string | null;
  /** The goal (track) the anchor serves. */
  goalId?: string | null;
  /** The host's filters on what the frame shows. */
  filters?: Record<string, unknown>;
  /**
   * Frame contract 55: the host's search and stage filter on the view the
   * frame draws. They narrow the saved view (the pod ANDs them onto its
   * stored filters), never replace it. A later change arrives as a
   * `synap:update` carrying `context.narrow`, never as a second init.
   * Absent: no narrowing.
   */
  narrow?: CellFrameViewNarrow;
  /** The project's brand; its CSS is already in the frame's tokens. */
  brand?: SurfaceContextBrand | null;
  /**
   * Frame contract v9 (`proposed-input.ts`): the object as a pending request
   * would leave it, only the fields the request sets. Sent ONLY to a cell
   * that declared the `proposed` input; while it is set, every write from
   * the frame is answered denied. Absent: the frame draws the object as it is.
   */
  proposed?: CellFrameProposed;
  /**
   * Frame contract 37 (`page-cell.ts`): sent ONLY to a cell that declared
   * `presentation: page` (it IS the object's page, the host draws none
   * around it). Where the host placed it: `side` (the beside panel) or
   * `page` (the whole window). Absent: an older host, or not a page cell.
   */
  placement?: CellFramePlacement;
  /**
   * Frame contract 37: the CSS px the host's overlaid window controls take
   * at the start and the end of the page cell's top row; the cell pads its
   * header by them, so the person sees one header. Absent: pad nothing.
   */
  hostInset?: CellFrameHostInset;
  /**
   * Frame contract 48: the frame contract this host answers
   * (`CELL_BRIDGE_CONTRACT_VERSION`), stamped on every init by the shared
   * frame host (`createCellFrameHost`). A frame reads it before it asks for
   * what a newer contract added (the base kit through the module door,
   * `FRAME_BASE_KIT_MIN_CONTRACT`), so an older host is told at once, never
   * after a timeout. Absent: a host before 48.
   */
  hostContract?: number;
  /**
   * Frame contract 64: the object kinds this host opens BESIDE the page when
   * a frame asks for it (`synap:surface:open`, `placement: "side"`). Absent:
   * nothing opens beside from this frame (no beside panel, or the frame is
   * itself in it), or a host before 64.
   */
  besideKinds?: readonly string[];
}

const BASE64 =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** The byte-at-a-time encoder: only where `TextEncoder` or `btoa` is missing. */
function utf8ToBase64Slow(source: string): string {
  const bytes = unescape(encodeURIComponent(source));
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes.charCodeAt(i);
    const b = i + 1 < bytes.length ? bytes.charCodeAt(i + 1) : -1;
    const c = i + 2 < bytes.length ? bytes.charCodeAt(i + 2) : -1;
    out += BASE64[a >> 2];
    out += BASE64[((a & 3) << 4) | (b < 0 ? 0 : b >> 4)];
    out += b < 0 ? "=" : BASE64[((b & 15) << 2) | (c < 0 ? 0 : c >> 6)];
    out += c < 0 ? "=" : BASE64[c & 63];
  }
  return out;
}

/** Bytes per `String.fromCharCode` call: under every engine's argument cap. */
const BASE64_CHUNK = 0x8000;

/**
 * Encoded host modules, by their source: a module is encoded ONCE per page,
 * whatever the number of frames that embed it (a document with three embeds
 * encoded the same multi-megabyte kit three times, 236-316 ms each, finding
 * 9fa5ca3a). Only large sources are kept (a cell's own code is small and
 * changes), and only the newest few, so a new bundle set replaces the old.
 */
const ENCODED = new Map<string, string>();
const ENCODED_MIN_CHARS = 64 * 1024;
const ENCODED_MAX_ENTRIES = 24;

/**
 * The UTF-8 bytes of `source` in base64, decoded in the frame by
 * `decodeURIComponent(escape(atob(b64)))` (`FRAME_BLOB_URLS_SCRIPT`).
 * `TextEncoder` plus a chunked `btoa` (34-40 ms for 3.6 MB where the
 * byte-at-a-time loop took 236-316 ms, measured in Node, finding 9fa5ca3a),
 * memoised for large sources.
 */
export function utf8ToBase64(source: string): string {
  const kept = ENCODED.get(source);
  if (kept !== undefined) return kept;
  let out: string;
  if (typeof TextEncoder === "function" && typeof btoa === "function") {
    const bytes = new TextEncoder().encode(source);
    let binary = "";
    for (let i = 0; i < bytes.length; i += BASE64_CHUNK) {
      binary += String.fromCharCode.apply(
        null,
        bytes.subarray(i, i + BASE64_CHUNK) as unknown as number[]
      );
    }
    out = btoa(binary);
  } else {
    out = utf8ToBase64Slow(source);
  }
  if (source.length >= ENCODED_MIN_CHARS) {
    if (ENCODED.size >= ENCODED_MAX_ENTRIES) {
      const oldest = ENCODED.keys().next().value;
      if (oldest !== undefined) ENCODED.delete(oldest);
    }
    ENCODED.set(source, out);
  }
  return out;
}

/** Whether a frame's code imports the development JSX runtime. */
export function cellModuleNeedsJsxDev(code: string): boolean {
  return code.includes("react/jsx-dev-runtime");
}

/**
 * Whether a frame's code imports the shared kit (a space package does), by
 * import syntax (`importsBaseKit`): a string that only names it is no import.
 */
export function cellModuleNeedsKit(code: string): boolean {
  return importsBaseKit(code);
}

/**
 * The kit layers a frame's code imports (`@synap/kit/<layer>`), sorted: the
 * only layers its srcdoc embeds. The sibling of `cellModuleNeedsKit`.
 */
export function cellModuleKitLayers(code: string): string[] {
  return kitLayersImportedBy(code);
}

/**
 * How a frame finds the kit modules it embeds (frame contract 26): its code's
 * imports, then what THOSE modules import, to a fixed point. A library the
 * kit and the layers share is one layer they all import (a bundle's
 * `kit:shared`), so a cell that names only `@synap/kit` still gets it.
 */
export const FRAME_KIT_LAYER_EMBEDDING = "transitive" as const;

/**
 * A kit layer's source, only when it is the host's OWN string: a layer name
 * comes from code the host did not write (`@synap/kit/constructor` is a valid
 * name), so an inherited property (`Object.prototype.constructor`) or a
 * non-string is no source.
 */
export function cellModuleKitLayerSource(
  kitLayers: Readonly<Record<string, string>> | null | undefined,
  layer: string
): string | undefined {
  if (!kitLayers || !Object.prototype.hasOwnProperty.call(kitLayers, layer))
    return undefined;
  const source: unknown = kitLayers[layer];
  return typeof source === "string" ? source : undefined;
}

/** The kit modules one frame embeds: the base kit or not, and its layers, sorted. */
export interface CellModuleFrameKit {
  kit: boolean;
  layers: string[];
}

/**
 * The kit modules a frame embeds (frame contract 26): the base kit when its
 * code imports it, the layers its code imports, and every layer or kit THOSE
 * import, read from the sources the host holds, to a fixed point. A source the
 * host does not hold adds nothing (the refusal names it). Before contract 26 a
 * frame embedded only what its own code named: the kit a layer imports, never
 * a layer the kit imports.
 */
export function cellModuleFrameKit(
  code: string,
  modules:
    Pick<Partial<CellFrameHostModules>, "kit" | "kitLayers"> | null | undefined
): CellModuleFrameKit {
  return kitModulesEmbeddedBy(
    code,
    typeof modules?.kit === "string" ? modules.kit : undefined,
    (layer) => cellModuleKitLayerSource(modules?.kitLayers, layer)
  );
}

/**
 * Whether a frame needs the base kit: its code imports it, or a kit layer it
 * embeds does (a layer built with `@synap/kit` external), through any chain
 * of layers. A self-contained layer (one that bundles what it uses) needs no
 * kit.
 */
export function cellModuleNeedsKitWith(
  code: string,
  kitLayers: Readonly<Record<string, string>> | undefined
): boolean {
  return cellModuleFrameKit(code, { kitLayers }).kit;
}

/**
 * Why this frame cannot run, when it asks for code from the network: a
 * declared runtime dependency the host does not provide, or a source that
 * names esm.sh (`frameEsmShAt`). Null when it can. A MODULE cell's rule; a
 * stored HTML page's is `frameNetworkCodeRefusal` (`network-loads.ts`).
 */
export function cellModuleNetworkRefusal(
  code: string,
  deps: Record<string, string> = {}
): string | null {
  const remote = Object.keys(deps).filter(
    (name) => !isHostProvidedFrameSpecifier(name)
  );
  if (remote.length > 0) {
    return `This view loads ${remote.join(", ")} from the network, which views no longer do. Rebuild it with its dependencies bundled (synap cell build --bundle-deps).`;
  }
  if (frameEsmShAt(code) >= 0) {
    return "This view loads code from esm.sh, which views no longer do. Rebuild it with its dependencies bundled (synap cell build --bundle-deps).";
  }
  return null;
}

/**
 * Why a REACT frame cannot run with the modules this host has: React, its
 * DOM, the JSX runtime, and the dev runtime or the kit when the code imports
 * them. Null when every module it needs is here. A host without the kit (pod
 * admin before its bundle is installed) shows this instead of a frame that
 * fails at import.
 */
export function cellModuleHostModulesRefusal(
  code: string,
  modules: Partial<CellFrameHostModules> | null | undefined
): string | null {
  const missing: string[] = [];
  const has = (k: keyof CellFrameHostModules) => {
    const v = modules?.[k];
    return typeof v === "string" && v.length > 0;
  };
  if (!has("react")) missing.push("react");
  if (!has("reactDom")) missing.push("react-dom");
  if (!has("reactDomClient")) missing.push("react-dom/client");
  if (!has("jsxRuntime")) missing.push("react/jsx-runtime");
  if (cellModuleNeedsJsxDev(code) && !has("jsxDevRuntime"))
    missing.push("react/jsx-dev-runtime");
  const embedded = cellModuleFrameKit(code, modules);
  if (embedded.kit && !has("kit")) missing.push("@synap/kit");
  for (const layer of embedded.layers) {
    const source = cellModuleKitLayerSource(modules?.kitLayers, layer);
    if (typeof source !== "string" || source.length === 0)
      missing.push(`@synap/kit/${layer}`);
  }
  if (missing.length === 0) return null;
  return `This view needs ${missing.join(", ")}, which this app does not provide.`;
}

export interface CellModuleFrameInput {
  /** ES module source: a default-exported React component, or a self-mounting module. */
  code: string;
  /** `react` mounts the default export with `createRoot`; `module` imports it as-is. */
  language: "react" | "module";
  /** The reader's theme, baked into the first paint (live changes are `synap:theme`). */
  theme: "light" | "dark";
  /** The `<html>` attributes; default `data-theme="<theme>"`. */
  themeAttributes?: string;
  /** Origins an approved cell may reach (`connect-src`, `img-src`); none by default. */
  externalHosts?: readonly string[];
  /** It plays a video or a sound it is handed (`cellPlaysMedia`). Default: no. */
  media?: boolean;
  /**
   * The cell is not approved yet (`review-mode.ts`): its `externalHosts` are
   * NOT written into the policy, so a candidate reaches no network. The host
   * also runs the frame in `CELL_FRAME_REVIEW_SANDBOX` and its host with
   * `review`.
   */
  review?: boolean;
  /** The host's modules (React and the kit for a react frame) and its tokens. */
  hostModules: CellFrameModuleInputs;
  /** The project's brand CSS (`SurfaceContext.brand.css`), written after the host's tokens. */
  brandCss?: string | null;
  /** The person's theme CSS (`themeFrameCss`), written between the host's tokens and the brand. */
  themeCss?: string | null;
  /**
   * Hand the command bar's chord (⌘K / Ctrl+K) to the host (`synap:hotkey`,
   * `frame-hotkeys.ts`). Off by default: only a host that opens its bar on
   * the message may ask for this.
   */
  hotkeys?: boolean;
  /**
   * Hand a clicked link to the host (`synap:navigate`, `frame-links.ts`): the
   * sandbox opens nothing itself. Off by default: only a host that listens
   * for the message may ask for this.
   */
  links?: boolean;
}

/**
 * The whole srcdoc of a module frame. In the head, in this order: the CSP
 * `<meta>` FIRST (it governs every load after it), the host's tokens, the
 * base styles, the host modules as base64 JSON, then the classic scripts
 * (blob URLs → import map → `synap` (old name `SynapWidget`) → `SynapView` → ready + init queue),
 * then the module that boots the cell on `synap:init`.
 *
 * A react frame embeds React, its DOM and the JSX runtime; the dev runtime,
 * the kit and each kit layer only when its code imports them (each is
 * megabytes). A module frame embeds none of them.
 */
export function buildCellModuleFrameSrcdoc(
  input: CellModuleFrameInput
): string {
  const { code, language, theme, hostModules } = input;
  const react = language === "react";
  // Host-inlined module sources, decoded inside the iframe into blob: URLs.
  // SYNAP_VIEW_SDK is also a classic <script> (window.SynapView). The blob
  // entry is only for `import { createSynapView } from '@synap/view-sdk'`.
  const modulePayload: Record<string, string> = {
    user: utf8ToBase64(code),
    viewSdk: utf8ToBase64(SYNAP_VIEW_SDK),
  };
  if (react) {
    const add = (key: string, source: unknown) => {
      if (typeof source === "string" && source)
        modulePayload[key] = utf8ToBase64(source);
    };
    add("react", hostModules.react);
    add("jsxRuntime", hostModules.jsxRuntime);
    if (cellModuleNeedsJsxDev(code))
      add("jsxDevRuntime", hostModules.jsxDevRuntime);
    add("reactDom", hostModules.reactDom);
    add("reactDomClient", hostModules.reactDomClient);
    // Only the kit modules this code reaches (`cellModuleFrameKit`): the
    // board never carries the whiteboard, a self-contained layer's frame
    // carries no kit, and a layer the kit or a layer imports (a shared one)
    // comes with it.
    const embedded = cellModuleFrameKit(code, hostModules);
    if (embedded.kit) add("kit", hostModules.kit);
    for (const layer of embedded.layers)
      add(
        `kit:${layer}`,
        cellModuleKitLayerSource(hostModules.kitLayers, layer)
      );
  }

  // reactBoot runs INSIDE the module's try-block, but the bootstrap runs in
  // `onHost`, which is declared OUTSIDE it: a `const` declared here is out of
  // scope there. So both handles go through window.
  const reactBoot = react
    ? `const ReactMod = await import('react');
    const client = await import('react-dom/client');
    window.__React = ReactMod.default || ReactMod;
    window.__createRoot = client.createRoot;
`
    : "";

  const bootstrap = react
    ? `
    import(window.__synapModuleBlobs.user).then(function(mod) {
      const Component = mod.default;
      if (typeof Component !== 'function') {
        window.SynapWidget.error('ViewFrame: module default export is not a React component');
        return;
      }
      window.__createRoot(document.getElementById('root')).render(
        window.__React.createElement(Component)
      );
      window.parent.postMessage({ type: 'synap:mounted' }, '*');
    }).catch(function(err) {
      window.SynapWidget.error('ViewFrame render error: ' + String(err));
    });
`
    : `
    import(window.__synapModuleBlobs.user).then(function() {
      window.parent.postMessage({ type: 'synap:mounted' }, '*');
    }).catch(function(err) {
      window.SynapWidget.error('ViewFrame module error: ' + String(err));
    });
`;

  // A cell in review reaches no host, whatever it would be granted once approved.
  const csp = buildCellModuleFrameCsp(
    input.review ? [] : (input.externalHosts ?? []),
    { media: input.media === true && !input.review }
  );
  const htmlAttributes = input.themeAttributes ?? `data-theme="${theme}"`;
  // The host's tokens, the person's theme, then the brand's, one element each
  // and in that order: `synap:theme` rewrites the theme's alone, so the brand
  // still wins after it. The composer keeps `<\/` from ending an element.
  const tokens = frameTokensWithBrand(hostModules.tokensCss);
  const theming = frameTokensWithBrand("", null, input.themeCss);
  const branding = frameTokensWithBrand("", input.brandCss);

  return `<!DOCTYPE html>
<html ${htmlAttributes}>
<head>
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta charset="utf-8">
<style>
${tokens}
</style>
<style data-synap-theme>${theming}</style>
<style>${branding}</style>
<style>
* { box-sizing: border-box; margin: 0; }
html, body { width: 100%; height: 100%; overflow: auto; }
body {
  font-family: var(--synap-font-body);
  color: var(--synap-color);
  background: transparent;
}
</style>
<script>${CELL_FRAME_CHANNEL_SCRIPT}</script>
${input.links ? `<script>${CELL_MODULE_FRAME_LINK_DOOR}</script>\n` : ""}${input.hotkeys ? `<script>${CELL_FRAME_HOTKEY_SCRIPT}</script>\n` : ""}<script type="application/json" id="synap-frame-modules">${JSON.stringify(modulePayload)}</script>
<script>${FRAME_BLOB_URLS_SCRIPT}</script>
<script>${FRAME_IMPORT_MAP_SCRIPT}</script>
<script>
${SYNAP_WIDGET_SDK}
</script>
<script>
${SYNAP_VIEW_SDK}
</script>
<script>${FRAME_INIT_QUEUE_SCRIPT}</script>
</head>
<body>
<div id="root" style="width:100%;height:100%;display:flex;align-items:center;justify-content:center;color:var(--synap-muted);font-size:var(--synap-text-sm);">Loading…</div>
<script type="module">
(async function () {
  function applyTheme(t) {
    if (t === 'light' || t === 'dark') {
      document.documentElement.dataset.theme = t;
    }
  }
  var booted = false;
  function onHost(msg) {
    if (!msg) return;
    if (msg.type === 'synap:theme') {
      applyTheme(msg.theme);
      var layer = document.querySelector('style[data-synap-theme]');
      if (layer && typeof msg.themeCss === 'string') layer.textContent = msg.themeCss;
      return;
    }
    if (msg.type !== 'synap:init') return;
    if (booted) return;
    booted = true;
    if (msg.context) applyTheme(msg.context.theme);
    ${bootstrap}
  }
  try {
    ${reactBoot}
    if (typeof window.__synapOnHostMessage === 'function') {
      window.__synapOnHostMessage(onHost);
    } else {
      window.addEventListener('message', function (e) { onHost(e.data); });
    }
  } catch (err) {
    window.SynapWidget.error('ViewFrame React import failed: ' + String(err));
  }
})();
</script>
</body>
</html>`;
}
