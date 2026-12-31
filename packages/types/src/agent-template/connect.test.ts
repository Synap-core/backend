/**
 * `connect` and `mark` on the agent template spec, and `resolveConnect`:
 * every rule of the schema has a row that ONLY that rule refuses (one issue,
 * its sentence), and the resolver is held on the inputs that tell its states
 * apart (cloudLinked null vs false vs true, per address; the cli method;
 * connect absent).
 *
 * Cannot see: what the catalog publishes (its own lane) or what a client
 * draws from the result.
 */
import { describe, expect, it } from "vitest";
import {
  AGENT_SPEC_KEYS,
  agentSpecSchema,
  parseAgentTemplateSpec,
  type AgentTemplateConnect,
} from "./index.js";
import { MANAGED_MCP_URL, resolveConnect } from "./connect.js";

/** A template that says nothing of mark or connect (the official ones do). */
const GENERIC: Record<string, unknown> = {
  harness: "generic",
  worker: false,
  tried: false,
  practices: { skills: ["synap"] },
};
const CHECKED = "2026-12-20";

const DEEPLINK: AgentTemplateConnect = {
  needsComputer: false,
  address: "managed",
  method: "deeplink",
  deeplink: "cursor://install?name={name}&url={mcpUrl}&config={configBase64}",
  checked: CHECKED,
};
const COMMAND: AgentTemplateConnect = {
  needsComputer: true,
  address: "both",
  method: "command",
  command: "claude mcp add --transport http {name} {mcpUrl}",
  checked: CHECKED,
};
const STEPS: AgentTemplateConnect = {
  needsComputer: false,
  address: "managed",
  method: "steps",
  steps: ["Open the settings.", "Add {mcpUrl} as {name}."],
  checked: CHECKED,
};
const CLI: AgentTemplateConnect = {
  needsComputer: true,
  address: "pod",
  method: "cli",
  checked: CHECKED,
};

const spec = (connect: unknown, extra: Record<string, unknown> = {}) => ({
  ...GENERIC,
  connect,
  ...extra,
});
const issues = (raw: unknown) => {
  const r = agentSpecSchema.safeParse(raw);
  return r.success
    ? []
    : r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
};

describe("connect: what the schema accepts", () => {
  it.each([
    ["deeplink", DEEPLINK],
    ["command", COMMAND],
    ["steps", STEPS],
    ["cli", CLI],
    [
      "a ranked one with docs",
      { ...COMMAND, rank: 1, docs: "https://x.dev/a" },
    ],
    ["six steps", { ...STEPS, steps: ["a", "b", "c", "d", "e", "f"] }],
  ])("%s", (_, connect) => {
    expect(issues(spec(connect))).toEqual([]);
  });

  it("is optional as a whole, and so is mark", () => {
    expect(issues(GENERIC)).toEqual([]);
    expect(issues(spec(undefined, { mark: "claude" }))).toEqual([]);
  });

  it("is stored as parsed: mark and connect come back, absent ones are null", () => {
    const r = parseAgentTemplateSpec(spec(COMMAND, { mark: "claude" }));
    if (!r.ok) throw new Error(r.reason);
    expect(r.spec.mark).toBe("claude");
    expect(r.spec.connect).toEqual(COMMAND);
    const bare = parseAgentTemplateSpec(GENERIC);
    expect(bare.ok && [bare.spec.mark, bare.spec.connect]).toEqual([
      null,
      null,
    ]);
  });
});

describe("connect: each rule refuses on its own", () => {
  const rows: Array<[string, unknown, RegExp]> = [
    [
      "method deeplink without a deeplink",
      { ...DEEPLINK, deeplink: undefined },
      /^connect\.deeplink: method deeplink needs deeplink$/,
    ],
    [
      "method command without a command",
      { ...COMMAND, command: undefined },
      /^connect\.command: method command needs command$/,
    ],
    [
      "method steps without steps",
      { ...STEPS, steps: undefined },
      /^connect\.steps: method steps needs steps$/,
    ],
    [
      "a command next to method deeplink",
      { ...DEEPLINK, command: "x" },
      /^connect\.command: command is for method command only/,
    ],
    [
      "a deeplink next to method command",
      { ...COMMAND, deeplink: "x://y" },
      /^connect\.deeplink: deeplink is for method deeplink only/,
    ],
    [
      "steps next to method command",
      { ...COMMAND, steps: ["a", "b"] },
      /^connect\.steps: steps is for method steps only/,
    ],
    [
      "a command with method cli (cli carries none)",
      { ...CLI, command: "x" },
      /^connect\.command: command is for method command only/,
    ],
    [
      "one step",
      { ...STEPS, steps: ["Open the settings."] },
      /^connect\.steps: /,
    ],
    [
      "seven steps",
      { ...STEPS, steps: ["a", "b", "c", "d", "e", "f", "g"] },
      /^connect\.steps: /,
    ],
    [
      "a placeholder that is not allowed in a deeplink",
      { ...DEEPLINK, deeplink: "cursor://x?u={mcpUrl}&k={apiKey}" },
      /^connect\.deeplink: .*placeholder \{apiKey\} is not one/,
    ],
    [
      "a deeplink with a script scheme",
      { ...DEEPLINK, deeplink: "JavaScript:alert({name})" },
      /^connect\.deeplink: deeplink must start with an app or https scheme/,
    ],
    [
      "a deeplink with no scheme at all",
      { ...DEEPLINK, deeplink: "install?name={name}" },
      /^connect\.deeplink: deeplink must start with an app or https scheme/,
    ],
    [
      "a placeholder that is not allowed in a command",
      { ...COMMAND, command: "add {name} {podUrl}" },
      /^connect\.command: .*placeholder \{podUrl\} is not one/,
    ],
    [
      "{configBase64} in a command (a deeplink only)",
      { ...COMMAND, command: "add {name} {configBase64}" },
      /^connect\.command: .*placeholder \{configBase64\} is not one/,
    ],
    [
      "{configBase64} in a step (a deeplink only)",
      { ...STEPS, steps: ["Open it.", "Paste {configBase64}."] },
      /^connect\.steps\.1: .*placeholder \{configBase64\} is not one/,
    ],
    [
      "a placeholder that is not allowed in a step",
      { ...STEPS, steps: ["Open it.", "Add {key}."] },
      /^connect\.steps\.1: .*placeholder \{key\} is not one/,
    ],
    [
      "docs over http",
      { ...COMMAND, docs: "http://x.dev/a" },
      /^connect\.docs: docs is an https URL$/,
    ],
    [
      "docs that is not a URL",
      { ...COMMAND, docs: "see the site" },
      /^connect\.docs: docs is an https URL$/,
    ],
    [
      "method cli at address managed",
      { ...CLI, address: "managed" },
      /^connect\.method: method cli .*address is pod or both$/,
    ],
    [
      "a missing checked date",
      { ...COMMAND, checked: undefined },
      /^connect\.checked: /,
    ],
    [
      "a checked date that is not a day",
      { ...COMMAND, checked: "2026-02-30" },
      /^connect\.checked: checked is a real calendar day$/,
    ],
    ["a rank of zero", { ...COMMAND, rank: 0 }, /^connect\.rank: /],
    ["a fractional rank", { ...COMMAND, rank: 1.5 }, /^connect\.rank: /],
    [
      "an unknown address",
      { ...COMMAND, address: "cloud" },
      /^connect\.address: connect\.address is one of managed, pod, both$/,
    ],
    [
      "an unknown method",
      { ...COMMAND, method: "wizard" },
      /^connect\.method: connect\.method is one of deeplink, command, steps, cli$/,
    ],
    [
      "no needsComputer",
      { ...COMMAND, needsComputer: undefined },
      /^connect\.needsComputer: /,
    ],
    ["a key connect does not know", { ...COMMAND, shell: "x" }, /shell/],
  ];

  it.each(rows)("%s", (_, connect, message) => {
    const found = issues(spec(connect));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(message);
  });

  it("a checked date that is not ISO is refused with its sentence first", () => {
    expect(issues(spec({ ...COMMAND, checked: "20/12/2026" }))[0]).toMatch(
      /^connect\.checked: checked is an ISO date \(YYYY-MM-DD\)$/
    );
  });

  it("a mark that is not a kebab-case id is refused, its field named", () => {
    expect(issues(spec(undefined, { mark: "Claude Code" }))).toEqual([
      expect.stringMatching(/^mark: mark must be a kebab-case slug/),
    ]);
  });

  it("the pod's reader names the same field first", () => {
    const r = parseAgentTemplateSpec(spec({ ...CLI, address: "managed" }));
    expect(r.ok).toBe(false);
    expect(!r.ok && r.reason).toMatch(/^connect\.method: /);
  });
});

describe("the new keys are top-level, so an older pod can ignore them", () => {
  it("mark and connect are spec keys", () => {
    expect(AGENT_SPEC_KEYS).toEqual(
      expect.arrayContaining(["mark", "connect"])
    );
  });

  it("a key inside connect is refused whole: why connect is not nested in mcp", () => {
    expect(issues(spec({ ...COMMAND, newer: 1 }))).toHaveLength(1);
    expect(
      issues({
        ...GENERIC,
        mcp: { config: "~/a.json", format: "json", key: "k", connect: COMMAND },
      })
    ).toHaveLength(1);
  });
});

describe("resolveConnect", () => {
  const ctx = (cloudLinked: boolean | null, name?: string) => ({
    cloudLinked,
    podUrl: "https://pod.example",
    ...(name ? { name } : {}),
  });
  const LINKS = [true, false, null] as const;

  it("is the control plane connector address", () => {
    expect(MANAGED_MCP_URL).toBe("https://mcp.synap.live");
  });

  it.each(LINKS)("no connect is none (cloudLinked %s)", (linked) => {
    expect(resolveConnect(undefined, ctx(linked))).toEqual({ state: "none" });
    expect(resolveConnect(null, ctx(linked))).toEqual({ state: "none" });
  });

  describe("address managed", () => {
    it("linked: the method, placeholders filled", () => {
      const r = resolveConnect(DEEPLINK, ctx(true));
      if (r.state !== "method") throw new Error(r.state);
      expect(r).toMatchObject({
        address: "managed",
        mcpUrl: MANAGED_MCP_URL,
        method: "deeplink",
      });
      expect(r.deeplink).toBe(
        `cursor://install?name=synap&url=${encodeURIComponent(MANAGED_MCP_URL)}&config=${encodeURIComponent(
          btoa(JSON.stringify({ url: MANAGED_MCP_URL }))
        )}`
      );
    });
    it("not linked (false) needs the cloud", () => {
      expect(resolveConnect(DEEPLINK, ctx(false))).toEqual({
        state: "needs-cloud",
      });
    });
    it("not measured (null) needs the cloud, it is never read as linked", () => {
      expect(resolveConnect(DEEPLINK, ctx(null))).toEqual({
        state: "needs-cloud",
      });
    });
  });

  describe("address both", () => {
    it("linked: the method", () => {
      expect(resolveConnect(COMMAND, ctx(true)).state).toBe("method");
    });
    it.each([false, null] as const)(
      "cloudLinked %s: the pod door (computer app: cli)",
      (linked) => {
        expect(resolveConnect(COMMAND, ctx(linked))).toEqual({
          state: "pod-door",
          door: "cli",
        });
      }
    );
    it("the pod door is connect for a web or phone app", () => {
      expect(
        resolveConnect({ ...COMMAND, needsComputer: false }, ctx(false))
      ).toEqual({ state: "pod-door", door: "connect" });
    });
  });

  describe("address pod", () => {
    const POD: AgentTemplateConnect = { ...COMMAND, address: "pod" };
    it.each(LINKS)(
      "cloudLinked %s: the pod door, never the method",
      (linked) => {
        expect(resolveConnect(POD, ctx(linked))).toEqual({
          state: "pod-door",
          door: "cli",
        });
        expect(
          resolveConnect({ ...POD, needsComputer: false }, ctx(linked))
        ).toEqual({ state: "pod-door", door: "connect" });
      }
    );
  });

  describe("method cli", () => {
    it.each(LINKS)("always the pod door (cloudLinked %s)", (linked) => {
      expect(resolveConnect(CLI, ctx(linked))).toEqual({
        state: "pod-door",
        door: "cli",
      });
      expect(resolveConnect({ ...CLI, address: "both" }, ctx(linked))).toEqual({
        state: "pod-door",
        door: "cli",
      });
    });
  });

  describe("what a method state carries", () => {
    it("a command: only the command, with {mcpUrl} and {name} filled", () => {
      expect(resolveConnect(COMMAND, ctx(true, "acme"))).toEqual({
        state: "method",
        address: "managed",
        mcpUrl: MANAGED_MCP_URL,
        method: "command",
        command: `claude mcp add --transport http acme ${MANAGED_MCP_URL}`,
      });
    });
    it("a deeplink is URL-encoded: ':' and '/' of the url, a custom name, and the base64", () => {
      const r = resolveConnect(
        {
          ...DEEPLINK,
          deeplink: "goose://x?url={mcpUrl}&name={name}&c={configBase64}",
        },
        ctx(true, "my agent/1")
      );
      if (r.state !== "method") throw new Error(r.state);
      expect(r.deeplink).toContain("url=https%3A%2F%2Fmcp.synap.live&");
      expect(r.deeplink).toContain("name=my%20agent%2F1&");
      expect(r.deeplink).not.toContain("https://");
      expect(r.deeplink).toMatch(/c=[A-Za-z0-9%]+$/);
      expect(r.deeplink).not.toMatch(/c=[^&]*[=/+]/);
    });
    it("a command and a step are RAW: the same url and name are not encoded", () => {
      const c = resolveConnect(COMMAND, ctx(true, "my agent/1"));
      if (c.state !== "method") throw new Error(c.state);
      expect(c.command).toBe(
        `claude mcp add --transport http my agent/1 ${MANAGED_MCP_URL}`
      );
      const s = resolveConnect(STEPS, ctx(true, "my agent/1"));
      if (s.state !== "method") throw new Error(s.state);
      expect(s.steps![1]).toBe(`Add ${MANAGED_MCP_URL} as my agent/1.`);
    });
    it("steps: every step filled, the list kept", () => {
      expect(resolveConnect(STEPS, ctx(true))).toEqual({
        state: "method",
        address: "managed",
        mcpUrl: MANAGED_MCP_URL,
        method: "steps",
        steps: ["Open the settings.", `Add ${MANAGED_MCP_URL} as synap.`],
      });
    });
    it("{configBase64} is the base64 of the JSON of the url", () => {
      const r = resolveConnect(
        { ...DEEPLINK, deeplink: "x://add?c={configBase64}" },
        ctx(true)
      );
      if (r.state !== "method") throw new Error(r.state);
      const encoded = r.deeplink!.slice("x://add?c=".length);
      expect(JSON.parse(atob(decodeURIComponent(encoded)))).toEqual({
        url: MANAGED_MCP_URL,
      });
    });
  });
});
