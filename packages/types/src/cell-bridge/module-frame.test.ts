/**
 * The module frame's srcdoc (`buildCellModuleFrameSrcdoc`): what every host
 * of a module cell embeds, built once. Its order is its security: the policy
 * first, then the host's modules as data, then the classic scripts, then the
 * module. Nothing loads from the network.
 */
import { describe, expect, it, vi } from "vitest";
import {
  CELL_FRAME_MOUNT_TIMEOUT_MS,
  CELL_FRAME_READY_TIMEOUT_MS,
  CELL_MODULE_FRAME_SANDBOX,
  CELL_FRAME_REVIEW_SANDBOX,
  CELL_FRAME_SANDBOX,
  CELL_FRAME_CHANNEL_SCRIPT,
  FRAME_BLOB_URLS_SCRIPT,
  FRAME_IMPORT_MAP_SCRIPT,
  FRAME_INIT_QUEUE_SCRIPT,
  SYNAP_VIEW_SDK,
  SYNAP_WIDGET_SDK,
  buildCellModuleFrameCsp,
  buildCellModuleFrameSrcdoc,
  FRAME_KIT_LAYER_EMBEDDING,
  cellModuleFrameKit,
  cellFrameSandbox,
  cellModuleHostModulesRefusal,
  cellModuleKitLayerSource,
  cellModuleKitLayers,
  cellModuleNeedsKitWith,
  cellModuleNeedsJsxDev,
  cellModuleNeedsKit,
  cellModuleNetworkRefusal,
  frameEsmShAt,
  utf8ToBase64,
  type CellFrameHostModules,
} from "./index.js";

const MODULES: CellFrameHostModules = {
  react: "export default 'react';",
  reactDom: "export default 'react-dom';",
  reactDomClient: "export const createRoot = () => null;",
  jsxRuntime: "export const jsx = () => null;",
  jsxDevRuntime: "export const jsxDEV = () => null;",
  kit: "export const Card = () => null;",
  tokensCss: ":root { --synap-color: #111; }",
};
const CELL = "export default function Cell() { return null; }";

/** The base64 JSON payload the frame decodes, as module name → source. */
function payload(srcdoc: string): Record<string, string> {
  const m = srcdoc.match(
    /<script type="application\/json" id="synap-frame-modules">([^<]*)<\/script>/
  );
  expect(m, "the modules payload").not.toBeNull();
  const raw = JSON.parse(m![1]!) as Record<string, string>;
  return Object.fromEntries(
    Object.entries(raw).map(([k, b64]) => [
      k,
      Buffer.from(b64, "base64").toString("utf8"),
    ])
  );
}

function headOf(srcdoc: string): string {
  return srcdoc.slice(srcdoc.indexOf("<head>"), srcdoc.indexOf("</head>"));
}

describe("the module frame", () => {
  it("is sandboxed to scripts and dialogs: never same-origin, never popups", () => {
    expect(CELL_MODULE_FRAME_SANDBOX).toBe("allow-scripts allow-modals");
    expect(CELL_MODULE_FRAME_SANDBOX).not.toMatch(/same-origin|popups|top/);
    expect(CELL_FRAME_READY_TIMEOUT_MS).toBe(5_000);
    expect(CELL_FRAME_MOUNT_TIMEOUT_MS).toBe(15_000);
  });

  it("in review it runs scripts only: no browser dialog, never same-origin, never popups", () => {
    expect(CELL_FRAME_REVIEW_SANDBOX).toBe("allow-scripts");
    expect(CELL_FRAME_REVIEW_SANDBOX).not.toMatch(
      /modals|same-origin|popups|top/
    );
  });

  // What a host gets when it asks THE sandbox door (`cellFrameSandbox`) for
  // a frame, read as the browser reads the attribute: a set of grants. Not
  // covered: whether a host sets the attribute it got (no host runs review
  // mode yet; that test comes with the first one).
  it("the sandbox a host is handed: dialogs for an approved module cell, never for a frame in review", () => {
    const grants = (sandbox: string) => new Set(sandbox.split(/\s+/));
    const sample = async () => ({});
    for (const review of [
      { source: "pod", sample } as const,
      { source: "pod", sample, withMyData: true } as const,
      { source: "outside", sample } as const,
    ]) {
      for (const frame of ["module", "page"] as const) {
        const given = grants(cellFrameSandbox(frame, review));
        expect(given.has("allow-scripts"), `${frame} ${review.source}`).toBe(
          true
        );
        expect(given.has("allow-modals"), `${frame} ${review.source}`).toBe(
          false
        );
        expect([...given].every((g) => g === "allow-scripts")).toBe(true);
      }
    }
    const approved = grants(cellFrameSandbox("module", undefined));
    expect(approved.has("allow-modals")).toBe(true);
    expect(cellFrameSandbox("module", undefined)).toBe(
      CELL_MODULE_FRAME_SANDBOX
    );
    expect(cellFrameSandbox("page", undefined)).toBe(CELL_FRAME_SANDBOX);
  });

  it("writes the policy as the FIRST element of the head", () => {
    const srcdoc = buildCellModuleFrameSrcdoc({
      code: CELL,
      language: "react",
      theme: "dark",
      hostModules: MODULES,
    });
    const head = headOf(srcdoc);
    const first = head.slice("<head>".length).trim().split("\n")[0];
    expect(first).toBe(
      `<meta http-equiv="Content-Security-Policy" content="${buildCellModuleFrameCsp()}">`
    );
    expect(srcdoc.indexOf("Content-Security-Policy")).toBeLessThan(
      srcdoc.indexOf("<script")
    );
    expect(srcdoc.indexOf("Content-Security-Policy")).toBeLessThan(
      srcdoc.indexOf("<style")
    );
  });

  it("approved hosts reach connect and img only, through the one policy", () => {
    const srcdoc = buildCellModuleFrameSrcdoc({
      code: CELL,
      language: "module",
      theme: "light",
      externalHosts: ["https://api.example.com"],
      hostModules: { tokensCss: "" },
    });
    expect(srcdoc).toContain(
      buildCellModuleFrameCsp(["https://api.example.com"])
    );
  });

  it("a cell in review reaches no host: its approved hosts are not in the policy", () => {
    const srcdoc = buildCellModuleFrameSrcdoc({
      code: CELL,
      language: "module",
      theme: "light",
      externalHosts: ["https://api.example.com"],
      review: true,
      hostModules: { tokensCss: "" },
    });
    expect(srcdoc).toContain(buildCellModuleFrameCsp([]));
    expect(srcdoc).not.toContain("api.example.com");
  });

  it("runs the classic scripts in order: the reply channel, blob URLs, import map, SDKs, ready + init queue, then the module", () => {
    const srcdoc = buildCellModuleFrameSrcdoc({
      code: CELL,
      language: "react",
      theme: "light",
      hostModules: MODULES,
    });
    const at = [
      // The hello (with the reply port) goes before `synap:ready`.
      srcdoc.indexOf(CELL_FRAME_CHANNEL_SCRIPT),
      srcdoc.indexOf('id="synap-frame-modules"'),
      srcdoc.indexOf(FRAME_BLOB_URLS_SCRIPT),
      srcdoc.indexOf(FRAME_IMPORT_MAP_SCRIPT),
      srcdoc.indexOf(SYNAP_WIDGET_SDK),
      srcdoc.indexOf(SYNAP_VIEW_SDK),
      srcdoc.indexOf(FRAME_INIT_QUEUE_SCRIPT),
      srcdoc.indexOf('<script type="module">'),
    ];
    for (const i of at) expect(i).toBeGreaterThan(0);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  it("loads nothing from the network: no src, no link, no stylesheet import, no esm.sh", () => {
    const srcdoc = buildCellModuleFrameSrcdoc({
      code: CELL,
      language: "react",
      theme: "light",
      hostModules: MODULES,
    });
    expect(srcdoc).not.toMatch(/<script[^>]*\ssrc\s*=/i);
    expect(srcdoc).not.toMatch(/<link\b/i);
    expect(srcdoc).not.toMatch(/@import\s/);
    expect(frameEsmShAt(srcdoc)).toBe(-1);
    // The modules are data the frame turns into blob: URLs itself.
    expect(FRAME_BLOB_URLS_SCRIPT).toContain("URL.createObjectURL(new Blob(");
    expect(FRAME_IMPORT_MAP_SCRIPT).toContain("tag.type = 'importmap'");
  });

  it("a react frame embeds React and its DOM; the dev runtime and the kit only when its code imports them", () => {
    const plain = payload(
      buildCellModuleFrameSrcdoc({
        code: CELL,
        language: "react",
        theme: "light",
        hostModules: MODULES,
      })
    );
    expect(Object.keys(plain).sort()).toEqual(
      [
        "jsxRuntime",
        "react",
        "reactDom",
        "reactDomClient",
        "user",
        "viewSdk",
      ].sort()
    );
    expect(plain.user).toBe(CELL);
    expect(plain.viewSdk).toBe(SYNAP_VIEW_SDK);
    expect(plain.react).toBe(MODULES.react);

    const kitCode = `import { Card } from "@synap/kit";\nimport { jsxDEV } from "react/jsx-dev-runtime";\n${CELL}`;
    const withKit = payload(
      buildCellModuleFrameSrcdoc({
        code: kitCode,
        language: "react",
        theme: "light",
        hostModules: MODULES,
      })
    );
    expect(withKit.kit).toBe(MODULES.kit);
    expect(withKit.jsxDevRuntime).toBe(MODULES.jsxDevRuntime);
  });

  it("a plain module frame embeds no React at all", () => {
    const mod = payload(
      buildCellModuleFrameSrcdoc({
        code: "document.body.textContent = 'hi';",
        language: "module",
        theme: "light",
        hostModules: MODULES,
      })
    );
    expect(Object.keys(mod).sort()).toEqual(["user", "viewSdk"]);
  });

  it("writes the host's tokens and theme, and a tokens text cannot end its style", () => {
    const srcdoc = buildCellModuleFrameSrcdoc({
      code: CELL,
      language: "module",
      theme: "dark",
      hostModules: {
        tokensCss: ":root{--synap-a:1}</style><script>x()</script>",
      },
    });
    expect(srcdoc).toContain('<html data-theme="dark">');
    expect(srcdoc).not.toContain("</style><script>x()");
    const themed = buildCellModuleFrameSrcdoc({
      code: CELL,
      language: "module",
      theme: "dark",
      themeAttributes: 'data-theme="dark" data-synap-theme="nocturne"',
      hostModules: { tokensCss: "" },
    });
    expect(themed).toContain(
      '<html data-theme="dark" data-synap-theme="nocturne">'
    );
  });

  it("encodes a large host module ONCE, whatever the number of frames that embed it", () => {
    const kit = "export const k = '日本 — ✓';\n".repeat(8000); // > 64 KiB
    const spy = vi.spyOn(TextEncoder.prototype, "encode");
    try {
      const first = utf8ToBase64(kit);
      const second = utf8ToBase64(kit);
      expect(second).toBe(first);
      expect(first).toBe(Buffer.from(kit, "utf8").toString("base64"));
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });

  it("carries non-ASCII code intact (UTF-8 base64, as the frame decodes it)", () => {
    const code = "export default () => 'Créé — 日本 🎉';";
    expect(utf8ToBase64(code)).toBe(
      Buffer.from(code, "utf8").toString("base64")
    );
    for (const s of ["", "a", "ab", "abc", "abcd"])
      expect(utf8ToBase64(s)).toBe(Buffer.from(s, "utf8").toString("base64"));
    const decoded = payload(
      buildCellModuleFrameSrcdoc({
        code,
        language: "module",
        theme: "light",
        hostModules: { tokensCss: "" },
      })
    );
    expect(decoded.user).toBe(code);
  });

  it("no inlined script contains a closing script tag", () => {
    for (const s of [
      CELL_FRAME_CHANNEL_SCRIPT,
      FRAME_BLOB_URLS_SCRIPT,
      FRAME_IMPORT_MAP_SCRIPT,
      FRAME_INIT_QUEUE_SCRIPT,
      SYNAP_WIDGET_SDK,
      SYNAP_VIEW_SDK,
    ])
      expect(s).not.toMatch(/<\/script/i);
  });

  it("the init queue says ready from a classic script and replays init to the module", () => {
    expect(FRAME_INIT_QUEUE_SCRIPT).toContain(
      "window.parent.postMessage({ type: 'synap:ready' }, '*')"
    );
    expect(FRAME_INIT_QUEUE_SCRIPT).toContain("window.__synapOnHostMessage");
  });
});

describe("a theme change reaches the running module frame", () => {
  it("synap:theme rewrites the theme's own element, between the host's tokens and the brand", () => {
    const srcdoc = buildCellModuleFrameSrcdoc({
      code: CELL,
      language: "module",
      theme: "light",
      hostModules: { tokensCss: ":root{--synap-a:1}" },
      themeCss: ":root{--synap-a:2}",
      brandCss: ":root{--synap-a:3}",
    });
    const at = [
      ":root{--synap-a:1}",
      "<style data-synap-theme>:root{--synap-a:2}</style>",
      ":root{--synap-a:3}",
    ].map((part) => srcdoc.indexOf(part));
    expect(at[0]).toBeGreaterThan(0);
    expect([...at].sort((a, b) => a - b)).toEqual(at);

    // The frame's own bootstrap, run against a stand-in document.
    const script = /<script type="module">([\s\S]*?)<\/script>/.exec(
      srcdoc
    )![1]!;
    let host: (msg: unknown) => void = () => {};
    const layer = { textContent: ":root{--synap-a:2}" };
    const root = { dataset: { theme: "light" } };
    new Function("window", "document", script)(
      {
        __synapOnHostMessage: (fn: (msg: unknown) => void) => {
          host = fn;
        },
      },
      {
        documentElement: root,
        querySelector: (selector: string) =>
          selector === "style[data-synap-theme]" ? layer : null,
      }
    );
    host({
      type: "synap:theme",
      theme: "dark",
      themeCss: ":root{--synap-a:9}",
    });
    expect(layer.textContent).toBe(":root{--synap-a:9}");
    expect(root.dataset.theme).toBe("dark");
    // A mode alone leaves the block; an empty one is the theme taken off.
    host({ type: "synap:theme", theme: "light" });
    expect(layer.textContent).toBe(":root{--synap-a:9}");
    host({ type: "synap:theme", theme: "light", themeCss: "" });
    expect(layer.textContent).toBe("");
  });
});

describe("what a module frame needs", () => {
  it("refuses a cell that asks the network for code", () => {
    expect(cellModuleNetworkRefusal(CELL)).toBe(null);
    expect(
      cellModuleNetworkRefusal(CELL, { react: "19", "@synap/kit": "1" })
    ).toBe(null);
    expect(cellModuleNetworkRefusal(CELL, { lodash: "4" })).toMatch(
      /loads lodash from the network/
    );
    expect(
      cellModuleNetworkRefusal('import x from "https://esm.sh/lodash";')
    ).toMatch(/esm\.sh/);
  });

  it("knows when the code imports the kit or the dev runtime", () => {
    expect(cellModuleNeedsKit('import { A } from "@synap/kit"')).toBe(true);
    expect(cellModuleNeedsKit("import x from '@synap/kit'")).toBe(true);
    expect(cellModuleNeedsKit("const k = '@synap/kitchen'")).toBe(false);
    expect(cellModuleNeedsJsxDev('from "react/jsx-dev-runtime"')).toBe(true);
    expect(cellModuleNeedsJsxDev(CELL)).toBe(false);
  });

  it("refuses a react frame its host cannot give React or the kit", () => {
    expect(cellModuleHostModulesRefusal(CELL, MODULES)).toBe(null);
    expect(cellModuleHostModulesRefusal(CELL, null)).toMatch(
      /needs react, react-dom, react-dom\/client, react\/jsx-runtime/
    );
    const { kit: _kit, ...noKit } = MODULES;
    expect(cellModuleHostModulesRefusal(CELL, noKit)).toBe(null);
    expect(
      cellModuleHostModulesRefusal('import { A } from "@synap/kit";', noKit)
    ).toMatch(/@synap\/kit/);
  });
});

describe("kit layers (frame contract v6)", () => {
  // A layer built with the base kit external (it imports @synap/kit) ...
  const EDITOR =
    'import { Card } from "@synap/kit";\nexport const DocumentEditorFrame = () => Card;';
  // ... and a self-contained one (it bundles what it uses).
  const WHITEBOARD = "export const WhiteboardFrame = () => null;";
  const LAYERED: CellFrameHostModules = {
    ...MODULES,
    kitLayers: {
      editor: EDITOR,
      whiteboard: WHITEBOARD,
      charts: "export const Chart = 1;",
    },
  };
  const BOARD = `import { Board } from "@synap/kit";\n${CELL}`;
  const DOCUMENT = `import { DocumentEditorFrame } from "@synap/kit/editor";\n${CELL}`;
  const BOARD_DRAWING = `import { WhiteboardFrame } from "@synap/kit/whiteboard";\n${CELL}`;
  const build = (code: string, hostModules: CellFrameHostModules) =>
    buildCellModuleFrameSrcdoc({
      code,
      language: "react",
      theme: "light",
      hostModules,
    });

  it("reads the layers a cell imports, each once, sorted", () => {
    expect(cellModuleKitLayers(BOARD)).toEqual([]);
    expect(cellModuleKitLayers(DOCUMENT)).toEqual(["editor"]);
    expect(
      cellModuleKitLayers(
        `import a from '@synap/kit/editor'; import b from "@synap/kit/charts"; import c from "@synap/kit/editor";`
      )
    ).toEqual(["charts", "editor"]);
    // Not a layer: the base kit, a deeper path, an upper-case name.
    expect(
      cellModuleKitLayers(
        `import a from "@synap/kit"; import b from "@synap/kit/editor/x"; import c from "@synap/kit/Editor";`
      )
    ).toEqual([]);
  });

  it("a frame whose cell imports no layer is byte-identical to before: the host's layers never reach it", () => {
    for (const code of [CELL, BOARD]) {
      const withLayers = build(code, LAYERED);
      expect(withLayers).toBe(build(code, MODULES));
      expect(
        Object.keys(payload(withLayers)).some((k) => k.startsWith("kit:"))
      ).toBe(false);
      expect(withLayers).not.toContain(utf8ToBase64(EDITOR));
    }
  });

  it("a frame whose cell imports a layer carries that layer, and the base kit it imports, and no other layer", () => {
    const p = payload(build(DOCUMENT, LAYERED));
    expect(p["kit:editor"]).toBe(EDITOR);
    expect(p.kit).toBe(MODULES.kit);
    expect(p["kit:charts"]).toBeUndefined();
    expect(p["kit:whiteboard"]).toBeUndefined();
  });

  it("a frame whose only layer is self-contained carries that layer and no kit", () => {
    const p = payload(build(BOARD_DRAWING, LAYERED));
    expect(p["kit:whiteboard"]).toBe(WHITEBOARD);
    expect(p.kit).toBeUndefined();
    expect(p["kit:editor"]).toBeUndefined();
  });

  it("refuses a frame whose host lacks a layer it imports, or the base kit a layer needs", () => {
    expect(cellModuleHostModulesRefusal(DOCUMENT, LAYERED)).toBe(null);
    expect(cellModuleHostModulesRefusal(DOCUMENT, MODULES)).toMatch(
      /@synap\/kit\/editor/
    );
    const { kit: _kit, ...noKit } = LAYERED;
    expect(cellModuleHostModulesRefusal(DOCUMENT, noKit)).toMatch(
      /needs @synap\/kit, which/
    );
    // A self-contained layer needs no kit.
    expect(cellModuleHostModulesRefusal(BOARD_DRAWING, noKit)).toBe(null);
  });

  it("the import map maps each kit:<layer> blob to @synap/kit/<layer>", () => {
    const appended: Array<{ type: string; textContent: string }> = [];
    const fakeWindow = {
      __synapModuleBlobs: {
        react: "blob:null/react",
        kit: "blob:null/kit",
        "kit:editor": "blob:null/editor",
      },
    };
    const fakeDocument = {
      createElement: () => ({ type: "", textContent: "" }),
      head: {
        appendChild: (t: { type: string; textContent: string }) =>
          appended.push(t),
      },
    };
    new Function("window", "document", FRAME_IMPORT_MAP_SCRIPT)(
      fakeWindow,
      fakeDocument
    );
    expect(appended).toHaveLength(1);
    expect(JSON.parse(appended[0]!.textContent)).toEqual({
      imports: {
        react: "blob:null/react",
        "@synap/kit": "blob:null/kit",
        "@synap/kit/editor": "blob:null/editor",
      },
    });
  });
});

describe("kit layers embed transitively (frame contract 26)", () => {
  // A bundle's SHARED layer: the libraries its kit and its layers both use,
  // held once. The kit imports it, and so does a self-contained layer.
  const SHARED = "export const Icon = () => null, Doc = class {};";
  const KIT =
    'import { Icon } from "@synap/kit/shared";\nexport const Card = () => Icon;';
  const EDITOR =
    'import { Doc } from "@synap/kit/shared";\nexport const DocumentEditorFrame = () => Doc;';
  const HOST: CellFrameHostModules = {
    ...MODULES,
    kit: KIT,
    kitLayers: {
      shared: SHARED,
      editor: EDITOR,
      whiteboard: "export const W = 1;",
    },
  };
  const BOARD = `import { Card } from "@synap/kit";\n${CELL}`;
  const DOCUMENT = `import { DocumentEditorFrame } from "@synap/kit/editor";\n${CELL}`;
  const DRAWING = `import { W } from "@synap/kit/whiteboard";\n${CELL}`;
  const build = (code: string, hostModules: CellFrameHostModules) =>
    buildCellModuleFrameSrcdoc({
      code,
      language: "react",
      theme: "light",
      hostModules,
    });

  it("names how a frame finds its layers", () => {
    expect(FRAME_KIT_LAYER_EMBEDDING).toBe("transitive");
  });

  it("a cell that names only @synap/kit gets the layer its kit imports, and no other", () => {
    expect(cellModuleFrameKit(BOARD, HOST)).toEqual({
      kit: true,
      layers: ["shared"],
    });
    const p = payload(build(BOARD, HOST));
    expect(p.kit).toBe(KIT);
    expect(p["kit:shared"]).toBe(SHARED);
    expect(p["kit:editor"]).toBeUndefined();
    expect(p["kit:whiteboard"]).toBeUndefined();
  });

  it("a cell that names a self-contained layer gets the layer it imports, and still no kit", () => {
    expect(cellModuleFrameKit(DOCUMENT, HOST)).toEqual({
      kit: false,
      layers: ["editor", "shared"],
    });
    const p = payload(build(DOCUMENT, HOST));
    expect(p["kit:editor"]).toBe(EDITOR);
    expect(p["kit:shared"]).toBe(SHARED);
    expect(p.kit).toBeUndefined();
    expect(cellModuleNeedsKitWith(DOCUMENT, HOST.kitLayers)).toBe(false);
  });

  it("a chain of layers ends in the base kit when its last layer imports it", () => {
    const host: CellFrameHostModules = {
      ...MODULES,
      kitLayers: {
        a: 'import { B } from "@synap/kit/b";\nexport const A = B;',
        b: 'import { Card } from "@synap/kit";\nexport const B = Card;',
      },
    };
    const code = `import { A } from "@synap/kit/a";\n${CELL}`;
    expect(cellModuleFrameKit(code, host)).toEqual({
      kit: true,
      layers: ["a", "b"],
    });
    expect(cellModuleNeedsKitWith(code, host.kitLayers)).toBe(true);
  });

  it("layers that import each other end: each is embedded once", () => {
    const host: CellFrameHostModules = {
      ...MODULES,
      kitLayers: {
        a: 'import { B } from "@synap/kit/b";\nexport const A = 1;',
        b: 'import { A } from "@synap/kit/a";\nexport const B = 1;',
      },
    };
    expect(
      cellModuleFrameKit(`import { A } from "@synap/kit/a";\n${CELL}`, host)
    ).toEqual({
      kit: false,
      layers: ["a", "b"],
    });
  });

  it("refuses a frame whose host lacks a layer its kit or its layers import", () => {
    expect(cellModuleHostModulesRefusal(BOARD, HOST)).toBe(null);
    expect(cellModuleHostModulesRefusal(DOCUMENT, HOST)).toBe(null);
    const { shared: _shared, ...noShared } = HOST.kitLayers!;
    const lacking = { ...HOST, kitLayers: noShared };
    expect(cellModuleHostModulesRefusal(BOARD, lacking)).toMatch(
      /needs @synap\/kit\/shared, which/
    );
    expect(cellModuleHostModulesRefusal(DOCUMENT, lacking)).toMatch(
      /@synap\/kit\/shared/
    );
  });

  it("a string or a comment that only names a kit module is no import: a contract 9 layer stays as it was", () => {
    // A published contract 9 layer that NAMES other kit modules without
    // importing them (an error message, a comment, a constant).
    const NAMING =
      'const SPEC = "@synap/kit/editor";\n// see "@synap/kit/charts"\nthrow new Error(\'needs "@synap/kit"\');\nexport const W = 1;';
    const host: CellFrameHostModules = {
      ...MODULES,
      kitLayers: {
        whiteboard: NAMING,
        editor: EDITOR,
        charts: "export const C = 1;",
      },
    };
    expect(cellModuleFrameKit(DRAWING, host)).toEqual({
      kit: false,
      layers: ["whiteboard"],
    });
    expect(
      cellModuleHostModulesRefusal(DRAWING, { ...host, kit: undefined })
    ).toBe(null);
    const p = payload(build(DRAWING, host));
    expect(
      Object.keys(p).filter((k) => k === "kit" || k.startsWith("kit:"))
    ).toEqual(["kit:whiteboard"]);
    // Every import form esbuild or a person writes is one.
    for (const code of [
      'import{a as b}from"@synap/kit/shared";',
      'import "@synap/kit/shared";',
      "import'@synap/kit/shared';",
      'export*from"@synap/kit/shared";',
      'export { a } from "@synap/kit/shared";',
      'const m = await import("@synap/kit/shared");',
    ])
      expect(cellModuleKitLayers(code), code).toEqual(["shared"]);
    expect(cellModuleNeedsKit('import{a}from"@synap/kit";')).toBe(true);
    expect(cellModuleNeedsKit('const name = "@synap/kit";')).toBe(false);
  });

  it("a layer named like an Object property (@synap/kit/constructor) is no source: refused by name, never embedded, never a crash", () => {
    const code = `import { X } from "@synap/kit/constructor";\nimport { Y } from "@synap/kit/hasownproperty";\n${CELL}`;
    expect(cellModuleKitLayers(code)).toEqual([
      "constructor",
      "hasownproperty",
    ]);
    expect(
      cellModuleKitLayerSource(HOST.kitLayers, "constructor")
    ).toBeUndefined();
    expect(
      cellModuleKitLayerSource({ x: 1 as unknown as string }, "x")
    ).toBeUndefined();
    expect(cellModuleFrameKit(code, HOST)).toEqual({
      kit: false,
      layers: ["constructor", "hasownproperty"],
    });
    expect(cellModuleHostModulesRefusal(code, HOST)).toMatch(
      /@synap\/kit\/constructor, @synap\/kit\/hasownproperty/
    );
    const p = payload(build(code, HOST));
    expect(Object.keys(p).filter((k) => k.startsWith("kit:"))).toEqual([]);
    // The kit itself importing it: the same.
    const host = {
      ...HOST,
      kit: `import { X } from "@synap/kit/constructor";\n${KIT}`,
    };
    expect(() => build(BOARD, host)).not.toThrow();
    expect(cellModuleHostModulesRefusal(BOARD, host)).toMatch(
      /@synap\/kit\/constructor/
    );
  });

  it("a frame whose modules import no layer is byte-identical to contract 9's", () => {
    for (const code of [
      CELL,
      `import { Card } from "@synap/kit";\n${CELL}`,
      DRAWING,
    ])
      expect(build(code, { ...HOST, kit: MODULES.kit })).toBe(
        build(code, {
          ...MODULES,
          kitLayers: { whiteboard: "export const W = 1;" },
        })
      );
  });
});
