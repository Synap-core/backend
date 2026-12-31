// @vitest-environment jsdom
/**
 * The owner's section for people who joined before roles existed: absent when
 * nobody waits, two answers of the same weight per person and for all, and each
 * press writes that answer. tRPC is stubbed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const h = vi.hoisted(() => ({
  people: [] as unknown[],
  answered: [] as unknown[],
}));

vi.mock("../../../../lib/trpc", () => {
  const idle = { invalidate: () => Promise.resolve() };
  return {
    trpc: {
      useUtils: () => ({
        grantRoles: idle,
        signals: idle,
        workspaces: { listPodMembers: idle, listInvites: idle },
      }),
      grantRoles: {
        toAnswer: {
          useQuery: () => ({
            data: h.people,
            isError: false,
            refetch: () => undefined,
          }),
        },
        answer: {
          useMutation: () => ({
            isPending: false,
            mutate: (input: unknown) => h.answered.push(input),
          }),
        },
      },
    },
  };
});

import { RolesToAnswerSection } from "./roles-to-answer-section";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
function mount() {
  const host = document.createElement("div");
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host);
    root.render(<RolesToAnswerSection />);
  });
  return host;
}
const person = (key: string, name: string) => ({
  key,
  name,
  email: null,
  places: [
    { kind: "space", name: "Research" },
    { kind: "project", name: null },
  ],
  invited: false,
});
const buttons = (host: HTMLElement) => [...host.querySelectorAll("button")];

beforeEach(() => {
  h.people = [];
  h.answered = [];
});
afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = "";
});

describe("people waiting for their owner's answer", () => {
  it("nobody waits: nothing is drawn", () => {
    expect(mount().innerHTML).toBe("");
  });

  it("two answers for each person and for all, none filled", () => {
    h.people = [person("a", "Ana"), person("b", "Ben")];
    const host = mount();
    expect(host.textContent).toContain("2 people joined before roles existed");
    expect(host.textContent).toContain("Research · another project");
    expect(buttons(host).map((b) => b.textContent)).toEqual([
      "All take part (Member)",
      "All only read (Viewer)",
      "Take part (Member)",
      "Only read (Viewer)",
      "Take part (Member)",
      "Only read (Viewer)",
    ]);
    expect(host.querySelector("button[class~='bg-primary']")).toBeNull();
  });

  it("a press writes that answer: for one person, or for all", () => {
    h.people = [person("a", "Ana"), person("b", "Ben")];
    const all = buttons(mount());
    act(() => all[5]!.click());
    act(() => all[0]!.click());
    expect(h.answered).toEqual([
      { role: "viewer", keys: ["b"] },
      { role: "member" },
    ]);
  });

  it("one person: no second pair of buttons for all", () => {
    h.people = [person("a", "Ana")];
    expect(buttons(mount())).toHaveLength(2);
  });
});
