// @vitest-environment jsdom
/**
 * ⌘K while the page starts (`early-bar.ts`, finding b3ca1335).
 *
 * Rows, each ruling out a wrong outcome:
 *  - pressed before the bar is mounted, the field is there at once and the
 *    bar opens on what was typed (rules out "the chord is lost until React
 *    has hydrated the page");
 *  - closed again before the bar mounts, the bar stays closed;
 *  - React hydrates the document around the open field without an error and
 *    leaves it alone;
 *  - a bar open when the person's language arrives (the pages remount) stays
 *    open on its words; one that goes for good leaves nothing behind;
 *  - once the bar listens, one press is one toggle (rules out "both answer").
 *
 * Stood in: the `users.me` read and the bar drawn. Not seen: a real pod.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";

const h = vi.hoisted(() => ({ me: undefined as unknown }));
vi.mock("../../../lib/trpc", () => ({
  trpc: { users: { me: { useQuery: () => ({ data: h.me }) } } },
}));

import { ConsoleLocaleProvider } from "../../../lib/i18n/locale-provider";
import {
  CommandBarKeep,
  CommandBarProvider,
  type CommandBarSlotProps,
} from "./command-bar";
import { earlyBarScript, takeEarlyBar } from "./early-bar";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const SCRIPT = earlyBarScript({
  label: "Command bar",
  placeholder: "Search </script>",
  starting: "Opening",
});
/** As the page's HTML does, before any of its scripts. */
function pageHtmlArrives() {
  delete (window as { __synapEarlyBar?: unknown }).__synapEarlyBar;
  new Function(SCRIPT)();
}
const early = () =>
  document.querySelector<HTMLElement>("[data-command-bar-early]");
function press(key: string, ctrlKey = false) {
  const event = new KeyboardEvent("keydown", {
    key,
    ctrlKey,
    bubbles: true,
    cancelable: true,
  });
  act(
    () => void (document.activeElement ?? document.body).dispatchEvent(event)
  );
  return event;
}
const chord = () => press("k", true);

let props: CommandBarSlotProps;
let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  takeEarlyBar();
  h.me = undefined;
  document.body.innerHTML = "";
});

function draw() {
  if (!root) {
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  }
  act(() =>
    root!.render(
      <CommandBarKeep>
        <ConsoleLocaleProvider>
          <CommandBarProvider
            signedIn
            role="member"
            bar={(p) => {
              props = p;
              return <span data-bar={p.isOpen ? "open" : "closed"} />;
            }}
          >
            page
          </CommandBarProvider>
        </ConsoleLocaleProvider>
      </CommandBarKeep>
    )
  );
}
const bar = () =>
  document.querySelector("[data-bar]")?.getAttribute("data-bar");

describe("⌘K before the bar is mounted", () => {
  it("opens the field at once, and the bar on what was typed", () => {
    pageHtmlArrives();
    expect(early()).toBeNull();
    expect(chord().defaultPrevented).toBe(true);
    const field = early()!.querySelector("input")!;
    expect(document.activeElement).toBe(field);
    expect(early()!.querySelector('[role="status"]')!.textContent).toBe(
      "Opening"
    );
    field.value = "plan";
    draw();
    expect(early()).toBeNull();
    expect(bar()).toBe("open");
    expect(props.initialQuery).toBe("plan");
  });

  it.each(["Escape", "the chord again", "a click outside"])(
    "closed by %s, the bar stays closed",
    (how) => {
      pageHtmlArrives();
      chord();
      if (how === "Escape") press("Escape");
      else if (how === "a click outside")
        early()!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      else chord();
      expect(early()).toBeNull();
      draw();
      expect(bar()).toBe("closed");
    }
  );

  it("once the bar listens, one press is one toggle", () => {
    pageHtmlArrives();
    draw();
    chord();
    expect(bar()).toBe("open");
    expect(early()).toBeNull();
    chord();
    expect(bar()).toBe("closed");
  });

  it("cannot end its own script element", () => {
    expect(SCRIPT).not.toContain("</");
  });

  it("is left alone while React hydrates the document", () => {
    const page = (
      <html>
        <head />
        <body>
          <div>page</div>
        </body>
      </html>
    );
    const html = renderToString(page);
    document.documentElement.removeAttribute("lang");
    document.documentElement.innerHTML = html
      .replace("<html>", "")
      .replace("</html>", "");
    pageHtmlArrives();
    chord();
    const field = early();
    const onRecoverableError = vi.fn();
    const logged = vi.spyOn(console, "error");
    act(() => {
      root = hydrateRoot(document, page, { onRecoverableError });
    });
    expect(onRecoverableError).not.toHaveBeenCalled();
    expect(logged).not.toHaveBeenCalled();
    expect(early()).toBe(field);
    logged.mockRestore();
    act(() => root!.unmount());
    root = null;
    takeEarlyBar();
    document.documentElement.innerHTML = "<head></head><body></body>";
  });
});

describe("a bar open when the person's language arrives", () => {
  it("stays open on its words", () => {
    draw();
    chord();
    act(() => props.onWords?.("plan"));
    h.me = { locale: "fr" };
    draw();
    expect(bar()).toBe("open");
    expect(props.initialQuery).toBe("plan");
  });

  it("closed, stays closed", () => {
    draw();
    h.me = { locale: "fr" };
    draw();
    expect(bar()).toBe("closed");
  });

  it("gone for good, leaves nothing behind", () => {
    draw();
    chord();
    act(() => root!.unmount());
    root = null;
    draw();
    expect(bar()).toBe("closed");
  });
});
