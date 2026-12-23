import { describe, expect, it } from "vitest";
import {
  accessFactOf,
  accountsFact,
  appsFact,
  finishSetupLineDue,
  memberSetupSteps,
  type MemberSetupFacts,
  type Read,
  type AccountsFact,
  type WelcomeStepId,
} from "./welcome-model";
import type { AccountsRead } from "../../accounts/_lib/accounts-model";

const gmailTool = {
  id: "t1",
  name: "Gmail",
  authBinding: "per_user",
  credentialRef: "nango://google-mail",
};
const sharedTool = {
  id: "t2",
  name: "Slack",
  authBinding: "static",
  credentialRef: "nango://slack",
};
const vaultTool = {
  id: "t3",
  name: "Stripe",
  authBinding: "per_user",
  credentialRef: "vault://abc",
};

const providers = (connected: string[] = []): AccountsRead => ({
  state: "read",
  answer: {
    configured: true,
    nangoStatus: "ok",
    providers: [
      { id: "google-mail", connected: connected.includes("google-mail") },
      { id: "slack", connected: false },
    ],
  },
});

const read = <T>(data: T): Read<T> => ({ state: "read", data });
const OK_ACCOUNTS = read<AccountsFact>({ kind: "read", offered: [] });

function facts(over: Partial<MemberSetupFacts> = {}): MemberSetupFacts {
  return {
    accounts: OK_ACCOUNTS,
    apps: read({ offered: 0, connected: 0 }),
    access: read({ passkeys: 1 }),
    ...over,
  };
}

describe("accountsFact: which tools need the member's own account", () => {
  it("offers only per_user tools the broker offers, by their own name", () => {
    const f = accountsFact([gmailTool, sharedTool, vaultTool], providers());
    expect(f).toEqual({
      state: "read",
      data: {
        kind: "read",
        offered: [
          {
            providerId: "google-mail",
            name: "Gmail",
            connected: false,
            waitsOnApproval: false,
          },
        ],
      },
    });
  });

  it("reads connected from the providers door", () => {
    const f = accountsFact([gmailTool], providers(["google-mail"]));
    expect(
      f.state === "read" &&
        f.data.kind === "read" &&
        f.data.offered[0]?.connected
    ).toBe(true);
  });

  it("says a failed read is failed, never an empty offer", () => {
    expect(accountsFact([gmailTool], { state: "failed" })).toEqual({
      state: "failed",
    });
    expect(accountsFact([gmailTool], { state: "loading" })).toEqual({
      state: "loading",
    });
  });

  it("no broker is its own fact", () => {
    const f = accountsFact([gmailTool], {
      state: "read",
      answer: { configured: false, nangoStatus: "ok", providers: [] },
    });
    expect(f).toEqual({ state: "read", data: { kind: "no_broker" } });
  });

  it("one row per provider", () => {
    const f = accountsFact(
      [gmailTool, { ...gmailTool, id: "t9", name: "Gmail 2" }],
      providers()
    );
    expect(
      f.state === "read" && f.data.kind === "read" && f.data.offered
    ).toHaveLength(1);
  });
});

describe("appsFact", () => {
  it("counts the approved apps the member already holds", () => {
    expect(
      appsFact([{ clientId: "a" }, { clientId: "b" }], ["b", "zzz"])
    ).toEqual({ offered: 2, connected: 1 });
  });
  it("an unreadable own list is null, never zero", () => {
    expect(appsFact([{ clientId: "a" }], null)).toEqual({
      offered: 1,
      connected: null,
    });
  });
});

describe("memberSetupSteps", () => {
  it("everything shown done: complete, no step live", () => {
    const s = memberSetupSteps(facts());
    expect(s.complete).toBe(true);
    expect(s.current).toBeNull();
    expect(s.steps.every((x) => !x.live)).toBe(true);
    // Empty answers are done AND say so.
    expect(s.steps.find((x) => x.id === "accounts")?.nothingToDo).toBe(true);
    expect(s.steps.find((x) => x.id === "apps")?.nothingToDo).toBe(true);
    expect(s.steps.find((x) => x.id === "access")?.nothingToDo).toBe(false);
  });

  it("an unconnected offered account keeps step 1 open and current", () => {
    const s = memberSetupSteps(
      facts({
        accounts: read({
          kind: "read",
          offered: [
            {
              providerId: "g",
              name: "Gmail",
              connected: false,
              waitsOnApproval: false,
            },
          ],
        }),
      })
    );
    expect(s.current).toBe("accounts");
    expect(s.complete).toBe(false);
    expect(s.openCount).toBe(1);
  });

  it("connected but waiting on approval is done for the member", () => {
    const s = memberSetupSteps(
      facts({
        accounts: read({
          kind: "read",
          offered: [
            {
              providerId: "g",
              name: "Gmail",
              connected: true,
              waitsOnApproval: true,
            },
          ],
        }),
      })
    );
    expect(s.steps[0]!.state).toBe("done");
  });

  it("no passkey opens step 3; a password still due keeps it open", () => {
    expect(
      memberSetupSteps(facts({ access: read({ passkeys: 0 }) })).steps[2]!.state
    ).toBe("open");
    expect(
      memberSetupSteps(
        facts({ access: read({ passkeys: 2, passwordDue: true }) })
      ).steps[2]!.state
    ).toBe("open");
  });

  it("a Cloud joiner with a passkey and no password keeps step 3 open; with one it is done; unmeasured stays done by the passkey", () => {
    const st = (hasPassword: boolean | null, cloudLinked: boolean | null) =>
      memberSetupSteps(
        facts({
          access: read(accessFactOf({ passkeys: 1, hasPassword, cloudLinked })),
        })
      ).steps[2]!.state;
    expect(st(false, true)).toBe("open");
    expect(st(true, true)).toBe("done");
    expect(st(false, false)).toBe("done");
    expect(st(null, null)).toBe("done");
    expect(st(null, true)).toBe("done");
    expect(st(false, null)).toBe("done");
  });

  it("approved apps and none connected: open; one connected: done; own list unreadable: open", () => {
    const st = (connected: number | null) =>
      memberSetupSteps(facts({ apps: read({ offered: 2, connected }) }))
        .steps[1]!.state;
    expect(st(0)).toBe("open");
    expect(st(1)).toBe("done");
    expect(st(null)).toBe("open");
  });

  it("a failed read is failed, never done, and the card does not disappear", () => {
    const s = memberSetupSteps(facts({ accounts: { state: "failed" } }));
    expect(s.steps[0]!.state).toBe("failed");
    expect(s.complete).toBe(false);
    expect(s.current).toBe("accounts");
  });

  it("at most the current and the next step are live", () => {
    const s = memberSetupSteps(
      facts({
        accounts: read({
          kind: "read",
          offered: [
            {
              providerId: "g",
              name: "Gmail",
              connected: false,
              waitsOnApproval: false,
            },
          ],
        }),
        apps: read({ offered: 1, connected: 0 }),
        access: read({ passkeys: 0 }),
      })
    );
    expect(s.steps.map((x) => x.live)).toEqual([true, true, false]);
    expect(s.openCount).toBe(3);
  });

  it("a skipped open step is muted, resumable, and lets the card go away", () => {
    const all: WelcomeStepId[] = ["accounts", "apps", "access"];
    const open = facts({
      accounts: read({
        kind: "read",
        offered: [
          {
            providerId: "g",
            name: "Gmail",
            connected: false,
            waitsOnApproval: false,
          },
        ],
      }),
      apps: read({ offered: 1, connected: 0 }),
      access: read({ passkeys: 0 }),
    });
    const some = memberSetupSteps({ ...open, skipped: new Set(["accounts"]) });
    expect(some.steps[0]!.state).toBe("skipped");
    expect(some.steps[0]!.live).toBe(false);
    expect(some.current).toBe("apps");
    expect(some.complete).toBe(false);
    expect(memberSetupSteps({ ...open, skipped: new Set(all) }).complete).toBe(
      true
    );
  });

  it("a skip never hides a failed read, and never turns done into skipped", () => {
    const s = memberSetupSteps({
      ...facts({ accounts: { state: "failed" } }),
      skipped: new Set(["accounts", "access"]),
    });
    expect(s.steps[0]!.state).toBe("failed");
    expect(s.steps[2]!.state).toBe("done");
  });
});

describe("finishSetupLineDue", () => {
  const open = facts({ access: read({ passkeys: 0 }) });
  it("is due while a step is open", () => {
    expect(finishSetupLineDue(memberSetupSteps(open))).toBe(true);
  });
  it("is not due when every open step is skipped", () => {
    expect(
      finishSetupLineDue(
        memberSetupSteps({ ...open, skipped: new Set(["access"]) })
      )
    ).toBe(false);
  });
  it("is not due while a step is checking or failed, even with another open", () => {
    expect(
      finishSetupLineDue(
        memberSetupSteps({ ...open, accounts: { state: "loading" } })
      )
    ).toBe(false);
    expect(
      finishSetupLineDue(
        memberSetupSteps({ ...open, apps: { state: "failed" } })
      )
    ).toBe(false);
  });
});
