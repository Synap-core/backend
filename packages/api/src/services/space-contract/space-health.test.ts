/**
 * The eleven space health checks on a hand-built contract: the pure assembler.
 * The real reads are proven on PGlite in `space-health-sources.pglite.test.ts`.
 *
 * Rows rule out: a check folding `unavailable`, `missing` or `cannot_tell` into
 * "ok"; an error tier for style; an ignore dropped silently (or accepted with
 * no reason); an unbounded report; a second stuck rule (stuck only COPIES the
 * contract's count).
 */
import { describe, it, expect } from "vitest";
import type { SpaceContract } from "./space-contract.js";
import {
  HEALTH_MAX_CHARS,
  PLAYBOOK_BUDGET,
  assembleSpaceHealth,
  cadenceOf,
  fitSpaceHealth,
  healthIgnoreKeyRefusal,
  refReadsRule,
  type HealthOutputsRead,
  type HealthPlaybook,
  type SpaceHealthInputs,
} from "./space-health.js";

const NOW = new Date("2026-12-03T00:00:00Z");
const OLD = "2026-01-01T00:00:00.000Z";
const NEW = "2026-12-02T00:00:00.000Z";

const state = (
  key: string,
  o: Partial<{
    owners: number;
    humanOnly: boolean;
    stuck: number | null;
    count: number;
  }> = {}
) => ({
  key,
  label: key,
  category: "active",
  humanOnly: o.humanOnly ?? false,
  count: o.count ?? 2,
  stuck: o.stuck ?? null,
  owners: Array.from({ length: o.owners ?? 0 }, () => ({
    playbook: "p",
    stage: "s",
    gate: null,
    executor: "is-agent",
  })),
});

function contract(over: Partial<SpaceContract> = {}): SpaceContract {
  const none = { total: 0, shown: 0 };
  return {
    workspaceId: "ws",
    name: "Space",
    derivedAt: NOW.toISOString(),
    versions: { spaceUpdatedAt: null, playbooks: {} },
    totals: {
      kinds: { total: 1, shown: 1 },
      otherPlaybooks: none,
      readers: none,
      usedBy: none,
      automations: none,
      governance: none,
      playbookVersions: none,
    },
    purpose: { status: "missing", reason: "x" },
    intents: { status: "missing", reason: "x" },
    objects: {
      status: "derived",
      from: [],
      value: [
        {
          profileSlug: "post",
          role: "main",
          lifecycle: {
            status: "derived",
            from: [],
            value: {
              states: [
                state("draft"),
                state("review", { owners: 1 }),
                state("approved", { owners: 0 }),
                state("published", { humanOnly: true }),
              ],
              flows: [],
              withheld: [],
            },
          },
        },
      ],
    },
    otherPlaybooks: { status: "missing", reason: "x" },
    rules: { status: "missing", reason: "no rule" },
    skills: { status: "missing", reason: "no skill" },
    sideSpaces: { status: "missing", reason: "x" },
    surfaces: { status: "missing", reason: "x" },
    governance: { status: "missing", reason: "x" },
    automations: { status: "missing", reason: "x" },
    ...over,
  };
}

/** The contract with these flows on the main kind (what `flow.of` carries). */
function withFlows(
  flows: Array<{
    id: string;
    name: string;
    statuses: string[];
    undeclared?: string[];
  }>,
  states = [
    state("draft"),
    state("review", { owners: 1 }),
    state("approved", { owners: 1 }),
  ]
): SpaceContract {
  const c = contract();
  if (c.objects.status !== "derived") throw new Error("x");
  c.objects.value[0]!.lifecycle = {
    status: "derived",
    from: [],
    value: {
      states,
      flows: flows.map((f) => ({
        id: f.id,
        name: f.name,
        version: 1,
        executor: "is-agent",
        startsAfter: 0,
        undeclaredStatuses: f.undeclared ?? [],
        stages: f.statuses.map((st, n) => ({
          key: `s${n}`,
          name: `S${n}`,
          status: st,
          gate: null,
        })),
      })),
      withheld: [],
    },
  };
  return c;
}

const pb = (o: Partial<HealthPlaybook> & { id: string }): HealthPlaybook => ({
  name: o.id,
  updatedAt: OLD,
  subjectProfile: "post",
  cron: null,
  podWide: false,
  outputKinds: [],
  ...o,
});

const NO_OUTPUTS: SpaceHealthInputs["outputs"] = {
  ok: true,
  value: { rows: [], recordKinds: [], withheldKinds: [], truncated: false },
};
const NO_AUTOMATIONS: SpaceHealthInputs["automations"] = {
  ok: true,
  value: { rows: [], truncated: false, withheld: null },
};
const BUDGET = { calls: 20, depth: 4 };
/** One surface measured, within budget: the check judges and finds nothing. */
const LIGHT_FRAMES: SpaceHealthInputs["frameLoads"] = {
  ok: true,
  value: {
    rows: [
      {
        surfaceKind: "cell",
        surfaceKey: "cell:acme:light",
        loads: 12,
        p90Calls: 6,
        p90Depth: 2,
      },
    ],
    truncated: false,
    withheld: null,
    budget: BUDGET,
  },
};

function run(o: {
  c?: SpaceContract;
  playbooks?: SpaceHealthInputs["playbooks"];
  props?: SpaceHealthInputs["relationProperties"];
  ignores?: unknown;
  outputs?: SpaceHealthInputs["outputs"];
  automations?: SpaceHealthInputs["automations"];
  frameLoads?: SpaceHealthInputs["frameLoads"];
  playbooksWithheld?: string;
}) {
  return assembleSpaceHealth({
    now: NOW,
    since: new Date("2026-11-26T00:00:00Z"),
    contract: o.c ?? contract(),
    playbooks: o.playbooks ?? pbs([]),
    relationProperties: o.props ?? {
      ok: true,
      value: { rows: [], truncated: false },
    },
    ignores: { ok: true, value: o.ignores ?? null },
    outputs: o.outputs ?? NO_OUTPUTS,
    automations: o.automations ?? NO_AUTOMATIONS,
    frameLoads: o.frameLoads ?? LIGHT_FRAMES,
    playbooksWithheld: o.playbooksWithheld ?? null,
  });
}
const check = (h: ReturnType<typeof run>, id: string) =>
  h.checks.find((c) => c.id === id)!;
const pbs = (
  rows: HealthPlaybook[],
  schedulesUnread: string | null = null
) => ({
  ok: true as const,
  value: { rows, truncated: false, schedulesUnread },
});

describe("cadenceOf", () => {
  it("reads a cron as a person would", () => {
    expect(cadenceOf("0 9 * * 1")).toBe("weekly");
    expect(cadenceOf("0 9 * * *")).toBe("daily");
    expect(cadenceOf("0 9 1 * *")).toBe("monthly");
    expect(cadenceOf("0 * * * *")).toBe("hourly");
    expect(cadenceOf("*/15 * * * *")).toBe("sub-hourly");
    expect(cadenceOf("0 */6 * * *")).toBe("by-hour:*/6");
    expect(cadenceOf("nonsense")).toBe("custom");
  });
});

describe("1 overlapping playbooks", () => {
  it("flags two weekly playbooks on one kind, not on two kinds", () => {
    const h = run({
      playbooks: pbs([
        pb({ id: "a", cron: "0 9 * * 1" }),
        pb({ id: "b", cron: "0 18 * * 5" }),
        pb({ id: "c", cron: "0 9 * * 1", subjectProfile: "idea" }),
      ]),
    });
    const f = check(h, "playbook-overlap").findings;
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({
      key: "playbook-overlap:post:weekly",
      tier: "warn",
    });
    expect(f[0]!.evidence.map((e) => e.id)).toEqual(["a", "b"]);
  });
  it("two playbooks entering one status is info (it may be a hand-off)", () => {
    const c = withFlows([
      { id: "a", name: "A", statuses: ["review"] },
      { id: "b", name: "B", statuses: ["review"] },
    ]);
    expect(check(run({ c }), "playbook-overlap").findings[0]).toMatchObject({
      key: "playbook-overlap:post:status:review",
      tier: "info",
    });
  });
  it("a capped playbook read with no finding is cannot_tell, not ok", () => {
    const h = run({
      playbooks: {
        ok: true,
        value: {
          rows: [pb({ id: "a" })],
          truncated: true,
          schedulesUnread: null,
        },
      },
    });
    expect(check(h, "playbook-overlap").status).toBe("cannot_tell");
  });
  it("schedules the reader could not read are cannot_tell, never 'no overlap'", () => {
    const h = run({
      playbooks: pbs(
        [pb({ id: "a" }), pb({ id: "b" })],
        "withheld by this key's grant"
      ),
    });
    expect(check(h, "playbook-overlap")).toMatchObject({
      status: "cannot_tell",
      findings: [],
    });
  });
  it("a failed playbook read is unavailable, and the other checks still run", () => {
    const h = run({ playbooks: { ok: false, error: "boom" } });
    expect(check(h, "playbook-overlap")).toMatchObject({
      status: "unavailable",
      reason: "boom",
    });
    expect(check(h, "playbook-budget").status).toBe("unavailable");
    expect(check(h, "always-on-skills").status).toBe("missing");
    expect(check(h, "items-stuck").status).toBe("ok");
  });
});

describe("2 playbook budget", () => {
  const many = (n: number, podWide = 0) =>
    pbs(
      Array.from({ length: n }, (_, i) =>
        pb({ id: `p${i}`, podWide: i < podWide })
      )
    );
  it(`is quiet at ${PLAYBOOK_BUDGET} of the space's own and warns above (a soft lint)`, () => {
    expect(
      check(run({ playbooks: many(PLAYBOOK_BUDGET) }), "playbook-budget").status
    ).toBe("ok");
    const f = check(run({ playbooks: many(20) }), "playbook-budget").findings;
    expect(f[0]).toMatchObject({ key: "playbook-budget", tier: "warn" });
    expect(f[0]!.what).toContain("20 playbooks belong to this space");
    expect(f[0]!.evidenceTotal).toBe(20);
  });
  describe("the budget scales with what the space handles (founder, 5 Dec: 8, or 12 with 3+ kinds)", () => {
    const handling = (kinds: number, playbooks: ReturnType<typeof many>) => {
      const c = contract();
      c.totals = { ...c.totals, kinds: { total: kinds, shown: kinds } };
      return run({ c, playbooks });
    };
    it("2 kinds: 8 is quiet, 9 warns and says up to 8", () => {
      expect(check(handling(2, many(8)), "playbook-budget").status).toBe("ok");
      const f = check(handling(2, many(9)), "playbook-budget").findings[0]!;
      expect(f.what).toContain("this space handles 2 kinds");
      expect(f.what).toContain("up to 8");
    });
    it("3 kinds: 12 is quiet, 13 warns and says up to 12", () => {
      expect(check(handling(3, many(12)), "playbook-budget").status).toBe("ok");
      const f = check(handling(3, many(13)), "playbook-budget").findings[0]!;
      expect(f.what).toContain("this space handles 3 kinds");
      expect(f.what).toContain("up to 12");
      expect(f.what).not.toContain("up to 8");
    });
    it("0 kinds (a library) keeps 8 and says it declares no kind", () => {
      expect(check(handling(0, many(8)), "playbook-budget").status).toBe("ok");
      const f = check(handling(0, many(9)), "playbook-budget").findings[0]!;
      expect(f.what).toContain("declares no kind");
      expect(f.what).toContain("up to 8");
    });
    it("12 own playbooks beside pod-wide ones with 3 kinds is still ok (pod-wide are not counted)", () => {
      expect(check(handling(3, many(17, 5)), "playbook-budget").status).toBe(
        "ok"
      );
    });
    it("a space the contract could not read says nothing about its kinds: never tighter than 12, cannot_tell between 9 and 12, a finding above", () => {
      const unread = (n: number) => {
        const c = contract({
          objects: {
            status: "unavailable",
            from: [],
            error: "space read failed",
          },
        });
        c.totals = { ...c.totals, kinds: { total: 0, shown: 0 } };
        return run({ c, playbooks: many(n) });
      };
      expect(check(unread(8), "playbook-budget").status).toBe("ok");
      const mid = check(unread(10), "playbook-budget");
      expect(mid.status).toBe("cannot_tell");
      expect(mid.reason).toContain("kinds were not read");
      const over = check(unread(13), "playbook-budget").findings[0]!;
      expect(over.what).toContain("kinds were not read");
      expect(over.what).not.toContain("declares no kind");
    });
    it("a capped read below the larger budget is still cannot_tell, never ok", () => {
      const capped = run({
        c: (() => {
          const c = contract();
          c.totals = { ...c.totals, kinds: { total: 4, shown: 4 } };
          return c;
        })(),
        playbooks: {
          ok: true,
          value: {
            rows: Array.from({ length: 10 }, (_, i) => pb({ id: `p${i}` })),
            truncated: true,
            schedulesUnread: null,
          },
        },
      });
      expect(check(capped, "playbook-budget").status).toBe("cannot_tell");
    });
  });
  it("pod-wide playbooks the owner cannot fix are shown, not counted", () => {
    // 12 usable, 5 pod-wide: 7 are the space's own, within budget.
    expect(
      check(run({ playbooks: many(12, 5) }), "playbook-budget").status
    ).toBe("ok");
    // 20 usable, 5 pod-wide: 15 own, and both counts are said.
    const f = check(
      run({ playbooks: many(20, 5) }),
      "playbook-budget"
    ).findings;
    expect(f[0]!.what).toContain("15 playbooks belong");
    expect(f[0]!.what).toContain("5 pod-wide");
    expect(f[0]!.evidenceTotal).toBe(15);
  });
  it("a capped read says 'at least' above budget, and cannot_tell below it", () => {
    const capped = (n: number) =>
      run({
        playbooks: {
          ok: true,
          value: {
            rows: Array.from({ length: n }, (_, i) => pb({ id: `p${i}` })),
            truncated: true,
            schedulesUnread: null,
          },
        },
      });
    expect(check(capped(9), "playbook-budget").findings[0]!.what).toContain(
      "9+ playbooks"
    );
    expect(check(capped(3), "playbook-budget").status).toBe("cannot_tell");
  });
});

describe("3 a rule with no reader", () => {
  const rules = (
    declared: string[],
    refs: string[],
    shown: number,
    total: number,
    atLeast = false
  ) =>
    contract({
      rules: {
        status: "derived",
        from: [],
        value: {
          declared,
          readers: refs.map((ref) => ({ ref, playbooks: ["x"] })),
        },
      },
      totals: {
        ...contract().totals,
        readers: {
          total,
          shown,
          ...(atLeast ? { atLeast: true as const } : {}),
        },
      },
    });
  it("names the unread rule when the reader list is complete", () => {
    const h = run({
      c: rules(["tone", "citations"], ["skill:rules/tone"], 1, 1),
    });
    const f = check(h, "rule-without-reader").findings;
    expect(f.map((x) => x.key)).toEqual(["rule-without-reader:citations"]);
  });
  it("an entity ref may be the rule read by id: the finding drops to info", () => {
    const h = run({
      c: rules(["tone"], ["entity:11111111-1111-4111-8111-111111111111"], 1, 1),
    });
    expect(check(h, "rule-without-reader").findings[0]).toMatchObject({
      tier: "info",
    });
  });
  it("says cannot tell, not none, when the contract capped the readers", () => {
    const h = run({ c: rules(["tone"], [], 0, 25, true) });
    expect(check(h, "rule-without-reader")).toMatchObject({
      status: "cannot_tell",
      findings: [],
    });
  });
  it("a guidance ref of any type whose slug names the rule counts: kind:, skill:, a namespaced slug", () => {
    for (const ref of ["kind:tone", "skill:tone", "skill:rules/tone"]) {
      const h = run({ c: rules(["tone"], [ref], 1, 1) });
      expect(check(h, "rule-without-reader"), ref).toMatchObject({
        status: "ok",
        findings: [],
      });
    }
    // ...and none at all is a finding.
    const none = run({ c: rules(["tone"], ["kind:voice"], 1, 1) });
    expect(check(none, "rule-without-reader").findings).toHaveLength(1);
  });
  it("the fix text names every way to read a rule", () => {
    const f = check(
      run({ c: rules(["tone"], [], 0, 0) }),
      "rule-without-reader"
    ).findings[0]!;
    for (const way of ["skill:<slug", "kind:"]) expect(f.fix).toContain(way);
  });
  it("no declared rule is missing, not ok", () => {
    expect(check(run({}), "rule-without-reader").status).toBe("missing");
  });
  it("refReadsRule matches the slug or its last segment only", () => {
    expect(refReadsRule("skill:tone", "tone")).toBe(true);
    expect(refReadsRule("skill:rules/tone", "tone")).toBe(true);
    expect(refReadsRule("skill:undertone", "tone")).toBe(false);
  });
});

describe("4 a relation stored as a property", () => {
  it("lists each with its id, naming the template fix", () => {
    const h = run({
      props: {
        ok: true,
        value: {
          rows: [{ id: "pd1", slug: "idea", kind: "post", updatedAt: NEW }],
          truncated: false,
        },
      },
    });
    const f = check(h, "relation-as-property").findings[0]!;
    expect(f).toMatchObject({
      key: "relation-as-property:post.idea",
      tier: "warn",
      recent: true,
    });
    expect(f.fix).toContain("relation: <slug>");
    expect(f.evidence[0]).toMatchObject({ id: "pd1" });
  });
  it("a failed read is unavailable", () => {
    expect(
      check(run({ props: { ok: false, error: "no" } }), "relation-as-property")
        .status
    ).toBe("unavailable");
  });
});

describe("5 a status with no owner", () => {
  const states = (...owned: Array<[string, Parameters<typeof state>[1]]>) =>
    owned.map(([k, o]) => state(k, o));
  it("one finding per kind, flagging the unowned statuses of the MAIN kind (warn); entry, human-only and terminal are exempt", () => {
    const c = withFlows(
      [],
      [
        { ...state("draft") },
        { ...state("review", { owners: 1 }) },
        { ...state("approved") },
        { ...state("published", { humanOnly: true }) },
        { ...state("done"), category: "done" },
        { ...state("dropped"), category: "lost" },
      ]
    );
    const f = check(run({ c }), "status-without-owner").findings;
    expect(f.map((x) => x.key)).toEqual(["status-without-owner:post"]);
    expect(f[0]).toMatchObject({ tier: "warn", evidenceTotal: 1 });
    expect(f[0]!.evidence[0]!.name).toBe("post:approved");
    expect(f[0]!.evidence[0]!.note).toContain("movedBy: nobody declared");
  });
  it("a kind no playbook owns a status of is moved by hand: a note, never a finding per column", () => {
    const c = withFlows([], states(["a", {}], ["b", {}], ["c", {}], ["d", {}]));
    const r = check(run({ c }), "status-without-owner");
    expect(r.findings).toEqual([]);
    expect(r.notes.join()).toContain("moved by hand");
  });
  it("every kind a space handles but a helper is a main kind: an `output` kind's unowned statuses warn too (several in `produces`, no `primary`)", () => {
    const c = contract();
    if (c.objects.status !== "derived") throw new Error("x");
    c.objects.value[0]!.role = "output";
    const f = check(run({ c }), "status-without-owner").findings;
    expect(f[0]!.tier).toBe("warn");
  });
  it("no check needs a `primary`: with no primary and two output kinds, BOTH are flagged warn and a helper stays info; no check is `missing` for want of a main kind", () => {
    const c = contract();
    if (c.objects.status !== "derived") throw new Error("x");
    const [first] = c.objects.value;
    const kindOf = (slug: string, role: "main" | "helper" | "output") => ({
      ...first!,
      profileSlug: slug,
      role,
    });
    c.objects.value = [
      kindOf("post", "output"),
      kindOf("newsletter", "output"),
      kindOf("story", "helper"),
    ];
    const h = run({ c });
    const f = check(h, "status-without-owner").findings;
    const tierOf = (slug: string) =>
      f.find((x) => x.key === `status-without-owner:${slug}`)?.tier;
    expect([tierOf("post"), tierOf("newsletter"), tierOf("story")]).toEqual([
      "warn",
      "warn",
      "info",
    ]);
    for (const id of [
      "status-without-owner",
      "playbook-undeclared-status",
      "items-stuck",
    ])
      expect(check(h, id).status, id).not.toBe("missing");
  });
  it("a helper kind's is only info", () => {
    const c = contract();
    if (c.objects.status !== "derived") throw new Error("x");
    c.objects.value[0]!.role = "helper";
    expect(check(run({ c }), "status-without-owner").findings[0]!.tier).toBe(
      "info"
    );
  });
  it("a kind with no lifecycle is missing, never invented or an error", () => {
    const c = contract({
      objects: {
        status: "derived",
        from: [],
        value: [
          {
            profileSlug: "post",
            role: "main",
            lifecycle: { status: "missing", reason: "none" },
          },
        ],
      },
    });
    expect(check(run({ c }), "status-without-owner")).toMatchObject({
      status: "missing",
      findings: [],
    });
  });
  it("an unreadable lifecycle is unavailable", () => {
    const c = contract({
      objects: {
        status: "derived",
        from: [],
        value: [
          {
            profileSlug: "post",
            role: "main",
            lifecycle: { status: "unavailable", from: [], error: "withheld" },
          },
        ],
      },
    });
    expect(check(run({ c }), "status-without-owner").status).toBe(
      "unavailable"
    );
  });
});

describe("6 a playbook naming a status no lifecycle declares", () => {
  it("is an error, copied from flow.of's own undeclaredStatuses", () => {
    const c = withFlows([
      { id: "a", name: "A", statuses: ["review"], undeclared: ["shipped"] },
      { id: "b", name: "B", statuses: ["review"] },
    ]);
    const h = run({ c });
    const f = check(h, "playbook-undeclared-status").findings;
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({
      key: "playbook-undeclared-status:a",
      tier: "error",
    });
    expect(f[0]!.evidence[0]!.note).toBe("shipped");
    expect(h.tiers.error).toBe(1);
  });
  it("a padded or object-valued status raises nothing here: flow.of trims and reads through stageOnApproved, and the contract carries its answer", () => {
    // The flow read answered `undeclaredStatuses: []` for a stage whose
    // subjectStatus is " review " and whose onApproved is { status: "approved" }.
    const c = withFlows([
      { id: "a", name: "A", statuses: ["review", "approved"], undeclared: [] },
    ]);
    expect(check(run({ c }), "playbook-undeclared-status").status).toBe("ok");
  });
  it("a kind with no declared lifecycle is not judged: missing, no error", () => {
    const c = contract({
      objects: {
        status: "derived",
        from: [],
        value: [
          {
            profileSlug: "post",
            role: "main",
            lifecycle: { status: "missing", reason: "none" },
          },
        ],
      },
    });
    const h = run({ c, playbooks: pbs([pb({ id: "a" })]) });
    const r = check(h, "playbook-undeclared-status");
    expect(r).toMatchObject({ status: "missing", findings: [] });
    expect(h.tiers.error).toBe(0);
  });
  it("a kind the space does not make is not read at all: the check says nothing about it", () => {
    const h = run({ playbooks: pbs([pb({ id: "a", subjectProfile: "zzz" })]) });
    expect(check(h, "playbook-undeclared-status").findings).toEqual([]);
  });
});

describe("7 always-on skills", () => {
  const skills = (modes: string[]) =>
    contract({
      skills: {
        status: "derived",
        from: [],
        value: modes.map((mode, i) => ({ slug: `s${i}`, mode })),
      },
    });
  it("one is fine, two warn", () => {
    expect(
      check(run({ c: skills(["always", "on-demand"]) }), "always-on-skills")
        .status
    ).toBe("ok");
    expect(
      check(run({ c: skills(["always", "always"]) }), "always-on-skills")
        .findings[0]
    ).toMatchObject({
      key: "always-on-skills",
      tier: "warn",
      evidenceTotal: 2,
    });
  });
});

describe("8 items stuck", () => {
  it("copies the watcher's count and invents no rule", () => {
    const c = contract();
    if (c.objects.status !== "derived") throw new Error("x");
    const lc = c.objects.value[0]!.lifecycle;
    if (lc.status !== "derived") throw new Error("x");
    lc.value.states[1]!.stuck = 3;
    const f = check(run({ c }), "items-stuck").findings;
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({
      key: "items-stuck:post:review",
      tier: "warn",
    });
    expect(f[0]!.what).toContain("3 ");
  });
  it("no status declares a stuck rule: ok", () => {
    expect(check(run({}), "items-stuck").status).toBe("ok");
  });
});

describe("ignores", () => {
  const two = pbs([
    pb({ id: "a", cron: "0 9 * * 1" }),
    pb({ id: "b", cron: "0 9 * * 2" }),
  ]);
  it("an ignore with a reason is shown as ignored, not counted and not dropped", () => {
    const h = run({
      playbooks: two,
      ignores: {
        "playbook-overlap:post:weekly": {
          reason: "one is Monday news, one Tuesday",
        },
      },
    });
    expect(check(h, "playbook-overlap").findings).toEqual([]);
    expect(h.ignored).toEqual([
      expect.objectContaining({
        key: "playbook-overlap:post:weekly",
        reason: "one is Monday news, one Tuesday",
      }),
    ]);
    expect(h.tiers.warn).toBe(run({}).tiers.warn);
  });
  it("a check-wide ignore by check id works for a warn, and carries its tier", () => {
    const h = run({
      playbooks: two,
      ignores: { "playbook-overlap": { reason: "r" } },
    });
    expect(h.ignoredTotal).toBe(1);
    expect(h.ignored[0]!.tier).toBe("warn");
    expect(h.ignoredTiers.warn).toBe(1);
  });
  it("an ignore by check id never hides an error; an ignore by its own key does, and the tier stays visible", () => {
    const c = withFlows([
      { id: "a", name: "A", statuses: [], undeclared: ["shipped"] },
    ]);
    const byCheck = run({
      c,
      ignores: { "playbook-undeclared-status": { reason: "r" } },
    });
    expect(byCheck.tiers.error).toBe(1);
    expect(byCheck.ignoreProblems.join()).toContain(
      "does not cover its errors"
    );
    const byKey = run({
      c,
      ignores: { "playbook-undeclared-status:a": { reason: "known, fixing" } },
    });
    expect(byKey.tiers.error).toBe(0);
    expect(byKey.ignoredTiers.error).toBe(1);
    expect(byKey.ignored[0]).toMatchObject({
      tier: "error",
      reason: "known, fixing",
    });
  });
  it("an ignore on a check that was not evaluated says so, never 'matches nothing'", () => {
    const h = run({
      playbooks: { ok: false, error: "boom" },
      ignores: { "playbook-budget": { reason: "r" } },
    });
    expect(h.ignoreProblems.join()).toContain("were not evaluated");
    expect(h.ignoreProblems.join()).not.toContain("match no current finding");
  });
  it("an ignore with no reason is refused and said so; a stale one is counted", () => {
    const h = run({
      playbooks: two,
      ignores: {
        "playbook-overlap:post:weekly": {},
        "gone:x": { reason: "r" },
      },
    });
    expect(check(h, "playbook-overlap").findings).toHaveLength(1);
    expect(h.ignoreProblems.join("|")).toContain("has no reason");
    expect(h.ignoreProblems.join("|")).toContain("match no current finding");
  });
  it("an unreadable ignore store is said, and nothing is hidden", () => {
    const h = assembleSpaceHealth({
      now: NOW,
      since: NOW,
      contract: contract(),
      playbooks: two,
      relationProperties: { ok: true, value: { rows: [], truncated: false } },
      ignores: { ok: false, error: "db down" },
      outputs: NO_OUTPUTS,
      automations: NO_AUTOMATIONS,
      frameLoads: LIGHT_FRAMES,
    });
    expect(h.ignoreProblems[0]).toContain("db down");
    expect(check(h, "playbook-overlap").findings).toHaveLength(1);
  });
});

describe("recent and bounded", () => {
  it("marks a finding resting on a definition touched since the window", () => {
    const h = run({
      playbooks: pbs([
        pb({ id: "a", cron: "0 9 * * 1", updatedAt: NEW }),
        pb({ id: "b", cron: "0 9 * * 2" }),
      ]),
    });
    expect(h.changes.recentFindings).toBe(1);
  });
  it("sheds whole entries to fit, keeps totals, and says what went", () => {
    const rows = Array.from({ length: 60 }, (_, i) =>
      pb({
        id: `playbook-number-${i}`,
        name: `A long playbook name number ${i}`,
      })
    );
    const full = run({ playbooks: pbs(rows) });
    const fitted = fitSpaceHealth(full, 4000);
    expect(JSON.stringify(fitted).length).toBeLessThan(
      JSON.stringify(full).length
    );
    const b = check(fitted, "playbook-budget");
    expect(b.total).toBe(1);
    expect(b.findings[0]!.evidenceTotal).toBe(60);
    expect(b.findings[0]!.evidence.length).toBeLessThan(60);
    expect(fitted.shed!.evidence).toBeGreaterThan(0);
    expect(fitted.tiers).toEqual(full.tiers);
  });
  it("many kinds with no lifecycle make ONE note, and the report stays under the cap", () => {
    const c = contract({
      objects: {
        status: "derived",
        from: [],
        value: Array.from({ length: 40 }, (_, i) => ({
          profileSlug: `kind-number-${i}`,
          role: "output" as const,
          lifecycle: { status: "missing" as const, reason: "none" },
        })),
      },
    });
    const h = fitSpaceHealth(run({ c }));
    expect(check(h, "items-stuck").reason ?? "").toContain("40 kind(s)");
    expect(JSON.stringify(h).length).toBeLessThan(HEALTH_MAX_CHARS);
    expect(h.shed?.overflow).toBeUndefined();
  });
  it("sheds notes and ignore problems too, and marks it", () => {
    const bad = Object.fromEntries(
      Array.from({ length: 200 }, (_, i) => [`bad-ignore-number-${i}`, {}])
    );
    const full = run({ ignores: bad });
    expect(JSON.stringify(full).length).toBeGreaterThan(HEALTH_MAX_CHARS);
    const h = fitSpaceHealth(full);
    expect(JSON.stringify(h).length).toBeLessThanOrEqual(HEALTH_MAX_CHARS);
    expect(h.shed!.problems).toBeGreaterThan(0);
    expect(h.shed!.overflow).toBeUndefined();
  });
  it("always marks overflow when nothing more can go", () => {
    const h = fitSpaceHealth(run({}), 100);
    expect(JSON.stringify(h).length).toBeGreaterThan(100);
    expect(h.shed?.overflow).toBe(true);
  });
  it("keeps ignored errors before ignored warns when the ignored list is shed", () => {
    const flows = Array.from({ length: 12 }, (_, i) => ({
      id: `f${i}`,
      name: `Flow ${i}`,
      statuses: [] as string[],
      undeclared: ["x"],
    }));
    const c = withFlows(flows);
    c.skills = {
      status: "derived",
      from: [],
      value: [
        { slug: "a", mode: "always" },
        { slug: "b", mode: "always" },
      ],
    };
    const ignores = Object.fromEntries(
      flows.map((f) => [
        `playbook-undeclared-status:${f.id}`,
        { reason: "known" },
      ])
    );
    const full = run({
      c,
      ignores: { ...ignores, "always-on-skills": { reason: "r" } },
    });
    expect(full.ignoredTiers).toMatchObject({ error: 12, warn: 1 });
    const h = fitSpaceHealth(full, 2500);
    expect(h.shed!.ignored).toBeGreaterThan(0);
    expect(h.ignoredTiers.error).toBe(12);
    expect(h.ignored.every((x) => x.tier === "error")).toBe(true);
  });
  it("the real default fits 20 playbooks well under the reply cap", () => {
    const rows = Array.from({ length: 20 }, (_, i) => pb({ id: `p${i}` }));
    expect(
      JSON.stringify(fitSpaceHealth(run({ playbooks: pbs(rows) }))).length
    ).toBeLessThan(HEALTH_MAX_CHARS);
  });
});

describe("9 produced vs declared", () => {
  const outputs = (
    v: Partial<HealthOutputsRead>
  ): SpaceHealthInputs["outputs"] => ({
    ok: true,
    value: {
      rows: [],
      recordKinds: [],
      withheldKinds: [],
      truncated: false,
      ...v,
    },
  });
  // The Bordeaux shape (space bccf27d7): a playbook that declares soirée and
  // venue, three runs, nothing made.
  const collect = pb({
    id: "collect",
    name: "Collect the evenings",
    subjectProfile: null,
    outputKinds: ["soiree", "venue", "document"],
  });
  const PVD = "produced-vs-declared";

  it("a declared kind none of the closed runs made is a warn, per kind", () => {
    const h = run({
      playbooks: pbs([collect]),
      outputs: outputs({
        rows: [{ playbookId: "collect", runs: 3, failedRuns: 0, produced: [] }],
        recordKinds: ["soiree", "venue"],
      }),
    });
    const c = check(h, PVD);
    expect(c.status).toBe("findings");
    expect(c.findings.map((f) => [f.key, f.tier])).toEqual([
      [`${PVD}:collect:soiree`, "warn"],
      [`${PVD}:collect:venue`, "warn"],
    ]);
    expect(c.findings[0]!.what).toContain(
      '3 run(s) within 14 days; none produced "soiree"'
    );
    expect(c.findings[0]!.evidence.map((e) => e.kind).sort()).toEqual([
      "kind",
      "playbook",
    ]);
    // `document` names no record kind: said, never judged.
    expect(c.notes.join("|")).toContain("name no record kind (document)");
    // The fixture contract already carries its own warn (an ownerless status):
    // this check adds exactly its two.
    expect(h.tiers.warn).toBe(run({}).tiers.warn + 2);
  });

  it("a declared kind one run made is no finding; a kind made but declared by nobody is info", () => {
    const c = contract();
    const h = run({
      c,
      playbooks: pbs([collect]),
      outputs: outputs({
        rows: [
          {
            playbookId: "collect",
            runs: 5,
            failedRuns: 0,
            produced: [
              { kind: "soiree", runs: 4 },
              { kind: "venue", runs: 1 },
              // The space declares `post` (the contract's kinds): declared.
              { kind: "post", runs: 1 },
              { kind: "note", runs: 2 },
            ],
          },
        ],
        recordKinds: ["soiree", "venue"],
      }),
    });
    expect(check(h, PVD).findings.map((f) => [f.key, f.tier])).toEqual([
      [`${PVD}:collect:note`, "info"],
    ]);
  });

  it("no playbook that declares an output kind is missing, and counted as not judged", () => {
    const h = run({ playbooks: pbs([pb({ id: "a" })]) });
    expect(check(h, PVD)).toMatchObject({ status: "missing", findings: [] });
    // A missing declaration is a fact, never a warning: the tiers are those of
    // the same space with no playbook at all.
    expect(h.tiers).toEqual(run({}).tiers);
    expect(h.unjudged.missing).toBe(
      h.checks.filter((x) => x.status === "missing").length
    );
    expect(h.unjudged.missing).toBeGreaterThanOrEqual(3);
  });

  it("no run in the window is cannot_tell, never ok", () => {
    const h = run({
      playbooks: pbs([collect]),
      outputs: outputs({ rows: [], recordKinds: ["soiree", "venue"] }),
    });
    const c = check(h, PVD);
    expect(c.status).toBe("cannot_tell");
    expect(c.reason).toContain("no");
    expect(c.findings).toEqual([]);
    expect(h.unjudged.cannot_tell).toBeGreaterThanOrEqual(1);
  });

  it("a playbook with no run beside one with runs is a note, and the other is judged", () => {
    const quiet = pb({ id: "quiet", name: "Quiet", outputKinds: ["soiree"] });
    const h = run({
      playbooks: pbs([collect, quiet]),
      outputs: outputs({
        rows: [{ playbookId: "collect", runs: 1, failedRuns: 0, produced: [] }],
        recordKinds: ["soiree", "venue"],
      }),
    });
    const c = check(h, PVD);
    expect(c.findings.every((f) => f.key.startsWith(`${PVD}:collect:`))).toBe(
      true
    );
    expect(c.notes.join("|")).toContain("no run within 14 days");
    expect(c.notes.join("|")).toContain("Quiet");
  });

  it("failed runs are runs: named in the finding, and runs that only failed are a finding, never cannot_tell", () => {
    const some = check(
      run({
        playbooks: pbs([collect]),
        outputs: outputs({
          rows: [
            {
              playbookId: "collect",
              runs: 3,
              failedRuns: 2,
              produced: [{ kind: "venue", runs: 1 }],
            },
          ],
          recordKinds: ["soiree", "venue"],
        }),
      }),
      PVD
    );
    expect(some.findings.map((f) => f.key)).toEqual([`${PVD}:collect:soiree`]);
    expect(some.findings[0]!.what).toContain(
      '3 run(s) within 14 days, 2 failed; none produced "soiree"'
    );
    expect(some.findings[0]!.fix).toContain("why it failed");
    const onlyFailed = check(
      run({
        playbooks: pbs([collect]),
        outputs: outputs({
          rows: [
            { playbookId: "collect", runs: 2, failedRuns: 2, produced: [] },
          ],
          recordKinds: ["soiree", "venue"],
        }),
      }),
      PVD
    );
    expect(onlyFailed.status).toBe("findings");
    expect(onlyFailed.findings.map((f) => [f.key, f.tier])).toEqual([
      [`${PVD}:collect:soiree`, "warn"],
      [`${PVD}:collect:venue`, "warn"],
    ]);
    expect(onlyFailed.findings[0]!.what).toContain(
      "2 run(s) within 14 days, 2 failed"
    );
  });

  it("a failed read is unavailable with its reason; the playbook read failing too", () => {
    expect(
      check(
        run({
          playbooks: pbs([collect]),
          outputs: { ok: false, error: "links down" },
        }),
        PVD
      )
    ).toMatchObject({ status: "unavailable", reason: "links down" });
    expect(
      check(run({ playbooks: { ok: false, error: "boom" } }), PVD)
    ).toMatchObject({ status: "unavailable", reason: "boom" });
  });

  it("a capped read of what runs made is cannot_tell: a warn would be a guess", () => {
    const c = check(
      run({
        playbooks: pbs([collect]),
        outputs: outputs({
          rows: [
            { playbookId: "collect", runs: 3, failedRuns: 0, produced: [] },
          ],
          recordKinds: ["soiree", "venue"],
          truncated: true,
        }),
      }),
      PVD
    );
    expect(c).toMatchObject({ status: "cannot_tell", findings: [] });
  });

  it("a kind the key's grant does not read is not judged; withheld playbooks are cannot_tell", () => {
    const c = check(
      run({
        playbooks: pbs([collect]),
        outputs: outputs({
          rows: [
            { playbookId: "collect", runs: 3, failedRuns: 0, produced: [] },
          ],
          recordKinds: ["soiree"],
          withheldKinds: ["venue"],
        }),
      }),
      PVD
    );
    expect(c.findings.map((f) => f.key)).toEqual([`${PVD}:collect:soiree`]);
    expect(c.notes.join("|")).toContain("grant does not read (venue)");
    expect(
      check(
        run({
          playbooks: pbs([collect]),
          playbooksWithheld:
            "this key's grant does not read this space's playbooks whole",
          outputs: outputs({
            rows: [
              { playbookId: "collect", runs: 3, failedRuns: 0, produced: [] },
            ],
            recordKinds: ["soiree", "venue"],
          }),
        }),
        PVD
      ).status
    ).toBe("cannot_tell");
  });

  it("unjudged counts exactly the missing and cannot_tell checks", () => {
    const h = run({ playbooks: { ok: false, error: "boom" } });
    expect(h.unjudged).toEqual({
      missing: h.checks.filter((x) => x.status === "missing").length,
      cannot_tell: h.checks.filter((x) => x.status === "cannot_tell").length,
    });
  });
});

describe("10 outputs undeclared (decision D3, option A)", () => {
  const OU = "outputs-undeclared";
  // The space declares no kind (no intent.produces, no primary).
  const bare = () =>
    contract({ objects: { status: "missing", reason: "no output kind" } });
  const autos = (
    rows: Array<{ id: string; name: string }>,
    withheld: string | null = null
  ): SpaceHealthInputs["automations"] => ({
    ok: true,
    value: {
      rows: rows.map((r) => ({ ...r, updatedAt: OLD })),
      truncated: false,
      withheld,
    },
  });

  it("a space with its own playbook and no declared output anywhere is ONE warn", () => {
    const h = run({ c: bare(), playbooks: pbs([pb({ id: "a" })]) });
    const c = check(h, OU);
    expect(c.findings.map((f) => [f.key, f.tier])).toEqual([[OU, "warn"]]);
    expect(c.findings[0]!.evidence.map((e) => [e.kind, e.id])).toEqual([
      ["playbook", "a"],
    ]);
  });

  it("an automation alone makes a working space too", () => {
    const c = check(
      run({ c: bare(), automations: autos([{ id: "au", name: "Daily" }]) }),
      OU
    );
    expect(c.findings.map((f) => f.tier)).toEqual(["warn"]);
    expect(c.findings[0]!.evidence[0]).toMatchObject({
      kind: "automation",
      id: "au",
    });
  });

  it("a library (no playbook of its own, no automation) never fires", () => {
    const c = check(
      run({ c: bare(), playbooks: pbs([pb({ id: "pw", podWide: true })]) }),
      OU
    );
    expect(c).toMatchObject({ status: "ok", findings: [] });
    expect(c.notes.join()).toContain("library");
  });

  it("a declaration anywhere is enough: intent.produces, or one playbook's expected outputs", () => {
    // The default contract declares `post` (intent.produces).
    expect(check(run({ playbooks: pbs([pb({ id: "a" })]) }), OU).status).toBe(
      "ok"
    );
    expect(
      check(
        run({
          c: bare(),
          playbooks: pbs([
            pb({ id: "a" }),
            pb({ id: "b", outputKinds: ["post"] }),
          ]),
        }),
        OU
      ).status
    ).toBe("ok");
  });

  it("a failed read is unavailable, never ok", () => {
    expect(
      check(
        run({
          c: contract({
            objects: { status: "unavailable", from: [], error: "space down" },
          }),
          playbooks: pbs([pb({ id: "a" })]),
        }),
        OU
      )
    ).toMatchObject({ status: "unavailable", reason: "space down" });
    expect(
      check(run({ c: bare(), playbooks: { ok: false, error: "boom" } }), OU)
    ).toMatchObject({ status: "unavailable", reason: "boom" });
    expect(
      check(
        run({ c: bare(), automations: { ok: false, error: "autos down" } }),
        OU
      )
    ).toMatchObject({ status: "unavailable", reason: "autos down" });
  });

  it("a capped or withheld read is cannot_tell, never a library and never a warn", () => {
    expect(
      check(
        run({
          c: bare(),
          playbooks: {
            ok: true,
            value: {
              rows: [pb({ id: "a" })],
              truncated: true,
              schedulesUnread: null,
            },
          },
        }),
        OU
      ).status
    ).toBe("cannot_tell");
    expect(
      check(run({ c: bare(), automations: autos([], "withheld") }), OU).status
    ).toBe("cannot_tell");
    expect(
      check(
        run({
          c: bare(),
          playbooks: pbs([pb({ id: "a" })]),
          playbooksWithheld: "withheld",
        }),
        OU
      ).status
    ).toBe("cannot_tell");
  });
});

describe("an ignore names the new checks' keys the way they are built", () => {
  it("outputs-undeclared has ONE finding, keyed by the check id alone; produced-vs-declared keys carry a playbook and a kind", () => {
    expect(healthIgnoreKeyRefusal("outputs-undeclared")).toBeNull();
    // Accepted, it would sit unmatched forever: refused when it is recorded.
    expect(healthIgnoreKeyRefusal("outputs-undeclared:x")).toContain(
      "has one finding"
    );
    expect(healthIgnoreKeyRefusal("produced-vs-declared")).toBeNull();
    expect(
      healthIgnoreKeyRefusal("produced-vs-declared:pb-1:soiree")
    ).toBeNull();
    expect(healthIgnoreKeyRefusal("produced-vs-declared:")).toContain(
      "names no finding"
    );
  });
});

describe("11 surface over budget (design aa6166ee, observe only)", () => {
  const SOB = "surface-over-budget";
  const frames = (
    rows: Array<{
      surfaceKind?: string;
      surfaceKey: string;
      loads?: number;
      p90Calls: number;
      p90Depth: number | null;
    }>,
    o: { truncated?: boolean; withheld?: string | null } = {}
  ): SpaceHealthInputs["frameLoads"] => ({
    ok: true,
    value: {
      rows: rows.map((r) => ({ surfaceKind: "cell", loads: 10, ...r })),
      truncated: o.truncated ?? false,
      withheld: o.withheld ?? null,
      budget: BUDGET,
    },
  });

  it("names each surface whose p90 calls or depth pass the budget, info; the rest are not named", () => {
    const h = run({
      frameLoads: frames([
        { surfaceKey: "cell:acme:chatty", p90Calls: 21, p90Depth: 2 },
        { surfaceKey: "cell:acme:deep", p90Calls: 8, p90Depth: 5 },
        // At the budget exactly: within it.
        { surfaceKey: "cell:acme:edge", p90Calls: 20, p90Depth: 4 },
        { surfaceKey: "cell:acme:light", p90Calls: 3, p90Depth: 1 },
        // No depth carried: judged on calls alone.
        { surfaceKey: "cell:acme:nodepth", p90Calls: 4, p90Depth: null },
        {
          surfaceKind: "document",
          surfaceKey: "d-1",
          p90Calls: 40,
          p90Depth: 9,
        },
      ]),
    });
    const c = check(h, SOB);
    expect(c.status).toBe("findings");
    expect(c.findings.map((f) => [f.key, f.tier]).sort()).toEqual(
      [
        [`${SOB}:cell:cell:acme:chatty`, "info"],
        [`${SOB}:cell:cell:acme:deep`, "info"],
        [`${SOB}:document:d-1`, "info"],
      ].sort()
    );
    const chatty = c.findings.find((f) => f.key.endsWith("chatty"))!;
    expect(chatty.what).toContain("p90 21 reads");
    expect(chatty.evidence[0]).toMatchObject({
      kind: "surface",
      name: "cell cell:acme:chatty",
    });
    expect(c.findings.find((f) => f.key.endsWith("d-1"))!.evidence[0]!.id).toBe(
      "d-1"
    );
    expect(h.tiers.info).toBeGreaterThanOrEqual(3);
  });

  it("every surface within budget is ok, with what was judged in a note", () => {
    const c = check(run({}), SOB);
    expect(c.status).toBe("ok");
    expect(c.findings).toEqual([]);
    expect(c.notes.join("|")).toContain("1 surface(s) measured");
  });

  it("no load with a load id is cannot_tell, never ok", () => {
    const c = check(run({ frameLoads: frames([]) }), SOB);
    expect(c.status).toBe("cannot_tell");
    expect(c.reason).toContain("no frame load");
    expect(c.findings).toEqual([]);
  });

  it("a log the key's grant does not read is cannot_tell with the reason; a failed read is unavailable", () => {
    const withheld = check(
      run({ frameLoads: frames([], { withheld: "grant says no" }) }),
      SOB
    );
    expect(withheld.status).toBe("cannot_tell");
    expect(withheld.reason).toContain("grant says no");
    const failed = check(
      run({ frameLoads: { ok: false, error: "log down" } }),
      SOB
    );
    expect(failed).toMatchObject({ status: "unavailable", reason: "log down" });
  });

  it("a capped read says the lighter surfaces were not judged", () => {
    const c = check(
      run({
        frameLoads: frames(
          [{ surfaceKey: "cell:a:b", p90Calls: 2, p90Depth: 1 }],
          {
            truncated: true,
          }
        ),
      }),
      SOB
    );
    expect(c.notes.join("|")).toContain("not judged");
  });

  it("its findings are ignored by their own key or by the check id", () => {
    expect(healthIgnoreKeyRefusal(SOB)).toBeNull();
    expect(healthIgnoreKeyRefusal(`${SOB}:cell:cell:acme:chatty`)).toBeNull();
    const h = run({
      frameLoads: frames([
        { surfaceKey: "cell:acme:chatty", p90Calls: 30, p90Depth: 1 },
      ]),
      ignores: { [`${SOB}:cell:cell:acme:chatty`]: { reason: "a dashboard" } },
    });
    expect(check(h, SOB).findings).toEqual([]);
    expect(h.ignored.map((x) => x.key)).toEqual([
      `${SOB}:cell:cell:acme:chatty`,
    ]);
  });
});
