/**
 * Every approval on Approvals can be taken back, and says where it came from
 * (decision b387ca45 D5). Rendered (react-dom/server) from rows stamped the
 * way each writer stamps them, one per origin, so the assertion is on what
 * the row DRAWS: a Take back button, or the door to where it is changed
 * (the switch, the agent's page), or the approval a computer's copy goes
 * with. Not covered: that the revoke the button opens succeeds (the pod's
 * `governanceRules.revoke`, tested with the router).
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => "/approvals",
}));

import {
  APPROVAL_HREFS,
  ApprovalGroupLine,
  ApprovalLine,
  approvalMenu,
} from "./approval-line";
import {
  ORIGIN_KEYS,
  type ApprovalRowLike,
} from "../../../../lib/governance-rules/approvals-model";

function row(over: Partial<ApprovalRowLike> = {}): ApprovalRowLike {
  return {
    id: "r1",
    principalKind: "agent",
    agentUserId: "ag-1",
    agentLabel: "Claude",
    principalClass: null,
    scopeKind: "workspace",
    workspaceId: "ws-1",
    targetKind: "capability",
    targetPattern: "apify_linkedin_profile",
    targetProfile: null,
    verdict: "auto",
    sourceProposalId: null,
    createdBy: "user:person-1",
    ...over,
  };
}

const ROWS: Record<(typeof ORIGIN_KEYS)[number], ApprovalRowLike> = {
  request: row({ sourceProposalId: "pr-1" }),
  playbook: row({
    targetKind: "action",
    targetPattern: "playbook.run",
    targetSubjectId: "pb-1",
  }),
  "pod-default": row({
    principalKind: "any",
    agentUserId: null,
    scopeKind: "pod",
    workspaceId: null,
    targetKind: "action",
    targetPattern: "@reversible",
  }),
  posture: row({ createdBy: "system:settings-mirror:person-1" }),
  computer: row({ createdBy: "system:host-seed:rule-9" }),
  "tool-page": row({
    principalKind: "any",
    agentUserId: null,
    scopeKind: "pod",
    workspaceId: null,
  }),
  person: row(),
  pod: row({ createdBy: "system:governance-backfill" }),
  unknown: row({ createdBy: "legacy" }),
};

const render = (r: ApprovalRowLike) =>
  renderToStaticMarkup(
    <ApprovalLine
      row={r}
      title="A title"
      where="A space"
      onTakeBack={() => {}}
    />
  );

/** The ways back a row can draw, as they appear in the markup. */
const WAYS_BACK = [
  />Take back</,
  />Change the switch</,
  />Change on its page</,
  />Its exception</,
];

describe("ApprovalLine", () => {
  it("draws a way back on every origin", () => {
    for (const key of ORIGIN_KEYS) {
      const out = render(ROWS[key]);
      expect(
        WAYS_BACK.some((re) => re.test(out)),
        `${key}: ${out}`
      ).toBe(true);
    }
  });

  it("says where every row came from", () => {
    for (const key of ORIGIN_KEYS) {
      expect(render(ROWS[key]), key).toContain("From:");
    }
  });

  it("makes the origin a door when the thing it came from has a page", () => {
    expect(render(ROWS.request)).toContain('href="/proposal/pr-1"');
    expect(render(ROWS.playbook)).toContain('href="/processes/pb-1"');
  });

  it("sends a pod default to its switch and a posture row to its agent, never a revoke", () => {
    const pod = render(ROWS["pod-default"]);
    expect(pod).toContain(">Change the switch<");
    expect(pod).not.toContain(">Take back<");
    const posture = render(ROWS.posture);
    expect(posture).toContain('href="/agents/ag-1"');
    expect(posture).not.toContain(">Take back<");
  });

  it("sends a computer's copy to the approval it copies", () => {
    expect(render(ROWS.computer)).toContain('href="/approvals?focus=rule-9"');
  });

  it("marks the verdict with the vocabulary's words", () => {
    expect(render(row({ verdict: "auto" }))).toContain("Goes ahead");
    expect(render(row({ verdict: "propose" }))).toContain("Asks first");
    expect(render(row({ verdict: "deny" }))).toContain("Never");
  });
});

describe("an exception in its mode's group (Exceptions)", () => {
  const grouped = (r: ApprovalRowLike) =>
    renderToStaticMarkup(
      <ApprovalLine
        row={r}
        title="A title"
        where="A space"
        onTakeBack={() => {}}
        grouped
      />
    );

  it("draws no mode chip: its group's heading says it once", () => {
    for (const verdict of ["auto", "propose", "deny"] as const) {
      const out = grouped(row({ verdict }));
      expect(out, verdict).not.toMatch(/>Goes ahead<|>Asks first<|>Never</);
    }
    // CONTROL: the full line still draws it.
    expect(render(row({ verdict: "deny" }))).toContain("Never");
  });

  it("says where it came from in grey words, with no door and no From: label", () => {
    const out = grouped(ROWS.request);
    expect(out).toContain("A request you answered");
    expect(out).not.toContain("From:");
    expect(out).not.toContain('href="/proposal/pr-1"');
  });

  it("leaves out an origin the pod did not record (never Not recorded on every row)", () => {
    expect(grouped(ROWS.unknown)).not.toContain("Not recorded");
    // CONTROL: a recorded origin is still said.
    expect(grouped(ROWS.person)).toContain("Set by a person");
  });

  it("leads with who it is for: the agent's own mark, one quiet mark for every agent", () => {
    const agent = grouped(row({ agentLabel: "Scout" }));
    expect(agent).toContain('data-agent-mark="initials"');
    expect(agent).toContain(">SC<");
    const any = grouped(
      row({ principalKind: "any", agentUserId: null, agentLabel: null })
    );
    expect(any).toContain('data-who-mark="any"');
    // The filter's word above the list, never "Any agent".
    expect(any).toContain("All agents");
    expect(any).not.toContain("Any agent");
    expect(any).not.toContain("data-agent-mark");
    const ai = renderToStaticMarkup(
      <ApprovalLine row={row()} title="A" where="B" grouped ai />
    );
    expect(ai).toContain('data-agent-mark="ai"');
  });

  it("puts its way back in a row menu, named for the row", () => {
    const out = grouped(ROWS.person);
    expect(out).toContain('aria-label="More for A title"');
    expect(out).not.toMatch(/>Take back</);
  });

  it("offers a way back on every origin, then the origin's page when it has one", () => {
    for (const key of ORIGIN_KEYS) {
      const items = approvalMenu(ROWS[key], APPROVAL_HREFS, true);
      expect(
        items.some((i) => i.key !== "open"),
        `${key}: ${JSON.stringify(items)}`
      ).toBe(true);
    }
    expect(approvalMenu(ROWS.request, APPROVAL_HREFS, true)).toEqual([
      { key: "takeBack" },
      { key: "open", href: "/proposal/pr-1" },
    ]);
    // A posture row's way back IS its agent's page: listed once.
    expect(approvalMenu(ROWS.posture, APPROVAL_HREFS, true)).toEqual([
      { key: "agent", href: "/agents/ag-1" },
    ]);
    expect(approvalMenu(ROWS.computer, APPROVAL_HREFS, true)).toEqual([
      { key: "source", href: "/approvals?focus=rule-9" },
    ]);
    // No confirm on the page: no Take back offered.
    expect(approvalMenu(ROWS.person, APPROVAL_HREFS, false)).toEqual([]);
  });
});

describe("rows saying the same line, folded (Exceptions)", () => {
  const posture = ROWS.posture;
  const draw = (open: boolean) =>
    renderToStaticMarkup(
      <ApprovalGroupLine
        row={posture}
        count={264}
        where="Everywhere"
        open={open}
        onToggle={() => {}}
      >
        <p>a folded row</p>
      </ApprovalGroupLine>
    );

  it("reads like its rows: who · where · from, titled by how many actions", () => {
    const html = draw(false);
    expect(html).toContain("264 actions");
    expect(html).toContain("Claude");
    expect(html).toContain("Everywhere");
    expect(html).toContain("The agent’s posture");
  });

  it("opens in place onto its rows, and says whether it is open", () => {
    expect(draw(false)).toContain('aria-expanded="false"');
    expect(draw(false)).not.toContain("a folded row");
    expect(draw(true)).toContain('aria-expanded="true"');
    expect(draw(true)).toContain("a folded row");
  });
});
