/**
 * The eight space health checks on a hand-built contract: the pure assembler.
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
  PLAYBOOK_BUDGET,
  assembleSpaceHealth,
  cadenceOf,
  fitSpaceHealth,
  refReadsRule,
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

const pb = (o: Partial<HealthPlaybook> & { id: string }): HealthPlaybook => ({
  name: o.id,
  updatedAt: OLD,
  subjectProfile: "post",
  cron: null,
  statuses: [],
  podWide: false,
  ...o,
});

function run(o: {
  c?: SpaceContract;
  playbooks?: SpaceHealthInputs["playbooks"];
  props?: SpaceHealthInputs["relationProperties"];
  ignores?: unknown;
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
    expect(cadenceOf("*/15 * * * *")).toBe("hourly");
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
    const h = run({
      playbooks: pbs([
        pb({ id: "a", statuses: ["review"] }),
        pb({ id: "b", statuses: ["review"] }),
      ]),
    });
    expect(check(h, "playbook-overlap").findings[0]).toMatchObject({
      key: "playbook-overlap:post:status:review",
      tier: "info",
    });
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
  const many = (n: number) =>
    pbs(
      Array.from({ length: n }, (_, i) => pb({ id: `p${i}`, podWide: i === 0 }))
    );
  it(`is quiet at ${PLAYBOOK_BUDGET} and warns above (a soft lint)`, () => {
    expect(
      check(run({ playbooks: many(PLAYBOOK_BUDGET) }), "playbook-budget").status
    ).toBe("ok");
    const f = check(run({ playbooks: many(20) }), "playbook-budget").findings;
    expect(f[0]).toMatchObject({ key: "playbook-budget", tier: "warn" });
    expect(f[0]!.what).toContain("20 playbooks");
    expect(f[0]!.evidenceTotal).toBe(20);
  });
  it("a capped read says 'at least', never an exact count", () => {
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
    expect(check(h, "playbook-budget").findings[0]!.what).toContain(
      "1+ playbooks"
    );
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
  it("says cannot tell, not none, when the contract capped the readers", () => {
    const h = run({ c: rules(["tone"], [], 0, 25, true) });
    expect(check(h, "rule-without-reader")).toMatchObject({
      status: "cannot_tell",
      findings: [],
    });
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
  it("flags the unowned status of the MAIN kind (warn), skips the entry state and human-only", () => {
    const f = check(run({}), "status-without-owner").findings;
    expect(f.map((x) => x.key)).toEqual(["status-without-owner:post:approved"]);
    expect(f[0]).toMatchObject({ tier: "warn" });
    expect(f[0]!.evidence[0]!.note).toContain("movedBy: nobody declared");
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
  it("is an error, and names the status", () => {
    const h = run({
      playbooks: pbs([
        pb({ id: "a", statuses: ["review", "shipped"] }),
        pb({ id: "b", statuses: ["review"] }),
      ]),
    });
    const f = check(h, "playbook-undeclared-status").findings;
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({
      key: "playbook-undeclared-status:a",
      tier: "error",
    });
    expect(f[0]!.evidence[0]!.note).toBe("shipped");
    expect(h.tiers.error).toBe(1);
  });
  it("a kind with no lifecycle makes every status undeclared", () => {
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
    const h = run({ c, playbooks: pbs([pb({ id: "a", statuses: ["x"] })]) });
    expect(check(h, "playbook-undeclared-status").findings[0]!.what).toContain(
      "declares no lifecycle"
    );
  });
  it("a kind the space does not make is counted as not checked, not ok-by-silence", () => {
    const h = run({
      playbooks: pbs([pb({ id: "a", subjectProfile: "zzz", statuses: ["x"] })]),
    });
    const c = check(h, "playbook-undeclared-status");
    expect(c.findings).toEqual([]);
    expect(c.notes.join()).toContain("not checked");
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
  it("a check-wide ignore by check id works", () => {
    const h = run({
      playbooks: two,
      ignores: { "playbook-overlap": { reason: "r" } },
    });
    expect(h.ignoredTotal).toBe(1);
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
    const fitted = fitSpaceHealth(full, 1500);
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
  it("the real default fits 20 playbooks well under the reply cap", () => {
    const rows = Array.from({ length: 20 }, (_, i) => pb({ id: `p${i}` }));
    expect(
      JSON.stringify(fitSpaceHealth(run({ playbooks: pbs(rows) }))).length
    ).toBeLessThan(6000);
  });
});
