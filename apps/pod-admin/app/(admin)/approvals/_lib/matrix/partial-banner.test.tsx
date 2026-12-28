/**
 * Approvals › By work: the banner of a `partial` matrix read says only what
 * was left out (never "0 agents"), and what a column is in people's words.
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { PartialBanner } from "./partial-banner";

const render = (agentsOmitted: number, columnsOmitted: number) =>
  renderToStaticMarkup(
    <PartialBanner partial={{ agentsOmitted, columnsOmitted }} />
  );

describe("Approvals › By work, a partial read", () => {
  it("only columns left out: no word about agents, and a column in words", () => {
    const html = render(0, 80);
    expect(html).not.toContain('data-partial="agents"');
    expect(html).not.toMatch(/\b0 agents?\b/);
    expect(html).toContain("80 columns of work are left out");
    expect(html).toContain("the grid shows the first 30");
    expect(html).toContain("A column is one process in a space");
  });

  it("only agents left out: no word about columns", () => {
    const html = render(1, 0);
    expect(html).toContain("1 agent is left out");
    expect(html).not.toContain('data-partial="columns"');
  });

  it("both left out: both lines", () => {
    const html = render(3, 2);
    expect(html).toContain("3 agents are left out");
    expect(html).toContain("2 columns of work are left out");
  });
});
