// @vitest-environment jsdom
/**
 * Each switch of a kind's rules is named by its rule (Sources wave 9783abbc,
 * defect 7): a screen reader reads "Promotions, checkbox", never the rule and
 * its description run together ("PromotionsSuggested by its tool"), and the
 * description is the switch's description.
 *
 * The name is computed the way `getByRole("checkbox", { name })` computes it
 * for this markup, in its order of precedence: `aria-labelledby`, then
 * `aria-label`, then the text of the `<label>` that wraps the input (HeroUI's
 * Checkbox is a `<label>` around the input, its mark and its children). Not
 * covered: other naming paths (`<label for>`, `title`), which this panel does
 * not use, and the look.
 *
 * Stood in: tRPC (the save and the trial are never called here) and the
 * language (English).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";

vi.mock("../../../../lib/trpc", () => {
  const mutation = () => ({
    mutate: vi.fn(),
    reset: vi.fn(),
    isPending: false,
    data: undefined,
    error: null,
  });
  return {
    trpc: {
      useUtils: () => ({
        connectors: { intakeRules: { invalidate: async () => undefined } },
      }),
      connectors: {
        setIntakeRules: { useMutation: mutation },
        intakeDryRun: { useMutation: mutation },
      },
    },
  };
});

import { SourceRulesPanel } from "./source-rules-panel";

const PROMOTIONS = {
  key: "promotions",
  label: "Promotions",
  description: "Mail Gmail files under Promotions",
  when: [{ path: "labelIds", contains: "CATEGORY_PROMOTIONS" }],
};
const FORUMS = {
  key: "forums",
  label: "Forums",
  when: [{ path: "labelIds", contains: "CATEGORY_FORUMS" }],
};
const MINE = {
  key: "newsletters",
  label: "Newsletters",
  when: [{ path: "from", matches: ["*@news.example"] }],
};

let root: Root | null = null;
let host: HTMLDivElement;

beforeEach(() => {
  setAmbientCatalogLocale("en");
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div");
  document.body.appendChild(host);
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host.remove();
});

function draw() {
  act(() => {
    root = createRoot(host);
    root.render(
      <SourceRulesPanel
        connectionId="conn-1"
        intake={{
          kind: "email.thread",
          exclude: [PROMOTIONS, MINE],
          suggested: [PROMOTIONS, FORUMS],
        }}
        onClose={() => {}}
      />
    );
  });
}

const textOf = (ids: string | null): string | null =>
  ids
    ? ids
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent ?? "")
        .join(" ")
        .trim()
    : null;

/** The accessible name of a checkbox, by the precedence the markup uses. */
function nameOf(input: HTMLInputElement): string {
  return (
    textOf(input.getAttribute("aria-labelledby")) ??
    input.getAttribute("aria-label") ??
    input.closest("label")?.textContent?.trim() ??
    ""
  );
}

describe("the rules panel's switches", () => {
  it("each is named by its rule alone, and described by its description", () => {
    draw();
    const boxes = [
      ...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
    ];
    // Non-vacuity: the suggestions, then the person's own rule.
    expect(boxes).toHaveLength(3);
    expect(boxes.map(nameOf)).toEqual(["Promotions", "Forums", "Newsletters"]);
    expect(
      boxes.map((b) => textOf(b.getAttribute("aria-describedby")))
    ).toEqual([
      "Mail Gmail files under Promotions",
      "suggested by its tool",
      "your rule",
    ]);
  });
});
