/**
 * `/welcome` drawn (react-dom/server): each state of the setup, and the
 * control count of the default state.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("../../../lib/trpc", () => ({ trpc: {} }));
// The view's job here is layout: the real "Keep your access" card reads the
// pod (tRPC, recovery status) and has its own tests, so stand in for it.
vi.mock("../../_lib/keep-access/KeepYourAccess", () => ({
  KeepYourAccess: () => <div data-keep-access="" />,
}));

vi.mock("../../_lib/connect-agent/ConnectAgentGrid", () => ({
  ConnectAgentGrid: ({
    audience,
    quiet,
    headingLevel,
  }: {
    audience: string;
    quiet?: boolean;
    headingLevel?: number;
  }) => (
    <div
      data-connect-agent-grid={audience}
      data-quiet={String(quiet)}
      data-heading-level={headingLevel}
    />
  ),
}));

import { WelcomeView, type WelcomeViewProps } from "./welcome-view";
import {
  memberSetupSteps,
  type AccountsFact,
  type MemberSetupFacts,
  type Read,
} from "./welcome-model";

const read = <T,>(data: T): Read<T> => ({ state: "read", data });
const OFFERED: AccountsFact = {
  kind: "read",
  offered: [
    {
      providerId: "google-mail",
      name: "Gmail",
      connected: false,
      waitsOnApproval: false,
    },
    {
      providerId: "slack",
      name: "Slack",
      connected: true,
      waitsOnApproval: false,
    },
  ],
};

function draw(
  facts: MemberSetupFacts,
  over: Partial<WelcomeViewProps> = {}
): string {
  return renderToStaticMarkup(
    <WelcomeView
      setup={memberSetupSteps(facts)}
      accounts={facts.accounts}
      apps={[
        {
          clientId: "https://crm.acme.example/",
          name: "Acme CRM",
          domain: "crm.acme.example",
          href: "https://crm.acme.example",
          verified: true,
        },
      ]}
      onSkip={() => {}}
      onReopen={() => {}}
      onRetry={() => {}}
      retrying={false}
      {...over}
    />
  );
}

const base: MemberSetupFacts = {
  accounts: read(OFFERED),
  apps: read({ offered: 1, connected: 0 }),
  ai: read({ connected: 1 }),
  access: read({ passkeys: 0 }),
};

describe("WelcomeView", () => {
  it("default state: current step open with Connect per tool, next step open, the third quiet", () => {
    const html = draw(base);
    expect(html).toContain("Finish setting up");
    expect(html).toContain("Step 1 of 4");
    expect(html).toContain("/sources/add?step=service&amp;service=google-mail");
    expect(html).toContain("return=%2Fwelcome");
    // The connected one is said, not offered again.
    expect(html).not.toContain("service=slack");
    expect(html).toContain("Acme CRM");
    // Step 3 is quiet: named, not drawn open.
    expect(html).toContain("Keep your access");
    expect(html).not.toContain("data-keep-access");
    // Controls: Connect + Skip (step 1), Open + Skip (step 2) = 4 (cap 15).
    const controls = (html.match(/<(a|button)\b/g) ?? []).length;
    expect(controls).toBeLessThanOrEqual(15);
  });

  it("a failed read says so with Try again, never an empty list", () => {
    const html = draw({ ...base, accounts: { state: "failed" } });
    expect(html).toContain("Couldn’t check this step.");
    expect(html).toContain("Try again");
    expect(html).not.toContain("hasn’t set up a tool");
  });

  it("an empty answer says so", () => {
    const html = draw({
      ...base,
      accounts: read<AccountsFact>({ kind: "read", offered: [] }),
    });
    expect(html).toContain("hasn’t set up a tool that needs your account yet");
  });

  it("everything done: the card gives way to one door home", () => {
    const html = draw({
      accounts: read<AccountsFact>({ kind: "read", offered: [] }),
      apps: read({ offered: 0, connected: 0 }),
      ai: read({ connected: 1 }),
      access: read({ passkeys: 1 }),
    });
    expect(html).toContain("You’re all set");
    expect(html).toContain('href="/home"');
    expect(html).not.toContain("Skip for now");
  });

  it("a skipped step can be reopened", () => {
    const html = draw({ ...base, skipped: new Set(["accounts"]) });
    expect(html).toContain("Skipped");
    expect(html).toContain("Step 2 of 4");
  });

  it("an open ai step draws the grid for a member, never the admin's door, and says no agent or pod", () => {
    const html = draw({
      accounts: read<AccountsFact>({ kind: "read", offered: [] }),
      apps: read({ offered: 0, connected: 0 }),
      ai: read({ connected: 0 }),
      access: read({ passkeys: 0 }),
    });
    expect(html).toContain("Step 3 of 4");
    expect(html).toContain('data-step="ai"');
    expect(html).toContain('data-connect-agent-grid="member"');
    expect(html).not.toContain('href="/agents"');
    const words = html.replace(/<[^>]*>/g, " ");
    expect(words).toContain("Connect your AI");
    expect(words).not.toMatch(/\b(agents?|pods?)\b/i);
  });

  it("the ai step is quiet and nested under its step heading when it is not the lead", () => {
    const html = draw({
      accounts: read(OFFERED),
      apps: read({ offered: 1, connected: 1 }),
      ai: read({ connected: 0 }),
      access: read({ passkeys: 0 }),
    });
    expect(html).toContain('data-quiet="true"');
    expect(html).toContain('data-heading-level="3"');
  });

  it("the ai step leads (not quiet) when it is the first open step", () => {
    const html = draw({
      accounts: read<AccountsFact>({ kind: "read", offered: [] }),
      apps: read({ offered: 0, connected: 0 }),
      ai: read({ connected: 0 }),
      access: read({ passkeys: 0 }),
    });
    expect(html).toContain('data-quiet="false"');
  });

  it("a connected AI draws no ai step body: the step reads done", () => {
    const html = draw(base);
    expect(html).not.toContain("data-connect-agent-grid");
    expect(html).toContain('data-step="ai" data-state="done"');
  });
});
