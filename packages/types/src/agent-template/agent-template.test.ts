/**
 * The agent template leaf: every OFFICIAL template the catalog publishes
 * parses (the `spec` of each `synap-app` `agents/*.agent.yaml`, copied with
 * its commit in `official-agents.ts`), the fields
 * a computer needs are kept in the stored shape, and each way a template can
 * be wrong is refused with its field named.
 *
 * Cannot see: a catalog template added after the fixture was copied (the
 * catalog's own parity check is round 2), and what a computer does with
 * these fields.
 */
import { describe, expect, it } from "vitest";
import {
  AGENT_TEMPLATE_SLUG,
  agentSpecSchema,
  parseAgentTemplateSpec,
  readAgentAccepts,
  templateRunHash,
} from "./index.js";
import { OFFICIAL_AGENT_TEMPLATES } from "./official-agents.js";

const OFFICIAL: Record<string, Record<string, unknown>> = Object.fromEntries(
  OFFICIAL_AGENT_TEMPLATES.map((t) => [t.slug, t.spec])
);

const CLAUDE = OFFICIAL["claude-code"]!;
/** Claude Code with every field the computer reads, as round 2 will publish it. */
const FULL = {
  ...CLAUDE,
  accepts: ["code", "work-folder"],
  run: {
    output: "stream-json",
    verdict: "worker-result-line",
    sessionArgs: ["--session-id", "{sessionId}"],
    resumeArgs: ["--resume", "{resumeId}"],
    mcpArgs: ["--mcp-config", "{mcpConfig}"],
  },
  requires: {
    login: { program: "claude", args: ["auth", "status"], okExit: 0 },
  },
  timeoutSeconds: 10800,
  mcp: { config: "~/.claude.json", format: "json", key: "mcpServers" },
  launch: { program: "claude", modelFlag: "--model" },
  reopen: {
    idPattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
    args: ["--resume", "{id}"],
  },
  doors: ["account", "pod"],
};

const refusal = (raw: unknown): string => {
  const r = parseAgentTemplateSpec(raw);
  if (r.ok) throw new Error("expected a refusal");
  return r.reason;
};

describe("the official catalog parses", () => {
  it("reads the fixture (non-vacuous): 17 templates, Claude Code and Hermes among them", () => {
    expect(Object.keys(OFFICIAL).length).toBeGreaterThanOrEqual(17);
    expect(OFFICIAL["hermes"]).toMatchObject({ mcp: expect.any(Object) });
  });

  it.each(Object.keys(OFFICIAL))("%s", (slug) => {
    const r = parseAgentTemplateSpec(OFFICIAL[slug]);
    expect(r.ok, r.ok ? "" : r.reason).toBe(true);
    if (r.ok) expect(AGENT_TEMPLATE_SLUG.test(r.spec.harness)).toBe(true);
  });

  it("Hermes keeps its mcp block (the hand reader dropped it)", () => {
    const r = parseAgentTemplateSpec(OFFICIAL["hermes"]);
    expect(r.ok && r.spec.mcp).toEqual({
      config: "~/.hermes/config.yaml",
      format: "yaml",
      key: "mcp_servers",
      entry: "url-headers",
    });
  });
});

describe("every field is kept in the stored shape", () => {
  it("a full template comes back field for field", () => {
    const r = parseAgentTemplateSpec(FULL);
    if (!r.ok) throw new Error(r.reason);
    expect(r.spec).toMatchObject({
      accepts: FULL.accepts,
      run: FULL.run,
      requires: FULL.requires,
      timeoutSeconds: 10800,
      mcp: FULL.mcp,
      launch: FULL.launch,
      reopen: FULL.reopen,
      doors: FULL.doors,
      wake: CLAUDE.wake,
    });
  });

  it("an absent field is null (a list the pod always reads is [])", () => {
    const r = parseAgentTemplateSpec(OFFICIAL["generic"]);
    if (!r.ok) throw new Error(r.reason);
    expect(r.spec).toEqual({
      harness: "generic",
      aliases: [],
      worker: false,
      tried: false,
      detect: null,
      wake: null,
      practices: { skills: ["synap"] },
      mcp: null,
      toolProfile: null,
      toolGroups: [],
      accepts: null,
      run: null,
      requires: null,
      timeoutSeconds: null,
      launch: null,
      reopen: null,
      doors: null,
    });
  });
});

describe("each mutation is refused, its field named", () => {
  const cases: Array<[string, unknown, RegExp]> = [
    [
      "an unknown key inside run",
      { ...FULL, run: { ...FULL.run, shell: "x" } },
      /shell/,
    ],
    [
      "a bad accepts value",
      { ...FULL, accepts: ["code", "anything"] },
      /^accepts\.1: accepts is one of code, work-folder(?!,)/,
    ],
    [
      "a wake placeholder not in params",
      {
        ...FULL,
        wake: {
          ...(CLAUDE.wake as object),
          args: ["-p", "{prompt}", "{effort}"],
        },
      },
      /\{effort\} is not declared in wake\.params/,
    ],
    [
      "a wake given as a shell line",
      { ...FULL, wake: "claude -p $PROMPT" },
      /never a shell line/,
    ],
    [
      "a program with a path",
      { ...FULL, launch: { program: "/usr/bin/claude" } },
      /bare program name/,
    ],
    [
      "a worker without a wake",
      { ...OFFICIAL["generic"], worker: true },
      /needs a wake/,
    ],
    [
      "a run without a wake",
      { ...OFFICIAL["generic"], run: FULL.run },
      /^run: .*needs a wake/,
    ],
    [
      "a bad run.output",
      { ...FULL, run: { ...FULL.run, output: "xml" } },
      /^run\.output: run\.output is one of stream-json, text/,
    ],
    [
      "a bad run.verdict",
      { ...FULL, run: { ...FULL.run, verdict: "vibes" } },
      /^run\.verdict: /,
    ],
    [
      "a run arg that fills another placeholder",
      {
        ...FULL,
        run: { ...FULL.run, sessionArgs: ["--session-id", "{resumeId}"] },
      },
      /fills only \{sessionId\}/,
    ],
    [
      "a login check with a placeholder",
      {
        ...FULL,
        requires: {
          login: { program: "claude", args: ["{prompt}"], okExit: 0 },
        },
      },
      /fixed command/,
    ],
    [
      "a login check without okExit",
      { ...FULL, requires: { login: { program: "claude", args: [] } } },
      /^requires\.login\.okExit: /,
    ],
    [
      "a timeout that is not a whole number of seconds",
      { ...FULL, timeoutSeconds: 1.5 },
      /^timeoutSeconds: /,
    ],
    ["a timeout of zero", { ...FULL, timeoutSeconds: 0 }, /^timeoutSeconds: /],
    [
      "a reopen pattern that is not a regex",
      { ...FULL, reopen: { ...FULL.reopen, idPattern: "([" } },
      /not a valid regex/,
    ],
    [
      "a reopen arg that fills another placeholder",
      { ...FULL, reopen: { ...FULL.reopen, args: ["{prompt}"] } },
      /fills only \{id\}/,
    ],
    [
      "a reopen without a launch",
      { ...FULL, launch: undefined },
      /^reopen: .*needs a launch/,
    ],
    [
      "a model flag that is two words",
      { ...FULL, launch: { program: "claude", modelFlag: "--model opus" } },
      /one flag/,
    ],
    [
      "an unknown door",
      { ...FULL, doors: ["account", "ssh"] },
      /^doors\.1: doors is one of account, pod/,
    ],
    ["no door at all", { ...FULL, doors: [] }, /^doors: /],
    [
      "an mcp config outside the home",
      { ...FULL, mcp: { ...FULL.mcp, config: "/etc/x.json" } },
      /under the person's home/,
    ],
  ];
  it.each(cases)("%s", (_what, raw, reason) => {
    expect(refusal(raw)).toMatch(reason);
  });

  it("the schema itself refuses them too (the reader adds no rule of its own)", () => {
    for (const [, raw] of cases)
      expect(agentSpecSchema.safeParse(raw).success).toBe(false);
    expect(agentSpecSchema.safeParse(FULL).success).toBe(true);
  });
});

describe('"playbook", the earlier name of work-folder (decision 89041626)', () => {
  it("the catalog's schema refuses it: a new definition writes work-folder", () => {
    expect(
      agentSpecSchema.safeParse({ ...FULL, accepts: ["playbook"] }).success
    ).toBe(false);
  });

  it("the pod reads a stored or installed one as work-folder, deduped, so updates of the template keep passing", () => {
    const r = parseAgentTemplateSpec({
      ...FULL,
      accepts: ["playbook", "work-folder", "code"],
    });
    if (!r.ok) throw new Error(r.reason);
    expect(r.spec.accepts).toEqual(["work-folder", "code"]);
    expect(readAgentAccepts(["playbook"])).toEqual(["work-folder"]);
    // Not a list: returned as it is (absent stays absent).
    expect(readAgentAccepts(null)).toBeNull();
    // Any other word is still refused.
    expect(refusal({ ...FULL, accepts: ["playbooks"] })).toMatch(
      /^accepts\.0: accepts is one of code, work-folder(?!,)/
    );
  });
});

describe("forward compatibility: a field a newer catalog adds", () => {
  const NEWER = { ...FULL, sandbox: { network: false }, zeta: 1 };

  it("the pod's reader drops an unknown TOP-level key, names it, and keeps the rest", () => {
    const r = parseAgentTemplateSpec(NEWER);
    if (!r.ok) throw new Error(r.reason);
    expect(r.ignoredKeys).toEqual(["sandbox", "zeta"]);
    expect(r.spec).not.toHaveProperty("sandbox");
    expect(r.spec.run).toEqual(FULL.run);
    // Nothing to drop: an empty list, never undefined.
    const plain = parseAgentTemplateSpec(FULL);
    expect(plain.ok && plain.ignoredKeys).toEqual([]);
  });

  it("the catalog's rule stays strict: the same key is refused by agentSpecSchema", () => {
    const r = agentSpecSchema.safeParse(NEWER);
    expect(r.success).toBe(false);
    expect(JSON.stringify(r.error?.issues)).toMatch(/sandbox/);
  });

  it("an unknown key INSIDE a known block is still refused by the pod's reader", () => {
    expect(refusal({ ...FULL, run: { ...FULL.run, shell: "x" } })).toMatch(
      /^run: .*shell/
    );
    expect(
      refusal({ ...FULL, wake: { ...(CLAUDE.wake as object), cwd: "/" } })
    ).toMatch(/^wake: .*cwd/);
  });
});

describe("templateRunHash: the mark of what a computer runs", () => {
  const spec = parseAgentTemplateSpec(FULL);
  if (!spec.ok) throw new Error(spec.reason);
  const { wake, run } = spec.spec;

  it("is a hex SHA-256, the same for the same wake and run whatever the key order", async () => {
    const a = await templateRunHash({ wake, run });
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    const reordered = {
      wake: Object.fromEntries(Object.entries(wake!).reverse()),
      run: Object.fromEntries(Object.entries(run!).reverse()),
    } as unknown as Parameters<typeof templateRunHash>[0];
    expect(await templateRunHash(reordered)).toBe(a);
  });

  it("changes when the wake or the run changes, and only then", async () => {
    const a = await templateRunHash({ wake, run });
    expect(
      await templateRunHash({
        wake: { ...wake!, args: [...wake!.args, "--x"] },
        run,
      })
    ).not.toBe(a);
    expect(
      await templateRunHash({
        wake,
        run: { ...run!, mcpArgs: ["--mcp", "{mcpConfig}"] },
      })
    ).not.toBe(a);
    expect(await templateRunHash({ wake, run: null })).not.toBe(a);
    // Other fields are not part of the mark.
    const other = { ...spec.spec, timeoutSeconds: 60, accepts: null };
    expect(await templateRunHash(other)).toBe(a);
  });
});
