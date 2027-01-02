// @vitest-environment jsdom
/**
 * An image in the console's own markdown reader: read by the pod, another
 * site's only on a press, a failure with its reason. Each test names the line
 * whose revert fails it.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DocumentImageAnswer } from "@synap-core/types/cell-bridge";
import { EmbedHostContext } from "./embed-context";
import MarkdownView from "./markdown-view";
import type { DocumentImageAsk } from "./use-document-image";

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});
const button = (name: string) =>
  [...container.querySelectorAll("button")].find((b) => b.textContent === name);
/** As a keyboard or a screen reader presses it. */
const press = (name: string) =>
  act(() => {
    button(name)!.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true, detail: 0 })
    );
  });

const DOC = "11111111-1111-4111-8111-111111111111";
const OUTSIDE = "https://img.example/a.png";
const READY: DocumentImageAnswer = {
  status: "ready",
  mimeType: "image/png",
  size: 3,
  base64: "AQID",
};

function draw(
  source: string,
  answer: (src: string, load: boolean) => DocumentImageAnswer | undefined,
  documentId: string | null = DOC
) {
  const asked: Array<[string, boolean, string | null]> = [];
  const retry = vi.fn();
  const useImage = (src: string, ask: DocumentImageAsk) => {
    if (ask.enabled) asked.push([src, ask.load, ask.documentId]);
    return {
      answer: ask.enabled ? answer(src, ask.load) : undefined,
      failed: false,
      retry,
    };
  };
  const tree = (text: string) => (
    <EmbedHostContext.Provider
      value={{
        useEntity: () => ({ state: "unresolved" }),
        useImage,
        documentId,
      }}
    >
      <MarkdownView source={text} />
    </EmbedHostContext.Provider>
  );
  const show = (text: string) => act(() => root.render(tree(text)));
  show(source);
  return { asked, retry, show };
}

describe("an image in the console's reader", () => {
  it("a stored one is drawn from its bytes, with its description", () => {
    // Reverts: `ContentImage` drawing `DocumentImage` (the mention alone).
    draw("![Plan](/synap-storage/a.png)", () => READY);
    const img = container.querySelector("img")!;
    expect(img.getAttribute("src")).toBe("data:image/png;base64,AQID");
    expect(img.getAttribute("alt")).toBe("Plan");
  });

  it("another site's waits for a press, and the page itself loads nothing", () => {
    const { asked } = draw(`![Chart](${OUTSIDE})`, (_s, load) =>
      load ? READY : { status: "external", site: "img.example" }
    );
    // Reverts: `enabled: askable && asked` on the loading read.
    expect(asked.every(([, load]) => !load)).toBe(true);
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toContain("Image from img.example");
    expect(container.textContent).toContain("Image: Chart");
    press("Load image");
    expect(container.querySelector("img")).toBeTruthy();
    expect(asked).toContainEqual([OUTSIDE, true, DOC]);
    expect(container.innerHTML).not.toContain(`src="${OUTSIDE}"`);
  });

  it("a press is for one address, never the one that replaces it", () => {
    const { asked, show } = draw(`![Chart](${OUTSIDE})`, (_s, load) =>
      load ? READY : { status: "external", site: "img.example" }
    );
    press("Load image");
    show("![Chart](https://other.example/b.png)");
    // Reverts: `key={url}` on `DocumentImage`.
    expect(
      asked.filter(([src, load]) => src.includes("other.example") && load)
    ).toEqual([]);
  });

  it("a text that is no stored document offers no load", () => {
    // Reverts: `{documentId && (` around the button.
    draw(
      `![Chart](${OUTSIDE})`,
      () => ({ status: "external", site: "img.example" }),
      null
    );
    expect(button("Load image")).toBeUndefined();
  });

  it("a failure says why and keeps the description", () => {
    // Reverts: `why(…)` in `documentImageDraw`.
    draw("![Org chart](a.png)", () => ({
      status: "failed",
      reason: "relative",
    }));
    expect(container.textContent).toContain("Org chart.");
    expect(container.textContent).toContain("next to the original text");
    expect(button("Try again")).toBeUndefined();
  });

  it("a picture carried in the text is drawn without asking the pod", () => {
    // Reverts: the `inline` arm.
    const src = "data:image/png;base64,AQID";
    const { asked } = draw(`![Dot](${src})`, () => undefined);
    expect(container.querySelector("img")?.getAttribute("src")).toBe(src);
    expect(asked).toEqual([]);
  });
});
