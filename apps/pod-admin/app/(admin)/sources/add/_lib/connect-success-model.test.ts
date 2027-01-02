import { describe, expect, it } from "vitest";
import {
  accountLineOf,
  codeHostRefusalKey,
  connectAdvance,
  githubFacts,
  readCodeHostResult,
  successViewOf,
  verbsOf,
  feedMarkOf,
  keyCheckViewOf,
  landedConnectionOf,
  skipRuleLabelsOf,
} from "./connect-success-model";

const q = (s: string) => new URLSearchParams(s);

describe("readCodeHostResult", () => {
  it("reads connected and error, with its code", () => {
    expect(readCodeHostResult(q("codeHost=connected"))).toEqual({
      kind: "connected",
    });
    expect(
      readCodeHostResult(
        q("codeHost=error&codeHostError=CODE_HOST_NO_INSTALLATION")
      )
    ).toEqual({ kind: "error", code: "CODE_HOST_NO_INSTALLATION" });
  });
  it("drops what is not a result or not a code", () => {
    expect(readCodeHostResult(q(""))).toBeNull();
    expect(readCodeHostResult(q("codeHost=weird"))).toBeNull();
    expect(readCodeHostResult(q("codeHostError=ORPHAN"))).toBeNull();
    expect(readCodeHostResult(q("codeHost=error&codeHostError=lower"))).toEqual(
      {
        kind: "error",
        code: null,
      }
    );
  });
});

describe("codeHostRefusalKey", () => {
  it("maps the Control Plane's codes to catalog words, never English", () => {
    expect(codeHostRefusalKey("CODE_HOST_NO_INSTALLATION")).toBe(
      "connect.codeHost.refused.noInstall"
    );
    expect(codeHostRefusalKey("CODE_HOST_UNREACHABLE")).toBe(
      "connect.codeHost.refused.unreachable"
    );
    expect(codeHostRefusalKey("SOMETHING_NEW")).toBe(
      "connect.codeHost.refused.other"
    );
    expect(codeHostRefusalKey(null)).toBe("connect.codeHost.refused.other");
  });
});

describe("connectAdvance", () => {
  const base = { connected: false, fresh: false, result: null, pressed: false };
  it("a plain connect moves on once it reads connected", () => {
    expect(connectAdvance({ ...base, connected: true })).toBe(true);
    expect(connectAdvance(base)).toBe(false);
  });
  it("an add or a reconnect that starts connected does not move on by mount", () => {
    expect(connectAdvance({ ...base, connected: true, fresh: true })).toBe(
      false
    );
  });
  it("a fresh connect that this browser pressed and came back to moves on", () => {
    expect(
      connectAdvance({ ...base, connected: true, fresh: true, pressed: true })
    ).toBe(true);
    // The press alone proves nothing without a connected read.
    expect(connectAdvance({ ...base, fresh: true, pressed: true })).toBe(false);
  });
  it("a person from an app moves on once connected at the broker, whatever still waits", () => {
    const fromApp = { ...base, appReturn: true, pendingInstall: true };
    expect(connectAdvance(fromApp)).toBe(true);
    // Without an app waiting, a pending install keeps the person here.
    expect(connectAdvance({ ...fromApp, appReturn: false })).toBe(false);
    // Nothing connected and nothing pending: stays.
    expect(connectAdvance({ ...fromApp, pendingInstall: false })).toBe(false);
  });
  it("an add or a reconnect from an app needs the code-host press, as a connected read does", () => {
    const fresh = {
      ...base,
      appReturn: true,
      pendingInstall: true,
      fresh: true,
    };
    expect(connectAdvance(fresh)).toBe(false);
    expect(connectAdvance({ ...fresh, pressed: true, codeHost: true })).toBe(
      true
    );
  });
  it("a stale GitHub press mark advances a broker add from an app by nothing; only the code-host flow counts it", () => {
    const add = {
      ...base,
      appReturn: true,
      pendingInstall: true,
      fresh: true,
      pressed: true,
    };
    expect(connectAdvance(add)).toBe(false);
    expect(connectAdvance({ ...add, codeHost: false })).toBe(false);
    expect(connectAdvance({ ...add, codeHost: true })).toBe(true);
  });
  it("the Control Plane's error still wins over a pending app return", () => {
    expect(
      connectAdvance({
        ...base,
        appReturn: true,
        pendingInstall: true,
        result: { kind: "error", code: null },
      })
    ).toBe(false);
  });
  it("the Control Plane's connected moves on at once, even before the read", () => {
    expect(
      connectAdvance({ ...base, fresh: true, result: { kind: "connected" } })
    ).toBe(true);
  });
  it("the Control Plane's error never moves on, even over a connected read", () => {
    expect(
      connectAdvance({
        connected: true,
        fresh: false,
        pressed: true,
        result: { kind: "error", code: null },
      })
    ).toBe(false);
  });
});

describe("successViewOf", () => {
  it("draws success only for a connected account", () => {
    expect(
      successViewOf({ kind: "connected", connectionId: "c" }, false)
    ).toEqual({
      state: "success",
    });
  });
  it("a read in flight is arriving, and says when it is slow", () => {
    expect(successViewOf({ kind: "loading" }, false)).toEqual({
      state: "arriving",
      slow: false,
    });
    expect(successViewOf(null, true)).toEqual({
      state: "arriving",
      slow: true,
    });
  });
  it("a waiting install is a yes to give, a failed read a failure, never success", () => {
    expect(
      successViewOf({ kind: "pending_install", proposalIds: ["p1"] }, false)
    ).toEqual({ state: "needsYes", proposalId: "p1" });
    expect(successViewOf({ kind: "failed" }, false)).toEqual({
      state: "failed",
      why: "readFailed",
    });
    expect(successViewOf({ kind: "not_connected" }, false)).toEqual({
      state: "failed",
      why: "notConnected",
    });
  });
});

describe("verbsOf", () => {
  const integrations = [
    {
      name: "Other",
      connection: { provider: "slack" },
      verbs: [{ id: "slack.post", label: "Post a message" }],
    },
    {
      name: "Gmail",
      connection: { provider: "google-mail" },
      verbs: [
        { id: "mail.send", label: "Send an email", governance: "propose" },
        { id: "mail.read", label: "Read your email", governance: "auto" },
        { id: "mail.read", label: "dup", governance: "auto" },
      ],
    },
  ];
  it("takes the verbs of the service's own integration, once, reads first", () => {
    const v = verbsOf(integrations, "gmail");
    expect(v.map((x) => [x.id, x.asksFirst])).toEqual([
      ["mail.read", false],
      ["mail.send", true],
    ]);
    expect(v[0]!.label).toBe("Read your email");
  });
  it("another service's verbs are not this one's; none is an empty list", () => {
    expect(verbsOf(integrations, "github")).toEqual([]);
  });
  it("a verb with no label goes through the vocabulary door, never the raw id", () => {
    const v = verbsOf(
      [
        {
          name: "X",
          connection: { provider: "gmail" },
          verbs: [{ id: "declare_source" }],
        },
      ],
      "gmail"
    );
    expect(v[0]!.label).toBe("Declare source");
    expect(v[0]!.asksFirst).toBe(true);
  });
});

describe("githubFacts", () => {
  const conn = (login: string, repositories?: unknown) =>
    ({
      installationId: login,
      account: { login },
      ...(repositories ? { repositories } : {}),
    }) as Parameters<typeof githubFacts>[0][number];
  it("counts the repositories across installations", () => {
    const f = githubFacts([
      conn("a", {
        selection: "selected",
        names: ["r1", "r2"],
        truncated: false,
      }),
      conn("b", { selection: "all", names: ["r3"], truncated: false }),
    ]);
    expect(f).toEqual({
      logins: ["a", "b"],
      installations: 2,
      repositories: { kind: "counted", count: 3, plus: false },
    });
  });
  it("a repositories read that failed is unreadable, never zero", () => {
    expect(githubFacts([conn("a", { error: "boom" })]).repositories).toEqual({
      kind: "unreadable",
    });
  });
  it("truncated is a plus; not asked is unknown", () => {
    expect(
      githubFacts([
        conn("a", { selection: "all", names: ["r"], truncated: true }),
      ]).repositories
    ).toEqual({ kind: "counted", count: 1, plus: true });
    expect(githubFacts([conn("a")]).repositories).toEqual({ kind: "unknown" });
  });
});

describe("accountLineOf", () => {
  const svc = (accounts: Array<string | null>) => [
    {
      provider: "google",
      connections: accounts.map((account) => ({
        provider: "google-mail",
        kind: "account",
        account,
      })),
    },
  ];
  it("names the one account, counts several, invents nothing", () => {
    expect(accountLineOf(svc(["a@x.test"]), "gmail")).toEqual({
      kind: "one",
      label: "a@x.test",
    });
    expect(accountLineOf(svc(["a", "b"]), "gmail")).toEqual({
      kind: "many",
      n: 2,
    });
    expect(accountLineOf(svc([null]), "gmail")).toBeNull();
    expect(accountLineOf([], "gmail")).toBeNull();
  });

  const owned = (marked: string | null) => [
    {
      provider: "google",
      connections: ["a@x.test", "b@x.test", null].map((account) => ({
        provider: "google-mail",
        kind: "account",
        account,
        ...(String(account) === marked ? { landed: true } : {}),
      })),
    },
  ];
  it("names the account a sign-in just added, even among several", () => {
    expect(accountLineOf(owned("b@x.test"), "gmail")).toEqual({
      kind: "one",
      label: "b@x.test",
    });
  });
  it("counts again when no account is marked, or the marked one has no name", () => {
    for (const marked of [null, "null"]) {
      expect(accountLineOf(owned(marked), "gmail")).toEqual({
        kind: "many",
        n: 3,
      });
    }
  });
  it("never names another service's marked account", () => {
    expect(accountLineOf(owned("a@x.test"), "slack")).toBeNull();
  });
});

describe("verbsOf by package", () => {
  const integrations = [
    {
      name: "acme_cal",
      containerId: "cap-1",
      verbs: [{ id: "cal.list", label: "List bookings", governance: "auto" }],
    },
    {
      name: "acme_cal_admin",
      containerId: "cap-2",
      verbs: [{ id: "cal.drop", label: "Drop a booking" }],
    },
  ];
  it("a key package's verbs are matched by its capability id, not by a display name", () => {
    const v = verbsOf(integrations, "Acme Cal", "cap-1");
    expect(v.map((x) => x.id)).toEqual(["cal.list"]);
  });
  it("another package's id brings none of these verbs", () => {
    expect(verbsOf(integrations, "acme_cal", "cap-9")).toEqual([]);
  });
});

describe("feedMarkOf", () => {
  it("only a first read that ran is a success; a running one waits; the rest ask for a look", () => {
    expect(feedMarkOf({ state: "synced", at: new Date() })).toBe("success");
    for (const state of ["loading", "running", "late"] as const) {
      expect(feedMarkOf({ state })).toBe("waiting");
    }
    for (const sync of [
      { state: "failed", detail: null, retrying: false },
      { state: "paused" },
      { state: "notFollowed" },
      { state: "readFailed" },
    ] as const) {
      expect(feedMarkOf(sync)).toBe("attention");
    }
  });
});

describe("keyCheckViewOf", () => {
  const read = (over: Partial<Parameters<typeof keyCheckViewOf>[0]>) =>
    keyCheckViewOf({ isError: false, isFetching: false, ...over });
  const failed = (code: string) =>
    ({ status: "failed", code, httpStatus: 401, reason: "x" }) as never;

  it("connected only on ok; saved only on none", () => {
    expect(read({ data: { status: "ok" } })).toEqual({ state: "connected" });
    expect(read({ data: { status: "none" } })).toEqual({ state: "saved" });
  });
  it("a check running again shows checking, never the last answer", () => {
    expect(read({ isFetching: true, data: { status: "ok" } })).toEqual({
      state: "checking",
    });
    expect(read({})).toEqual({ state: "checking" });
  });
  it("a failed request, or a check the pod could not make, is unchecked, never saved or connected", () => {
    expect(read({ isError: true })).toEqual({ state: "unchecked" });
    expect(read({ isError: true, data: { status: "ok" } })).toEqual({
      state: "unchecked",
    });
    expect(read({ data: failed("not_runnable") })).toEqual({
      state: "unchecked",
    });
  });
  it("a key the service did not take is failed, with its reason", () => {
    expect(read({ data: failed("refused") })).toEqual({
      state: "failed",
      code: "refused",
      httpStatus: 401,
    });
  });
});

describe("landedConnectionOf", () => {
  const svc = (accounts: Array<{ landed?: boolean; href: string | null }>) => [
    {
      connections: accounts.map((a) => ({
        provider: "google-mail",
        kind: "account",
        ...a,
      })),
    },
  ];
  it("takes the landed account, else the only one, with its source page", () => {
    expect(
      landedConnectionOf(
        svc([{ href: "/sources/a" }, { landed: true, href: "/sources/b" }]),
        "gmail"
      )
    ).toEqual({ id: "b", href: "/sources/b" });
    expect(landedConnectionOf(svc([{ href: "/sources/a" }]), "gmail")).toEqual({
      id: "a",
      href: "/sources/a",
    });
  });
  it("singles out nothing among several unmarked accounts or with no page", () => {
    expect(
      landedConnectionOf(
        svc([{ href: "/sources/a" }, { href: "/sources/b" }]),
        "gmail"
      )
    ).toBeNull();
    expect(landedConnectionOf(svc([{ href: null }]), "gmail")).toBeNull();
  });
});

describe("skipRuleLabelsOf", () => {
  it("lists the rules in force once each; suggested ones and failed kinds add none", () => {
    expect(
      skipRuleLabelsOf([
        {
          exclude: [
            { key: "promo", label: "Promotions" },
            { key: "spam", label: "Spam" },
          ],
        },
        { exclude: [{ key: "promo", label: "Promotions" }] },
        { exclude: [{ key: "x", label: "Broken" }], error: "boom" },
        { exclude: [] },
      ])
    ).toEqual(["Promotions", "Spam"]);
    expect(skipRuleLabelsOf([{ exclude: [] }])).toEqual([]);
  });
});
