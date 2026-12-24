// @vitest-environment jsdom
/**
 * Pod health's "The old check of paused work" (plan ee2121e6 D): the pod
 * setting `holdResumeEvaluation` had a read and a write door
 * (`podHealth.holdResumeEvaluation` / `setHoldResumeEvaluation`) and no
 * screen. Each state rendered (react-dom/server): asking off is not being
 * off, so the pod's own judgement shows beside the switch, worded from the
 * door's code in the person's language (never the worker's English reason
 * with its internal key), and the page never draws a count it did not read. Then the card in a real DOM
 * (jsdom) with tRPC stubbed: its switch reaches the write door.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { DURATIONS } from "@synap-core/types/time";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";

const h = vi.hoisted(() => ({
  asked: "on" as "on" | "off",
  code: "not_asked" as string,
  locale: "en",
  sent: [] as unknown[],
}));

vi.mock("../../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      podHealth: {
        holdResumeEvaluation: { invalidate: async () => undefined },
      },
    }),
    users: { me: { useQuery: () => ({ data: { locale: h.locale } }) } },
    podHealth: {
      holdResumeEvaluation: {
        useQuery: () => ({
          data: {
            asked: h.asked,
            off: false,
            code: h.code,
            // The worker's English, with its internal key: never drawn.
            reason:
              "2 reading(s) of work.holds_without_wait in 7 days were not 0",
            lastChange: null,
          },
          isError: false,
          error: null,
          refetch: () => undefined,
        }),
      },
      setHoldResumeEvaluation: {
        useMutation: () => ({
          mutate: (input: unknown) => h.sent.push(input),
          isPending: false,
        }),
      },
    },
  },
}));
vi.mock("@heroui/react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@heroui/react")>()),
  addToast: () => undefined,
}));

import { ConsoleLocaleProvider } from "../../../../lib/i18n/locale-provider";
import {
  HoldResumeCard,
  HoldResumeView,
  type HoldResumeCode,
  type HoldResumeState,
} from "./hold-resume";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia ??= ((query: string) => ({
  matches: false,
  media: query,
  onchange: null,
  addListener() {},
  removeListener() {},
  addEventListener() {},
  removeEventListener() {},
  dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

let root: Root | null = null;
function mount(el: ReactElement) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host);
    root.render(el);
  });
}
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  h.asked = "on";
  h.code = "not_asked";
  h.locale = "en";
  h.sent = [];
  setAmbientCatalogLocale("en");
});

const ready = (
  asked: "on" | "off",
  code: HoldResumeCode,
  off = false
): HoldResumeState => ({
  kind: "ready",
  asked,
  off,
  code,
  pending: false,
  onChoose: () => {},
});
const render = (state: HoldResumeState) =>
  renderToStaticMarkup(<HoldResumeView state={state} />);
const toggle = () =>
  document.querySelector<HTMLInputElement>('input[role="switch"]')!;
const DAYS = `${DURATIONS.holdResumeOffClean.days} days`;

describe("The old check of paused work: each state", () => {
  it("names the clean window from the durations table", () => {
    expect(render(ready("on", "not_asked"))).toContain(DAYS);
  });

  // Catches: a failed read drawn as a calm "On".
  it("a failed read is an error with Try again, never a state", () => {
    const out = render({ kind: "failed", onRetry: () => {} });
    expect(out).toContain("Couldn’t read this setting.");
    expect(out).toContain(">Try again<");
    expect(out).not.toContain(">On<");
  });

  it("on: one switch, on, and no judgement under it", () => {
    const out = render(ready("on", "not_asked"));
    expect((out.match(/role="switch"/g) ?? []).length).toBe(1);
    expect(out).toMatch(
      /role="switch"[^>]*checked=""|checked=""[^>]*role="switch"/
    );
    expect(out).not.toContain("haven’t asked");
  });

  // Catches: "Off" shown the moment it is asked, before the clean days.
  it("asked off but not yet off: says so, and why, in words", () => {
    const out = render(ready("off", "not_zero"));
    expect(out).toContain("You asked to switch it off");
    expect(out).not.toContain(">Off<");
    expect(out).toContain(
      `Some paused work lacked a Wait in the last ${DAYS}.`
    );
  });

  it("each code has its own line", () => {
    const lines = (["too_young", "gap", "not_zero", "clean"] as const).map(
      (code) => render(ready("off", code, code === "clean"))
    );
    expect(new Set(lines).size).toBe(4);
    expect(lines[1]).toContain("missing count is not a clean one");
    expect(lines[3]).toContain(">Off<");
    expect(lines[3]).toContain(`No paused work lacked a Wait for ${DAYS}.`);
  });
});

describe("The old check of paused work: the door's answer, on the screen", () => {
  // Catches: the worker's English reason and its internal key on the page.
  it("words the door's code, never its English reason", () => {
    h.asked = "off";
    h.code = "gap";
    mount(<HoldResumeCard />);
    const text = document.body.textContent ?? "";
    expect(text).toContain("missing count is not a clean one");
    expect(text).not.toContain("work.holds_without_wait");
    expect(text).not.toContain("reading(s)");
  });

  it("in French, the line is French", () => {
    h.asked = "off";
    h.code = "not_zero";
    h.locale = "fr";
    mount(
      <ConsoleLocaleProvider>
        <HoldResumeCard />
      </ConsoleLocaleProvider>
    );
    const text = document.body.textContent ?? "";
    expect(text).toContain("Du travail en pause a manqué d’Attente");
    expect(text).not.toContain("work.holds_without_wait");
  });
});

describe("The old check of paused work: the switch reaches the write door", () => {
  it("switching it off asks off", () => {
    mount(<HoldResumeCard />);
    expect(toggle().checked).toBe(true);
    act(() => toggle().click());
    expect(h.sent).toEqual([{ choice: "off" }]);
  });

  it("switching it back on asks on", () => {
    h.asked = "off";
    mount(<HoldResumeCard />);
    expect(toggle().checked).toBe(false);
    act(() => toggle().click());
    expect(h.sent).toEqual([{ choice: "on" }]);
  });
});
