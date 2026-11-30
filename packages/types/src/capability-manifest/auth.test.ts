/**
 * The ONE auth rule of a capability definition: which credentialRefs are
 * valid (`capabilityAuthProblems`) and what the capability needs connected
 * (`deriveCapabilityAuth`). Rows are chosen where a plausible wrong rule
 * disagrees with the right one; each says which rule it rules out.
 */
import { describe, expect, it } from "vitest";
import {
  CREDENTIAL_REF_SCHEMES,
  capabilityAuthProblems,
  deriveCapabilityAuth,
  parseCredentialRef,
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

  it("knows exactly the runtime's three schemes", () => {
    // The runtime table is typed over this list (external-dispatch.ts), so a
    // change here is a change there; this pins the list the docs teach.
    expect([...CREDENTIAL_REF_SCHEMES]).toEqual(["nango", "vault", "mcp"]);
  });
});
