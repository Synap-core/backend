/**
 * The foot of a one-flow step. Each row rules out a wrong outcome: a skip
 * dressed as the step's one filled button, a Continue before the person did
 * anything, a skip hint left under a Continue, a Back that leads nowhere.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/link", async () => {
  const { createElement: h } = await import("react");
  return {
    default: (p: { href: string; children?: unknown }) =>
      h("a", { href: p.href }, p.children as never),
  };
});

import { StepActions, stepAction } from "./step-actions";

const labels = {
  continue: "Continue",
  skip: "Skip for now",
  back: "Back",
  recordFailed: "Couldn’t save",
};

const render = (action: "continue" | "skip") =>
  renderToStaticMarkup(
    createElement(StepActions, {
      step: "tools",
      action,
      backHref: "/start?step=intent",
      labels,
      hint: "Add tools later.",
    })
  );

describe("stepAction", () => {
  it("Continue only once the person acted on the step", () => {
    expect(stepAction(true)).toBe("continue");
    expect(stepAction(false)).toBe("skip");
  });
});

describe("StepActions", () => {
  it("before anything is done: Skip for now, with what it leaves", () => {
    const html = render("skip");
    expect(html).toContain("Skip for now");
    expect(html).not.toContain(">Continue<");
    expect(html).toContain("Add tools later.");
  });

  it("after: Continue, no skip hint", () => {
    const html = render("continue");
    expect(html).toContain("Continue");
    expect(html).not.toContain("Skip for now");
    expect(html).not.toContain("Add tools later.");
  });

  it("Back leads to the step before", () => {
    expect(render("skip")).toContain('href="/start?step=intent"');
  });
});
