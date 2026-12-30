// @vitest-environment jsdom
/**
 * Where a question was asked, said under it: "On <document> · <heading>", a
 * link to that document. Nothing at all when it was asked nowhere in
 * particular, and never a raw id as the words.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AskAboutLine } from "./ask-context";
import type { AskAboutView } from "./ask-detail";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const DOC = "d0000000-0000-4000-8000-000000000001";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const draw = (about: AskAboutView | null) =>
  act(() => {
    root.render(createElement(AskAboutLine, { about }));
  });

describe("AskAboutLine", () => {
  it("says which document and which passage, as one link to the document", () => {
    draw({
      kind: "document",
      id: DOC,
      title: "Pricing notes",
      passage: "Vendors",
    });
    const line = host.querySelector("[data-ask-about]");
    expect(line?.textContent).toBe("On Pricing notes · Vendors");
    const link = line?.querySelector("a");
    expect(link?.getAttribute("href")).toContain(`/open/document/${DOC}`);
    expect(host.textContent).not.toContain(DOC);
  });

  it("names the kind of thing, never an id, when the document has no title", () => {
    draw({ kind: "document", id: DOC, title: null, passage: null });
    expect(host.querySelector("[data-ask-about]")?.textContent).toBe(
      "On a document"
    );
  });

  it("draws nothing when it was asked nowhere in particular", () => {
    draw(null);
    expect(host.querySelector("[data-ask-about]")).toBeNull();
    expect(host.textContent).toBe("");
  });
});
