// @vitest-environment jsdom
/**
 * When a page is said to have left for another address (`useFrameLoad`), with
 * the real frames in a real DOM, for a stored page (`HtmlFrame`), a module
 * cell (`ModuleFrame`) and a published page (`PublishedPageFrame`):
 *
 *  - its content changes before the first document has loaded, and both loads
 *    arrive late: it has not left (seen once on a live page, 2 Jan 2027: it
 *    was saved while it opened, and was said to have left);
 *  - its content changes after it loaded: it has not left either;
 *  - one document whose frame loads twice HAS left, at once, and so has the
 *    new document of a page that changed: the guard is as strict as before.
 *
 * The test makes every load: jsdom's own are stopped, so their number and
 * their order are the ones written here. Not covered: when a browser sends
 * the load of a document it is replacing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";

vi.mock("../../../../lib/trpc", () => {
  // One object for every render, as the real hooks hand it.
  const utils = { client: {} };
  const context = { data: { brand: null } };
  return {
    trpc: {
      useUtils: () => utils,
      surfaces: { context: { useQuery: () => context } },
    },
  };
});

import { HtmlFrame } from "./html-frame";
import { ModuleFrame } from "./module-frame";
import { PublishedPageFrame } from "../../public-copy/published-page-frame";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const MODULES = {
  react: "r",
  reactDom: "rd",
  reactDomClient: "rdc",
  jsxRuntime: "jsx",
  tokensCss: ":root{}",
};
const IDENTITY = { typeKey: "generated:deal-card" };

const FRAMES: [string, (words: string) => ReactElement][] = [
  [
    "a stored page",
    (words) => (
      <HtmlFrame
        html={`<!doctype html><html><body><p>${words}</p></body></html>`}
        workspaceId={null}
        title="Plan"
      />
    ),
  ],
  [
    "a module cell",
    (words) => (
      <ModuleFrame
        code={`export default function Card() { return "${words}"; }`}
        hostModules={MODULES}
        identity={IDENTITY}
        workspaceId={null}
        title="Plan"
      />
    ),
  ],
  [
    "a published page",
    (words) => (
      <PublishedPageFrame
        page={`<!doctype html><html><body><p>${words}</p></body></html>`}
        title="Plan"
      />
    ),
  ],
];

let box: HTMLDivElement;
let root: Root;
const made = new WeakSet<Event>();
const onlyMine = (event: Event) => {
  if (!made.has(event)) event.stopImmediatePropagation();
};
beforeEach(() => {
  document.addEventListener("load", onlyMine, true);
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
});
afterEach(() => {
  act(() => root.unmount());
  box.remove();
  document.removeEventListener("load", onlyMine, true);
});

const show = (el: ReactElement) => act(async () => root.render(el));
const frame = () => box.querySelector("iframe");
/** The document in this element has loaded. */
const loaded = (el: HTMLIFrameElement) =>
  act(async () => {
    const event = new Event("load");
    made.add(event);
    el.dispatchEvent(event);
  });

describe.each(FRAMES)("%s", (_, drawn) => {
  it("changed before it loaded, both loads late: it has not left", async () => {
    await show(drawn("first words"));
    const first = frame()!;
    const was = first.srcdoc;
    await show(drawn("second words"));
    const second = frame()!;
    const now = second.srcdoc;
    expect(now).not.toBe(was);
    await loaded(first);
    await loaded(second);
    expect(frame()?.srcdoc).toBe(now);
  });

  it("changed after it loaded: it has not left", async () => {
    await show(drawn("first words"));
    await loaded(frame()!);
    const was = frame()!.srcdoc;
    await show(drawn("second words"));
    const now = frame()!.srcdoc;
    expect(now).not.toBe(was);
    await loaded(frame()!);
    expect(frame()?.srcdoc).toBe(now);
  });

  it("one document that loads twice has left: it is stopped", async () => {
    await show(drawn("first words"));
    await loaded(frame()!);
    expect(frame()).not.toBeNull();
    await loaded(frame()!);
    expect(frame()).toBeNull();
  });

  it("and so has the new document of a page that changed", async () => {
    await show(drawn("first words"));
    await loaded(frame()!);
    await show(drawn("second words"));
    const second = frame()!;
    await loaded(second);
    await loaded(second);
    expect(frame()).toBeNull();
  });
});
