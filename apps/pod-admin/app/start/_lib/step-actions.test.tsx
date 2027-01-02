/**
 * The foot of the connect-your-AI step. Each row rules out a wrong outcome: a
 * skip without what it leaves, a skip hint left under a Continue, a Back that
 * leads nowhere.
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

import { StepActions } from "./step-actions";

const labels = {
  continue: "Continue",
  skip: "Skip for now",
  back: "Back",
  recordFailed: "Couldn’t save",
};

const render = (action: "continue" | "skip") =>
  renderToStaticMarkup(
    createElement(StepActions, {
      action,
      backHref: "/start?step=intent",
      labels,
      hint: "Connect one later.",
    })
  );

describe("StepActions", () => {
  it("before anything is done: Skip for now, with what it leaves", () => {
    const html = render("skip");
    expect(html).toContain("Skip for now");
    expect(html).not.toContain(">Continue<");
    expect(html).toContain("Connect one later.");
  });

  it("after: Continue, no skip hint", () => {
    const html = render("continue");
    expect(html).toContain("Continue");
    expect(html).not.toContain("Skip for now");
    expect(html).not.toContain("Connect one later.");
  });

  it("Back leads to the step before", () => {
    expect(render("skip")).toContain('href="/start?step=intent"');
  });
});
