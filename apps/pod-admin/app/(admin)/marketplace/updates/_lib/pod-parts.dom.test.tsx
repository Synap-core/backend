// @vitest-environment jsdom
/**
 * A pod admin's half, pressed for real over a fake answer door: "Accept" sends
 * the ticked boxes and no other, and nothing a person in the space removed or
 * changed is taken for the admin. HeroUI's Button is drawn plain so a press is
 * a click.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({ sent: [] as unknown[], outcome: "added" }));
vi.mock("./use-package-updates", () => ({
  useAnswerPart: () => ({
    isPending: false,
    mutateAsync: async (input: unknown) => {
      h.sent.push(input);
      return { outcome: h.outcome };
    },
  }),
}));
vi.mock("@heroui/react", () => ({
  Button: ({
    children,
    onPress,
    color,
  }: {
    children: ReactNode;
    onPress?: () => void;
    color?: string;
  }) => (
    <button data-color={color} onClick={onPress}>
      {children}
    </button>
  ),
}));

import { PodParts } from "./pod-parts";

const PART = {
  id: "part-1",
  lines: ['Kind "Trip", which every space can use'],
  choices: [
    {
      id: "c1",
      label: 'Kind "Invoice"',
      note: "Removed in a space you cannot see",
      suggested: false,
    },
    {
      id: "c2",
      label: 'States of "Stage" (Deal)',
      note: "Changed in a space you cannot see",
      suggested: false,
    },
  ],
};

let root: Root;
let box: HTMLElement;
beforeEach(() => {
  h.sent = [];
  h.outcome = "added";
  box = document.body.appendChild(document.createElement("div"));
  root = createRoot(box);
});
afterEach(() => {
  act(() => root.unmount());
  box.remove();
});
const show = (parts: Parameters<typeof PodParts>[0]["parts"]) =>
  act(() => root.render(<PodParts parts={parts} />));
const boxes = () => [...box.querySelectorAll("input")];
const press = (words: string) =>
  act(async () => {
    [...box.querySelectorAll("button")]
      .find((b) => b.textContent === words)!
      .click();
  });

describe("a pod admin's half", () => {
  it("what somebody in the space touched has its own box, with why, never ticked", () => {
    show([PART]);
    expect(boxes().map((b) => b.checked)).toEqual([false, false]);
    const labels = [...box.querySelectorAll("label")].map((l) => l.textContent);
    expect(labels).toEqual([
      'Kind "Invoice"Removed in a space you cannot see',
      'States of "Stage" (Deal)Changed in a space you cannot see',
    ]);
    // The list already has the page's one filled button.
    expect(box.querySelector('[data-color="primary"]')).toBeNull();
  });

  it("a yes with nothing ticked says so, so that each box is a no", async () => {
    show([PART]);
    await press("Accept");
    expect(h.sent).toEqual([{ id: "part-1", answer: "yes", acceptItems: [] }]);
  });

  it("a yes takes the ticked boxes alone, and one unticked again is left", async () => {
    show([PART]);
    act(() => boxes()[0]!.click());
    act(() => boxes()[1]!.click());
    act(() => boxes()[0]!.click());
    await press("Accept");
    expect(h.sent).toEqual([
      { id: "part-1", answer: "yes", acceptItems: ["c2"] },
    ]);
  });

  it("leaving them out sends no box, ticked or not", async () => {
    show([PART]);
    act(() => boxes()[0]!.click());
    await press("Leave them out");
    expect(h.sent).toEqual([{ id: "part-1", answer: "no" }]);
  });

  it("a part that changed starts again, unticked", () => {
    show([PART]);
    act(() => boxes()[0]!.click());
    show([{ ...PART, id: "part-2" }]);
    expect(boxes().map((b) => b.checked)).toEqual([false, false]);
  });

  it("with nothing touched there is no box, and with nothing else, no empty list", () => {
    show([{ id: "p", lines: PART.lines }]);
    expect(boxes()).toEqual([]);
    show([{ id: "q", lines: [], choices: PART.choices }]);
    expect(boxes()).toHaveLength(2);
    expect(box.querySelectorAll("li li")).toHaveLength(0);
  });
});
