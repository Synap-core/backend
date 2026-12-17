import { describe, it, expect, vi } from "vitest";
/**
 * What a playbook needs (plan D, PR1): `needsOf` derives it from the
 * playbook's `tools`, its stages' `tools` and its `grants` links, in the run's
 * own order, pinned to VERB IDS; `diffNeeds` says what an edit adds and
 * removes. Both pure and deterministic.
 */
vi.mock("@synap-core/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap-core/core")>()),
  createLogger: () => ({ warn: () => {}, error: () => {}, info: () => {} }),
}));

const { needsOf, diffNeeds } = await import("./needs-manifest.js");
const { resolveRunToolProfile, splitDeclaredTools } =
  await import("./run-tool-profile.js");
const { LONG_RUN_FLOOR, SHORT_RUN_FLOOR } = await import("@synap/playbooks");

type Ctx = Parameters<typeof needsOf>[1];
type Registry = Ctx["registry"];
type Match =
  Registry["index"] extends ReadonlyMap<string, readonly (infer M)[]>
    ? M
    : never;
type Bindings = Ctx["needBindings"];

const verb = (intent: string, verbId: string, verbKind = "action"): Match =>
  ({
    intent,
    verbId,
    verbLabel: verbId,
    verbKind,
    runPosture: "auto",
    enabled: true,
    backingSkillExecutable: true,
    sourceKind: "tool",
    capabilityId: `cap-${verbId}`,
    capabilityName: verbId,
  }) as Match;

const index = new Map<string, Match[]>([
  ["publish_post", [verb("publish_post", "postiz_schedule_post")]],
  ["send_message", [verb("send_message", "gmail_send")]],
  [
    "search_external",
    [
      verb("search_external", "exa_search", "read"),
      verb("search_external", "exa_index"),
    ],
  ],
]);

const capabilities: Registry["capabilities"] = [
  {
    kind: "source-provider",
    id: "tool-fireflies",
    name: "fireflies",
    verbs: [
      { id: "fireflies_import_last_meeting", kind: "action" },
      { id: "fireflies_search", kind: "read" },
    ],
  },
  {
    kind: "skill",
    id: "skill-ibis",
    name: "ibis-decision-analysis",
    verbs: [{ id: "ibis-decision-analysis" }],
  },
  {
    kind: "tool",
    id: "cap-gh",
    name: "GitHub",
    verbs: [
      { id: "github_pr_checks", kind: "read", intent: "fetch_record" },
      { id: "github_merge", kind: "action", intent: "run_external_job" },
    ],
  },
  // Two parts of one capability container `container-crm`.
  {
    kind: "tool",
    id: "tool-crm-read",
    name: "crm-read",
    containerId: "container-crm",
    verbs: [{ id: "crm_find", kind: "read" }],
  },
  {
    kind: "skill",
    id: "skill-crm-write",
    name: "crm-write",
    containerId: "container-crm",
    verbs: [{ id: "crm_upsert", kind: "write" }],
  },
];

const registry: Registry = { index, capabilities };

const codeHostBound: Bindings = new Map([
  [
    "code-host",
    {
      bindingId: "b1",
      need: "code-host",
      providerCapabilityId: "cap-gh",
      providerName: "GitHub",
      setBy: "u-1",
      updatedAt: new Date("2026-12-01T00:00:00Z"),
    },
  ],
]);

const ctx = (over: Partial<Ctx> = {}): Ctx => ({
  registry,
  needBindings: new Map(),
  grants: [],
  ...over,
});

const stage = (key: string, tools?: string[]) => ({
  key,
  ...(tools ? { tools } : {}),
});

describe("needsOf — the declared tools, in the run's own order", () => {
  it("a stageless IS playbook: the short floor plus its run tools; intents, capabilities and verb ids become VERB IDS", () => {
    const m = needsOf(
      {
        executor: "is-agent",
        stages: [],
        tools: [
          "web_search",
          "publish_post",
          "fireflies",
          "ibis-decision-analysis",
          "crm_find",
        ],
      },
      ctx()
    );
    expect(m.permissions).toEqual([...SHORT_RUN_FLOOR, "web_search"].sort());
    expect(m.verbIds).toEqual([
      "crm_find",
      "fireflies_import_last_meeting",
      "fireflies_search",
      "ibis-decision-analysis",
      "postiz_schedule_post",
    ]);
    expect(m.unresolved).toEqual([]);
  });

  it("pins verb ids, never a capability name or an intent slug", () => {
    const m = needsOf(
      { stages: [], tools: ["fireflies", "search_external"] },
      ctx()
    );
    expect(m.verbIds).not.toContain("fireflies");
    expect(m.verbIds).not.toContain("search_external");
    expect(m.verbIds).toEqual([
      "exa_index",
      "exa_search",
      "fireflies_import_last_meeting",
      "fireflies_search",
    ]);
  });

  it("reads a run tool's MCP spelling as its name", () => {
    const m = needsOf({ stages: [], tools: ["synap_web_fetch"] }, ctx());
    expect(m.permissions).toContain("web_fetch");
    expect(m.permissions).not.toContain("synap_web_fetch");
  });

  it("a long playbook (3+ stages) needs the long floor", () => {
    const m = needsOf(
      {
        executor: "is-agent",
        stages: [stage("a"), stage("b"), stage("c")],
        tools: ["remember_fact"],
      },
      ctx()
    );
    expect(m.permissions).toEqual([...LONG_RUN_FLOOR, "remember_fact"].sort());
  });

  it("a stage narrows, never widens: a stage entry its playbook does not list is not a need", () => {
    const m = needsOf(
      {
        stages: [
          stage("draft", ["web_search", "gmail_send", "remember_fact"]),
          stage("send", ["publish_post"]),
          stage("done"),
        ],
        tools: ["web_search", "publish_post"],
      },
      ctx()
    );
    expect(m.permissions).toContain("web_search");
    expect(m.permissions).not.toContain("remember_fact");
    expect(m.verbIds).toEqual(["postiz_schedule_post"]);
  });

  it("a one-shot playbook (executor generate) has no tools, so needs nothing, grants included", () => {
    const m = needsOf(
      { executor: "generate", stages: [], tools: ["web_search", "fireflies"] },
      ctx({ grants: [{ toType: "capability", toId: "container-crm" }] })
    );
    expect(m).toEqual({ permissions: [], verbIds: [], unresolved: [] });
  });

  it("a need ref resolves to the verbs of the provider the space bound", () => {
    const m = needsOf(
      { stages: [], tools: ["need:code-host/fetch_record"] },
      ctx({ needBindings: codeHostBound })
    );
    expect(m.verbIds).toEqual(["github_pr_checks"]);
    expect(m.unresolved).toEqual([]);
  });

  it("an unfilled need or an unserved entry needs nothing and is SAID, never dropped", () => {
    const m = needsOf(
      {
        stages: [],
        tools: [
          "need:payments",
          "find_people",
          "no-such-thing",
          "publish_post",
        ],
      },
      ctx({ needBindings: codeHostBound })
    );
    expect(m.verbIds).toEqual(["postiz_schedule_post"]);
    expect(m.unresolved).toEqual([
      { entry: "find_people", source: "tools", reason: expect.any(String) },
      {
        entry: "need:payments",
        source: "tools",
        reason: expect.stringMatching(/not filled in this space/),
      },
      { entry: "no-such-thing", source: "tools", reason: expect.any(String) },
    ]);
  });

  it("a playbook with no space has no need bindings: every need ref is unresolved", () => {
    const m = needsOf({ stages: [], tools: ["need:code-host"] }, ctx());
    expect(m.verbIds).toEqual([]);
    expect(m.unresolved.map((u) => u.entry)).toEqual(["need:code-host"]);
  });
});

describe("needsOf — the `grants` links", () => {
  it("a container grant needs the verbs of every part of it", () => {
    const m = needsOf(
      { stages: [], tools: [] },
      ctx({ grants: [{ toType: "capability", toId: "container-crm" }] })
    );
    expect(m.verbIds).toEqual(["crm_find", "crm_upsert"]);
  });

  it("a grant of one part (tool, skill) needs that part's verbs only", () => {
    const m = needsOf(
      { stages: [], tools: [] },
      ctx({
        grants: [
          { toType: "tool", toId: "tool-crm-read" },
          { toType: "skill", toId: "skill-ibis" },
        ],
      })
    );
    expect(m.verbIds).toEqual(["crm_find", "ibis-decision-analysis"]);
  });

  it("a grant naming nothing on this pod is unresolved, source grants", () => {
    const m = needsOf(
      { stages: [], tools: [] },
      ctx({ grants: [{ toType: "tool", toId: "tool-gone" }] })
    );
    expect(m.verbIds).toEqual([]);
    expect(m.unresolved).toEqual([
      { entry: "tool:tool-gone", source: "grants", reason: expect.any(String) },
    ]);
  });

  it("a grant and a declared entry that name the same verb need it once", () => {
    const m = needsOf(
      { stages: [], tools: ["crm_find"] },
      ctx({ grants: [{ toType: "tool", toId: "tool-crm-read" }] })
    );
    expect(m.verbIds).toEqual(["crm_find"]);
  });
});

describe("needsOf — deterministic and pure", () => {
  const playbook = {
    executor: "is-agent",
    stages: [
      stage("draft", ["web_search", "fireflies"]),
      stage("send", ["publish_post", "need:code-host"]),
      stage("done"),
    ],
    tools: [
      "web_search",
      "publish_post",
      "fireflies",
      "need:code-host",
      "search_external",
      "no-such-thing",
    ],
  };
  const grants = [
    { toType: "capability", toId: "container-crm" },
    { toType: "skill", toId: "skill-ibis" },
    { toType: "tool", toId: "tool-gone" },
  ];

  it("the same declaration in any order gives the same manifest", () => {
    const a = needsOf(playbook, ctx({ grants, needBindings: codeHostBound }));
    const reversed = needsOf(
      {
        ...playbook,
        stages: [...playbook.stages].reverse(),
        tools: [...playbook.tools].reverse(),
      },
      {
        registry: {
          index: new Map(
            [...index]
              .reverse()
              .map(([k, v]): [string, Match[]] => [k, [...v].reverse()])
          ),
          capabilities: [...capabilities].reverse().map((c) => ({
            ...c,
            verbs: [...(c.verbs ?? [])].reverse(),
          })),
        },
        needBindings: codeHostBound,
        grants: [...grants].reverse(),
      }
    );
    expect(reversed).toEqual(a);
    expect(JSON.stringify(reversed)).toBe(JSON.stringify(a));
  });

  it("every list is sorted and holds each entry once", () => {
    const m = needsOf(
      {
        ...playbook,
        tools: [...playbook.tools, ...playbook.tools, "synap_web_search"],
      },
      ctx({ grants: [...grants, ...grants], needBindings: codeHostBound })
    );
    for (const list of [m.permissions, m.verbIds]) {
      expect(list).toEqual([...new Set(list)].sort());
    }
    const keys = m.unresolved.map((u) => `${u.source}:${u.entry}`);
    expect(keys).toEqual([...new Set(keys)].sort());
  });

  it("does not touch its inputs", () => {
    const copy = structuredClone(playbook);
    const copyGrants = structuredClone(grants);
    const capsBefore = JSON.stringify(capabilities);
    needsOf(copy, ctx({ grants: copyGrants }));
    expect(copy).toEqual(playbook);
    expect(copyGrants).toEqual(grants);
    expect(JSON.stringify(capabilities)).toBe(capsBefore);
  });
});

describe("needsOf agrees with what the runs are offered (one resolver)", () => {
  it("the manifest is exactly the union of every stage's offer, plus nothing", async () => {
    const playbook = {
      name: "p",
      executor: "is-agent",
      workspaceId: "ws-1",
      stages: [
        stage("draft", ["web_search", "fireflies", "need:code-host"]),
        stage("send", ["publish_post"]),
        stage("check"),
      ],
      tools: [
        "web_search",
        "remember_fact",
        "publish_post",
        "fireflies",
        "need:code-host",
        "search_external",
      ],
    };
    const offers = await Promise.all(
      [null, "draft", "send", "check"].map((currentStage) =>
        resolveRunToolProfile(
          {
            playbookId: "pb-1",
            workspaceId: "ws-1",
            userId: "u-1",
            sessionId: "s-1",
          },
          {
            readPlaybook: async () => playbook,
            readCurrentStage: async () => currentStage,
            readTrial: async () => false,
            readRegistry: async () => registry,
            readSpaceNeeds: async () => codeHostBound,
          }
        )
      )
    );
    const m = needsOf(playbook, ctx({ needBindings: codeHostBound }));
    expect(m.permissions).toEqual(
      [...new Set(offers.flatMap((o) => o.tools))].sort()
    );
    expect(m.verbIds).toEqual(
      [...new Set(offers.flatMap((o) => o.verbs))].sort()
    );
  });
});

describe("splitDeclaredTools — the one classifier", () => {
  it("a need ref, then an intent slug, then anything else; run tools are left out", () => {
    expect(
      splitDeclaredTools([
        "web_search",
        "need:code-host",
        "publish_post",
        "fireflies",
        "gmail_send",
      ])
    ).toEqual({
      needs: ["need:code-host"],
      intents: ["publish_post"],
      named: ["fireflies", "gmail_send"],
    });
  });
});

describe("diffNeeds", () => {
  const base = {
    permissions: ["get_entity", "web_search"],
    verbIds: ["gmail_send", "postiz_schedule_post"],
  };

  it("an equal edit adds and removes nothing", () => {
    expect(diffNeeds(base, structuredClone(base))).toEqual({
      added: { permissions: [], verbIds: [] },
      removed: { permissions: [], verbIds: [] },
    });
  });

  it("a narrower edit adds nothing (the approval carries over)", () => {
    const d = diffNeeds(base, {
      permissions: ["get_entity"],
      verbIds: ["gmail_send"],
    });
    expect(d.added).toEqual({ permissions: [], verbIds: [] });
    expect(d.removed).toEqual({
      permissions: ["web_search"],
      verbIds: ["postiz_schedule_post"],
    });
  });

  it("a wider edit says exactly what it adds", () => {
    const d = diffNeeds(base, {
      permissions: [...base.permissions, "web_fetch"],
      verbIds: [...base.verbIds, "exa_search"],
    });
    expect(d.added).toEqual({
      permissions: ["web_fetch"],
      verbIds: ["exa_search"],
    });
    expect(d.removed).toEqual({ permissions: [], verbIds: [] });
  });

  it("a swap is both an addition and a removal", () => {
    const d = diffNeeds(base, {
      permissions: base.permissions,
      verbIds: ["gmail_send", "exa_search"],
    });
    expect(d.added.verbIds).toEqual(["exa_search"]);
    expect(d.removed.verbIds).toEqual(["postiz_schedule_post"]);
  });

  it("is order- and duplicate-insensitive, and its lists come back sorted", () => {
    const d = diffNeeds(
      { permissions: ["b", "a", "a"], verbIds: [] },
      { permissions: ["d", "c", "a", "c"], verbIds: ["z", "y"] }
    );
    expect(d).toEqual({
      added: { permissions: ["c", "d"], verbIds: ["y", "z"] },
      removed: { permissions: ["b"], verbIds: [] },
    });
  });

  it("chains with needsOf: an edit that adds an intent adds its verbs", () => {
    const before = needsOf({ stages: [], tools: ["crm_find"] }, ctx());
    expect(before.verbIds).toEqual(["crm_find"]);
    const after = needsOf(
      { stages: [], tools: ["crm_find", "publish_post"] },
      ctx()
    );
    expect(diffNeeds(before, after).added).toEqual({
      permissions: [],
      verbIds: ["postiz_schedule_post"],
    });
  });
});
