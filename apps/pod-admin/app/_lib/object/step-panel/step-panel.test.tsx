/**
 * The step panel as drawn: its labels come from the vocabulary (en and fr),
 * it holds no act but Close (read-only: no dead "Edit step"), a failed
 * "Makes" read says so, and the page keeps its place in the tree whether a
 * step is selected or not (its flow frame must never mount again).
 */
import { describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("../../../../lib/trpc", () => ({ trpc: {} }));
const h = vi.hoisted(() => ({ locale: "en" as "en" | "fr" }));
vi.mock("../../../../lib/i18n/locale-provider", async () => {
  const { createT } = await import("@synap-core/types/i18n");
  return {
    useConsoleLocale: () => h.locale,
    useT: (catalogs: Parameters<typeof createT>[1]) =>
      createT(h.locale, catalogs),
  };
});

import {
  AutomationStepPanel,
  ProcessStepPanel,
  StepPanelShell,
} from "./step-panel";
import type { ProcessStepDetail } from "./step-panel-model";

const html = (el: ReactElement) => renderToStaticMarkup(el);
const text = (markup: string) =>
  markup
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, " ");
const count = (markup: string, needle: string) =>
  markup.split(needle).length - 1;

const DETAIL: ProcessStepDetail = {
  step: {
    key: "file-pack",
    name: "File one pack",
    goal: "One call with every justified item.",
    category: "work",
    runner: null,
    runnerKind: "ai",
    tools: ["update_run"],
    requires: [],
    gate: "human",
    subjectStatus: "in_review",
    onApproved: null,
  },
  index: 3,
  total: 4,
  uses: [{ key: "update_run", label: "Update run", command: false }],
  movesTo: "In review",
  onceApproved: null,
};
const MAKES = {
  state: "ready" as const,
  outputs: [{ key: "pack", label: "Cleanup pack", kind: "Proposal set" }],
};

const processPanel = (makes: Parameters<typeof ProcessStepPanel>[0]["makes"]) =>
  html(<ProcessStepPanel detail={DETAIL} makes={makes} onClose={() => {}} />);

describe("ProcessStepPanel", () => {
  it("shows the step in full under the approved labels", () => {
    h.locale = "en";
    const page = text(processPanel(MAKES));
    expect(page).toContain("File one pack");
    expect(page).toContain("Step 3 of 4");
    expect(page).toContain("A person approves entry");
    for (const [label, value] of [
      ["Instruction", "One call with every justified item."],
      ["Worked by", "An agent"],
      ["Uses", "Update run"],
      ["Makes", "Cleanup pack · Proposal set"],
      ["Moves it to", "In review"],
    ]) {
      const at = page.indexOf(label);
      expect(at, label).toBeGreaterThan(-1);
      expect(page.indexOf(value, at), `${label}: ${value}`).toBeGreaterThan(-1);
    }
    // A field with nothing to say is omitted, not drawn empty.
    expect(page).not.toContain("Once approved");
  });

  it("is read-only: its one control is Close", () => {
    h.locale = "en";
    const markup = processPanel(MAKES);
    expect(count(markup, "<button")).toBe(1);
    expect(markup).toContain('aria-label="Close the step"');
    expect(count(markup, "<a ")).toBe(0);
    expect(count(markup, "<input")).toBe(0);
  });

  it("a failed Makes read says so; a read still out draws no Makes yet", () => {
    h.locale = "en";
    const failed = text(processPanel({ state: "failed" }));
    expect(failed).toContain("Makes");
    expect(failed).toContain("couldn’t be read");
    const out = text(processPanel({ state: "loading" }));
    expect(out).not.toContain("Makes");
    expect(out).not.toContain("couldn’t be read");
  });

  it("speaks French through the same doors", () => {
    h.locale = "fr";
    const page = text(processPanel(MAKES));
    expect(page).toContain("Étape 3 sur 4");
    expect(page).toContain("Consigne");
    expect(page).not.toContain("Instruction");
    h.locale = "en";
  });
});

describe("AutomationStepPanel", () => {
  it("shows what the node looks at and its branches", () => {
    h.locale = "en";
    const markup = html(
      <AutomationStepPanel
        onClose={() => {}}
        detail={{
          id: "which",
          title: "Which GitHub event",
          kind: "Switch",
          index: 1,
          total: 19,
          looksAt: "{{trigger.payload.event}}",
          branches: [
            { value: "pull_request", label: "A pull request" },
            { value: "workflow_run", label: "workflow_run" },
          ],
        }}
      />
    );
    const page = text(markup);
    expect(page).toContain("Which GitHub event");
    expect(page).toContain("Switch");
    expect(page).toContain("Step 1 of 19");
    expect(page.indexOf("{{trigger.payload.event}}")).toBeGreaterThan(
      page.indexOf("Looks at")
    );
    expect(page.indexOf("A pull request")).toBeGreaterThan(
      page.indexOf("Branches")
    );
    // A branch with no words of its own is said once, not twice.
    expect(count(page, "workflow_run")).toBe(1);
    expect(count(markup, "<button")).toBe(1);
  });

  it("a node with nothing to say draws its head alone; what starts it has no step number", () => {
    const markup = html(
      <AutomationStepPanel
        onClose={() => {}}
        detail={{
          id: "t",
          title: "Trigger",
          kind: "Trigger",
          index: null,
          total: 2,
          looksAt: null,
          branches: [],
        }}
      />
    );
    expect(markup).not.toContain("<dl");
    expect(text(markup)).not.toContain("Step ");
    // Its kind is its title: said once.
    expect(count(text(markup), "Trigger")).toBe(1);
  });
});

describe("StepPanelShell", () => {
  const PAGE = <p data-the-page="">the page</p>;

  it("draws the page alone with no step selected: no side, no sheet", () => {
    const markup = html(<StepPanelShell panel={null}>{PAGE}</StepPanelShell>);
    expect(markup).toContain("data-the-page");
    expect(markup).not.toContain("<aside");
  });

  it("draws ONE named side beside the page, and the page stays where it was", () => {
    const rest = html(<StepPanelShell panel={null}>{PAGE}</StepPanelShell>);
    const open = html(
      <StepPanelShell panel={<p>the step</p>}>{PAGE}</StepPanelShell>
    );
    expect(count(open, "<aside")).toBe(1);
    expect(open).toContain('aria-label="The selected step"');
    // Same markup up to the page's end: a selection adds a sibling after
    // the page, it never wraps or moves it (the frame would mount again).
    const upToPage = (m: string) =>
      m.slice(0, m.indexOf("the page") + "the page</p></div>".length);
    expect(upToPage(open)).toBe(upToPage(rest));
    expect(open.indexOf("<aside")).toBeGreaterThan(open.indexOf("the page"));
  });
});
