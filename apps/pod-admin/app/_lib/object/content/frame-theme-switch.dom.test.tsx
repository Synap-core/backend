// @vitest-environment jsdom
/**
 * A page that is open when the console switches between light and dark is
 * drawn again, once, and whole in the new theme: the console's stored page
 * (`HtmlFrame`) and a published one (`PublishedPageFrame`).
 *
 * Why it exists (2 Jan 2027, a live deck): the frame read the console's
 * colours while the switch was being drawn, before the theme provider puts the
 * new mode on the document, and never again. The text kept the old theme's
 * colour on the new theme's background.
 *
 * The provider is the real one, with the console's own settings, and the
 * switch is the one another tab makes. Stood in: what the browser computes for
 * each mode (read from the document's class when it is asked), and the pod.
 * Not covered: how it looks.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ThemeProvider } from "next-themes";

vi.mock("../../../../lib/trpc", () => {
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
import { PublishedPageFrame } from "../../public-copy/published-page-frame";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

type Mode = "light" | "dark";
const COLOURS: Record<Mode, Record<string, string>> = {
  light: {
    "--synap-background": "#eeeee1",
    "--synap-color": "#111112",
    "--synap-text": "#111112",
  },
  dark: {
    "--synap-background": "#111113",
    "--synap-color": "#eeeee4",
    "--synap-text": "#eeeee4",
  },
};
const PAGE =
  '<!doctype html><html><head></head><body><div style="color:var(--synap-text)">Words</div></body></html>';
const FRAMES: [string, () => ReactElement][] = [
  [
    "a stored page",
    () => (
      <HtmlFrame
        html={PAGE}
        workspaceId={null}
        title="Plan"
        anchor={{ kind: "document", id: "d1" }}
      />
    ),
  ],
  ["a published page", () => <PublishedPageFrame page={PAGE} title="Plan" />],
];

let box: HTMLDivElement;
let root: Root;
let sheet: HTMLStyleElement;
beforeEach(() => {
  window.localStorage.clear();
  document.documentElement.className = "";
  sheet = document.createElement("style");
  // The names the console declares; what each is worth is computed below.
  sheet.textContent = `:root{${Object.entries(COLOURS.dark)
    .map(([name, value]) => `${name}:${value}`)
    .join(";")}}`;
  document.head.append(sheet);
  vi.stubGlobal("matchMedia", (media: string) => ({
    matches: false,
    media,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal("getComputedStyle", () => {
    const mode = document.documentElement.classList.contains("dark")
      ? "dark"
      : "light";
    return { getPropertyValue: (name: string) => COLOURS[mode][name] ?? "" };
  });
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
});
afterEach(() => {
  act(() => root.unmount());
  box.remove();
  sheet.remove();
  document.documentElement.className = "";
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

const settle = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
/** What the frame is told each colour is, now. */
const told = () => box.querySelector("iframe")!.srcdoc;
const wears = (mode: Mode) => {
  const other = mode === "light" ? "dark" : "light";
  for (const name of Object.keys(COLOURS[mode])) {
    expect(told()).toContain(`${name}:${COLOURS[mode][name]}`);
    expect(told()).not.toContain(`${name}:${COLOURS[other][name]}`);
  }
};

describe.each(FRAMES)("%s, open while the console switches", (_, drawn) => {
  it.each([
    ["dark", "light"],
    ["light", "dark"],
  ] as [Mode, Mode][])(
    "from %s to %s: drawn again once, with no colour of the old theme",
    async (from, to) => {
      window.localStorage.setItem("theme", from);
      // As the page's own script does before anything is drawn.
      document.documentElement.classList.add(from);
      await act(async () =>
        root.render(
          <ThemeProvider
            attribute="class"
            defaultTheme="dark"
            enableSystem
            disableTransitionOnChange
          >
            {drawn()}
          </ThemeProvider>
        )
      );
      await settle();
      wears(from);

      const documents = new Set([told()]);
      const watch = new MutationObserver(() => documents.add(told()));
      watch.observe(box, { childList: true, subtree: true, attributes: true });
      window.localStorage.setItem("theme", to);
      await act(async () => {
        window.dispatchEvent(
          new StorageEvent("storage", { key: "theme", newValue: to })
        );
      });
      await settle();
      watch.disconnect();

      expect(document.documentElement.classList.contains(to)).toBe(true);
      wears(to);
      expect(documents.size).toBe(2);
    }
  );
});
