// @vitest-environment jsdom
/**
 * The line "Your choice also confirms: …" stands where the person taps, and
 * only while the chosen answer is one that confirms the check.
 */
import { describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";

vi.mock("../../../../lib/trpc", () => {
  const node: unknown = new Proxy(() => undefined, {
    get: (_target, name) =>
      name === "useUtils"
        ? () => node
        : name === "useMutation"
          ? () => ({ mutate: vi.fn(), isPending: false, error: null })
          : name === "useQuery"
            ? () => ({ data: undefined, isLoading: false, isError: false })
            : node,
  });
  return { trpc: node };
});
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
  useParams: () => ({}),
}));

import { AskAnswer } from "./ask-answer";
import type { AskSlot } from "./ask-detail";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
class NoResize {
  observe() {}
  unobserve() {}
  disconnect() {}
}
(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= NoResize;
window.matchMedia ??= ((media: string) => ({
  matches: false,
  media,
  addListener() {},
  removeListener() {},
  addEventListener() {},
  removeEventListener() {},
  dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;

const STATEMENT =
  "The person chose pursue, nurture or drop, and the lead records the choice.";
const LINE = `Your choice also confirms: ${STATEMENT}`;
const slot = (over: Partial<AskSlot> = {}, oneTap = false): AskSlot => ({
  sessionId: "11111111-1111-4111-8111-111111111111",
  label: "Brumelle: drop, nurture or pursue?",
  sessionTitle: "Qualify a lead",
  ask: {
    mode: "choose",
    options: [
      { label: "Drop", value: "drop", recommended: true },
      { label: "Nurture", value: "nurture" },
      { label: "Pursue", value: "pursue" },
    ],
    ...(oneTap ? { presentation: "recommendation" as const } : {}),
  },
  why: null,
  claimedDone: false,
  blockedReason: "decision",
  owedSince: null,
  askerName: "Claude Code",
  askCause: null,
  confirmsCheck: { key: "lead-decision-chosen", statement: STATEMENT },
  ...over,
});

async function draw(s: AskSlot) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <AskAnswer slot={s} live={s} onSettled={() => {}} onClose={() => {}} />
    )
  );
  return {
    text: () => host.textContent ?? "",
    pick: async (at: number) => {
      const radios = host.querySelectorAll<HTMLInputElement>(
        'input[type="radio"]'
      );
      await act(async () => [...radios].at(at)!.click());
    },
    done: async () => {
      await act(async () => root.unmount());
      host.remove();
    },
  };
}

describe("the check a choice also confirms", () => {
  it("is said between the answers and Send answer, for a chosen option only", async () => {
    const card = await draw(slot());
    const at = (words: string) => card.text().indexOf(words);
    expect(at(LINE)).toBeGreaterThan(at("Pursue"));
    expect(at(LINE)).toBeLessThan(at("Send answer"));

    // "Something else…", the last one: own words confirm nothing.
    await card.pick(-1);
    expect(card.text()).toContain("Send answer");
    expect(card.text()).not.toContain("also confirms");

    await card.pick(1);
    expect(card.text()).toContain(LINE);
    await card.done();
  });

  it("stands above the answers where one tap sends", async () => {
    const card = await draw(slot({}, true));
    expect(card.text()).toContain(LINE);
    expect(card.text()).not.toContain("Send answer");
    expect(card.text().indexOf(LINE)).toBeLessThan(
      card.text().lastIndexOf("Drop")
    );
    await card.done();
  });

  it("is not said when the pod did not say it", async () => {
    const card = await draw(slot({ confirmsCheck: null }));
    expect(card.text()).not.toContain("also confirms");
    await card.done();
  });
});
