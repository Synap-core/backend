import { describe, expect, it } from "vitest";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SegmentedChoice, radioKeyTarget } from "./segmented-choice";

const OPTIONS = [
  { key: "read", label: "Read" },
  { key: "source", label: "Source" },
] as const;

describe("SegmentedChoice", () => {
  it("by default: pressed buttons in a group, every one a tab stop", () => {
    const out = renderToStaticMarkup(
      <SegmentedChoice
        options={OPTIONS}
        active="read"
        onSelect={() => {}}
        ariaLabel="Mode"
      />
    );
    expect(out).toContain('role="group"');
    expect(out).toContain('aria-pressed="true"');
    expect(out).not.toContain('role="radio"');
    expect(out).not.toContain("tabindex");
  });

  it("radio: one radio group, the chosen one checked, the only tab stop, and marked by a check", () => {
    const out = renderToStaticMarkup(
      <SegmentedChoice
        radio
        options={OPTIONS}
        active="source"
        onSelect={() => {}}
        ariaLabel="Mode"
      />
    );
    expect(out).toMatch(/role="radiogroup" aria-label="Mode"/);
    expect(out).not.toContain("aria-pressed");
    expect(out).toMatch(
      /role="radio" aria-checked="false" tabindex="-1"[^>]*>Read</
    );
    expect(out).toMatch(
      /role="radio" aria-checked="true" tabindex="0"[^>]*><svg[^>]*>.*?<\/svg>Source</
    );
    // The mark is a shape (a check), not only the fill: exactly one svg.
    expect(out.match(/<svg/g) ?? []).toHaveLength(1);
    // Targets reach 32 px (min-h-8), above the 24 px floor.
    expect(out).toContain("min-h-8");
    // The colour change does not animate under reduced motion.
    expect(out).toContain("motion-reduce:transition-none");
    expect(out).toContain("focus-visible:ring-2");
  });

  it("radio: with none chosen, the first one is the tab stop", () => {
    const out = renderToStaticMarkup(
      <SegmentedChoice<string>
        radio
        options={OPTIONS}
        active="neither"
        onSelect={() => {}}
        ariaLabel="Mode"
      />
    );
    expect(out).toMatch(/aria-checked="false" tabindex="0"[^>]*>Read</);
    expect(out).toMatch(/aria-checked="false" tabindex="-1"[^>]*>Source</);
  });

  it("radio: the keys are answered ON the segments (arrows choose, other keys pass)", () => {
    const asks: string[] = [];
    const tree = (radio: boolean) => {
      const held: { out?: ReactElement<{ children: ReactElement[] }> } = {};
      function Probe() {
        held.out = SegmentedChoice({
          radio,
          options: OPTIONS,
          active: "read",
          onSelect: (k) => asks.push(k),
          ariaLabel: "Mode",
        }) as ReactElement<{ children: ReactElement[] }>;
        return null;
      }
      renderToStaticMarkup(<Probe />);
      return held.out!.props.children as ReactElement<{
        onKeyDown?: (e: { key: string; preventDefault: () => void }) => void;
      }>[];
    };
    const segments = tree(true);
    let prevented = 0;
    const press = (i: number, key: string) =>
      segments[i]!.props.onKeyDown?.({
        key,
        preventDefault: () => {
          prevented += 1;
        },
      });
    press(0, "ArrowRight");
    press(1, "ArrowLeft");
    press(0, "End");
    press(0, "Enter");
    expect(asks).toEqual(["source", "read", "source"]);
    // A key it answers is the group's; Enter is left to the button.
    expect(prevented).toBe(3);
    // Pressed buttons answer no arrow keys.
    expect(tree(false).every((b) => b.props.onKeyDown === undefined)).toBe(
      true
    );
  });

  it("radio keys: arrows move and wrap, Home and End jump, other keys do nothing", () => {
    expect(radioKeyTarget("ArrowRight", 0, 2)).toBe(1);
    expect(radioKeyTarget("ArrowDown", 1, 2)).toBe(0);
    expect(radioKeyTarget("ArrowLeft", 0, 2)).toBe(1);
    expect(radioKeyTarget("ArrowUp", 1, 3)).toBe(0);
    expect(radioKeyTarget("Home", 2, 3)).toBe(0);
    expect(radioKeyTarget("End", 0, 3)).toBe(2);
    expect(radioKeyTarget("Enter", 0, 2)).toBeNull();
    expect(radioKeyTarget("a", 0, 2)).toBeNull();
    expect(radioKeyTarget("ArrowRight", 0, 0)).toBeNull();
  });
});
