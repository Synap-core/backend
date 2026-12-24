/**
 * Member Home's "Finish setting up" line: drawn only for an open step, never
 * while checking or after a failed read, and it is a link, not a button.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { MemberSetupFacts } from "../../../welcome/_lib/welcome-model";

const facts = vi.hoisted(() => ({ current: {} as MemberSetupFacts }));
vi.mock("../../../welcome/_lib/use-member-setup-facts", () => ({
  useMemberSetupFacts: () => ({ facts: facts.current }),
}));
vi.mock("../../../../lib/i18n/locale-provider", async () => {
  const i18n = await import("@synap-core/types/i18n");
  return {
    useT: (catalogs: Parameters<typeof i18n.createT>[1]) =>
      i18n.createT("en", catalogs),
  };
});

import { FinishSetupLine } from "./finish-setup-line";

const done = { state: "read", data: { passkeys: 1 } } as const;
const noApps = { state: "read", data: { offered: 0, connected: 0 } } as const;
const aiConnected = { state: "read", data: { connected: 1 } } as const;
const noAccounts = {
  state: "read",
  data: { kind: "read", offered: [] },
} as const;

function draw(over: Partial<MemberSetupFacts>): string {
  facts.current = {
    accounts: noAccounts,
    apps: noApps,
    ai: aiConnected,
    access: done,
    ...over,
  } as MemberSetupFacts;
  return renderToStaticMarkup(<FinishSetupLine />);
}

describe("FinishSetupLine", () => {
  it("links to /welcome while a step is open, with no button", () => {
    const html = draw({ access: { state: "read", data: { passkeys: 0 } } });
    expect(html).toContain('href="/welcome"');
    expect(html).toContain("Finish setting up");
    expect(html).not.toContain("<button");
  });

  it("links to /welcome while no AI is connected", () => {
    const html = draw({ ai: { state: "read", data: { connected: 0 } } });
    expect(html).toContain('href="/welcome"');
  });

  it("draws nothing when everything is done", () => {
    expect(draw({})).toBe("");
  });

  it("draws nothing while a read is in flight or after one failed", () => {
    const open = { state: "read", data: { passkeys: 0 } } as const;
    expect(draw({ access: open, accounts: { state: "loading" } })).toBe("");
    expect(draw({ access: open, apps: { state: "failed" } })).toBe("");
  });
});
