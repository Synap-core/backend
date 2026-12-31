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
  AGENT_HOME_VARIABLES,
  AGENT_SPEC_KEYS,
  AGENT_TEMPLATE_SLUG,
  MCP_ENTRY_SHAPES,
  MCP_ENV_VARIABLES,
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

/**
 * Claude Code and Codex with their MCP server in the agent's own program home
 * (finding 6051affe, plan d8d386c6 item 4), as the catalog will publish them.
 */
const CLAUDE_IN_AGENT_HOME = {
  ...CLAUDE,
  home: { env: "CLAUDE_CONFIG_DIR" },
  mcp: {
    config: "{agentHome}/.claude.json",
    format: "json",
    key: "mcpServers",
    entry: "http-url-headers",
  },
};
const CODEX_IN_AGENT_HOME = {
  ...OFFICIAL["codex"]!,
  home: { env: "CODEX_HOME" },
  mcp: {
    config: "{agentHome}/config.toml",
    format: "toml",
    key: "mcp_servers",
    entry: "url-env-headers",
  },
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
    const r = parseAgentTemplateSpec({
      harness: "generic",
      worker: false,
      tried: false,
      practices: { skills: ["synap"] },
    });
    if (!r.ok) throw new Error(r.reason);
    expect(r.spec).toEqual({
      harness: "generic",
      aliases: [],
      worker: false,
      tried: false,
      detect: null,
      installPackage: null,
      wake: null,
      practices: { skills: ["synap"] },
      mcp: null,
      home: null,
      toolProfile: null,
      toolGroups: [],
      accepts: null,
      run: null,
      requires: null,
      timeoutSeconds: null,
      launch: null,
      reopen: null,
      doors: null,
      mark: null,
      connect: null,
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
    [
      "an unknown mcp entry shape",
      { ...FULL, mcp: { ...FULL.mcp, entry: "url-bearer" } },
      /^mcp\.entry: mcp\.entry is one of url-headers, http-url-headers, url-http-headers, url-env-headers$/,
    ],
    [
      "an unknown mcp format",
      { ...FULL, mcp: { ...FULL.mcp, format: "ini" } },
      /^mcp\.format: mcp\.format is one of yaml, json, toml$/,
    ],
    [
      "an mcp config in the agent's home with no home declared",
      { ...CODEX_IN_AGENT_HOME, home: undefined },
      /^mcp\.config: config under \{agentHome\}\/ needs home/,
    ],
    [
      "an mcp config that climbs out of the agent's home",
      {
        ...CODEX_IN_AGENT_HOME,
        mcp: {
          ...CODEX_IN_AGENT_HOME.mcp,
          config: "{agentHome}/../.codex/config.toml",
        },
      },
      /^mcp\.config: config stays under its home, without \.\./,
    ],
    [
      "an mcp config that is the agent's home itself",
      {
        ...CODEX_IN_AGENT_HOME,
        mcp: { ...CODEX_IN_AGENT_HOME.mcp, config: "{agentHome}/" },
      },
      /^mcp\.config: config is a file under/,
    ],
    // home.env is set on every command the computer runs for the agent:
    // only a program-home variable, never one that changes how any program
    // or the loader runs, nor one the worker sets (review of #1861, S2).
    ...[
      "codex home",
      "PATH",
      "HOME",
      "NODE_OPTIONS",
      "LD_PRELOAD",
      "DYLD_INSERT_LIBRARIES",
      MCP_ENV_VARIABLES.key,
      "ANTHROPIC_API_KEY",
    ].map((env): [string, unknown, RegExp] => [
      `a home variable outside the list: ${env}`,
      { ...CODEX_IN_AGENT_HOME, home: { env } },
      /^home\.env: home\.env is one of CLAUDE_CONFIG_DIR, CODEX_HOME$/,
    ]),
    [
      "a home that names a folder (the computer picks it)",
      {
        ...CODEX_IN_AGENT_HOME,
        home: { env: "CODEX_HOME", path: "~/.codex-agent" },
      },
      /^home: Unrecognized key/,
    ],
    [
      "with home, an mcp config in the person's own home (the agent's key beside the person's)",
      {
        ...CODEX_IN_AGENT_HOME,
        mcp: {
          ...CODEX_IN_AGENT_HOME.mcp,
          config: "~/.codex/config.toml",
          entry: "url-http-headers",
        },
      },
      /^mcp\.config: with home, config is under \{agentHome\}\/: never a file of the person's own home/,
    ],
    // An absolute rest after the home: a computer joining it would leave
    // the home (review of #1861, S4).
    ...(
      [
        ["~//etc/x.json", FULL],
        ["~/\\Windows\\x.json", FULL],
        ["~/C:/x.json", FULL],
        ["{agentHome}//etc/config.toml", CODEX_IN_AGENT_HOME],
        ["{agentHome}/\\config.toml", CODEX_IN_AGENT_HOME],
        ["{agentHome}/d:config.toml", CODEX_IN_AGENT_HOME],
      ] as const
    ).map(([config, base]): [string, unknown, RegExp] => [
      `an mcp config whose rest after its home is absolute: ${config}`,
      { ...base, mcp: { ...base.mcp, config } },
      /^mcp\.config: config stays under its home: the rest after it is not an absolute path/,
    ]),
    [
      "an isolate argument with a placeholder",
      {
        ...FULL,
        run: { ...FULL.run, isolateArgs: ["--setting-sources", "{mcpConfig}"] },
      },
      /^run\.isolateArgs\.1: run\.isolateArgs are fixed arguments/,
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

describe("MCP entry shapes and the agent's program home (finding 6051affe)", () => {
  it("lists one word per real program shape, the Hermes word first (stored rows keep reading)", () => {
    expect(MCP_ENTRY_SHAPES).toEqual([
      "url-headers",
      "http-url-headers",
      "url-http-headers",
      "url-env-headers",
    ]);
  });

  it("Claude Code: { type: http, url, headers } in a json file under CLAUDE_CONFIG_DIR", () => {
    const r = parseAgentTemplateSpec(CLAUDE_IN_AGENT_HOME);
    if (!r.ok) throw new Error(r.reason);
    expect(r.spec.home).toEqual({ env: "CLAUDE_CONFIG_DIR" });
    expect(r.spec.mcp).toEqual(CLAUDE_IN_AGENT_HOME.mcp);
  });

  it("Codex: url + env headers in a toml file under CODEX_HOME", () => {
    const r = parseAgentTemplateSpec(CODEX_IN_AGENT_HOME);
    if (!r.ok) throw new Error(r.reason);
    expect(r.spec.home).toEqual({ env: "CODEX_HOME" });
    expect(r.spec.mcp).toEqual(CODEX_IN_AGENT_HOME.mcp);
  });

  it("home is one of the program-home variables, THE list", () => {
    expect(AGENT_HOME_VARIABLES).toEqual(["CLAUDE_CONFIG_DIR", "CODEX_HOME"]);
  });

  it("url-env-headers: the variable names a computer sets, frozen (files on disk name them)", () => {
    expect(MCP_ENV_VARIABLES).toEqual({
      key: "SYNAP_MCP_KEY",
      headers: {
        "X-Synap-Session": "SYNAP_MCP_SESSION",
        "X-Synap-Process": "SYNAP_MCP_PROCESS",
        "X-Synap-Runner": "SYNAP_MCP_RUNNER",
      },
    });
    // None of them may be a template's home variable.
    const names: string[] = [
      MCP_ENV_VARIABLES.key,
      ...Object.values(MCP_ENV_VARIABLES.headers),
    ];
    for (const env of names)
      expect(
        parseAgentTemplateSpec({ ...CODEX_IN_AGENT_HOME, home: { env } }).ok
      ).toBe(false);
  });

  it("an mcp path that only looks absolute in its file name stays allowed", () => {
    const r = parseAgentTemplateSpec({
      ...CODEX_IN_AGENT_HOME,
      mcp: { ...CODEX_IN_AGENT_HOME.mcp, config: "{agentHome}/sub/C:x.toml" },
    });
    expect(r.ok).toBe(true);
  });

  it("run.isolateArgs is kept, and a change of it is a change of what a computer runs", async () => {
    const run = {
      ...FULL.run,
      isolateArgs: ["--setting-sources", "user"],
    };
    const r = parseAgentTemplateSpec({ ...FULL, run });
    if (!r.ok) throw new Error(r.reason);
    expect(r.spec.run?.isolateArgs).toEqual(["--setting-sources", "user"]);
    expect(await templateRunHash({ wake: r.spec.wake, run })).not.toBe(
      await templateRunHash({ wake: r.spec.wake, run: FULL.run as never })
    );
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

  it("mark and connect are top-level keys an older pod drops: stripped, the template is still a valid one", () => {
    const withNew = {
      ...FULL,
      mark: "claude",
      connect: {
        needsComputer: true,
        address: "pod",
        method: "cli",
        checked: "2026-12-20",
      },
    };
    const olderKeys = new Set<string>(
      AGENT_SPEC_KEYS.filter((k) => k !== "mark" && k !== "connect")
    );
    const asOlderPodReads = Object.fromEntries(
      Object.entries(withNew).filter(([k]) => olderKeys.has(k))
    );
    // FULL itself, less the two keys an older pod does not know.
    expect(asOlderPodReads).toEqual(
      Object.fromEntries(
        Object.entries(FULL).filter(([k]) => k !== "mark" && k !== "connect")
      )
    );
    const r = agentSpecSchema.safeParse(asOlderPodReads);
    expect(r.success).toBe(true);
    // This pod keeps them and drops nothing.
    const mine = parseAgentTemplateSpec(withNew);
    expect(mine.ok && mine.ignoredKeys).toEqual([]);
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

  it("covers home only when set: a template without home keeps the mark it had (review of #1861, S1)", async () => {
    // The mark of no wake and no run, as every pod computed it before home:
    // sha256 of '{"run":null,"wake":null}'.
    const before =
      "83d2179721aec9c92c082f842b25407aa02775c62d77b20bede7f288ad962dda";
    expect(await templateRunHash({ wake: null, run: null })).toBe(before);
    expect(await templateRunHash({ wake: null, run: null, home: null })).toBe(
      before
    );
    const a = await templateRunHash({ wake, run });
    expect(await templateRunHash({ wake, run, home: null })).toBe(a);
    expect(await templateRunHash({ wake, run, home: undefined })).toBe(a);
  });

  it("changes when the home changes: another sign-in and config is another run", async () => {
    const none = await templateRunHash({ wake, run });
    const claude = await templateRunHash({
      wake,
      run,
      home: { env: "CLAUDE_CONFIG_DIR" },
    });
    const codex = await templateRunHash({
      wake,
      run,
      home: { env: "CODEX_HOME" },
    });
    expect(new Set([none, claude, codex]).size).toBe(3);
  });
});
