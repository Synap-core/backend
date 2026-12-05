import { TRPCError } from "@trpc/server";
import { describe, expect, it } from "vitest";
import {
  assembleSpaceContract,
  CONTRACT_KIND_CAP,
  CONTRACT_LIST_CAP,
  isNoLifecycleError,
  SpaceContractNotFound,
  type ContractFlow,
  type ContractSources,
  type ContractSpaceRow,
} from "./space-contract.js";
import { buildSpaceStart } from "./space-start.js";

const WS = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-12-02T10:00:00.000Z");

const SPACE: ContractSpaceRow = {
  id: WS,
  name: "Content",
  updatedAt: "2026-12-01T09:00:00.000Z",
  purpose: "Make and publish posts",
  persona: "Creative director",
  rules: ["voice"],
  skills: [{ slug: "creative-director", mode: "always" }],
  intents: [
    { phrase: "write a LinkedIn post", locale: "en" },
    { phrase: "rédiger un post LinkedIn", locale: "fr" },
  ],
  primaryOutput: "post",
  produces: ["post", "campaign"],
  helpers: ["campaign"],
  sourceRoles: { brand: "consumer" },
  defaultSources: [{ domain: "brand", workspaceId: "b", label: "Voice" }],
  hiddenSources: 0,
};

const flowOf = (slug: string, human = false): ContractFlow => ({
  profileSlug: slug,
  states: [
    {
      key: "draft",
      label: "Draft",
      category: "open",
      humanOnly: false,
      count: 3,
      owners: [
        {
          playbookName: "Write",
          stageKey: "write",
          gate: null,
          executor: "ai",
        },
      ],
    },
    {
      key: "approved",
      label: "Approved",
      category: "done",
      humanOnly: human,
      count: 1,
      owners: [
        {
          playbookName: "Write",
          stageKey: "review",
          gate: "human",
          executor: "ai",
        },
      ],
    },
  ],
  flows: [
    {
      id: "pb1",
      name: "Write",
      version: 4,
      executor: "ai",
      stages: [
        { key: "write", name: "Write", subjectStatus: "draft", gate: null },
      ],
      startsAfter: [],
      workers: [{ activatorKey: "cron", mode: "run", state: "running" }],
    },
  ],
  withheld: [],
});

function sources(over: Partial<ContractSources> = {}): ContractSources {
  return {
    now: () => NOW,
    space: async () => SPACE,
    flow: async (slug) => flowOf(slug, slug === "post"),
    playbooks: async () => ({
      rows: [
        {
          id: "pb1",
          name: "Write",
          version: 4,
          subjectProfile: "post",
          guidanceRefs: ["skill:voice"],
        },
        {
          id: "pb2",
          name: "Weekly review",
          version: 1,
          subjectProfile: null,
          guidanceRefs: ["skill:voice", "kind:brand-guide"],
        },
      ],
      truncated: false,
    }),
    uses: async () => ({
      rows: [
        { projectId: "p1", projectName: "Launch", purpose: "Posts for launch" },
      ],
      truncated: false,
    }),
    surfaces: async () => ({
      rows: [
        {
          id: "v1",
          body: "view",
          relation: "attached",
          title: "Calendar",
          openUrl: "/open/view/v1",
        },
      ],
      unavailable: [],
    }),
    ...over,
  };
}

describe("space contract: a space with a full lifecycle", () => {
  it("derives every field from the reads and stamps its freshness", async () => {
    const c = await assembleSpaceContract(WS, sources());
    expect(c.derivedAt).toBe(NOW.toISOString());
    expect(c.versions).toEqual({
      spaceUpdatedAt: SPACE.updatedAt,
      playbooks: { pb1: 4, pb2: 1 },
    });
    expect(c.purpose).toMatchObject({
      status: "derived",
      value: {
        purpose: "Make and publish posts",
        persona: "Creative director",
      },
    });
    if (c.objects.status !== "derived") throw new Error("objects");
    expect(c.objects.value.map((o) => [o.profileSlug, o.role])).toEqual([
      ["post", "main"],
      ["campaign", "helper"],
    ]);
    const main = c.objects.value[0]!.lifecycle;
    if (main.status !== "derived") throw new Error("lifecycle");
    expect(main.value.states[1]).toMatchObject({
      key: "approved",
      humanOnly: true,
      owners: [{ playbook: "Write", stage: "review", gate: "human" }],
    });
    expect(c.governance).toMatchObject({
      status: "derived",
      value: [{ status: "approved", humanOnly: true, gates: ["human"] }],
    });
    expect(c.automations).toMatchObject({
      status: "derived",
      value: expect.arrayContaining([
        { playbook: "Write", activator: "cron", mode: "run", state: "running" },
      ]),
    });
    expect(c.otherPlaybooks).toMatchObject({
      status: "derived",
      value: [{ id: "pb2", name: "Weekly review" }],
    });
    expect(c.rules).toMatchObject({
      status: "derived",
      value: {
        declared: ["voice"],
        readers: [
          { ref: "kind:brand-guide", playbooks: ["Weekly review"] },
          { ref: "skill:voice", playbooks: ["Weekly review", "Write"] },
        ],
      },
    });
    expect(c.skills).toMatchObject({ status: "derived" });
    expect(c.sideSpaces).toMatchObject({
      status: "derived",
      value: {
        sources: [{ domain: "brand", role: "consumer", why: "Voice" }],
        usedBy: [{ projectName: "Launch", why: "Posts for launch" }],
      },
    });
    expect(c.surfaces).toMatchObject({
      status: "derived",
      value: { total: 1 },
    });
  });
});

describe("space contract: a space with no lifecycle", () => {
  it("marks the lifecycle-bound fields missing: no error, no silent empty", async () => {
    const c = await assembleSpaceContract(
      WS,
      sources({ flow: async () => null })
    );
    if (c.objects.status !== "derived") throw new Error("objects");
    for (const o of c.objects.value) {
      expect(o.lifecycle.status).toBe("missing");
      if (o.lifecycle.status === "missing")
        expect(o.lifecycle.reason).toContain("declares no lifecycle");
    }
    expect(c.governance.status).toBe("missing");
    expect(c.automations.status).toBe("missing");
    // The rest is still read.
    expect(c.purpose.status).toBe("derived");
    expect(c.rules.status).toBe("derived");
  });

  it("declared requests are DERIVED from the brief; none declared is `missing`, a failed read is `unavailable`", async () => {
    const c = await assembleSpaceContract(WS, sources());
    expect(c.intents).toEqual({
      status: "derived",
      from: ["space brief"],
      value: [
        { phrase: "write a LinkedIn post", locale: "en" },
        { phrase: "rédiger un post LinkedIn", locale: "fr" },
      ],
    });
    const none = await assembleSpaceContract(
      WS,
      sources({ space: async () => ({ ...SPACE, intents: [] }) })
    );
    expect(none.intents.status).toBe("missing");
    const failed = await assembleSpaceContract(
      WS,
      sources({
        space: async () => {
          throw new Error("settings unreadable");
        },
      })
    );
    expect(failed.intents.status).toBe("unavailable");
  });

  it("a space with no intent, no purpose and nothing else is all missing", async () => {
    const bare: ContractSpaceRow = {
      ...SPACE,
      purpose: null,
      persona: null,
      rules: [],
      skills: [],
      intents: [],
      primaryOutput: null,
      produces: [],
      helpers: [],
      sourceRoles: {},
      defaultSources: [],
      hiddenSources: 0,
    };
    const c = await assembleSpaceContract(
      WS,
      sources({
        space: async () => bare,
        playbooks: async () => ({ rows: [], truncated: false }),
        uses: async () => ({ rows: [], truncated: false }),
        surfaces: async () => ({ rows: [], unavailable: [] }),
      })
    );
    for (const f of [
      c.purpose,
      c.objects,
      c.otherPlaybooks,
      c.rules,
      c.skills,
      c.sideSpaces,
      c.surfaces,
      c.governance,
      c.automations,
    ])
      expect(f.status).toBe("missing");
  });

  it("the 'no output kind' answer says what to do, and does not call a library broken: `intent.produces` for a space that moves work, none for a library", async () => {
    const c = await assembleSpaceContract(
      WS,
      sources({
        space: async () => ({
          ...SPACE,
          primaryOutput: null,
          produces: [],
          helpers: [],
        }),
      })
    );
    if (c.objects.status !== "missing") throw new Error("objects");
    expect(c.objects.reason).toContain("`intent.produces`");
    expect(c.objects.reason).toContain("`intent.primary` is optional");
    expect(c.objects.reason).toContain("a library declares none on purpose");
    expect(c.objects.reason).not.toContain("no main object");
    if (c.automations.status !== "missing") throw new Error("automations");
    expect(c.automations.reason).toContain("`intent.produces`");
    expect(c.automations.reason).toContain("a library declares none");
  });

  it("no primary and only helpers: governance still says no primary is declared (nothing handled to read)", async () => {
    const c = await assembleSpaceContract(
      WS,
      sources({
        space: async () => ({
          ...SPACE,
          primaryOutput: null,
          produces: ["campaign"],
          helpers: ["campaign"],
        }),
      })
    );
    if (c.governance.status !== "missing") throw new Error("governance");
    expect(c.governance.reason).toContain("No primary kind is declared");
    expect(c.governance.reason).toContain("read per kind");
  });

  // Passes on the old code too: it pins the shape the health checks rely on
  // (every kind is an `output`, none is dropped).
  it("the kinds total counts a kind once: a duplicate in `produces`, and a primary outside it plus two listed = 3", async () => {
    const dup = await assembleSpaceContract(
      WS,
      sources({
        space: async () => ({
          ...SPACE,
          primaryOutput: "post",
          produces: ["post", "post", "campaign", "campaign"],
          helpers: ["campaign"],
        }),
      })
    );
    expect(dup.totals.kinds.total).toBe(2);
    const outside = await assembleSpaceContract(
      WS,
      sources({
        space: async () => ({
          ...SPACE,
          primaryOutput: "invoice",
          produces: ["post", "campaign", "post"],
          helpers: [],
        }),
      })
    );
    expect(outside.totals.kinds.total).toBe(3);
  });

  it("several kinds in `produces` and no `primary` are derived: the contract needs no single main kind to answer objects", async () => {
    const c = await assembleSpaceContract(
      WS,
      sources({
        space: async () => ({
          ...SPACE,
          primaryOutput: null,
          produces: ["post", "campaign"],
          helpers: [],
        }),
      })
    );
    expect(c.objects.status).toBe("derived");
    if (c.objects.status !== "derived") throw new Error("objects");
    expect(c.objects.value.map((o) => o.profileSlug).sort()).toEqual([
      "campaign",
      "post",
    ]);
  });

  it("outputs but no primary: governance is read PER KIND, in `produces` order, helpers excluded (each item names its kind)", async () => {
    const c = await assembleSpaceContract(
      WS,
      sources({
        space: async () => ({
          ...SPACE,
          primaryOutput: null,
          produces: ["post", "story", "campaign"],
          helpers: ["story"],
        }),
        flow: async (slug) => flowOf(slug, true),
      })
    );
    if (c.governance.status !== "derived") throw new Error("governance");
    expect(c.governance.value.map((g) => [g.kind, g.status])).toEqual([
      ["post", "approved"],
      ["campaign", "approved"],
    ]);
    if (c.objects.status !== "derived") throw new Error("objects");
    expect(c.objects.value.map((o) => [o.profileSlug, o.role])).toEqual([
      ["post", "output"],
      ["campaign", "output"],
      ["story", "helper"],
    ]);
  });

  it("no primary: a handled kind whose flow is withheld by the grant makes governance unavailable, never a partial list", async () => {
    const c = await assembleSpaceContract(
      WS,
      sources({
        space: async () => ({
          ...SPACE,
          primaryOutput: null,
          produces: ["post", "campaign"],
          helpers: [],
        }),
        flow: async (slug) =>
          slug === "campaign"
            ? { ...flowOf(slug, true), withheld: ["flows"] }
            : flowOf(slug, true),
      })
    );
    expect(c.governance.status).toBe("unavailable");
    if (c.governance.status === "unavailable")
      expect(c.governance.error).toContain("withheld");
  });

  it("a duplicate in `produces` is read once and listed once", async () => {
    const reads: string[] = [];
    const c = await assembleSpaceContract(
      WS,
      sources({
        space: async () => ({
          ...SPACE,
          primaryOutput: null,
          produces: ["post", "post", "campaign"],
          helpers: [],
        }),
        flow: async (slug) => {
          reads.push(slug);
          return flowOf(slug, true);
        },
      })
    );
    expect(reads.sort()).toEqual(["campaign", "post"]);
    if (c.objects.status !== "derived") throw new Error("objects");
    expect(c.objects.value.map((o) => o.profileSlug)).toEqual([
      "post",
      "campaign",
    ]);
  });

  it("with a primary, governance is the primary's alone and carries no `kind` (unchanged)", async () => {
    const c = await assembleSpaceContract(WS, sources());
    if (c.governance.status !== "derived") throw new Error("governance");
    expect(c.governance.value.length).toBeGreaterThan(0);
    for (const g of c.governance.value) expect(g).not.toHaveProperty("kind");
  });

  it("no primary and no kind with a lifecycle: governance says what the space handles and which have no lifecycle, never hidden", async () => {
    const c = await assembleSpaceContract(
      WS,
      sources({
        space: async () => ({
          ...SPACE,
          primaryOutput: null,
          produces: ["post", "campaign"],
          helpers: [],
        }),
        flow: async () => null,
      })
    );
    if (c.governance.status !== "missing") throw new Error("governance");
    expect(c.governance.reason).toContain("post, campaign");
    expect(c.governance.reason).toContain("no lifecycle: post, campaign");
  });
});

describe("space contract: a failing source", () => {
  it("names the failed fields unavailable and still returns the others", async () => {
    const c = await assembleSpaceContract(
      WS,
      sources({
        playbooks: async () => {
          throw new Error("playbooks down");
        },
      })
    );
    expect(c.otherPlaybooks).toEqual({
      status: "unavailable",
      from: ["playbooks"],
      error: "playbooks down",
    });
    expect(c.rules.status).toBe("unavailable");
    // Not folded into "none", and the independent fields stay derived.
    expect(c.objects.status).toBe("derived");
    expect(c.surfaces.status).toBe("derived");
    expect(c.sideSpaces.status).toBe("derived");
    expect(c.versions.playbooks).toEqual({});
  });

  it("one kind's failed flow is unavailable on that kind only", async () => {
    const c = await assembleSpaceContract(
      WS,
      sources({
        flow: async (slug) => {
          if (slug === "campaign") throw new Error("flow boom");
          return flowOf(slug);
        },
      })
    );
    if (c.objects.status !== "derived") throw new Error("objects");
    expect(c.objects.value[0]!.lifecycle.status).toBe("derived");
    expect(c.objects.value[1]!.lifecycle).toMatchObject({
      status: "unavailable",
      error: "flow boom",
    });
    expect(c.automations.status).toBe("unavailable");
    expect(c.governance.status).toBe("derived");
  });

  it("a space row that cannot be read makes its fields unavailable, others stay", async () => {
    const c = await assembleSpaceContract(
      WS,
      sources({
        space: async () => {
          throw new Error("db gone");
        },
      })
    );
    expect(c.purpose).toMatchObject({
      status: "unavailable",
      error: "db gone",
    });
    expect(c.objects.status).toBe("unavailable");
    expect(c.skills.status).toBe("unavailable");
    expect(c.surfaces.status).toBe("derived");
    expect(c.otherPlaybooks.status).toBe("derived");
  });

  it("a surfaces store that could not be read is reported beside the rows", async () => {
    const c = await assembleSpaceContract(
      WS,
      sources({
        surfaces: async () => ({
          rows: [],
          unavailable: [{ source: "views", error: "timeout" }],
        }),
      })
    );
    expect(c.surfaces).toMatchObject({
      status: "derived",
      value: { total: 0, unavailable: [{ source: "views", error: "timeout" }] },
    });
  });

  it("a space the reader cannot see is NOT_FOUND, never an empty contract", async () => {
    await expect(
      assembleSpaceContract(WS, sources({ space: async () => null }))
    ).rejects.toBeInstanceOf(SpaceContractNotFound);
  });
});

describe("space contract: the reads run in parallel", () => {
  it("starts every independent source, then every kind's flow, before any finishes", async () => {
    const log: string[] = [];
    const gates = new Map<string, () => void>();
    const gate = (name: string) =>
      new Promise<void>((resolve) => {
        log.push(`start:${name}`);
        gates.set(name, resolve);
      });
    const base = sources();
    const run = assembleSpaceContract(WS, {
      ...base,
      space: async () => {
        await gate("space");
        return SPACE;
      },
      playbooks: async () => {
        await gate("playbooks");
        return base.playbooks();
      },
      uses: async () => {
        await gate("uses");
        return base.uses();
      },
      surfaces: async () => {
        await gate("surfaces");
        return base.surfaces();
      },
      flow: async (slug) => {
        await gate(`flow:${slug}`);
        return flowOf(slug);
      },
    });
    const tick = () => new Promise((r) => setTimeout(r, 5));
    await tick();
    // All four independent reads are in flight together; no flow yet (it
    // waits only for the space's declared outputs).
    expect(log.sort()).toEqual([
      "start:playbooks",
      "start:space",
      "start:surfaces",
      "start:uses",
    ]);
    gates.get("space")!();
    await tick();
    // Both kinds' flows started while neither had finished.
    expect(log).toContain("start:flow:post");
    expect(log).toContain("start:flow:campaign");
    for (const g of gates.values()) g();
    const c = await run;
    expect(c.objects.status).toBe("derived");
  });
});

describe("space contract: a source the key's grant withholds is not 'none'", () => {
  const fenced = (withheld: Array<"flows" | "workers">): ContractFlow => ({
    ...flowOf("post", true),
    // What readFlowOf answers for a fenced key: empty, plus the name.
    states: flowOf("post", true).states.map((s) => ({ ...s, owners: [] })),
    flows: withheld.includes("flows")
      ? []
      : flowOf("post").flows.map((f) => ({ ...f, workers: [] })),
    withheld,
  });

  it("workers withheld: automations are unavailable, never missing", async () => {
    const c = await assembleSpaceContract(
      WS,
      sources({ flow: async () => fenced(["workers"]) })
    );
    expect(c.automations).toMatchObject({ status: "unavailable" });
    if (c.automations.status === "unavailable")
      expect(c.automations.error).toContain("withheld");
    // The lifecycle itself was read.
    if (c.objects.status !== "derived") throw new Error("objects");
    expect(c.objects.value[0]!.lifecycle.status).toBe("derived");
  });

  it("flows withheld: lifecycle, governance and automations are all unavailable", async () => {
    const c = await assembleSpaceContract(
      WS,
      sources({ flow: async () => fenced(["flows", "workers"]) })
    );
    if (c.objects.status !== "derived") throw new Error("objects");
    for (const o of c.objects.value) {
      expect(o.lifecycle.status).toBe("unavailable");
      if (o.lifecycle.status === "unavailable")
        expect(o.lifecycle.error).toContain("withheld");
    }
    expect(c.governance.status).toBe("unavailable");
    expect(c.automations.status).toBe("unavailable");
  });
});

describe("space contract: bounded lists", () => {
  const many = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      id: `pb${i}`,
      name: `Playbook ${String(i).padStart(3, "0")}`,
      version: 1,
      subjectProfile: null,
      guidanceRefs: [`skill:rule-${i}`],
    }));

  it("caps each list and says how many exist", async () => {
    const c = await assembleSpaceContract(
      WS,
      sources({
        playbooks: async () => ({ rows: many(45), truncated: true }),
        uses: async () => ({
          rows: Array.from({ length: 33 }, (_, i) => ({
            projectId: `p${i}`,
            projectName: `P${i}`,
            purpose: null,
          })),
          truncated: false,
        }),
      })
    );
    if (c.otherPlaybooks.status !== "derived") throw new Error("other");
    expect(c.otherPlaybooks.value).toHaveLength(CONTRACT_LIST_CAP);
    expect(c.totals.otherPlaybooks).toEqual({
      total: 45,
      shown: CONTRACT_LIST_CAP,
      atLeast: true,
    });
    if (c.rules.status !== "derived") throw new Error("rules");
    expect(c.rules.value.readers).toHaveLength(CONTRACT_LIST_CAP);
    expect(c.totals.readers.total).toBe(45);
    if (c.sideSpaces.status !== "derived") throw new Error("side");
    expect(c.sideSpaces.value.usedBy).toHaveLength(CONTRACT_LIST_CAP);
    expect(c.totals.usedBy).toEqual({ total: 33, shown: CONTRACT_LIST_CAP });
    expect(Object.keys(c.versions.playbooks)).toHaveLength(CONTRACT_LIST_CAP);
    expect(c.totals.playbookVersions.total).toBe(45);
  });

  it("reads the flow of at most CONTRACT_KIND_CAP kinds, main and helpers first", async () => {
    const outputs = Array.from({ length: 12 }, (_, i) => `kind${i}`);
    const asked: string[] = [];
    const c = await assembleSpaceContract(
      WS,
      sources({
        space: async () => ({
          ...SPACE,
          primaryOutput: "post",
          produces: ["post", ...outputs, "campaign"],
          helpers: ["campaign"],
        }),
        flow: async (slug) => {
          asked.push(slug);
          return flowOf(slug);
        },
      })
    );
    expect(asked).toHaveLength(CONTRACT_KIND_CAP);
    expect(asked.slice(0, 2)).toEqual(["post", "campaign"]);
    expect(c.totals.kinds).toEqual({ total: 14, shown: CONTRACT_KIND_CAP });
  });

  it("lists only the statuses something governs, not the main kind's states again", async () => {
    const c = await assembleSpaceContract(WS, sources());
    if (c.governance.status !== "derived") throw new Error("governance");
    expect(c.governance.value.map((g) => g.status)).toEqual(["approved"]);
  });

  it("names a declared source space the reader cannot see only as a count", async () => {
    const c = await assembleSpaceContract(
      WS,
      sources({
        space: async () => ({ ...SPACE, defaultSources: [], hiddenSources: 2 }),
      })
    );
    if (c.sideSpaces.status !== "derived") throw new Error("side");
    expect(c.sideSpaces.value).toMatchObject({ sources: [], hiddenSources: 2 });
  });
});

describe("isNoLifecycleError", () => {
  it("tells a kind with no lifecycle (a fact) from any other failure", () => {
    const board = new TRPCError({
      code: "PRECONDITION_FAILED",
      message: '"post" has no declared lifecycle, so it has no pipeline.',
    });
    expect(isNoLifecycleError(board)).toBe(true);
    expect(
      isNoLifecycleError(
        new TRPCError({ code: "PRECONDITION_FAILED", message: "other" })
      )
    ).toBe(false);
    expect(isNoLifecycleError(new Error("has no declared lifecycle"))).toBe(
      false
    );
    expect(
      isNoLifecycleError(
        new TRPCError({
          code: "NOT_FOUND",
          message: "has no declared lifecycle",
        })
      )
    ).toBe(false);
  });
});

describe("space contract: the start scope reads only what the start block renders", () => {
  it("reads the main kind's flow only, never the surfaces, and renders the same start block", async () => {
    const flowReads: string[] = [];
    let surfaceReads = 0;
    const counting = (): ContractSources =>
      sources({
        flow: async (slug) => {
          flowReads.push(slug);
          return flowOf(slug, slug === "post");
        },
        surfaces: async () => {
          surfaceReads++;
          return { rows: [], unavailable: [] };
        },
      });
    const full = await assembleSpaceContract(WS, counting());
    expect(flowReads.sort()).toEqual(["campaign", "post"]);
    flowReads.length = 0;
    surfaceReads = 0;
    const light = await assembleSpaceContract(WS, counting(), {
      scope: "start",
    });
    expect(flowReads).toEqual(["post"]);
    expect(surfaceReads).toBe(0);
    // What was not read says so: never "none", never a fact.
    expect(light.surfaces.status).toBe("unavailable");
    expect(light.automations.status).toBe("unavailable");
    expect(light.totals.kinds).toEqual({ total: 2, shown: 1 });
    // THE guard: the start block is the same from either scope.
    expect(buildSpaceStart(light, NOW.getTime())).toEqual(
      buildSpaceStart(full, NOW.getTime())
    );
  });

  it("a space with outputs but no primary reads the flows of the kinds it handles (helpers excluded) in the start scope, and the start block is the same from either scope", async () => {
    const flowReads: string[] = [];
    const noMain = {
      ...SPACE,
      primaryOutput: null,
      produces: ["post", "story", "campaign"],
      helpers: ["story"],
    };
    const read = (scope?: "start") =>
      assembleSpaceContract(
        WS,
        sources({
          space: async () => noMain,
          flow: async (slug) => {
            flowReads.push(slug);
            return flowOf(slug);
          },
        }),
        scope ? { scope } : {}
      );
    const full = await read();
    flowReads.length = 0;
    const light = await read("start");
    expect(flowReads.sort()).toEqual(["campaign", "post"]);
    expect(buildSpaceStart(light, NOW.getTime())).toEqual(
      buildSpaceStart(full, NOW.getTime())
    );
  });
});
