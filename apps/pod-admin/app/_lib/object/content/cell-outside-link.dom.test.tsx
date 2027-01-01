// @vitest-environment jsdom
/**
 * A cell that leads to another site: whichever way it asks, the person is
 * asked one question first, naming the site, and the address loses its query.
 *
 *  - a clicked `<a target="_blank">`: the script the frame really carries is
 *    run on a click, and what it posts is handed to the console;
 *  - `SynapWidget.navigate({ type: "url", url })`;
 *  - no recent act of the person: no question, nothing opens.
 *
 * Stood in: the pod's answers (`trpc`), the bundle's host modules, and the
 * browser that would run the frame (jsdom runs no srcdoc).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

vi.mock("../../../../lib/trpc", () => {
  const answer = (data: unknown) => ({
    isLoading: false,
    error: null,
    data,
    refetch: () => {},
  });
  const cell = answer({
    typeKey: "generated:episode",
    rendererType: "frame",
    rendererSource: "export default function Episode() { return null; }",
    workspaceId: "ws-1",
    trustLevel: "generated",
  });
  const none = answer(undefined);
  const utils = { client: {} };
  return {
    trpc: {
      useUtils: () => utils,
      renderers: { status: { useQuery: () => none } },
      widgetDefinitions: { get: { useQuery: () => cell } },
      sync: { getStatus: { useQuery: () => none } },
      users: { me: { useQuery: () => none } },
      surfaces: { context: { useQuery: () => answer({ brand: null }) } },
    },
  };
});
vi.mock("./use-host-modules", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useHostModules: () => ({
    state: "ready",
    modules: {
      react: "r",
      reactDom: "rd",
      reactDomClient: "rdc",
      jsxRuntime: "jsx",
      tokensCss: ":root{}",
    },
  }),
}));

import { CellByKey } from "./rendered-object";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const ADDRESS = "https://www.justwatch.com/fr/serie/rick-and-morty/saison-7";
const WITH_QUERY = `${ADDRESS}?d=secret#more`;

let host: HTMLDivElement;
let root: Root;
let opened: ReturnType<typeof vi.fn>;
beforeEach(() => {
  opened = vi.fn();
  vi.stubGlobal("open", opened);
  acted(true);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "userActivation");
});

function acted(isActive: boolean) {
  Object.defineProperty(navigator, "userActivation", {
    configurable: true,
    value: { isActive },
  });
}

async function openCell() {
  await act(async () =>
    root.render(
      <CellByKey
        cellKey="generated:episode"
        identity={{}}
        workspaceId="ws-1"
        title="Episode"
        fallback={<p>not drawn</p>}
      />
    )
  );
  const frame = host.querySelector("iframe")!;
  expect(frame).not.toBeNull();
  const say = (data: unknown) =>
    act(async () => {
      const event = new MessageEvent("message", { data, origin: "null" });
      Object.defineProperty(event, "source", { value: frame.contentWindow });
      window.dispatchEvent(event);
    });
  return { frame, say };
}

/** What the frame's own link script posts when this link is clicked in it. */
function clickInFrame(frame: HTMLIFrameElement, link: string): unknown[] {
  const script = [
    ...frame.getAttribute("srcdoc")!.matchAll(/<script>([\s\S]*?)<\/script>/g),
  ]
    .map((m) => m[1]!)
    .find((s) => s.includes("__synapLinkDoor"));
  const posted: unknown[] = [];
  const inside = document.implementation.createHTMLDocument();
  if (script)
    new Function("window", "document", script)(
      { parent: { postMessage: (m: unknown) => posted.push(m) } },
      inside
    );
  inside.body.innerHTML = link;
  inside.querySelector("a")!.click();
  return posted;
}

const page = () => document.body.textContent ?? "";
const yes = () =>
  document.querySelector<HTMLButtonElement>("button[data-confirm]");

async function expectAskedThenOpened() {
  expect(page()).toContain("www.justwatch.com?");
  expect(page()).toContain(ADDRESS);
  expect(page()).not.toContain("secret");
  expect(opened).not.toHaveBeenCalled();
  await act(async () => yes()!.click());
  expect(opened).toHaveBeenCalledExactlyOnceWith(
    ADDRESS,
    "_blank",
    "noopener,noreferrer"
  );
}

describe("a cell that leads to another site", () => {
  it("a clicked link asks first, then opens in a new tab", async () => {
    const { frame, say } = await openCell();
    const posted = clickInFrame(
      frame,
      `<a target="_blank" href="${WITH_QUERY}">Watch</a>`
    );
    expect(posted).toEqual([
      { type: "synap:navigate", href: WITH_QUERY, newTab: false },
    ]);
    await say(posted[0]);
    await expectAskedThenOpened();
  });

  it("navigate to a web address asks the same question", async () => {
    const { say } = await openCell();
    await say({
      type: "synap:navigate",
      target: { type: "url", url: WITH_QUERY },
    });
    await expectAskedThenOpened();
  });

  it("without an act of the person, nothing is asked and nothing opens", async () => {
    acted(false);
    const { say } = await openCell();
    await say({
      type: "synap:navigate",
      target: { type: "url", url: WITH_QUERY },
    });
    expect(page()).not.toContain("justwatch");
    expect(opened).not.toHaveBeenCalled();
  });
});
