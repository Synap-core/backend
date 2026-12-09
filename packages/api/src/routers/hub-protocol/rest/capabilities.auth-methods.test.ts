import { describe, expect, it } from "vitest";
import { CapabilityDefinitionSchema } from "./capabilities.js";

/**
 * Several ways to connect (design 26e884d9, slice M1) must SURVIVE the Hub's
 * inline apply door (`POST /capabilities/apply`). `z.object` strips unknown
 * keys without an error, so before M1 a tool's `methods` / `preference` and a
 * verb's `methods` parsed "successfully" and vanished: the tool then reached
 * the installer with no credential at all, and the verb with no restriction.
 * Each case asserts the VALUE ARRIVES in the parsed output.
 */
const definition = {
  key: "github",
  name: "GitHub",
  vault: [{ ref: "githubToken", name: "GitHub token", value: "{{token}}" }],
  tools: [
    {
      name: "github",
      kind: "provider",
      methods: [
        {
          key: "synap_app",
          label: "Synap's GitHub App",
          credentialRef: "nango://github",
          acts: "bot",
          gives: ["events"],
          config: { providerConfigKey: "github" },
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
    {
      name: "github_list_org_hooks",
      kind: "declarative",
      providerSpec: { tool: "github" },
      methods: ["token"],
    },
  ],
};

describe("Hub inline apply keeps the ways to connect", () => {
  it("a tool's methods and preference, and a verb's methods, arrive whole", () => {
    const parsed = CapabilityDefinitionSchema.parse(definition);
    expect(parsed.tools[0]!.methods).toEqual(definition.tools[0]!.methods);
    expect(parsed.tools[0]!.preference).toEqual(["synap_app", "token"]);
    expect(parsed.skills[0]!.methods).toEqual(["token"]);
  });

  it("a malformed method is left to the installer's rule, which names every problem at once", () => {
    const parsed = CapabilityDefinitionSchema.safeParse({
      ...definition,
      tools: [
        {
          ...definition.tools[0],
          methods: [{ key: "Own App", acts: "robot" }],
        },
      ],
    });
    expect(parsed.success).toBe(true);
  });
});
