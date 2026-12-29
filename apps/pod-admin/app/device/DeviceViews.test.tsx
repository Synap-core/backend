/**
 * Every `/device` state, rendered (react-dom/server — pod-admin's vitest runs
 * in node, no DOM). Asserts what the reader SEES, so a state that renders the
 * wrong view, or a view that drops its way out, fails here.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup as render } from "react-dom/server";
import type { ReactElement } from "react";
import { Card } from "@heroui/react";
import {
  ApprovedView,
  DeniedView,
  EnterCodeView,
  FailedView,
  GoneView,
  LockedView,
  PendingView,
  type PendingViewProps,
} from "./DeviceViews";
import type { DeviceRequest } from "./device-model";
import { sendDecision } from "./DeviceFlow";
import { denyDecision } from "./device-model";
import {
  OFFICIAL_AGENT_DUTIES,
  buildDutyPicker,
} from "@synap-core/types/agents";
import { DutyPickerView } from "../_lib/duty-picker";

/** Views render inside ReceiverShell's Card, as on the page. */
const renderToStaticMarkup = (el: ReactElement) => render(<Card>{el}</Card>);

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace() {} }) }));

const REQUEST: DeviceRequest = {
  requestId: "11111111-1111-4111-8111-111111111111",
  status: "pending",
  clientName: "synap-cli",
  hostname: "devbox",
  platform: "linux",
  agents: [
    {
      agentType: "claude-code",
      name: "Claude Code",
      displayName: "Claude Code on devbox",
    },
  ],
  requesterIp: "203.0.113.7",
  userAgent: "synap-cli/1",
  createdAt: "2026-10-11T10:00:00.000Z",
  expiresAt: "2026-10-11T10:10:00.000Z",
  reusableComputers: [],
  keyTtlDays: 90,
  accessName: "AI — read & propose",
};

const noop = () => {};
const pending = (over: Partial<PendingViewProps> = {}) =>
  renderToStaticMarkup(
    <PendingView
      request={REQUEST}
      code="abcdefgh"
      reuseId={null}
      onReuse={noop}
      computerName="devbox"
      onComputerName={noop}
      agents={["claude-code"]}
      onAgents={noop}
      agentWriteMode="pod-default"
      onAgentWriteMode={noop}
      busy={null}
      error={null}
      onApprove={noop}
      onDeny={noop}
      ago={() => "2m ago"}
      {...over}
    />
  );

/** Visible text only — attributes and tags stripped. */
const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

/** Each agent row's preset chip, as its words ("Access Normal"). */
const chips = (html: string) =>
  [...html.matchAll(/data-testid="device-preset"[\s\S]*?<\/button>/g)].map(
    (m) => text(`<div ${m[0]}`).trim()
  );

describe("pending", () => {
  it("shows the code to compare, the computer, its agents, access and both actions", () => {
    const t = text(pending());
    expect(t).toContain("Check your terminal shows");
    expect(t).toContain("ABCD-EFGH");
    expect(t).toContain("devbox · linux · created 2m ago");
    expect(t).toContain("Claude Code on devbox");
    expect(t).toContain("every change it makes itself waits for your approval");
    expect(t).toContain("Key valid 90 days");
    expect(t).toContain("Approve");
    expect(t).toContain("This wasn't me");
    // Folded, not on the first glance.
    expect(pending()).toMatch(
      /<details[^>]*>[\s\S]*203\.0\.113\.7[\s\S]*<\/details>/
    );
  });

  it("offers reconnect vs new only when the person has a computer by that name", () => {
    expect(text(pending())).not.toContain("Reconnect");
    const t = text(
      pending({
        request: {
          ...REQUEST,
          reusableComputers: [
            { id: "m-1", name: "devbox", createdAt: REQUEST.createdAt },
          ],
        },
        reuseId: "m-1",
      })
    );
    expect(t).toContain("Reconnect devbox");
    expect(t).toContain("Keeps its agents, history and rules");
    expect(t).toContain(
      "anything still running there with an old key stops and must reconnect"
    );
    expect(t).toContain("Add as a new computer");
  });

  it("names the agents a reconnect keeps, and when each was last seen", () => {
    const t = text(
      pending({
        request: {
          ...REQUEST,
          reusableComputers: [
            {
              id: "m-1",
              name: "devbox",
              createdAt: REQUEST.createdAt,
              agents: [
                {
                  id: "a-1",
                  name: "Claude Code",
                  lastSeenAt: REQUEST.createdAt,
                },
              ],
            },
          ],
        },
        reuseId: "m-1",
      })
    );
    expect(t).toContain(
      "Keeps Claude Code (seen 2m ago), its history and rules"
    );
  });

  it("omits the agents section when the terminal asked for none", () => {
    expect(
      text(pending({ request: { ...REQUEST, agents: [] } }))
    ).not.toContain("Agents it will set up");
  });

  it("asks how the agents' changes land: Acts, with Undo shown and recommended, the others one click away", () => {
    const t = text(pending());
    expect(t).toContain("How its agents' changes land");
    expect(t).toContain("Acts, with Undo (recommended)");
    expect(t).toContain(
      "Creates and edits apply directly with Undo; deletions and structural changes ask you."
    );
    expect(t).not.toContain("Checks with you");
    expect(t).toContain("Show all 3");
  });

  it("shows a chosen non-recommended mode without opening anything", () => {
    const t = text(pending({ agentWriteMode: "ask-first" }));
    expect(t).toContain("Checks with you");
    expect(t).toContain("Every change asks you first.");
  });

  it("a new computer takes the pick too, and the page says so (D1b)", () => {
    const t = text(pending());
    expect(t).toContain(
      "devbox starts with this too: no agent on it ever does more."
    );
    // Even with no agent kept: the pick is the new computer's own.
    expect(text(pending({ agents: [] }))).toContain(
      "How its agents' changes land"
    );
  });

  it("omits the changes question when no agent is kept and the computer is reused", () => {
    const t = text(pending({ agents: [], reuseId: "m-1" }));
    expect(t).not.toContain("How its agents' changes land");
    expect(t).not.toContain("starts with this too");
  });

  it("a reused computer keeps its own: no 'starts with this too' line", () => {
    expect(text(pending({ reuseId: "m-1" }))).not.toContain(
      "starts with this too"
    );
  });

  it("renames agents with the computer", () => {
    expect(text(pending({ computerName: "My devbox" }))).toContain(
      "Claude Code on My devbox"
    );
  });

  it("shows a refused decision as an alert", () => {
    expect(pending({ error: "That code doesn't match" })).toMatch(
      /role="alert"[^>]*>[\s\S]*That code doesn(&#x27;|')t match/
    );
  });

  /** The Approve button's own opening tag. */
  const approveTag = (html: string) => {
    const tag = /<button[^>]*data-device-approve[^>]*>/.exec(html)?.[0];
    expect(tag, "Approve is drawn").toBeDefined();
    return tag!;
  };

  it("a step the approval needs first (no way to confirm it's you) shows on the page, before Approve, and Approve waits", () => {
    const html = pending({
      firstWay: <p>Add a passkey to approve</p>,
    });
    expect(html).toMatch(
      /data-device-first-way[\s\S]*Add a passkey to approve[\s\S]*data-device-approve/
    );
    expect(approveTag(html)).toMatch(/\sdisabled(=""|\s|>)/);
    // The way out stays.
    expect(text(html)).toContain("This wasn't me");
  });

  it("without that step, Approve is live (rules out 'always disabled')", () => {
    const html = pending();
    expect(html).not.toContain("data-device-first-way");
    expect(approveTag(html)).not.toMatch(/\sdisabled(=""|\s|>)/);
  });
});

// ── 0395: agents inside a computer (plan 31470fd5 §10 test 7) ───────────────

/** devbox on 2 Nov: two agents of OS user antoine; OS user `agent` asks. */
const SEATED: DeviceRequest = {
  ...REQUEST,
  seat: "agent",
  rows: [
    {
      key: "claude-code:",
      agentType: "claude-code",
      role: null,
      roleLabel: null,
      name: "Claude Code",
    },
  ],
  reusableComputers: [
    {
      id: "m-1",
      name: "devbox",
      createdAt: REQUEST.createdAt,
      agents: [
        {
          id: "a-crm",
          name: "CRM worker",
          agentType: "claude-code",
          role: "crm-worker",
          seat: "antoine",
          lastSeenAt: REQUEST.createdAt,
          workerServedAt: REQUEST.createdAt,
          live: true,
          writeMode: "pod-default",
        },
        {
          id: "a-codex",
          name: "Codex",
          agentType: "codex",
          role: null,
          seat: "antoine",
          lastSeenAt: null,
          live: true,
          writeMode: "ask-first",
        },
      ],
      recommended: [
        { rowKey: "claude-code:", action: "add", agentId: null, reason: "new" },
      ],
    },
  ],
};

const ADD = {
  rowKey: "claude-code:",
  agentType: "claude-code",
  role: null,
  roleLabel: null,
  action: "add" as const,
  agentId: null,
};

/** The ONE duty picker over the official duties (the flow passes the live one). */
const dutyPicker: PendingViewProps["dutyPicker"] = (slot) => (
  <DutyPickerView
    model={buildDutyPicker({
      duties: OFFICIAL_AGENT_DUTIES,
      current: slot.value,
      locale: "en",
    })}
    label={slot.label}
    onChange={(role) => slot.onChange(role, null)}
    onAdd={noop}
  />
);

describe("page-shows-agents (0395)", () => {
  const seatedHtml = (over: Partial<PendingViewProps> = {}) =>
    pending({
      request: SEATED,
      reuseId: "m-1",
      actions: [ADD],
      onActions: noop,
      dutyPicker,
      ...over,
    });
  const seated = (over: Partial<PendingViewProps> = {}) =>
    text(seatedHtml(over));

  it("shows the computer, its agents with last seen, and the one agent being added with its duty and permission choice", () => {
    const t = seated();
    expect(t).toContain("Add an agent to devbox?");
    expect(t).toContain('by OS user "agent" (new on this computer)');
    // The computer's agents, each with its seat, job and last seen.
    expect(t).toContain("On devbox now, these stay as they are");
    expect(t).toContain(
      "CRM worker · Claude Code on devbox · antoine · seen 2m ago, runs a worker"
    );
    expect(t).toContain("Codex on devbox · antoine · never seen");
    // The one agent being added, its duty (the ONE picker, never free
    // text: General first, each duty with its sentence) and the permission
    // choice.
    expect(t).toContain('For OS user "agent"');
    expect(t).toContain("Add Claude Code on devbox · agent");
    expect(t).toContain("Its duty");
    expect(t).toContain("General");
    expect(t).toContain(
      "Writes and fixes code in the repositories on its computer."
    );
    expect(t).toContain("Add a duty…");
    expect(t).not.toContain("Job (optional)");
    // How it may act: ONE preset chip on its row (the one access chooser's
    // presets, founder 19 Dec 2026), never the page-wide write-mode radio.
    expect(chips(seatedHtml())).toEqual(["Access Normal"]);
    expect(t).not.toContain("How the added agents' changes land");
    expect(t).toContain("Nothing else on devbox changes.");
    // Never the hostname "Reconnect devbox" of 2 Nov.
    expect(t).not.toContain("Reconnect devbox");
    expect(t).not.toContain(
      "anything still running there with an old key stops"
    );
  });

  it("a duty chosen for the added agent names it, and shows the write mode it suggests (D6)", () => {
    const over: Partial<PendingViewProps> = {
      actions: [
        {
          ...ADD,
          role: "reviewer",
          roleLabel: "Reviewer",
          writeMode: "ask-first",
        },
      ],
    };
    const t = seated(over);
    expect(t).toContain("Add Reviewer · Claude Code on devbox · agent");
    // The duty's suggestion is the row's preset, said before Approve.
    expect(chips(seatedHtml(over))).toEqual(["Access Asks first"]);
    expect(t).toContain("Its duty suggests this.");
  });

  it("reconnecting ONE agent keeps its permission unless changed, and lists the rest as kept", () => {
    const over: Partial<PendingViewProps> = {
      actions: [
        { ...ADD, action: "reconnect", agentId: "a-codex", agentType: "codex" },
      ],
      request: {
        ...SEATED,
        seat: "antoine",
        rows: [
          {
            ...SEATED.rows![0]!,
            key: "codex:",
            agentType: "codex",
            name: "Codex",
          },
        ],
      },
    };
    const t = seated(over);
    expect(t).toContain("Reconnect Codex on devbox?");
    expect(chips(seatedHtml(over))).toEqual(["Access Asks first"]);
    expect(t).toContain("Keeps its access: Asks first.");
    expect(t).not.toContain("Change its permission…");
    // One OS user on the computer: names carry no seat.
    expect(t).toContain("CRM worker · Claude Code on devbox · seen 2m ago");
    // No added agent: no question about added agents.
    expect(t).not.toContain("How the added agents' changes land");
  });
});

describe("terminal answers", () => {
  it("approved REASSURES: back to the terminal", () => {
    expect(
      text(renderToStaticMarkup(<ApprovedView name="devbox" />))
    ).toContain("Return to your terminal");
  });

  it("denied confirms nothing was connected", () => {
    const t = text(renderToStaticMarkup(<DeniedView name="devbox" />));
    expect(t).toContain("Rejected");
    expect(t).toContain("devbox was not connected");
  });

  it("expired / used / unknown EXPLAIN and say to run synap init again", () => {
    const t = text(
      renderToStaticMarkup(
        <GoneView title="This request expired" onEnterAnother={noop} />
      )
    );
    expect(t).toContain("This request expired");
    expect(t).toContain("synap init");
    expect(t).toContain("Enter another code");
  });

  it("a FAILED read is an error with Try again — never calm empty copy", () => {
    const html = renderToStaticMarkup(
      <FailedView message="The pod did not answer." onRetry={noop} />
    );
    expect(html).toContain('role="alert"');
    expect(text(html)).toContain("The pod did not answer.");
    expect(text(html)).toContain("Try again");
  });

  it("locked explains the wait", () => {
    expect(
      text(
        renderToStaticMarkup(
          <LockedView message="Wait a few minutes, then try again." />
        )
      )
    ).toContain("Too many wrong codes");
  });

  it("enter-code asks for the code", () => {
    const t = text(
      renderToStaticMarkup(
        <EnterCodeView
          value=""
          onChange={noop}
          onSubmit={noop}
          complete={false}
        />
      )
    );
    expect(t).toContain("Enter the code from your terminal");
    expect(t).toContain("Continue");
  });
});

describe("This wasn't me", () => {
  it("POSTs decision deny to the device route", async () => {
    const calls: Array<{ url: string; body: unknown }> = [];
    const fake = (async (url: string, init?: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init?.body)) });
      return new Response(JSON.stringify({ status: "denied" }), {
        status: 200,
      });
    }) as typeof fetch;
    expect(
      await sendDecision(denyDecision(REQUEST, "abcd-efgh"), fake)
    ).toBeNull();
    expect(calls).toEqual([
      {
        url: "/api/device",
        body: {
          requestId: REQUEST.requestId,
          userCode: "ABCDEFGH",
          decision: "deny",
        },
      },
    ]);
  });

  it("returns the pod's refusal instead of claiming success", async () => {
    const fake = (async () =>
      new Response(
        JSON.stringify({ error: "This request was already decided." }),
        {
          status: 409,
        }
      )) as typeof fetch;
    expect(await sendDecision(denyDecision(REQUEST, "ABCDEFGH"), fake)).toBe(
      "This request was already decided."
    );
  });
});

describe("one preset chip per agent row (the one access chooser)", () => {
  const rows = (over: Partial<PendingViewProps> = {}) =>
    pending({
      request: SEATED,
      reuseId: "m-1",
      actions: [ADD],
      onActions: noop,
      dutyPicker,
      ...over,
    });

  it("offers only the presets the approval can store: never Read & suggest or Full access over Normal's grant", () => {
    const html = rows();
    expect(chips(html)).toEqual(["Access Normal"]);
    expect(text(html)).not.toContain("Read & suggest");
    expect(text(html)).not.toContain("Full access");
  });

  it("a mode no preset says shows as set by hand, never as Normal", () => {
    expect(
      chips(rows({ actions: [{ ...ADD, writeMode: "create-with-undo" }] }))
    ).toEqual(["Access Creates only (set by hand)"]);
  });

  it("a request for an access no preset gives keeps the write-mode choice, with no chip", () => {
    const html = rows({
      request: { ...SEATED, accessName: "Full access" },
      actions: [{ ...ADD, writeMode: "ask-first" }],
    });
    expect(html).not.toContain('data-testid="device-preset"');
    expect(text(html)).toContain("How the added agents' changes land");
  });

  it("a new computer still asks its own mode, and each row carries its chip", () => {
    const html = rows({ reuseId: null });
    expect(text(html)).toContain("How its agents' changes land");
    expect(chips(html)).toEqual(["Access Normal"]);
  });
});
