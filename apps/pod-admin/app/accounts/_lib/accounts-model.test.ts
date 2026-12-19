/**
 * Accounts' read (`accounts-model.ts`): a failed read is never "none
 * connected", no broker is its own answer, and the picker offers only what is
 * not connected yet.
 */
import { describe, expect, it } from "vitest";
import { accountsView } from "./accounts-model";

const answer = (providers: Array<Record<string, unknown>>, extra = {}) => ({
  configured: true,
  nangoStatus: "ok" as const,
  providers: providers as never,
  ...extra,
});

describe("accountsView", () => {
  it("reading and failed are not 'none connected'", () => {
    expect(accountsView({ state: "loading" })).toEqual({ kind: "loading" });
    expect(accountsView({ state: "failed" })).toEqual({ kind: "failed" });
    expect(
      accountsView({
        state: "read",
        answer: answer([], { nangoStatus: "error" }),
      })
    ).toEqual({ kind: "failed" });
  });

  it("no broker is said as such", () => {
    expect(
      accountsView({ state: "read", answer: answer([], { configured: false }) })
    ).toEqual({ kind: "no_broker" });
  });

  it("splits connected from what may still be connected", () => {
    const view = accountsView({
      state: "read",
      answer: answer([
        { id: "google-mail", connected: true },
        {
          id: "slack",
          connected: true,
          pendingInstall: { proposalIds: ["p1"] },
        },
        { id: "notion", connected: false },
      ]),
    });
    expect(view).toEqual({
      kind: "read",
      connected: [
        { id: "google-mail", waitsOnApproval: false },
        { id: "slack", waitsOnApproval: true },
      ],
      connectable: ["notion"],
    });
  });
});
