// @vitest-environment jsdom
/**
 * Pod health's "The old check of paused work" (plan ee2121e6 D): the pod
 * setting `holdResumeEvaluation` had a read and a write door
 * (`podHealth.holdResumeEvaluation` / `setHoldResumeEvaluation`) and no
 * screen. Each state rendered (react-dom/server): asking off is not being
 * off, so the pod's own judgement shows beside the switch, in its words, and
 * the page never draws a count it did not read. Then the card in a real DOM
 * (jsdom) with tRPC stubbed: its switch reaches the write door.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { DURATIONS } from "@synap-core/types/time";

const h = vi.hoisted(() => ({
  asked: "on" as "on" | "off",
  sent: [] as unknown[],
}));

vi.mock("../../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      podHealth: {
        holdResumeEvaluation: { invalidate: async () => undefined },
      },
    }),
    podHealth: {
      holdResumeEvaluation: {
        useQuery: () => ({
          data: {
            asked: h.asked,
            off: false,
            reason: "the switch-off was not asked",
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

import {
  HoldResumeCard,
  HoldResumeView,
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
  h.sent = [];
});

const REASON = "2 reading(s) of work.holds_without_wait in 7 days were not 0";
const ready = (
  asked: "on" | "off",
  off = false,
  reason = REASON
): HoldResumeState => ({
  kind: "ready",
  asked,
  off,
  reason,
  pending: false,
  onChoose: () => {},
});
const render = (state: HoldResumeState) =>
  renderToStaticMarkup(<HoldResumeView state={state} />);
const toggle = () =>
  document.querySelector<HTMLInputElement>('input[role="switch"]')!;

describe("The old check of paused work: each state", () => {
  it("names the clean window from the durations table", () => {
    expect(render(ready("on"))).toContain(
      `${DURATIONS.holdResumeOffClean.days} days`
    );
  });

  // Catches: a failed read drawn as a calm "On".
  it("a failed read is an error with Retry, never a state", () => {
    const out = render({ kind: "failed", onRetry: () => {} });
    expect(out).toContain("Couldn’t read this setting.");
    expect(out).toContain(">Retry<");
    expect(out).not.toContain(">On<");
  });

  it("on: one switch, on, and no judgement under it", () => {
    const out = render(ready("on"));
    expect((out.match(/role="switch"/g) ?? []).length).toBe(1);
    expect(out).toMatch(
      /role="switch"[^>]*checked=""|checked=""[^>]*role="switch"/
    );
    expect(out).not.toContain("The pod’s check");
  });

  // Catches: "Off" shown the moment it is asked, before the 7 clean days.
  it("asked off but not yet off: says so, with the pod's own reason", () => {
    const out = render(ready("off"));
    expect(out).toContain("You asked to switch it off");
    expect(out).not.toContain(">Off<");
    expect(out).toContain(`The pod’s check: ${REASON}`);
  });

  it("off: says Off, with the pod's reason", () => {
    const out = render(
      ready("off", true, "no paused thing lacked a Wait for 7 days")
    );
    expect(out).toContain(">Off<");
    expect(out).toContain("no paused thing lacked a Wait for 7 days");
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
