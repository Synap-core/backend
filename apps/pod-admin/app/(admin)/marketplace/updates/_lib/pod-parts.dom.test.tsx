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
      reachesOthers: true as const,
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
      'States of "Stage" (Deal)Changed in a space you cannot seeAlso changes it in the other spaces that use it.',
    ]);
    // The list already has the page's one filled button.
    expect(box.querySelector('[data-color="primary"]')).toBeNull();
  });

  it("a yes with nothing ticked says so, so that each box is a no", async () => {
    show([PART]);
    await press("Accept");
    expect(h.sent).toEqual([
      {
        id: "part-1",
        answer: "yes",
        acceptItems: [],
        shownItems: ["c1", "c2"],
      },
    ]);
  });

  it("a yes takes the ticked boxes alone, and one unticked again is left", async () => {
    show([PART]);
    act(() => boxes()[0]!.click());
    act(() => boxes()[1]!.click());
    act(() => boxes()[0]!.click());
    await press("Accept");
    expect(h.sent).toEqual([
      {
        id: "part-1",
        answer: "yes",
        acceptItems: ["c2"],
        shownItems: ["c1", "c2"],
      },
    ]);
  });

  it("leaving them out sends no box, ticked or not", async () => {
    show([PART]);
    act(() => boxes()[0]!.click());
    await press("Leave them out");
    expect(h.sent).toEqual([
      { id: "part-1", answer: "no", shownItems: ["c1", "c2"] },
    ]);
  });

  const MANY = {
    ...PART,
    choices: Array.from({ length: 9 }, (_, i) => ({
      ...PART.choices[0]!,
      id: `m${i + 1}`,
    })),
  };

  it("nine show four, and an answer says which were on the page", async () => {
    show([MANY]);
    expect(boxes()).toHaveLength(4);
    act(() => boxes()[1]!.click());
    await press("Accept");
    await press("Leave them out");
    const seen = ["m1", "m2", "m3", "m4"];
    expect(h.sent).toEqual([
      { id: "part-1", answer: "yes", acceptItems: ["m2"], shownItems: seen },
      { id: "part-1", answer: "no", shownItems: seen },
    ]);
  });

  it("shown all, a tick made before stays, and all nine are answered", async () => {
    show([MANY]);
    act(() => boxes()[0]!.click());
    await press("Show all 9");
    expect(boxes()).toHaveLength(9);
    expect(box.textContent).not.toContain("Show all");
    // The button is gone: the keyboard goes on at the first box it opened.
    expect(document.activeElement).toBe(boxes()[4]);
    act(() => boxes()[8]!.click());
    await press("Accept");
    expect(h.sent).toEqual([
      {
        id: "part-1",
        answer: "yes",
        acceptItems: ["m1", "m9"],
        shownItems: MANY.choices.map((c) => c.id),
      },
    ]);
  });

  it("four are all shown, with nothing to open", () => {
    show([{ ...MANY, choices: MANY.choices.slice(0, 4) }]);
    expect(boxes()).toHaveLength(4);
    expect(box.textContent).not.toContain("Show all");
  });

  it("a tick refused by somebody else since is not sent from the closed fold", async () => {
    show([PART]);
    act(() => boxes()[0]!.click());
    const [first, second] = PART.choices;
    show([
      { ...PART, choices: [{ ...first!, saidNo: true as const }, second!] },
    ]);
    await press("Accept");
    expect(h.sent).toEqual([
      { id: "part-1", answer: "yes", acceptItems: [], shownItems: ["c2"] },
    ]);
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

  describe("with lines somebody already said no to", () => {
    const REFUSED = {
      ...PART,
      choices: [
        ...MANY.choices.slice(0, 5),
        { ...PART.choices[0]!, id: "r1", saidNo: true as const },
        { ...PART.choices[1]!, id: "r2", saidNo: true as const },
      ],
    };
    const fold = () => box.querySelector("details")!;
    const unfold = () =>
      act(async () => {
        fold().open = true;
        fold().dispatchEvent(new Event("toggle"));
      });

    it("they are folded and not counted, and left folded they are not sent as shown", async () => {
      show([REFUSED]);
      expect(fold().open).toBe(false);
      expect(fold().textContent).toContain("Said no before (2)");
      expect(box.textContent).toContain("Show all 5");
      await press("Leave them out");
      expect(h.sent).toEqual([
        { id: "part-1", answer: "no", shownItems: ["m1", "m2", "m3", "m4"] },
      ]);
    });

    it("opened, one can still be ticked", async () => {
      show([REFUSED]);
      await unfold();
      act(() => fold().querySelectorAll("input")[1]!.click());
      await press("Accept");
      expect(h.sent).toEqual([
        {
          id: "part-1",
          answer: "yes",
          acceptItems: ["r2"],
          shownItems: ["m1", "m2", "m3", "m4", "r1", "r2"],
        },
      ]);
    });
  });
});
