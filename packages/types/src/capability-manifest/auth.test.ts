/**
 * The ONE auth rule of a capability definition: which credentialRefs are
 * valid (`capabilityAuthProblems`) and what the capability needs connected
 * (`deriveCapabilityAuth`). Rows are chosen where a plausible wrong rule
 * disagrees with the right one; each says which rule it rules out.
 */
import { describe, expect, it } from "vitest";
import {
  CREDENTIAL_REF_SCHEMES,
  IMPLICIT_AUTH_METHOD_KEY,
  capabilityAuthProblems,
  deriveCapabilityAuth,
  parseCredentialRef,
  toolAuthMethods,
  type CapabilityAuthSource,
  usesToolCredential,
} from "./index.js";

const VAULT = [{ ref: "apiKeySecret" }];

describe("capabilityAuthProblems", () => {
  it("accepts every runtime scheme and a declared vault[] ref", () => {
    expect(
      capabilityAuthProblems({
        vault: VAULT,
        tools: [
          { name: "a", credentialRef: "apiKeySecret" },
          { name: "b", credentialRef: "nango://google" },
          { name: "c", credentialRef: "vault://8b3c4d5e" },
          { name: "d", credentialRef: "mcp://datagouv" },
          { name: "e" },
        ],
      })
    ).toEqual([]);
  });

  it("refuses a bare ref that names no vault[] entry (rules out 'any string is fine', the pod's old install)", () => {
    const problems = capabilityAuthProblems({
      vault: VAULT,
      tools: [{ name: "acme_api", credentialRef: "apiKeySecrt" }],
    });
    expect(problems).toHaveLength(1);
    expect(problems[0]!.path).toBe("tools[0].credentialRef");
    expect(problems[0]!.message).toContain('"apiKeySecret"');
  });

  it("refuses a scheme the runtime has no handler for (rules out 'anything with ://')", () => {
    const [p] = capabilityAuthProblems({
      tools: [{ name: "gh", credentialRef: "oauth2://github" }],
    });
    expect(p?.message).toMatch(/"oauth2:\/\/", which this pod cannot call/);
  });

  it("refuses a scheme with nothing after it", () => {
    expect(
      capabilityAuthProblems({
        tools: [{ name: "x", credentialRef: "nango://" }],
      })
    ).toHaveLength(1);
  });

  it("leaves a {{param}} ref to the post-interpolation check", () => {
    expect(
      capabilityAuthProblems({
        tools: [{ name: "x", credentialRef: "{{ref}}" }],
      })
    ).toEqual([]);
  });

  it("checks an MCP server's auth ref by the same rule", () => {
    const [p] = capabilityAuthProblems({
      vault: VAULT,
      mcpServers: [{ slug: "srv", auth: { credentialRef: "noSuchRef" } }],
    });
    expect(p?.path).toBe("mcpServers[0].auth.credentialRef");
  });

  it("an MCP server's auth takes only a vault key (rules out 'any runtime scheme', which the applier then throws on after writing the vault)", () => {
    expect(
      capabilityAuthProblems({
        vault: VAULT,
        mcpServers: [
          { slug: "a", auth: { credentialRef: "nango://github" } },
          { slug: "b", auth: { credentialRef: "vault://8b3c4d5e" } },
          { slug: "c", auth: { credentialRef: "apiKeySecret" } },
        ],
      }).map((p) => p.path)
    ).toEqual(["mcpServers[0].auth.credentialRef"]);
  });

  it("a per-principal binding needs a vault key: refused on nango:// and mcp://, accepted on a vault ref", () => {
    expect(
      capabilityAuthProblems({
        vault: VAULT,
        tools: [
          {
            name: "a",
            credentialRef: "nango://github",
            authBinding: "per_user",
          },
          { name: "b", credentialRef: "mcp://srv", authBinding: "per_agent" },
          {
            name: "c",
            credentialRef: "apiKeySecret",
            authBinding: "per_entity",
          },
          { name: "d", credentialRef: "nango://github", authBinding: "static" },
        ],
      }).map((p) => p.path)
    ).toEqual(["tools[0].authBinding", "tools[1].authBinding"]);
  });

  it("refuses an unknown binding and malformed scopes", () => {
    expect(
      capabilityAuthProblems({
        tools: [
          { name: "a", authBinding: "per_team" },
          { name: "b", scopes: ["ok", ""] },
        ],
      }).map((p) => p.path)
    ).toEqual(["tools[0].authBinding", "tools[1].scopes"]);
  });
});

describe("deriveCapabilityAuth", () => {
  it("an OAuth provider wins over a vault key (the step a form cannot fill)", () => {
    expect(
      deriveCapabilityAuth({
        vault: VAULT,
        tools: [
          { credentialRef: "apiKeySecret" },
          { credentialRef: "nango://google", scopes: ["calendar.readonly"] },
        ],
      })
    ).toEqual({
      required: true,
      kind: "provider",
      provider: "google",
      binding: "static",
      scopes: ["calendar.readonly"],
    });
  });

  it("an existing vault:// key carries its id", () => {
    expect(
      deriveCapabilityAuth({ tools: [{ credentialRef: "vault://abc" }] })
    ).toMatchObject({ required: true, kind: "vault", secretId: "abc" });
  });

  it("a declared vault[] needs a key even with no ref, and carries the deciding tool's binding", () => {
    expect(deriveCapabilityAuth({ vault: VAULT })).toMatchObject({
      required: true,
      kind: "vault",
    });
    expect(
      deriveCapabilityAuth({
        vault: VAULT,
        tools: [{ credentialRef: "apiKeySecret", authBinding: "per_user" }],
      })
    ).toMatchObject({ kind: "vault", binding: "per_user" });
  });

  it("an mcp:// tool alone needs no key of the person's (rules out 'any ref means a vault key', the pod card's old rule)", () => {
    expect(
      deriveCapabilityAuth({ tools: [{ credentialRef: "mcp://datagouv" }] })
    ).toMatchObject({ required: false, kind: "mcp" });
  });

  it("an mcp:// tool whose server takes a vault key needs that key", () => {
    expect(
      deriveCapabilityAuth({
        vault: [{ ref: "unifiedKey" }],
        tools: [{ credentialRef: "mcp://freellmapi" }],
      })
    ).toMatchObject({ required: true, kind: "vault" });
  });

  it("nothing credentialed needs nothing", () => {
    expect(deriveCapabilityAuth({ tools: [{ name: "x" }] })).toEqual({
      required: false,
      kind: "none",
      binding: "static",
      scopes: [],
    });
  });
});

describe("parseCredentialRef", () => {
  it("lower-cases the scheme like the runtime, and is null on a bare ref", () => {
    expect(parseCredentialRef("NANGO://Google")).toEqual({
      scheme: "nango",
      target: "Google",
    });
    expect(parseCredentialRef("apiKeySecret")).toBeNull();
  });

  it("knows exactly the runtime's four schemes", () => {
    // The runtime table is typed over this list (external-dispatch.ts), so a
    // change here is a change there; this pins the list the docs teach.
    expect([...CREDENTIAL_REF_SCHEMES]).toEqual([
      "nango",
      "vault",
      "mcp",
      "code-host",
    ]);
  });
});

/**
 * Several ways to connect one tool (design 26e884d9, slice M0): the github
 * shape the design writes, Synap's App through Nango and a personal token,
 * with one verb only the token can serve.
 */
function github(): CapabilityAuthSource & { tools: any[]; skills: any[] } {
  return {
    vault: [{ ref: "githubToken" }],
    tools: [
      {
        name: "github",
        methods: [
          {
            key: "synap_app",
            label: "Synap's GitHub App",
            credentialRef: "nango://github",
            acts: "bot",
            gives: ["events"],
            scopes: ["contents:write", "pull_requests:write"],
          },
          {
            key: "token",
            label: "A personal access token",
            credentialRef: "githubToken",
            authBinding: "per_user",
            acts: "person",
          },
        ],
        preference: ["synap_app", "token"],
      },
    ],
    skills: [
      { name: "github_pr_checks", providerSpec: { tool: "github" } },
      {
        name: "github_list_org_hooks",
        providerSpec: { tool: "github" },
        methods: ["token"],
      },
      {
        name: "github_pr_get",
        requires: ["github"],
        methods: ["synap_app", "token"],
      },
    ],
  };
}

const paths = (def: CapabilityAuthSource) =>
  capabilityAuthProblems(def).map((p) => p.path);

describe("capabilityAuthProblems: several ways to connect", () => {
  it("accepts a tool with methods[] and verbs that name them", () => {
    expect(capabilityAuthProblems(github())).toEqual([]);
  });

  it("a verb may name the implicit method of a plain tool (one credentialRef = one method)", () => {
    expect(
      capabilityAuthProblems({
        vault: VAULT,
        tools: [{ name: "acme", credentialRef: "apiKeySecret" }],
        skills: [
          {
            name: "acme_get",
            providerSpec: { tool: "acme" },
            methods: [IMPLICIT_AUTH_METHOD_KEY],
          },
        ],
      })
    ).toEqual([]);
  });

  it("refuses a verb naming a method its tool does not offer, listing the ones it does", () => {
    const def = github();
    def.skills[1].methods = ["tokn"];
    const problems = capabilityAuthProblems(def);
    expect(problems.map((p) => p.path)).toEqual(["skills[1].methods"]);
    expect(problems[0]!.message).toContain('"tokn"');
    expect(problems[0]!.message).toContain('"synap_app", "token"');
  });

  it("refuses a verb naming a method on a plain tool, which offers only the implicit one", () => {
    const [p, ...rest] = capabilityAuthProblems({
      vault: VAULT,
      tools: [{ name: "acme", credentialRef: "apiKeySecret" }],
      skills: [
        {
          name: "acme_get",
          providerSpec: { tool: "acme" },
          methods: ["token"],
        },
      ],
    });
    expect(rest).toEqual([]);
    expect(p?.path).toBe("skills[0].methods");
    expect(p?.message).toContain(
      `its one method is "${IMPLICIT_AUTH_METHOD_KEY}"`
    );
  });

  it("refuses a tool declaring methods[] beside a tool-level credentialRef or authBinding (which one runs?)", () => {
    const def = github();
    def.tools[0].credentialRef = "nango://github";
    def.tools[0].authBinding = "static";
    expect(paths(def)).toEqual([
      "tools[0].credentialRef",
      "tools[0].authBinding",
    ]);
  });

  it("refuses a verb whose methods name none, and one whose tool cannot be told", () => {
    const def = github();
    def.skills[1].methods = [];
    def.skills[2] = {
      name: "x",
      requires: ["github", "other"],
      methods: ["token"],
    };
    def.tools.push({ name: "other", credentialRef: "githubToken" });
    expect(paths(def)).toEqual(["skills[1].methods", "skills[2].methods"]);
  });

  it("refuses a method no verb of its tool accepts (connecting it would unlock nothing)", () => {
    const def = github();
    def.skills = [
      {
        name: "only_token",
        providerSpec: { tool: "github" },
        methods: ["token"],
      },
    ];
    const problems = capabilityAuthProblems(def);
    expect(problems.map((p) => p.path)).toEqual(["tools[0].methods[0]"]);
    expect(problems[0]!.message).toContain('"synap_app"');
  });

  it("refuses an empty methods[], a duplicate or malformed key, a missing label, credentialRef or acts", () => {
    expect(paths({ tools: [{ name: "t", methods: [] }] })).toEqual([
      "tools[0].methods",
    ]);
    const def = github();
    def.tools[0].methods.push(
      {
        key: "token",
        label: "Again",
        credentialRef: "githubToken",
        acts: "person",
      },
      { key: "Own App", credentialRef: "nango://github", acts: "robot" }
    );
    expect(paths(def)).toEqual([
      "tools[0].methods[2].key",
      "tools[0].methods[3].key",
      "tools[0].methods[3].label",
      "tools[0].methods[3].acts",
    ]);
    const noRef = github();
    delete noRef.tools[0].methods[1].credentialRef;
    delete noRef.tools[0].methods[1].authBinding;
    expect(paths(noRef)).toEqual(["tools[0].methods[1].credentialRef"]);
  });

  it('reserves the key "default" for the implicit method (a verb naming it would mean two things)', () => {
    const def = github();
    def.tools[0].methods[0].key = IMPLICIT_AUTH_METHOD_KEY;
    def.tools[0].preference = [IMPLICIT_AUTH_METHOD_KEY, "token"];
    def.skills[2].methods = [IMPLICIT_AUTH_METHOD_KEY, "token"];
    expect(paths(def)).toEqual(["tools[0].methods[0].key"]);
  });

  it("refuses a per_user method that is podWide or acts as the bot (a person's own key is neither)", () => {
    const podWide = github();
    podWide.tools[0].methods[1].podWide = true;
    expect(paths(podWide)).toEqual(["tools[0].methods[1].podWide"]);
    const bot = github();
    bot.tools[0].methods[1].acts = "bot";
    expect(paths(bot)).toEqual(["tools[0].methods[1].acts"]);
    // The same flags without per_user stay valid: a pod-wide key acting as the bot.
    const app = github();
    Object.assign(app.tools[0].methods[1], { podWide: true, acts: "bot" });
    delete app.tools[0].methods[1].authBinding;
    expect(paths(app)).toEqual([]);
  });

  it("refuses a method config that is not an object", () => {
    const def = github();
    def.tools[0].methods[0].config = "github";
    expect(paths(def)).toEqual(["tools[0].methods[0].config"]);
    def.tools[0].methods[0].config = { providerConfigKey: "github" };
    expect(paths(def)).toEqual([]);
  });

  it("checks each method's credential by the same rule as a tool's", () => {
    const def = github();
    def.tools[0].methods[0].authBinding = "per_user"; // nango:// bound per user
    def.tools[0].methods[1].credentialRef = "githubTokn"; // no such vault[] entry
    const problems = capabilityAuthProblems(def);
    expect(problems.map((p) => p.path)).toEqual([
      "tools[0].methods[0].authBinding",
      // per_user on the method that acts as the bot: a person's key acts as them.
      "tools[0].methods[0].acts",
      "tools[0].methods[1].credentialRef",
    ]);
    expect(problems[2]!.message).toMatch(
      /^Tool "github" method "token": credentialRef "githubTokn" matches no vault\[\] entry/
    );
  });

  it("refuses a preference naming an unknown key, and a preference on a tool without methods[]", () => {
    const def = github();
    def.tools[0].preference = ["own_app", "token"];
    def.tools.push({ name: "plain", preference: ["a"] });
    const problems = capabilityAuthProblems(def);
    expect(problems.map((p) => p.path)).toEqual([
      "tools[0].preference",
      "tools[1].preference",
    ]);
    expect(problems[0]!.message).toContain('"own_app"');
  });
});

describe("toolAuthMethods", () => {
  it("a plain tool is ONE implicit method built from its own credential", () => {
    expect(
      toolAuthMethods({
        credentialRef: "apiKeySecret",
        authBinding: "per_user",
      })
    ).toEqual([
      {
        key: IMPLICIT_AUTH_METHOD_KEY,
        implicit: true,
        label: null,
        credentialRef: "apiKeySecret",
        binding: "per_user",
        scopes: [],
        acts: null,
        gives: [],
        podWide: false,
        config: null,
      },
    ]);
  });

  it("carries a method's own config (laid over the tool's at install)", () => {
    const t = github().tools[0];
    t.methods[0].config = { providerConfigKey: "github" };
    expect(toolAuthMethods(t).map((m) => m.config)).toEqual([
      { providerConfigKey: "github" },
      null,
    ]);
  });

  it("orders methods by preference, then declaration (rules out 'declaration order wins')", () => {
    const t = github().tools[0];
    t.preference = ["token"];
    expect(toolAuthMethods(t).map((m) => m.key)).toEqual([
      "token",
      "synap_app",
    ]);
  });
});

describe("deriveCapabilityAuth: several ways to connect", () => {
  it("answers with the PREFERRED method and lists every method with the verbs it unlocks", () => {
    const auth = deriveCapabilityAuth(github());
    expect(auth).toMatchObject({
      required: true,
      kind: "provider",
      provider: "github",
      binding: "static",
    });
    expect(auth.methods).toEqual([
      {
        required: true,
        kind: "provider",
        provider: "github",
        binding: "static",
        scopes: ["contents:write", "pull_requests:write"],
        key: "synap_app",
        label: "Synap's GitHub App",
        tool: "github",
        acts: "bot",
        gives: ["events"],
        podWide: false,
        verbs: ["github_pr_checks", "github_pr_get"],
      },
      {
        required: true,
        kind: "vault",
        binding: "per_user",
        scopes: [],
        key: "token",
        label: "A personal access token",
        tool: "github",
        acts: "person",
        gives: [],
        podWide: false,
        verbs: ["github_pr_checks", "github_list_org_hooks", "github_pr_get"],
      },
    ]);
  });

  it("the preference decides kind, not 'an OAuth provider always wins' (that holds across tools, not within one)", () => {
    const def = github();
    def.tools[0].preference = ["token", "synap_app"];
    expect(deriveCapabilityAuth(def)).toMatchObject({
      kind: "vault",
      binding: "per_user",
    });
  });

  it("a capability with no methods[] answers exactly as before (no `methods` key)", () => {
    expect(
      deriveCapabilityAuth({
        vault: VAULT,
        tools: [{ credentialRef: "apiKeySecret" }],
      })
    ).toEqual({ required: true, kind: "vault", binding: "static", scopes: [] });
  });
});

describe("deriveCapabilityAuth: code-host://github", () => {
  it("is a connection to make (provider github), not 'nothing needed'", () => {
    expect(
      deriveCapabilityAuth({
        tools: [{ name: "github", credentialRef: "code-host://github" }],
      })
    ).toMatchObject({ required: true, kind: "provider", provider: "github" });
  });

  it("an OAuth provider ref still wins over it (precedence unchanged)", () => {
    expect(
      deriveCapabilityAuth({
        tools: [
          { name: "a", credentialRef: "code-host://github" },
          { name: "b", credentialRef: "nango://slack" },
        ],
      })
    ).toMatchObject({ kind: "provider", provider: "slack" });
  });
});

/** "fixed": the tool's own key, always (founder, 31 Dec 2026). */
describe("a tool that always uses the company account", () => {
  const vault = [{ ref: "companyKey" }];

  it("is a valid binding on a tool with one vault key", () => {
    expect(
      capabilityAuthProblems({
        vault,
        tools: [
          { name: "bank", credentialRef: "companyKey", authBinding: "fixed" },
        ],
      })
    ).toEqual([]);
  });

  it("is refused where there is no key of the tool's own to keep", () => {
    const [problem, ...rest] = capabilityAuthProblems({
      tools: [
        { name: "bank", credentialRef: "nango://bank", authBinding: "fixed" },
      ],
    });
    expect(rest).toEqual([]);
    expect(problem!.path).toBe("tools[0].authBinding");
    expect(problem!.message).toContain(
      "keeps every call on the tool's own vault key"
    );
  });

  it("is refused on one of several ways to connect", () => {
    const def = github();
    Object.assign(def.tools[0]!.methods[1]!, { authBinding: "fixed" });
    const [problem, ...rest] = capabilityAuthProblems(def);
    expect(rest).toEqual([]);
    expect(problem!.path).toBe("tools[0].methods[1].authBinding");
    expect(problem!.message).toContain(
      "not for one of several ways to connect"
    );
  });

  it("runs with the tool's own credential, as the default does; a looked-up or unknown one does not", () => {
    expect(
      [undefined, null, "static", "fixed"].map((b) => usesToolCredential(b))
    ).toEqual([true, true, true, true]);
    expect(
      ["per_user", "per_agent", "per_entity", "team"].map((b) =>
        usesToolCredential(b)
      )
    ).toEqual([false, false, false, false]);
  });
});
