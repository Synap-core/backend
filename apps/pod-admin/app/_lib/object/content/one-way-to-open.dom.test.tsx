// @vitest-environment jsdom
/**
 * "Open this" from a cell, both halves together: the frame's own scripts, taken
 * from the document pod admin really builds for a module cell and for an HTML
 * page, run here; what they post goes to pod admin's real link door
 * (`useFrameLinkDoor`); the row asserts the ADDRESS the console was asked to
 * open (`takeOpens`, `open-door`), never the message alone. Each half had its
 * tests and both were green while 15 of one pod's 56 cells opened nothing.
 *
 * What it does NOT see: the sandbox and the browser's own rule on a click
 * (jsdom runs no sandboxed frame; "the person clicked" is stood in).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  buildCellModuleFrameSrcdoc,
  wrapHtmlForFrame,
} from "@synap-core/types/cell-bridge";
import { takeOpens } from "../../open-door";
import { useFrameLinkDoor } from "./frame-link-door";
import { withWidgetCompat } from "./widget-compat";

const ID = "22222222-2222-4222-8222-222222222222";

const DOCUMENTS = {
  "a module cell": () =>
    buildCellModuleFrameSrcdoc({
      code: "export default () => null",
      language: "react",
      theme: "light",
      hostModules: { tokensCss: "" },
    } as never),
  "an HTML page": () =>
    wrapHtmlForFrame(
      withWidgetCompat("<p>SynapWidget</p>", { sample: false }),
      { links: true }
    ),
} as const;
type Kind = keyof typeof DOCUMENTS;

let root: Root;
let container: HTMLDivElement;
let release: () => void;
let opened: string[];
let clicked: boolean;
let warn: ReturnType<typeof vi.spyOn>;

function Host() {
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  return (
    <>
      <iframe ref={frameRef} title="Cell" />
      {useFrameLinkDoor(frameRef, true, 0)}
    </>
  );
}

beforeEach(async () => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  opened = [];
  clicked = true;
  Object.defineProperty(navigator, "userActivation", {
    configurable: true,
    get: () => ({ isActive: clicked }),
  });
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  release = takeOpens((href) => opened.push(new URL(href).pathname));
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root.render(<Host />));
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  release();
  warn.mockRestore();
});

/** Run the frame's own SDK scripts, then `code` as the cell's. */
async function runInFrame(kind: Kind, code: string) {
  const source = container.querySelector("iframe")!.contentWindow!;
  const posted: Array<{ data: unknown }> = [];
  const frameWindow: Record<string, unknown> = {
    parent: { postMessage: (data: unknown) => posted.push({ data }) },
    addEventListener: () => {},
    document: { documentElement: { setAttribute: () => {} } },
  };
  const scripts = [
    ...DOCUMENTS[kind]().matchAll(/<script>([\s\S]*?)<\/script>/g),
  ]
    .map((m) => m[1]!)
    .filter((s) => /window\.(?:synap|SynapWidget|SynapView) = /.test(s));
  expect(scripts.length).toBeGreaterThan(1);
  for (const script of [...scripts, code])
    new Function("window", "document", "SynapWidget", script)(
      frameWindow,
      frameWindow.document,
      frameWindow.SynapWidget
    );
  await act(async () => {
    for (const { data } of posted)
      window.dispatchEvent(
        new MessageEvent("message", { data, source, origin: "null" })
      );
  });
}

describe.each(Object.keys(DOCUMENTS) as Kind[])("%s", (kind) => {
  it.each([
    ["the one call", `window.synap.open("entity", "${ID}")`, "entity"],
    ["a session", `window.synap.open("session", "${ID}")`, "session"],
    [
      "navigate, as stored cells write it",
      `SynapWidget.navigate({ entityId: "${ID}" })`,
      "entity",
    ],
    [
      "navigate with a type",
      `SynapWidget.navigate({ type: "document", id: "${ID}" })`,
      "document",
    ],
    [
      "openPanel by name and id",
      `SynapWidget.openPanel("entity", "${ID}")`,
      "entity",
    ],
    [
      "openPanel by its detail",
      `SynapWidget.openPanel("entity-detail", { entityId: "${ID}" })`,
      "entity",
    ],
  ])("%s: the console opens that object", async (_label, code, objectKind) => {
    await runInFrame(kind, code);
    expect(opened).toHaveLength(1);
    expect(opened[0]).toContain(ID);
    expect(opened[0]).toContain(objectKind);
    expect(warn).not.toHaveBeenCalled();
  });

  it("a cell opens by its key; an address in its place opens nothing", async () => {
    await runInFrame(kind, 'window.synap.open("cell", "generated:pulse")');
    expect(opened.map(decodeURIComponent)).toEqual([
      "/open/cell/generated:pulse",
    ]);
    expect(warn).not.toHaveBeenCalled();
    await runInFrame(kind, 'window.synap.open("cell", "../settings")');
    expect(opened).toHaveLength(1);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("without a click nothing opens", async () => {
    clicked = false;
    await runInFrame(kind, `SynapWidget.navigate({ entityId: "${ID}" })`);
    expect(opened).toEqual([]);
  });

  it("a web address is the console's question, never an opening", async () => {
    await runInFrame(
      kind,
      'SynapWidget.navigate({ type: "url", url: "https://example.com/a?d=1" })'
    );
    expect(opened).toEqual([]);
    expect(document.body.textContent).toContain("https://example.com/a");
    expect(document.body.textContent).not.toContain("d=1");
  });

  it("what names nothing opens nothing and says so once, with the form that works", async () => {
    await runInFrame(
      kind,
      'SynapWidget.navigate({ to: "x" }); SynapWidget.navigate({ to: "y" }); window.synap.open("entity", "not-an-id")'
    );
    expect(opened).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(2);
    for (const [line] of warn.mock.calls)
      expect(line).toContain("window.synap.open(kind, id)");
  });
});

describe("an HTML page's calls with no answer here", () => {
  it.each(["toast", "onUpdate", "updateContext"])(
    "%s is said once",
    async (call) => {
      await runInFrame(
        "an HTML page",
        `SynapWidget.${call}("a"); SynapWidget.${call}("b")`
      );
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0]![0]).toContain(call);
    }
  );
});
