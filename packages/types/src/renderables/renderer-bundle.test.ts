/**
 * The renderer-bundle definition's pure check (`validateRendererBundleDefinition`).
 */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  HOST_SLOT_DEFAULT_SLOTS,
  RENDERER_BUNDLE_KIT_BUDGET_BYTES,
  RENDERER_BUNDLE_KIT_LAYER_BUDGET_BYTES,
  RENDERER_BUNDLE_MAX_KIT_LAYERS,
  RENDERER_BUNDLE_MAX_CHANGES,
  RENDERER_BUNDLE_CHANGE_SUMMARY_MAX,
  RENDERER_BUNDLE_MAX_MODULE_BYTES,
  RENDERER_BUNDLE_MAX_PACK_BYTES,
  RENDERER_BUNDLE_MAX_VIEW_BYTES,
  RENDERER_HOST_MODULES_READ_MAX,
  kitLayersImportedBy,
  readRendererBundleChanges,
  rendererBundleChangesSince,
  rendererKitLayerOf,
  rendererSetDigestText,
  validateRendererBundleDefinition,
  type RendererBundleDefinition,
} from "./index.js";
import {
  POD_BRIDGE_CONTRACT,
  unmetRendererBundleRequirements,
} from "../cell-bridge/bundle-requirements.js";

const SHA = "a".repeat(64);
const mod = (source: string) => ({ source, sha256: SHA });

function bundle(): RendererBundleDefinition {
  return {
    _meta: {
      slug: "synap-renderers",
      version: "1.0.0",
      kind: "renderer-bundle",
    },
    bundleApi: 1,
    reactVersion: "19.2.3",
    setSha256: SHA,
    kitExports: ["Card", "Board"],
    hostModules: {
      react: mod("export default {};"),
      reactDom: mod("export default {};"),
      reactDomClient: mod("export const createRoot = () => null;"),
      jsxRuntime: mod("export const jsx = () => null;"),
      kit: mod("export const Card = () => null;"),
      tokensCss: mod(":root{}"),
    },
    cells: [
      {
        key: "entity-card",
        name: "Entity card",
        code: 'import { Card } from "@synap/kit";\nexport default function C() { return null; }',
        sha256: SHA,
        contentKind: "entity-card",
        kitImports: ["Card"],
      },
      {
        key: "board",
        name: "Board",
        code: 'import { Board } from "@synap/kit";\nexport default function B() { return null; }',
        sha256: SHA,
        contentKind: "collection",
        viewTypes: ["board", "kanban"],
        defaultSize: { w: 12, h: 8 },
        kitImports: ["Board"],
      },
    ],
    defaults: { "entity-card": "entity-card", views: { board: "board" } },
  };
}

const paths = (d: unknown) =>
  validateRendererBundleDefinition(d).map((p) => p.path);

describe("validateRendererBundleDefinition", () => {
  it("a well-formed bundle has no problems", () => {
    expect(validateRendererBundleDefinition(bundle())).toEqual([]);
  });

  it("refuses what is not a bundle", () => {
    expect(paths(null)).toEqual([""]);
    const d = bundle() as unknown as Record<string, unknown>;
    d.bundleApi = 2;
    (d._meta as Record<string, unknown>).kind = "template";
    expect(paths(d)).toEqual(["_meta.kind", "bundleApi"]);
  });

  it("a cell's kit imports must be kit exports", () => {
    const d = bundle();
    d.cells[1]!.kitImports = ["Board", "Gantt"];
    expect(validateRendererBundleDefinition(d)).toEqual([
      {
        path: "cells[1].kitImports",
        message: "The kit does not export Gantt.",
      },
    ]);
  });

  it("a cell must pass the frame cell check (no network code)", () => {
    const d = bundle();
    d.cells[0]!.code =
      'import x from "https://esm.sh/lodash";\nexport default x;';
    expect(paths(d)).toContain("cells[0].code");
  });

  it("a cell larger than a frame runs is refused; so is a host module over 4 MB", () => {
    const d = bundle();
    d.cells[0]!.code = `export default 1;//${"x".repeat(2 * 1024 * 1024)}`;
    d.hostModules.react = mod("x".repeat(RENDERER_BUNDLE_MAX_MODULE_BYTES + 1));
    expect(paths(d)).toEqual(["hostModules.react", "cells[0].code"]);
  });

  it("the kit's budget sits between the kit as last measured and the ceiling", () => {
    // 3,362,097 bytes on 30 Nov 2026 (app-bases 27bf767e, publish run
    // 46323438199; 2,864,519 on 22 Nov, plan cb8470f2): a budget under the
    // measure would refuse today's build; at the ceiling it would budget nothing.
    expect(RENDERER_BUNDLE_KIT_BUDGET_BYTES).toBeGreaterThan(3_362_097);
    expect(RENDERER_BUNDLE_KIT_BUDGET_BYTES).toBeLessThan(
      RENDERER_BUNDLE_MAX_MODULE_BYTES
    );
    // The budget is the official build's, not an install rule: a kit over
    // it but under the ceiling still installs.
    const d = bundle();
    d.hostModules.kit = mod(
      `export const Card = () => null;//${"x".repeat(RENDERER_BUNDLE_KIT_BUDGET_BYTES)}`
    );
    expect(paths(d)).toEqual([]);
  });

  it("required host modules, hashes, unique keys and defaults that name a cell", () => {
    const d = bundle() as unknown as {
      hostModules: Record<string, unknown>;
      cells: Array<Record<string, unknown>>;
      defaults: Record<string, unknown>;
      setSha256: string;
    };
    delete d.hostModules.reactDom;
    d.hostModules.extra = mod("x");
    d.setSha256 = "nope";
    d.cells[1]!.key = "entity-card";
    d.defaults["entity-detail"] = "missing";
    d.defaults.collection = "board";
    expect(paths(d)).toEqual([
      "setSha256",
      "hostModules.reactDom",
      "hostModules.extra",
      "cells[1].key",
      "defaults.entity-detail",
      // The second cell lost its key "board", so the views default names nothing.
      "defaults.views.board",
      "defaults.collection",
    ]);
  });

  it("a default must name a cell that draws its slot", () => {
    const d = bundle();
    d.cells.push({
      key: "detail",
      name: "Detail",
      code: "export default function D() { return null; }",
      sha256: SHA,
      contentKind: "entity-detail",
      kitImports: [],
    });
    // Each default names a real cell, of the wrong slot.
    d.defaults = {
      "entity-card": "detail",
      "entity-detail": "entity-card",
      views: { board: "board", table: "board", gallery: "entity-card" },
    };
    expect(validateRendererBundleDefinition(d)).toEqual([
      {
        path: "defaults.entity-card",
        message: '"detail" does not draw the entity-card slot.',
      },
      {
        path: "defaults.entity-detail",
        message: '"entity-card" does not draw the entity-detail slot.',
      },
      {
        path: "defaults.views.table",
        message: '"board" does not draw the table view.',
      },
      {
        path: "defaults.views.gallery",
        message: '"entity-card" does not draw the gallery view.',
      },
    ]);
  });

  it("a cell that imports the kit needs the kit module", () => {
    const d = bundle();
    delete d.hostModules.kit;
    d.cells[1]!.kitImports = [];
    expect(validateRendererBundleDefinition(d)).toEqual([
      {
        path: "cells[0].kitImports",
        message: "The cell imports the kit, and the bundle has no kit module.",
      },
    ]);
  });
});

/** Today's bundle plus an editor layer and a document cell that joins the room. */
function layered(): RendererBundleDefinition {
  const d = bundle();
  // Built with the base kit external: it imports @synap/kit.
  d.hostModules["kit:editor"] = mod(
    'import { Card } from "@synap/kit";\nexport const DocumentEditorFrame = () => Card;'
  );
  d.kitLayerExports = { editor: ["DocumentEditorFrame"] };
  d.cells.push({
    key: "document",
    name: "Document",
    code: 'import { DocumentEditorFrame } from "@synap/kit/editor";\nexport default function D() { return null; }',
    sha256: SHA,
    contentKind: "document",
    kitImports: [],
    kitLayerImports: { editor: ["DocumentEditorFrame"] },
    writes: [{ op: "document.room" }],
    editorSchema: 3,
  });
  d.defaults.document = "document";
  return d;
}

describe("kit layers, the document default and declared writes (contract v6)", () => {
  it("a bundle with an editor layer and a document cell has no problems", () => {
    expect(validateRendererBundleDefinition(layered())).toEqual([]);
  });

  it("today's bundle (no layer, no writes) still has none", () => {
    const d = bundle();
    expect(d.kitLayerExports).toBeUndefined();
    expect(validateRendererBundleDefinition(d)).toEqual([]);
  });

  it("a layer name is kit:<lowercase>; any other host module name is refused", () => {
    expect(rendererKitLayerOf("kit:editor")).toBe("editor");
    expect(rendererKitLayerOf("kit:Bad")).toBe(null);
    expect(rendererKitLayerOf("kit")).toBe(null);
    const d = layered() as unknown as {
      hostModules: Record<string, unknown>;
    };
    d.hostModules["kit:Bad"] = mod("x");
    d.hostModules["kit:"] = mod("x");
    expect(paths(d)).toEqual(["hostModules.kit:Bad", "hostModules.kit:"]);
  });

  it("a layer is a host module: a source, a sha256, at most 4 MB, and the base kit beside it", () => {
    const d = layered();
    d.hostModules["kit:editor"] = mod(
      "x".repeat(RENDERER_BUNDLE_MAX_MODULE_BYTES + 1)
    );
    expect(paths(d)).toEqual(["hostModules.kit:editor"]);
    const noKit = layered();
    delete noKit.hostModules.kit;
    noKit.cells[0]!.kitImports = [];
    noKit.cells[1]!.kitImports = [];
    expect(validateRendererBundleDefinition(noKit)).toEqual([
      {
        path: "hostModules.kit:editor",
        message:
          "The kit:editor layer imports @synap/kit, and the bundle has no kit module.",
      },
    ]);
    // A self-contained layer (it imports no @synap/kit) needs no kit.
    noKit.hostModules["kit:editor"] = mod(
      "export const DocumentEditorFrame = () => null;"
    );
    expect(validateRendererBundleDefinition(noKit)).toEqual([]);
    const bad = layered() as unknown as {
      hostModules: Record<string, unknown>;
    };
    bad.hostModules["kit:editor"] = { source: "x", sha256: "nope" };
    expect(paths(bad)).toEqual(["hostModules.kit:editor.sha256"]);
  });

  it("the layer budget is the official build's: under the 4 MB ceiling, not an install rule", () => {
    // 3,964,650 bytes: the whiteboard layer drawing the browser's canvas, as
    // measured on 3 Dec 2026 (devbox size report; the editor layer was
    // 2,814,113 on 2 Dec). A budget under it would refuse the official
    // build; at the ceiling it would budget nothing.
    expect(RENDERER_BUNDLE_KIT_LAYER_BUDGET_BYTES).toBe(
      Math.floor(3.9 * 1024 * 1024)
    );
    expect(RENDERER_BUNDLE_KIT_LAYER_BUDGET_BYTES).toBeGreaterThan(3_964_650);
    expect(RENDERER_BUNDLE_KIT_LAYER_BUDGET_BYTES).toBeLessThan(
      RENDERER_BUNDLE_MAX_MODULE_BYTES
    );
    const d = layered();
    d.hostModules["kit:editor"] = mod(
      `export const DocumentEditorFrame = 1;//${"x".repeat(RENDERER_BUNDLE_KIT_LAYER_BUDGET_BYTES)}`
    );
    expect(paths(d)).toEqual([]);
  });

  it("a layer the kit or a layer imports must be in the bundle (frame contract 26 embeds it with them)", () => {
    const d = layered();
    d.hostModules["kit:shared"] = mod("export const Icon = 1;");
    d.kitLayerExports!.shared = ["Icon"];
    d.hostModules.kit = mod(
      `import { Icon } from "@synap/kit/shared";\n${d.hostModules.kit!.source}`
    );
    expect(validateRendererBundleDefinition(d)).toEqual([]);
    delete d.hostModules["kit:shared"];
    delete d.kitLayerExports!.shared;
    expect(validateRendererBundleDefinition(d)).toEqual([
      {
        path: "hostModules.kit",
        message:
          "The kit module imports @synap/kit/shared, and the bundle has no kit:shared module.",
      },
    ]);
    const viaLayer = layered();
    viaLayer.hostModules["kit:editor"] = mod(
      `import { Doc } from "@synap/kit/shared";\n${viaLayer.hostModules["kit:editor"]!.source}`
    );
    expect(paths(viaLayer)).toEqual(["hostModules.kit:editor"]);
  });

  // Five layers of 3.5 MB: under the 4 MB module ceiling, past 16 MB together.
  const bigLayers = (d: RendererBundleDefinition) => {
    for (const l of ["a", "b", "c", "d", "e"]) {
      d.hostModules[`kit:${l}`] = mod(
        `export const ${l.toUpperCase()} = 1;//${"x".repeat(3_500_000)}`
      );
      d.kitLayerExports![l] = [l.toUpperCase()];
    }
  };

  it("a frame embeds at most 16 MB of code: its cell, the kit and every layer it reaches", () => {
    expect(RENDERER_BUNDLE_MAX_VIEW_BYTES).toBe(16 * 1024 * 1024);
    const d = layered();
    bigLayers(d);
    // The editor layer imports all five: the document frame embeds them.
    d.hostModules["kit:editor"] = mod(
      `import { A } from "@synap/kit/a";\nimport { B } from "@synap/kit/b";\nimport { C } from "@synap/kit/c";\nimport { D } from "@synap/kit/d";\nimport { E } from "@synap/kit/e";\n${d.hostModules["kit:editor"]!.source}`
    );
    const problems = validateRendererBundleDefinition(d);
    expect(problems.map((p) => p.path)).toEqual(["cells[2]"]);
    expect(problems[0]!.message).toMatch(
      /^The document frame embeds \d+ bytes of code, more than 16 MB\.$/
    );
    // One layer fewer through the editor: the frame is under 16 MB, and the
    // fifth layer is still in the pack, fetched on demand.
    d.hostModules["kit:editor"] = mod(
      d.hostModules["kit:editor"]!.source.replace(
        'import { E } from "@synap/kit/e";\n',
        ""
      )
    );
    expect(validateRendererBundleDefinition(d)).toEqual([]);
  });

  it("a pack past 16 MB is admitted when its layers come on demand (no frame embeds them)", () => {
    const d = layered();
    bigLayers(d);
    expect(validateRendererBundleDefinition(d)).toEqual([]);
  });

  it("a pack carries at most 256 MB of code in all, on-demand layers and every cell included", () => {
    expect(RENDERER_BUNDLE_MAX_PACK_BYTES).toBe(256 * 1024 * 1024);
    // One 2 MB cell source (3 UTF-8 bytes a character), shared by every cell:
    // 128 of them stay under 256 MB with the rest of the pack, 129 do not.
    const code = `export default function P() { return null; }\n//${"€".repeat(699_000)}`;
    const withPadded = (n: number) => {
      const d = bundle();
      for (let i = 0; i < n; i += 1)
        d.cells.push({
          key: `pad-${i}`,
          name: `Pad ${i}`,
          code,
          sha256: SHA,
          contentKind: "entity-card",
          kitImports: [],
        });
      return d;
    };
    expect(validateRendererBundleDefinition(withPadded(128))).toEqual([]);
    expect(validateRendererBundleDefinition(withPadded(129))).toEqual([
      {
        path: "hostModules",
        message: "The pack's code is larger than 256 MB in all.",
      },
    ]);
  }, 60_000);

  it("a layer only NAMING another kit module (a string, a comment) needs nothing more", () => {
    const d = layered();
    d.hostModules["kit:editor"] = mod(
      'const SPEC = "@synap/kit/missing";\n// "@synap/kit"\nexport const DocumentEditorFrame = () => null;'
    );
    expect(kitLayersImportedBy(d.hostModules["kit:editor"]!.source)).toEqual(
      []
    );
    const noKit = layered();
    delete noKit.hostModules.kit;
    noKit.cells[0]!.kitImports = [];
    noKit.cells[1]!.kitImports = [];
    noKit.hostModules["kit:editor"] = d.hostModules["kit:editor"];
    expect(validateRendererBundleDefinition(d)).toEqual([]);
    expect(validateRendererBundleDefinition(noKit)).toEqual([]);
  });

  it("at most 12 layers (contract 26: shared layers grouped by who uses them)", () => {
    expect(RENDERER_BUNDLE_MAX_KIT_LAYERS).toBe(12);
    // Every layer a bundle may carry fits in one hostModules read.
    expect(RENDERER_BUNDLE_MAX_KIT_LAYERS).toBeLessThanOrEqual(
      RENDERER_HOST_MODULES_READ_MAX
    );
    const d = layered();
    const names = "abcdefghijk".split("");
    for (const l of names) {
      d.hostModules[`kit:${l}`] = mod(`export const ${l.toUpperCase()} = 1;`);
      d.kitLayerExports![l] = [l.toUpperCase()];
    }
    // editor + 11 = 12: allowed; one more is refused.
    expect(paths(d)).toEqual([]);
    d.hostModules["kit:z"] = mod("export const Z = 1;");
    d.kitLayerExports!.z = ["Z"];
    expect(paths(d)).toEqual(["hostModules"]);
  });

  it.each(["playbook", "automation", "run"] as const)(
    "defaults.%s names an entity-detail cell, and nothing else",
    (slot) => {
      const withDetail = () => {
        const d = layered();
        d.cells.push({
          key: "engine-page",
          name: "Engine page",
          code: 'import { Card } from "@synap/kit";\nexport default function P() { return null; }',
          sha256: SHA,
          contentKind: "entity-detail",
          kitImports: ["Card"],
        });
        return d;
      };
      const ok = withDetail();
      ok.defaults[slot] = "engine-page";
      expect(paths(ok)).toEqual([]);
      const wrongKind = withDetail();
      wrongKind.defaults[slot] = "board";
      expect(validateRendererBundleDefinition(wrongKind)).toEqual([
        {
          path: `defaults.${slot}`,
          message: `"board" does not draw the ${slot} page (a cell whose contentKind is "entity-detail").`,
        },
      ]);
      const missing = withDetail();
      missing.defaults[slot] = "nope";
      expect(paths(missing)).toEqual([`defaults.${slot}`]);
    }
  );

  it("kitLayerExports names exactly the layers present", () => {
    const missing = layered();
    delete missing.kitLayerExports;
    expect(validateRendererBundleDefinition(missing)).toEqual([
      {
        path: "kitLayerExports.editor",
        message: "The editor layer's exports are missing.",
      },
    ]);
    const extra = layered();
    extra.kitLayerExports!.charts = ["Chart"];
    expect(paths(extra)).toEqual(["kitLayerExports.charts"]);
  });

  it("a cell importing a layer the bundle lacks, or a name the layer does not export, is refused", () => {
    const lacks = layered();
    lacks.cells[2]!.code =
      'import { Chart } from "@synap/kit/charts";\nexport default function D() { return null; }';
    lacks.cells[2]!.kitLayerImports = { charts: ["Chart"] };
    expect(validateRendererBundleDefinition(lacks)).toEqual([
      {
        path: "cells[2].kitLayerImports.charts",
        message:
          "The cell imports the charts kit layer, and the bundle has no kit:charts module.",
      },
    ]);
    const unexported = layered();
    unexported.cells[2]!.kitLayerImports = {
      editor: ["DocumentEditorFrame", "Nope"],
    };
    expect(validateRendererBundleDefinition(unexported)).toEqual([
      {
        path: "cells[2].kitLayerImports.editor",
        message: "The editor layer does not export Nope.",
      },
    ]);
  });

  it("every layer a cell's code imports is named in its kitLayerImports (so its frame carries it)", () => {
    const d = layered();
    delete d.cells[2]!.kitLayerImports;
    expect(validateRendererBundleDefinition(d)).toEqual([
      {
        path: "cells[2].kitLayerImports",
        message:
          "The cell's code imports @synap/kit/editor, which its kitLayerImports does not name.",
      },
    ]);
    // The base kit's board cell may not import a layer behind the bundle's back.
    const board = layered();
    board.cells[1]!.code =
      'import { Board } from "@synap/kit";\nimport { DocumentEditorFrame } from "@synap/kit/editor";\nexport default function B() { return null; }';
    expect(paths(board)).toEqual(["cells[1].kitLayerImports"]);
    expect(kitLayersImportedBy(board.cells[1]!.code)).toEqual(["editor"]);
  });

  it("defaults.document names a cell made for documents", () => {
    const d = layered();
    d.defaults.document = "board";
    expect(validateRendererBundleDefinition(d)).toEqual([
      {
        path: "defaults.document",
        message: '"board" does not draw the document slot.',
      },
    ]);
    const missing = layered();
    missing.defaults.document = "nope";
    expect(paths(missing)).toEqual(["defaults.document"]);
  });

  it("a cell that joins the live room names its editor schema; writes are { op } lists", () => {
    const noSchema = layered();
    delete noSchema.cells[2]!.editorSchema;
    expect(validateRendererBundleDefinition(noSchema)).toEqual([
      {
        path: "cells[2].editorSchema",
        message:
          "A cell that declares document.room names the editor schema it writes.",
      },
    ]);
    const zero = layered();
    zero.cells[2]!.editorSchema = 0;
    expect(paths(zero)).toEqual(["cells[2].editorSchema"]);
    const badWrites = layered() as unknown as {
      cells: Array<Record<string, unknown>>;
    };
    badWrites.cells[2]!.writes = ["document.room"];
    expect(paths(badWrites)).toEqual(["cells[2].writes"]);
    // A schema without the room is allowed (an editor that reads only).
    const readOnly = layered();
    readOnly.cells[2]!.writes = [];
    expect(paths(readOnly)).toEqual([]);
  });

  it("a v6 bundle (contract 6, document.room) is met by this pod; a newer one is held", () => {
    expect(POD_BRIDGE_CONTRACT).toBeGreaterThanOrEqual(6);
    expect(
      unmetRendererBundleRequirements({
        ...layered(),
        requires: { bridgeContract: 6, bridgeOps: ["document.room"] },
      })
    ).toEqual([]);
    expect(
      unmetRendererBundleRequirements({
        ...layered(),
        requires: { bridgeContract: POD_BRIDGE_CONTRACT + 1 },
      })
    ).toHaveLength(1);
  });
});

describe("requires (plan ad703ccd §3b.5a)", () => {
  it("absent, or a list of op names: valid", () => {
    expect(paths(bundle())).toEqual([]);
    expect(
      paths({ ...bundle(), requires: { bridgeOps: ["entities.get"] } })
    ).toEqual([]);
    // An op this pod does not know is "not yet", never invalid.
    expect(
      paths({ ...bundle(), requires: { bridgeOps: ["pods.teleport"] } })
    ).toEqual([]);
  });

  it("a malformed requires is refused where it is", () => {
    expect(paths({ ...bundle(), requires: ["entities.get"] })).toEqual([
      "requires",
    ]);
    expect(paths({ ...bundle(), requires: { bridgeOps: [1] } })).toEqual([
      "requires.bridgeOps",
    ]);
    expect(
      paths({ ...bundle(), requires: { bridgeContract: 2, bridgeOps: [] } })
    ).toEqual([]);
    expect(paths({ ...bundle(), requires: { bridgeContract: "2" } })).toEqual([
      "requires.bridgeContract",
    ]);
    expect(paths({ ...bundle(), requires: { bridgeContract: 0 } })).toEqual([
      "requires.bridgeContract",
    ]);
    // A requirement this pod does not know is "not yet", never invalid.
    expect(paths({ ...bundle(), requires: { podVersion: "1" } })).toEqual([]);
  });

  it("names what this pod's contract does not meet", () => {
    expect(unmetRendererBundleRequirements(bundle())).toEqual([]);
    expect(
      unmetRendererBundleRequirements({
        ...bundle(),
        requires: { bridgeOps: ["entities.get"] },
      })
    ).toEqual([]);
    const unmet = unmetRendererBundleRequirements({
      ...bundle(),
      bundleApi: 2,
      requires: { bridgeOps: ["entities.get", "pods.teleport"] },
    });
    expect(unmet).toHaveLength(2);
    expect(unmet[0]).toContain("bundle API 2");
    expect(unmet[1]).toContain("pods.teleport");
    expect(unmet[1]).not.toContain("entities.get");
    // The frame contract: at or below this pod's is met, above is held.
    expect(
      unmetRendererBundleRequirements({
        ...bundle(),
        requires: { bridgeContract: POD_BRIDGE_CONTRACT },
      })
    ).toEqual([]);
    expect(
      unmetRendererBundleRequirements({
        ...bundle(),
        requires: { bridgeContract: POD_BRIDGE_CONTRACT + 1 },
      })
    ).toEqual([
      `It is built for frame contract ${POD_BRIDGE_CONTRACT + 1}; this pod answers contract ${POD_BRIDGE_CONTRACT}.`,
    ]);
    // A requirement a newer contract added holds the bundle on this pod.
    expect(
      unmetRendererBundleRequirements({
        ...bundle(),
        requires: { contractVersion: 3 },
      })
    ).toEqual(["It needs contractVersion, which this pod does not know yet."]);
  });
});

describe("rendererSetDigestText (what setSha256 hashes)", () => {
  it("one line per module, sorted by name: a fixed vector", () => {
    const h = (c: string) => c.repeat(64);
    const text = rendererSetDigestText({
      tokensCss: h("6"),
      reactDomClient: h("5"),
      react: h("3"),
      kit: h("2"),
      reactDom: h("4"),
      jsxRuntime: h("1"),
    });
    expect(text).toBe(
      `jsxRuntime ${h("1")}\n` +
        `kit ${h("2")}\n` +
        `react ${h("3")}\n` +
        `reactDom ${h("4")}\n` +
        `reactDomClient ${h("5")}\n` +
        `tokensCss ${h("6")}\n`
    );
    expect(createHash("sha256").update(text, "utf8").digest("hex")).toBe(
      "7d6b29b997caf12b40c34dd273169797afbe782e5dc150757ad28ff5611e39c9"
    );
  });
});

describe("a cell's declared inputs (frame contract v9, the proposed input)", () => {
  const withInputs = (inputs: unknown) => {
    const d = bundle() as unknown as { cells: Array<Record<string, unknown>> };
    d.cells[0]!.inputs = inputs;
    return d;
  };

  it("a cell may declare it draws a proposed state, or declare nothing", () => {
    expect(paths(withInputs(["proposed"]))).toEqual([]);
    expect(paths(withInputs([]))).toEqual([]);
    expect(paths(bundle())).toEqual([]);
  });

  it("refuses a malformed declaration: not a list, an unknown input, one named twice", () => {
    for (const inputs of [
      "proposed",
      { proposed: true },
      ["proposed", "draft"],
      [42],
      ["proposed", "proposed"],
    ]) {
      expect(paths(withInputs(inputs))).toEqual(["cells[0].inputs"]);
    }
    const [problem] = validateRendererBundleDefinition(withInputs(["draft"]));
    expect(problem!.message).toContain('"draft" is not an input');
  });
});

describe("a cell's declared presentation (control, content or page)", () => {
  const withPresentation = (presentation: unknown) => {
    const d = bundle() as unknown as { cells: Array<Record<string, unknown>> };
    d.cells[0]!.presentation = presentation;
    return d;
  };

  it("a cell may declare control, content or page, or declare nothing", () => {
    expect(paths(withPresentation("control"))).toEqual([]);
    expect(paths(withPresentation("content"))).toEqual([]);
    // The cell IS the object's page (the room, an entity's page): open to
    // any bundle, like control (channel wave, 16 Dec 2026).
    expect(paths(withPresentation("page"))).toEqual([]);
    expect(paths(bundle())).toEqual([]);
  });

  it("refuses an unknown presentation", () => {
    for (const presentation of ["card", "", 1, null, ["control"], "Page"]) {
      expect(paths(withPresentation(presentation))).toEqual([
        "cells[0].presentation",
      ]);
    }
  });
});

describe("the command bar default (contract 22, a host slot)", () => {
  const withBar = (contentKind: string) => {
    const d = bundle();
    d.cells.push({
      key: "command-bar",
      name: "Command bar",
      code: 'import { Card } from "@synap/kit";\nexport default function K() { return null; }',
      sha256: SHA,
      contentKind,
      kitImports: ["Card"],
    });
    return d;
  };

  it("is the host's own slot, beside the object pages", () => {
    expect(HOST_SLOT_DEFAULT_SLOTS).toEqual(["command-bar"]);
  });

  it("accepts a cell whose contentKind is command-bar", () => {
    const d = withBar("command-bar");
    d.defaults["command-bar"] = "command-bar";
    expect(validateRendererBundleDefinition(d)).toEqual([]);
  });

  it("refuses a cell made for another slot, even an entity page", () => {
    for (const kind of ["entity-detail", "widget", "collection"]) {
      const d = withBar(kind);
      d.defaults["command-bar"] = "command-bar";
      expect(validateRendererBundleDefinition(d)).toEqual([
        {
          path: "defaults.command-bar",
          message: '"command-bar" does not draw the command-bar slot.',
        },
      ]);
    }
  });

  it("refuses a name that is no cell of the bundle", () => {
    const d = withBar("command-bar");
    d.defaults["command-bar"] = "nope";
    expect(paths(d)).toEqual(["defaults.command-bar"]);
  });

  it("a bundle without it still has no problems (the host keeps its own bar)", () => {
    expect(validateRendererBundleDefinition(withBar("command-bar"))).toEqual(
      []
    );
  });
});

describe("release notes (changes)", () => {
  it("keeps the well-formed notes in order, at most the cap, and drops the rest", () => {
    const many = Array.from(
      { length: RENDERER_BUNDLE_MAX_CHANGES + 3 },
      (_, i) => ({
        date: `2026-12-${String(i + 1).padStart(2, "0")}`,
        summary: `Change ${i}`,
      })
    );
    expect(readRendererBundleChanges(many)).toHaveLength(
      RENDERER_BUNDLE_MAX_CHANGES
    );
    expect(
      readRendererBundleChanges([
        { date: "2026-12-08", summary: "  Tables are rebuilt.  " },
        { date: "8 Dec 2026", summary: "A date in words" },
        { date: "2026-12-07", summary: "" },
        {
          date: "2026-12-07",
          summary: "x".repeat(RENDERER_BUNDLE_CHANGE_SUMMARY_MAX + 1),
        },
        { date: "2026-12-06" },
        "a string",
        null,
        { date: "2026-12-05", summary: "Maps draw places." },
      ])
    ).toEqual([
      { date: "2026-12-08", summary: "Tables are rebuilt." },
      { date: "2026-12-05", summary: "Maps draw places." },
    ]);
    expect(readRendererBundleChanges(undefined)).toEqual([]);
    expect(
      readRendererBundleChanges({ date: "2026-12-08", summary: "one" })
    ).toEqual([]);
  });

  it("a note never refuses a definition: the check does not read them", () => {
    const withChanges = { ...bundle(), changes: "not a list" };
    expect(validateRendererBundleDefinition(withChanges)).toEqual([]);
  });

  it("what an update brings: the latest's notes the installed one lacks", () => {
    const old = [{ date: "2026-12-01", summary: "Boards drag." }];
    const latest = [
      { date: "2026-12-08", summary: "Tables are rebuilt." },
      { date: "2026-12-01", summary: "Boards drag." },
    ];
    expect(rendererBundleChangesSince(latest, old)).toEqual([latest[0]]);
    expect(rendererBundleChangesSince(old, old)).toEqual([]);
  });
});
