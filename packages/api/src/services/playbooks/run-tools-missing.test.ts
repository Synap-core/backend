/**
 * A run on the pod's AI whose tools lack what a step declares never starts
 * (founder, 10 Nov 2026). Pure rules over an injected registry read; the doors
 * that call it are driven for real in
 * `routers/playbooks.run-tools-missing.pglite.test.ts`.
 */
import { describe, it, expect } from "vitest";
import {
  findRunToolsMissing,
  offeredNotAllowedSentence,
  refuseRunMissingTools,
  runToolsSaveWarnings,
  type RunToolsPlaybook,
} from "./run-tools-missing.js";
import { SYNAP_CORE_DEFINITION } from "../capabilities/ensure-synap-core.js";

const registry = {
  index: new Map([
    ["search_web", [{ verbId: "web.search", verbKind: "read" }]],
    ["send_message", []],
  ]) as never,
  capabilities: [
    { id: "cap-gh", name: "github", verbs: [{ id: "github.pr_checks" }] },
  ],
};
const deps = { readRegistry: async () => registry };
const failing = {
  readRegistry: async () => {
    throw new Error("registry down");
  },
};
const lens = { workspaceId: "ws", userId: "u" };

function playbook(
  tools: string[],
  stageTools: string[],
  extra: Partial<RunToolsPlaybook> = {},
  stageExtra: Record<string, unknown> = {}
): RunToolsPlaybook {
  return {
    name: "Read the runs",
    executor: "is-agent",
    tools,
    stages: [
      { key: "read", name: "Read the runs", tools: stageTools, ...stageExtra },
      { key: "done", name: "Done" },
    ],
    ...extra,
  };
}

describe("findRunToolsMissing", () => {
  it("names each step and the tools nothing serves", async () => {
    const r = await findRunToolsMissing(
      {
        playbook: playbook(
          ["fireflies", "send_message", "get_session"],
          ["fireflies", "send_message", "get_session"]
        ),
        ...lens,
      },
      deps
    );
    expect(r).toEqual({
      status: "ok",
      missing: [
        {
          stageKey: "read",
          stageName: "Read the runs",
          missing: ["fireflies", "send_message"],
        },
      ],
    });
  });

  it("finds nothing missing when each entry is a run tool, a served intent or a visible capability", async () => {
    const r = await findRunToolsMissing(
      {
        playbook: playbook(
          ["get_session", "search_web", "github", "github.pr_checks"],
          ["get_session", "search_web", "github", "github.pr_checks"]
        ),
        ...lens,
      },
      deps
    );
    expect(r).toEqual({ status: "ok", missing: [] });
  });

  it("a step entry its playbook does not list is missing (never offered at run time)", async () => {
    const r = await findRunToolsMissing(
      { playbook: playbook(["web_fetch"], ["get_session"]), ...lens },
      deps
    );
    expect(r.status === "ok" && r.missing[0]?.missing).toEqual(["get_session"]);
  });

  it("a one-shot run has no tools: every step entry is missing", async () => {
    const r = await findRunToolsMissing(
      {
        playbook: playbook(["get_session"], ["get_session"], {
          executor: "generate",
        }),
        ...lens,
      },
      deps
    );
    expect(r.status === "ok" && r.missing[0]?.missing).toEqual(["get_session"]);
  });

  it("a step another agent runs is not checked", async () => {
    const r = await findRunToolsMissing(
      {
        playbook: playbook(
          ["fireflies"],
          ["fireflies"],
          {},
          {
            runner: { engine: "claude-code" },
          }
        ),
        ...lens,
      },
      deps
    );
    expect(r).toEqual({ status: "ok", missing: [] });
  });

  it("a failed registry read is unread, not missing", async () => {
    const r = await findRunToolsMissing(
      { playbook: playbook(["fireflies"], ["fireflies"]), ...lens },
      failing
    );
    expect(r).toEqual({ status: "unread" });
  });

  it("reads a run tool's MCP spelling as the run tool (synap_list_playbooks)", async () => {
    const r = await findRunToolsMissing(
      {
        playbook: playbook(
          ["synap_list_playbooks", "synap_get_session"],
          ["synap_list_playbooks", "get_session"]
        ),
        ...lens,
      },
      failing
    );
    expect(r).toEqual({ status: "ok", missing: [] });
  });

  it("a step without its own list declares the playbook's run tools only (D4)", async () => {
    const oneShot = {
      name: "Caption",
      executor: "generate",
      tools: ["web_search", "fireflies"],
      stages: [
        { key: "write", name: "Write" },
        { key: "own", name: "Own", tools: [] },
      ],
    };
    const r = await findRunToolsMissing({ playbook: oneShot, ...lens }, deps);
    expect(r).toEqual({
      status: "ok",
      missing: [
        { stageKey: "write", stageName: "Write", missing: ["web_search"] },
      ],
    });
    expect(
      await findRunToolsMissing(
        { playbook: { ...oneShot, executor: "is-agent" }, ...lens },
        failing
      )
    ).toEqual({ status: "ok", missing: [] });
  });
});

describe("refuseRunMissingTools", () => {
  it("lets a run of an external agent start (it brings its own tools)", async () => {
    await expect(
      refuseRunMissingTools(
        {
          playbook: playbook(["fireflies"], ["fireflies"]),
          ...lens,
          handedToAgent: false,
          executor: "external-agent",
        },
        deps
      )
    ).resolves.toBeUndefined();
  });
});

describe("runToolsSaveWarnings", () => {
  it("warns (never refuses) about a step whose tools a run here cannot use", async () => {
    const w = await runToolsSaveWarnings(
      { playbook: playbook(["fireflies"], ["fireflies"]), ...lens },
      deps
    );
    expect(w).toHaveLength(1);
    expect(w[0]).toMatch(
      /cannot start: its step "Read the runs" needs fireflies/
    );
  });

  it("is empty when every step tool resolves", async () => {
    expect(
      await runToolsSaveWarnings(
        { playbook: playbook(["get_session"], ["get_session"]), ...lens },
        deps
      )
    ).toEqual([]);
  });

  it("says a stageless playbook's declared tools are offered, never allowed", async () => {
    const stageless = playbook(["github.pr_checks"], [], { stages: [] });
    const w = await runToolsSaveWarnings(
      { playbook: stageless, ...lens },
      deps
    );
    expect(w).toHaveLength(1);
    expect(w[0]).toMatch(/has no steps, so a run works on the 6 read tools/);
    expect(w[0]).toMatch(/offered to the run, never allowed by it/);
    expect(w[0]).toContain("github.pr_checks");
  });

  it("says nothing of the kind when it has steps, or declares only run tools", () => {
    expect(
      offeredNotAllowedSentence(
        playbook(["github.pr_checks"], ["github.pr_checks"])
      )
    ).toBeNull();
    expect(
      offeredNotAllowedSentence(playbook(["get_session"], [], { stages: [] }))
    ).toBeNull();
  });

  it("says the check could not run when the registry cannot be read", async () => {
    const w = await runToolsSaveWarnings(
      { playbook: playbook(["fireflies"], ["fireflies"]), ...lens },
      failing
    );
    expect(w[0]).toMatch(/could not be checked/);
  });
});

describe("findRunToolsMissing — a step's need (0426)", () => {
  const needDeps = (provider: string | null) => ({
    readRegistry: async () => ({
      ...registry,
      capabilities: [
        ...registry.capabilities,
        {
          id: "cap-gh",
          name: "GitHub",
          verbs: [
            { id: "github_pr_checks", kind: "read", intent: "fetch_record" },
          ],
        },
      ],
    }),
    readSpaceNeeds: async () =>
      new Map(
        provider === undefined
          ? []
          : [
              [
                "code-host",
                {
                  bindingId: "b",
                  need: "code-host",
                  providerCapabilityId: provider,
                  providerName: "GitHub",
                  setBy: "u",
                  updatedAt: new Date(),
                },
              ],
            ]
      ),
  });

  it("a need the space filled with a provider that serves it is usable", async () => {
    const r = await findRunToolsMissing(
      {
        playbook: playbook(["need:code-host"], ["need:code-host"]),
        ...lens,
      },
      needDeps("cap-gh")
    );
    expect(r).toEqual({ status: "ok", missing: [] });
  });

  it("an unfilled need is missing, with its reason, and the refusal says it", async () => {
    const pb = playbook(["need:payments"], ["need:payments"]);
    const r = await findRunToolsMissing(
      { playbook: pb, ...lens },
      needDeps("cap-gh")
    );
    expect(r).toEqual({
      status: "ok",
      missing: [
        {
          stageKey: "read",
          stageName: "Read the runs",
          missing: ["need:payments"],
          reasons: {
            "need:payments": expect.stringMatching(/not filled in this space/),
          },
        },
      ],
    });
    await expect(
      refuseRunMissingTools(
        { playbook: pb, ...lens, handedToAgent: false, executor: "is-agent" },
        needDeps("cap-gh")
      )
    ).rejects.toThrow(/need:payments \(The need "Payments" is not filled/);
  });

  it("a removed provider is missing too", async () => {
    const r = await findRunToolsMissing(
      { playbook: playbook(["need:code-host"], ["need:code-host"]), ...lens },
      needDeps(null)
    );
    expect(
      r.status === "ok" && r.missing[0]?.reasons?.["need:code-host"]
    ).toMatch(/was removed/);
  });
});

/**
 * Pod health W2 lane G (finding 4cf42221): the playbook "Analyze pod health"
 * named `synap_diagnose`, which a run on the pod's AI cannot use. Its step
 * names the system verb `pod_health.read_section` instead. The registry here
 * is Synap Core AS SHIPPED (`SYNAP_CORE_DEFINITION`), each skill a verb whose
 * id is the skill name (`buildSkillVerb` in capability-registry.ts; the real
 * reader is driven in builtin-skill-intent-reachability.pglite.test.ts), so a
 * verb missing from the shipped definition fails here.
 */
describe("a step naming pod_health.read_section (Analyze pod health)", () => {
  const core = {
    index: new Map() as never,
    capabilities: [
      {
        id: "cap-synap-core",
        name: SYNAP_CORE_DEFINITION.name,
        verbs: [],
      },
      ...SYNAP_CORE_DEFINITION.skills.map((s) => ({
        id: `skill-${s.name}`,
        name: s.name,
        verbs: [{ id: s.name }],
      })),
    ],
  };
  const coreDeps = { readRegistry: async () => core };
  const analyze = (tool: string): RunToolsPlaybook => ({
    name: "Analyze pod health",
    executor: "is-agent",
    tools: ["get_session", tool],
    stages: [
      { key: "read", name: "Read the marks", tools: [tool] },
      { key: "done", name: "Done" },
    ],
  });

  it("passes the run-start check: Synap Core serves the verb", async () => {
    const r = await findRunToolsMissing(
      { playbook: analyze("pod_health.read_section"), ...lens },
      coreDeps
    );
    expect(r).toEqual({ status: "ok", missing: [] });
    await expect(
      refuseRunMissingTools(
        {
          playbook: analyze("pod_health.read_section"),
          ...lens,
          handedToAgent: false,
          executor: "is-agent",
        },
        coreDeps
      )
    ).resolves.toBeUndefined();
  });

  it("CONTROL: the same step naming synap_diagnose is refused, as lane D saw", async () => {
    await expect(
      refuseRunMissingTools(
        {
          playbook: analyze("synap_diagnose"),
          ...lens,
          handedToAgent: false,
          executor: "is-agent",
        },
        coreDeps
      )
    ).rejects.toThrow(
      /A run of "Analyze pod health" on this pod's AI cannot start: its step "Read the marks" needs synap_diagnose/
    );
  });
});
