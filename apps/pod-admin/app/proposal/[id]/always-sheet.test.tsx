/**
 * The "Always" sheet (design c38564eb, B1/B5/B6), RENDERED (react-dom/server;
 * pod-admin's vitest runs in node) and its save order, with the doors faked:
 *  - the two levels, the AI first and preselected, in the derivation's words;
 *  - a floored request offers no approve and says which floor;
 *  - "Also approve the N waiting" calls the batch door only when ticked;
 *  - a "never" saves its rule before it rejects.
 */
import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { AlwaysRuleOptions } from "@synap-core/types/trust-ladder";
import { GOVERNANCE_POLICY_SENTENCES } from "@synap-core/types";
// Through the menu's module (it re-exports its model), so the file loads on
// the negative control and each test fails on its own assertion.
import {
  AlwaysSheetBody,
  alwaysOffered,
  alwaysOptionsOf,
  alwaysRefused,
  saveAlways,
  waitingFor,
  type ProposalForRule,
} from "./AlwaysApproveMenu";

const UPDATE: ProposalForRule = {
  id: "p-1",
  targetType: "entity",
  targetId: "pr-record",
  proposalType: "update",
  agentUserId: "agent-1",
  workspaceId: "ws-1",
  request: { data: { id: "pr-record", properties: { session: "s-1" } } },
  governanceReason: null,
};

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();

function body(
  options: AlwaysRuleOptions,
  over: Partial<Parameters<typeof AlwaysSheetBody>[0]> = {}
): string {
  return renderToStaticMarkup(
    createElement(AlwaysSheetBody, {
      verdict: "auto",
      options,
      read: "ready",
      onRetry: () => {},
      level: "agent",
      onLevel: () => {},
      waitingCount: 0,
      alsoWaiting: false,
      onAlsoWaiting: () => {},
      saving: false,
      onSave: () => {},
      onCancel: () => {},
      ...over,
    })
  );
}

/** The radio input of a level, as rendered. */
function radio(html: string, level: string): string {
  const m = html.match(new RegExp(`<input[^>]*value="${level}"[^>]*>`));
  expect(m, `radio ${level}`).not.toBeNull();
  return m![0];
}

/** The options for the PR record's update, read inside each test. */
const changeOptions = () =>
  alwaysOptionsOf(UPDATE, { agentName: "Claude Code", kind: "change" });

describe("the sheet's two levels", () => {
  it("names the change, the AI first, then your AIs, and what still asks", () => {
    const options = changeOptions();
    const html = body(options);
    const seen = text(html);
    expect(seen).toContain("Update changes");
    const ai = seen.indexOf("Always let Claude Code update changes");
    const all = seen.indexOf("Always let your AIs update changes");
    expect(ai).toBeGreaterThan(-1);
    expect(all).toBeGreaterThan(ai);
    expect(seen).toContain("Sending, publishing and deleting still ask.");
  });

  it("preselects the AI level", () => {
    const options = changeOptions();
    const html = body(options);
    expect(radio(html, "agent")).toMatch(/checked/);
    expect(radio(html, "pod")).not.toMatch(/checked/);
  });

  it("writes both levels pod-wide, on this action × this kind", () => {
    const options = changeOptions();
    for (const o of options.approve) {
      expect(o.rule).toMatchObject({
        scopeKind: "pod",
        targetKind: "action",
        targetPattern: "entity.update",
        targetProfile: "change",
        verdict: "auto",
      });
      expect(o.rule.workspaceId).toBeUndefined();
    }
  });

  it("offers the waiting ones only when there are some, unticked", () => {
    const options = changeOptions();
    expect(text(body(options))).not.toMatch(/Also approve/);
    const html = body(options, { waitingCount: 4 });
    expect(text(html)).toContain("Also approve the 4 waiting like this one");
    expect(html).toMatch(/data-always-waiting="4"/);
    const box = html.match(/<input[^>]*type="checkbox"[^>]*>/)![0];
    expect(box).not.toMatch(/checked/);
    // What approving them files in projects, counted; nothing when none is.
    expect(html).not.toContain("data-filing-count");
    expect(
      text(
        body(options, {
          waitingCount: 4,
          filing: { n: 2, several: false, unread: 0 },
        })
      )
    ).toContain("2 will be filed in a project");
    // A "never" approves nothing else.
    expect(
      text(body(options, { verdict: "deny", waitingCount: 4 }))
    ).not.toMatch(/Also approve/);
  });
});

describe("a floored request", () => {
  const floored: ProposalForRule = {
    ...UPDATE,
    governanceReason: "AGENT_SET_OFF_AUTOMATION",
  };

  it("offers no approve, says which floor, and keeps its reject", () => {
    const options = alwaysOptionsOf(floored, {
      agentName: "Claude Code",
      kind: "change",
    });
    expect(options.approve).toEqual([]);
    expect(options.reject.length).toBe(2);
    expect(alwaysRefused(floored)?.sentence).toBe(
      GOVERNANCE_POLICY_SENTENCES.AGENT_SET_OFF_AUTOMATION
    );
    const seen = text(body(options));
    expect(seen).toContain(
      `No exception can skip this: ${GOVERNANCE_POLICY_SENTENCES.AGENT_SET_OFF_AUTOMATION}`
    );
    expect(seen).not.toMatch(/Always let/);
    expect(text(body(options, { verdict: "deny" }))).toContain(
      "Never let Claude Code update changes"
    );
  });

  it("a reason a rule reaches is not refused", () => {
    expect(
      alwaysRefused({ ...UPDATE, governanceReason: "WRITES_REQUIRE_PROPOSAL" })
    ).toBeNull();
    expect(alwaysRefused(UPDATE)).toBeNull();
  });
});

describe("who gets a sheet at all", () => {
  it("an AI's single act does; a person's change, a glob and a toolless run do not", () => {
    expect(alwaysOffered(UPDATE)).toBe(true);
    expect(alwaysOffered({ ...UPDATE, agentUserId: null })).toBe(false);
    expect(alwaysOffered({ ...UPDATE, proposalType: "*" })).toBe(false);
    expect(
      alwaysOffered({
        ...UPDATE,
        targetType: "capability",
        proposalType: "run",
        request: { data: {} },
      })
    ).toBe(false);
  });
});

describe("saving", () => {
  const answer = {
    kind: "change",
    covered: [
      { level: "agent" as const, proposalIds: ["w-1"] },
      { level: "pod" as const, proposalIds: ["w-1", "w-2"] },
    ],
  };

  function doors() {
    const calls: string[] = [];
    return {
      calls,
      decide: vi.fn(async () => {
        calls.push("decide");
        return true;
      }),
      saveRule: vi.fn(async () => {
        calls.push("rule");
        return "rule-1";
      }),
      approveWaiting: vi.fn(async (ids: string[]) => {
        calls.push(`waiting:${ids.join(",")}`);
      }),
    };
  }

  it("approves the waiting ones ONLY when ticked", async () => {
    const options = changeOptions();
    const off = doors();
    const saved = await saveAlways(
      {
        option: options.approve[1]!,
        alsoWaiting: false,
        waitingIds: waitingFor(answer, "pod"),
      },
      off
    );
    expect(saved).toEqual({
      state: "saved",
      ruleId: "rule-1",
      waitingApproved: 0,
    });
    expect(off.approveWaiting).not.toHaveBeenCalled();

    const on = doors();
    await saveAlways(
      {
        option: options.approve[1]!,
        alsoWaiting: true,
        waitingIds: waitingFor(answer, "pod"),
      },
      on
    );
    expect(on.calls).toEqual(["decide", "rule", "waiting:w-1,w-2"]);
  });

  it("the waiting ones are the chosen level's", () => {
    expect(waitingFor(answer, "agent")).toEqual(["w-1"]);
    expect(waitingFor(answer, "pod")).toEqual(["w-1", "w-2"]);
    expect(waitingFor(null, "agent")).toEqual([]);
  });

  it("a refused approval saves no rule and approves nothing else", async () => {
    const options = changeOptions();
    const d = doors();
    d.decide.mockResolvedValueOnce(false);
    const saved = await saveAlways(
      { option: options.approve[0]!, alsoWaiting: true, waitingIds: ["w-1"] },
      d
    );
    expect(saved).toEqual({ state: "not-decided" });
    expect(d.saveRule).not.toHaveBeenCalled();
    expect(d.approveWaiting).not.toHaveBeenCalled();
  });

  it("a never saves its rule first, then rejects; a refused rule rejects nothing", async () => {
    const options = changeOptions();
    const d = doors();
    await saveAlways(
      { option: options.reject[0]!, alsoWaiting: true, waitingIds: ["w-1"] },
      d
    );
    expect(d.calls).toEqual(["rule", "decide"]);
    const refused = doors();
    refused.saveRule.mockRejectedValueOnce(new Error("no"));
    const saved = await saveAlways(
      { option: options.reject[0]!, alsoWaiting: false, waitingIds: [] },
      refused
    );
    expect(saved.state).toBe("rule-failed");
    expect(refused.decide).not.toHaveBeenCalled();
  });
});
