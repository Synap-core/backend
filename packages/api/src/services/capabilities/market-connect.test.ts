import { describe, it, expect } from "vitest";
import { marketConnectOf, marketConnectWays } from "./market-connect.js";

/** The github package as the catalog publishes it: one tool, two ways. */
const GITHUB = {
  profiles: [],
  capability: {
    key: "github",
    name: "GitHub",
    tools: [
      {
        name: "github",
        methods: [
          {
            key: "token",
            label: "A personal token",
            credentialRef: "gh_token",
            acts: "person",
          },
          {
            key: "synap_app",
            label: "Synap's GitHub App",
            credentialRef: "nango://github",
            acts: "bot",
            gives: ["events"],
          },
        ],
        preference: ["synap_app", "token"],
      },
    ],
    vault: [{ ref: "gh_token", value: "{{token}}" }],
    skills: [
      { name: "github_pr_get", requires: ["github"] },
      { name: "github_pr_list", requires: ["github"], methods: ["synap_app"] },
    ],
  },
};

const PLAIN = {
  key: "notion",
  tools: [{ name: "notion", credentialRef: "nango://notion" }],
  skills: [{ name: "notion_search", requires: ["notion"] }],
};

const live = (
  over: Partial<Parameters<typeof marketConnectOf>[1]> = {}
): Parameters<typeof marketConnectOf>[1] => ({
  broker: true,
  connected: new Set<string>(),
  available: new Set(["github", "notion"]),
  ...over,
});

describe("marketConnectWays", () => {
  it("lists every way to connect, the preferred first, with who acts and what it unlocks", () => {
    expect(marketConnectWays(GITHUB)).toEqual([
      {
        key: "synap_app",
        label: "Synap's GitHub App",
        kind: "provider",
        provider: "github",
        acts: "bot",
        gives: ["events"],
        podWide: false,
        verbs: ["github_pr_get", "github_pr_list"],
      },
      {
        key: "token",
        label: "A personal token",
        kind: "vault",
        provider: null,
        acts: "person",
        gives: [],
        podWide: false,
        verbs: ["github_pr_get"],
      },
    ]);
  });

  it("a plain tool is one implicit way; a tool with no account has none", () => {
    expect(marketConnectWays(PLAIN).map((w) => [w.key, w.provider])).toEqual([
      ["default", "notion"],
    ]);
    expect(marketConnectWays({ tools: [{ name: "x" }], skills: [] })).toEqual(
      []
    );
  });
});

describe("marketConnectOf", () => {
  it("not connected yet: the recommended way first, nothing to set up", () => {
    const { connect, setup } = marketConnectOf(GITHUB, live());
    expect(connect?.recommended).toBe("synap_app");
    expect(connect?.connected).toBe(false);
    expect(connect?.connectedWay).toBeNull();
    expect(setup).toEqual([]);
  });

  it("an existing connection of the service is found and named", () => {
    const { connect } = marketConnectOf(
      GITHUB,
      live({ connected: new Set(["github"]) })
    );
    expect(connect?.connected).toBe(true);
    expect(connect?.connectedWay).toBe("synap_app");
  });

  it("an unread connection list is 'could not tell', never 'not connected', and asks no setup", () => {
    const { connect, setup } = marketConnectOf(
      GITHUB,
      live({ connected: null, broker: false })
    );
    expect(connect?.connected).toBeNull();
    expect(setup).toEqual([]);
  });

  it("no connection service on the pod: a pod admin sets it up first", () => {
    expect(marketConnectOf(GITHUB, live({ broker: false })).setup).toEqual([
      { need: "no_broker", provider: "github", who: "admin" },
    ]);
  });

  it("a service that does not offer the provider: a pod admin adds it first", () => {
    expect(
      marketConnectOf(GITHUB, live({ available: new Set(["notion"]) })).setup
    ).toEqual([{ need: "not_offered", provider: "github", who: "admin" }]);
    // Unknown availability (the service did not answer its list) is no need.
    expect(marketConnectOf(GITHUB, live({ available: null })).setup).toEqual(
      []
    );
    // A service that faulted is no need either.
    expect(
      marketConnectOf(GITHUB, live({ broker: null, available: new Set() }))
        .setup
    ).toEqual([]);
  });

  it("a tool with no account has no connect step", () => {
    expect(
      marketConnectOf({ tools: [{ name: "x" }], skills: [] }, live())
    ).toEqual({ connect: null, setup: [] });
  });
});

describe("marketConnectOf: code-host://github", () => {
  const CODE_HOST = {
    key: "github",
    tools: [{ name: "github", credentialRef: "code-host://github" }],
    skills: [{ name: "github_pr_get", requires: ["github"] }],
  };

  it("the broker not offering GitHub, or being absent, asks no setup (it is not a broker account)", () => {
    expect(
      marketConnectOf(CODE_HOST, live({ available: new Set(["notion"]) })).setup
    ).toEqual([]);
    expect(marketConnectOf(CODE_HOST, live({ broker: false })).setup).toEqual(
      []
    );
  });

  it("marks the way as the verified GitHub connection, and a broker way is not", () => {
    expect(marketConnectWays(CODE_HOST)[0]).toMatchObject({
      provider: "github",
      codeHost: true,
    });
    expect(marketConnectWays(GITHUB)[0]!.codeHost).toBeUndefined();
  });

  it("is connected when the code-host read lists github", () => {
    const { connect } = marketConnectOf(
      CODE_HOST,
      live({ connected: new Set(["github"]) })
    );
    expect(connect?.connected).toBe(true);
  });

  it("control: a broker GitHub still asks the setup it always did", () => {
    expect(marketConnectOf(GITHUB, live({ broker: false })).setup).toEqual([
      { need: "no_broker", provider: "github", who: "admin" },
    ]);
  });
});
