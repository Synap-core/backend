/**
 * Test support: mount a cell with the frame's OWN boot script, in jsdom. It
 * draws no frame: the script runs in the test's document.
 *
 * jsdom runs no ES module, so the boot script is taken from the document pod
 * admin really builds (`buildCellModuleFrameSrcdoc`) and only its `import()`
 * is answered here: react and react-dom are the installed ones, the cell's
 * module is its source, compiled to CommonJS. What it does NOT see: the import
 * map, the security policy, the host's tokens, a real browser.
 */
import ts from "typescript";
import * as React from "react";
import * as ReactDomClient from "react-dom/client";
import {
  buildCellModuleFrameSrcdoc,
  frameInlineScripts,
  type CellFrameStatus,
} from "@synap-core/types/cell-bridge";

type Bridge = Record<string, unknown>;

/** The cell's module, as the frame's `import(blob)` would hand it over. */
function loadModule(source: string, bridge: Bridge): unknown {
  const { outputText } = ts.transpileModule(source, {
    fileName: "cell.js",
    compilerOptions: {
      allowJs: true,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const exports: Record<string, unknown> = {};
  const require = (name: string) => {
    if (name === "react") return React;
    throw new Error(`Not provided in this test: ${name}`);
  };
  new Function("exports", "require", "SynapWidget", outputText)(
    exports,
    require,
    bridge
  );
  return exports;
}

/** Boot `source` in a frame and hand back everything it told the host. */
export async function runModuleFrame(source: string, bridge: Bridge = {}) {
  const page = buildCellModuleFrameSrcdoc({
    code: source,
    language: "react",
    theme: "light",
    hostModules: {
      react: "-",
      jsxRuntime: "-",
      reactDom: "-",
      reactDomClient: "-",
      tokensCss: "",
    } as never,
  });
  const boot = frameInlineScripts(page).find((s) =>
    s.attrs.includes('type="module"')
  )?.body;
  if (!boot) throw new Error("The frame document has no boot script.");

  const statuses: CellFrameStatus[] = [];
  let start: ((message: unknown) => void) | undefined;
  const widget = {
    ...bridge,
    error: (message: string) => statuses.push({ state: "error", message }),
  };
  document.body.innerHTML = '<div id="root"></div>';
  const frameWindow = {
    SynapWidget: widget,
    __synapModuleBlobs: { user: "the-cell" },
    __synapOnHostMessage: (fn: (message: unknown) => void) => (start = fn),
    parent: {
      postMessage: (message: { type: string }) => {
        if (message.type === "synap:mounted") statuses.push({ state: "ready" });
      },
    },
  };
  const load = async (name: string) => {
    if (name === "react") return React;
    if (name === "react-dom/client") return ReactDomClient;
    if (name === "the-cell") return loadModule(source, widget);
    throw new Error(`Unexpected import: ${name}`);
  };
  new Function(
    "window",
    "document",
    "load",
    boot.replaceAll("import(", "load(")
  )(frameWindow, document, load);

  await React.act(async () => {
    await new Promise((done) => setTimeout(done, 0));
    start?.({ type: "synap:init", context: { theme: "light" } });
    await new Promise((done) => setTimeout(done, 0));
  });
  return { statuses, root: document.getElementById("root")! };
}
