/**
 * The step panel as drawn: its labels come from the vocabulary (en and fr),
 * it holds no act but Close (read-only: no dead "Edit step"), a failed
 * "Makes" read says so, and the page keeps its place in the tree whether a
 * step is selected or not (its flow frame must never mount again).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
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
import { PR_MOVES_ITS_CHANGE_FLOW } from "./pr-moves-its-change.fixture";
import {
  automationStepDetail,
  type ProcessStepDetail,
} from "./step-panel-model";

// A French test that fails must not leave the next test speaking French.
afterEach(() => {
  h.locale = "en";
});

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
          facts: [],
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
          facts: [],
        }}
      />
    );
    expect(markup).not.toContain("<dl");
    expect(text(markup)).not.toContain("Step ");
    // Its kind is its title: said once.
    expect(count(text(markup), "Trigger")).toBe(1);
  });
});

describe("AutomationStepPanel: what the step does (founder, 14 Dec 2026)", () => {
  const panel = (id: string) =>
    html(
      <AutomationStepPanel
        onClose={() => {}}
        detail={automationStepDetail(PR_MOVES_ITS_CHANGE_FLOW, {
          type: "step",
          id,
        })!}
      />
    );

  it("every step of his automation draws at least one labelled field", () => {
    h.locale = "en";
    const steps = PR_MOVES_ITS_CHANGE_FLOW.nodes.filter(
      (n) => n.type !== "trigger"
    );
    expect(steps).toHaveLength(19);
    for (const n of steps) {
      expect(count(panel(n.id), "data-step-field="), n.id).toBeGreaterThan(0);
    }
  });

  it("a write reads as what it does, then what it sets, key by key", () => {
    const page = text(panel("move"));
    expect(page).toContain("Move the change and keep its head");
    expect(page.indexOf("Update a record")).toBeGreaterThan(
      page.indexOf("Does")
    );
    expect(page.indexOf("{{steps.upsert.output.entityId}}")).toBeGreaterThan(
      page.indexOf("Record")
    );
    expect(page.indexOf("Change status")).toBeGreaterThan(page.indexOf("Sets"));
    expect(page).toContain("{{steps.when-merged.output.value}}");
    // Read-only: Close is its one control.
    expect(count(panel("move"), "<button")).toBe(1);
  });

  it("stays within the screen's budget on every step: one Close, a Show all per long field", () => {
    for (const n of PR_MOVES_ITS_CHANGE_FLOW.nodes) {
      if (n.type === "trigger") continue;
      const markup = panel(n.id);
      const controls = count(markup, "<button") + count(markup, "<a ");
      expect(controls, n.id).toBeLessThanOrEqual(3);
    }
  });

  it("a secret is said to be set and its value is not in the page", () => {
    const markup = html(
      <AutomationStepPanel
        onClose={() => {}}
        detail={automationStepDetail(
          {
            nodes: [
              {
                id: "call",
                type: "fetch",
                data: {
                  method: "POST",
                  url: "https://api.example.com/v1",
                  headers: { Authorization: "Bearer live-abc123def456ghi789" },
                  apiKey: "sk-live-0123456789abcdefghij",
                },
              },
            ],
          },
          { type: "step", id: "call" }
        )!}
      />
    );
    const page = text(markup);
    expect(markup).not.toContain("live-abc123def456ghi789");
    expect(markup).not.toContain("sk-live-0123456789abcdefghij");
    expect(page).toContain("Authorization");
    expect(count(page, "Set, not shown")).toBe(2);
    expect(page).toContain("https://api.example.com/v1");
  });

  it("no secret is in the markup, an attribute included, whatever field holds it", () => {
    const SECRETS = [
      "T0AAA/B0BBB/XXXXtail",
      "abc-in-body",
      "sig-val-1",
      "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJlLXBhcnQ",
      "pw-in-endpoint",
      "482193",
      "ghp_FAKEfakeFAKEfakeFAKEfake0123",
      "xoxb-0000000000-fakefakefake",
    ];
    const node = {
      id: "call",
      type: "fetch",
      data: {
        label: "Deploy with ghp_FAKEfakeFAKEfakeFAKEfake0123",
        expression: "{{trigger.kind}}",
        cases: [{ value: "xoxb-0000000000-fakefakefake", label: "Slack" }],
        method: "POST",
        url: "https://hooks.slack.com/services/T0AAA/B0BBB/XXXXtail?sig=sig-val-1&page=2",
        body: '{"api_key":"abc-in-body","name":"Ada Lovelace"}',
        note: "Send Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJlLXBhcnQ then stop",
        inputMapping: {
          endpoint: "https://svc:pw-in-endpoint@host.example/x",
          pin: 482193,
        },
      },
    };
    const stored = JSON.stringify(node);
    for (const secret of SECRETS) expect(stored, secret).toContain(secret);
    const markup = html(
      <AutomationStepPanel
        onClose={() => {}}
        detail={automationStepDetail(
          { nodes: [node] },
          { type: "step", id: "call" }
        )!}
      />
    );
    for (const secret of SECRETS) expect(markup, secret).not.toContain(secret);
    const page = text(markup);
    expect(page).toContain("Ada Lovelace");
    expect(page).toContain("page=2");
    expect(page).toContain("then stop");
  });

  it("a long text is cut with Show all in place; a group of many rows too", () => {
    const long = "word ".repeat(200).trim();
    const markup = html(
      <AutomationStepPanel
        onClose={() => {}}
        detail={{
          id: "n",
          title: "Ask",
          kind: "Command",
          index: 1,
          total: 1,
          looksAt: null,
          branches: [],
          facts: [
            {
              field: "prompt",
              value: { kind: "text", text: long, mono: false },
            },
            {
              field: "properties",
              value: {
                kind: "rows",
                rows: Array.from({ length: 9 }, (_, i) => ({
                  key: `k${i}`,
                  label: `Key ${i}`,
                  value: `v${i}`,
                })),
              },
            },
          ],
        }}
      />
    );
    const page = text(markup);
    expect(page).not.toContain(long);
    expect(page).toContain("…");
    expect(count(page, "Show all")).toBe(2);
    expect(page).toContain("Key 5");
    expect(page).not.toContain("Key 6");
  });

  it("a step that runs a process is a door to that process's page", () => {
    const markup = html(
      <AutomationStepPanel
        onClose={() => {}}
        detail={{
          id: "n",
          title: "Run it",
          kind: "Playbook run",
          index: 1,
          total: 1,
          looksAt: null,
          branches: [],
          facts: [
            {
              field: "playbookId",
              value: {
                kind: "door",
                object: "playbook",
                id: "p 1",
                name: "Fix a finding",
              },
            },
          ],
        }}
      />
    );
    expect(markup).toContain('href="/processes/p%201"');
    expect(text(markup)).toContain("Fix a finding");
  });

  it("says the fields in French through the vocabulary", () => {
    h.locale = "fr";
    const page = text(panel("when-draft"));
    expect(page).toContain("Sinon");
    expect(page).not.toContain("Otherwise");
    h.locale = "en";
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
