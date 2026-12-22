/**
 * The space brief — what an agent reads when it pins a space. Driven through
 * the REAL `buildSpaceBrief` with only its read seams stubbed (the lens-ranked
 * listing, the overlay read, the playbook door).
 *
 * The defect it exists for (2026-09-28): an agent pinned to Brand Library
 * filed brand assets as generic `file` entities because nothing it read named
 * `brand-asset`. So the assertions are about VALUES ARRIVING:
 *   - a kind this space OWNS reaches `keyKinds` even with zero entities;
 *   - a pod-wide kind with no rows here does NOT (it is not this space's);
 *   - a kind this space OVERLAYS, or holds entities of, does;
 *   - onboarding (framing, expertise, collect) reaches the brief;
 *   - only THIS space's playbooks, capped with a total;
 *   - empty sections are omitted, failed reads are `unavailable`.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { runWithGrant, type KeyGrant } from "@synap/database";

const h = vi.hoisted(() => ({
  ranked: [] as unknown[],
  rankedThrows: false,
  facts: {} as Record<string, Set<string>>,
  playbooks: [] as Array<Record<string, unknown>>,
  playbooksThrow: false,
  playbookInput: null as null | Record<string, unknown>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  const chain = (rows: () => unknown[]) => {
    const self: Record<string, unknown> = {
      from: () => self,
      where: () => self,
      limit: () => self,
      then: (r: (v: unknown[]) => unknown, j?: (e: unknown) => unknown) =>
        Promise.resolve(rows()).then(r, j),
    };
    return self;
  };
  return {
    ...actual,
    db: {
      select: () => chain(() => []),
    },
  };
});

// The facts have their own test (`profiles/space-relevance.pglite.test.ts`);
// the RULE over them is the real one.
vi.mock("../profiles/space-relevance.js", () => ({
  readSpaceKindFacts: async (_reader: unknown, workspaceId: string) => ({
    workspaceId,
    grantedKindIds: new Set(),
    overlaidKindIds: new Set(),
    producedKinds: new Set(),
    playbookKinds: new Set(),
    recordKinds: new Set(),
    viewKindIds: new Set(),
    hiddenKinds: new Set(),
    toldKinds: "all",
    ...h.facts,
  }),
}));

vi.mock("./start-here.js", () => ({
  readRankedLensProfiles: async () => {
    if (h.rankedThrows) throw new Error("listProfiles down");
    return h.ranked;
  },
}));

vi.mock("../../routers/hub-protocol/playbook-doors.js", () => ({
  listPlaybooksDoor: async (_id: unknown, input: Record<string, unknown>) => {
    h.playbookInput = input;
    if (h.playbooksThrow) throw new Error("playbooks down");
    return { playbooks: h.playbooks, nextCursor: null };
  },
}));

import {
  buildSpaceBrief,
  briefBytes,
  fitBrief,
  BRIEF_BUDGET_BYTES,
  BRIEF_PLAYBOOK_CAP,
  resolveSpacePurpose,
  type BuiltSpaceBrief,
} from "./space-brief.js";

const WS = "f001a1a7-56d1-4734-8b9a-cbbe9c28bb01";
const OTHER = "0000aaaa-0000-4000-8000-000000000000";

let rank = 0;
const row = (
  slug: string,
  opts: {
    workspaceId?: string | null;
    entityCount?: number;
    profileKind?: "kind" | "role";
    id?: string;
    description?: string;
  } = {}
) => ({
  profile: {
    id: opts.id ?? `id-${slug}`,
    slug,
    displayName: slug.replace(/-/g, " "),
    profileKind: opts.profileKind ?? "kind",
    workspaceId: opts.workspaceId ?? null,
    uiHints: opts.description ? { description: opts.description } : {},
  },
  rank: ++rank,
  score: opts.entityCount ? 1 : 0,
  entityCount: opts.entityCount ?? 0,
  lastActivityAt: null,
  origin: { origin: "core", group: "core" },
});

const brandLibrary = {
  id: WS,
  name: "Brand Library",
  description:
    "Reusable source of truth for brand identity, colors, typography, assets, tokens, templates, and generation rules.",
  settings: {
    onboarding: {
      goal: "Capture the brand's expressive DNA.",
      framing:
        "THE BRAND STRATEGIST: Act as a seasoned brand strategist.\n  Draw out how the brand sounds.",
      expertise: {
        starters: ["Propose voice as DO / DON'T pairs."],
        blindSpots: ["Brand = logo is the classic trap."],
        bar: "A stranger could write a paragraph that reads as THIS brand.",
      },
      collect: [
        {
          profileSlug: "brand-identity",
          what: "The core identity.",
          cardinality: "one",
        },
        {
          profileSlug: "brand-color",
          what: "Core colors.",
          cardinality: "few",
        },
      ],
    },
  },
};

const build = (workspace: Record<string, unknown> = brandLibrary) =>
  buildSpaceBrief({
    caller: {} as never,
    userId: "u1",
    scopes: ["mcp.read"],
    workspaceId: WS,
    workspace: workspace as never,
  }) as Promise<BuiltSpaceBrief>;

beforeEach(() => {
  rank = 0;
  h.ranked = [
    // Pod-wide, busy pod-wide but NOTHING here — not this space's kind.
    row("knowledge", { entityCount: 0 }),
    row("file", { entityCount: 0 }),
    // Owned by this space, still empty — the one the agent missed.
    row("brand-asset", {
      workspaceId: WS,
      description: "Reusable visual or media asset: logo, image, font, icon.",
    }),
    row("brand-color", { workspaceId: WS, entityCount: 3 }),
    row("brand-identity", { workspaceId: WS, entityCount: 1 }),
    // Owned by ANOTHER workspace, no rows here.
    row("deal", { workspaceId: OTHER }),
    // Global kind this space OVERLAYS (adds fields) — belongs.
    row("person", { id: "id-person" }),
    // Global kind this space HOLDS rows of — belongs.
    row("note", { entityCount: 2 }),
    // A role owned here — the brief lists KINDS.
    row("team-member", { workspaceId: WS, profileKind: "role" }),
  ];
  h.rankedThrows = false;
  h.facts = {
    overlaidKindIds: new Set(["id-person"]),
    recordKinds: new Set(["id-note", "id-brand-color", "id-brand-identity"]),
  };
  h.playbooks = [
    {
      id: "pb-own",
      name: "Build the brand kit",
      description: "Walk\n the kit.",
      workspaceId: WS,
    },
    {
      id: "pb-pod",
      name: "Pod-wide review",
      description: null,
      workspaceId: null,
    },
    {
      id: "pb-other",
      name: "Other space",
      description: null,
      workspaceId: OTHER,
    },
  ];
  h.playbooksThrow = false;
  h.playbookInput = null;
});

describe("buildSpaceBrief", () => {
  it("names the kinds that live in THIS space — owned (even empty), overlaid, or holding rows — root first", async () => {
    const brief = await build();
    const kinds = brief.keyKinds as Array<{
      slug: string;
      entityCount: number;
      description?: string;
    }>;
    expect(kinds.map((k) => k.slug)).toEqual([
      "brand-identity", // collect[0] — the root the template declares first
      "brand-color", // collect[1]
      "note", // then by rows held here
      "brand-asset",
      "person",
    ]);
    const asset = kinds.find((k) => k.slug === "brand-asset")!;
    expect(asset.entityCount).toBe(0);
    expect(asset.description).toMatch(/^Reusable visual or media asset/);
    expect(brief.keyKindsTotal).toBeUndefined();
  });

  it("lists every kind THE relevance rule calls own or used, even with no records", async () => {
    h.ranked = ["made", "worked", "granted", "viewed", "knowledge"].map((s) =>
      row(s)
    );
    h.facts = {
      producedKinds: new Set(["made"]),
      playbookKinds: new Set(["worked"]),
      grantedKindIds: new Set(["id-granted"]),
      viewKindIds: new Set(["id-viewed"]),
    };
    const kinds = (await build()).keyKinds as Array<{ slug: string }>;
    expect(kinds.map((k) => k.slug)).toEqual([
      "made",
      "worked",
      "granted",
      "viewed",
    ]);
  });

  it("carries the template's onboarding: purpose, persona, expertise, collect", async () => {
    const brief = await build();
    expect(brief.purpose).toMatch(/^Reusable source of truth for brand/);
    // Whitespace-collapsed: YAML folded prose arrives as one line.
    expect(brief.persona).toBe(
      "THE BRAND STRATEGIST: Act as a seasoned brand strategist. Draw out how the brand sounds."
    );
    expect(brief.expertise).toEqual({
      starters: ["Propose voice as DO / DON'T pairs."],
      blindSpots: ["Brand = logo is the classic trap."],
      bar: "A stranger could write a paragraph that reads as THIS brand.",
    });
    expect(brief.collect).toEqual([
      {
        kind: "brand-identity",
        what: "The core identity.",
        cardinality: "one",
      },
      { kind: "brand-color", what: "Core colors.", cardinality: "few" },
    ]);
    expect(brief.more).toMatch(/list_playbooks/);
  });

  it("carries the space's declared SKILLS, value for value", async () => {
    // The built brief is what MCP `set_workspace_focus` and the CLI's `orient`
    // hand a reader, so this is the door-level assertion for space-linked
    // skills: the declaration must arrive, not merely be typed.
    const brief = await build({
      ...brandLibrary,
      settings: {
        onboarding: {
          ...brandLibrary.settings.onboarding,
          skills: [
            {
              slug: "system/synap/creative-director",
              mode: "always",
              when: "any content ask",
            },
          ],
        },
      },
    });
    expect(brief.skills).toEqual([
      {
        slug: "system/synap/creative-director",
        mode: "always",
        when: "any content ask",
      },
    ]);
  });

  it("a space that declares no skills exposes none", async () => {
    expect((await build()).skills).toBeUndefined();
  });

  it("purpose falls back to the onboarding goal when no description is authored", async () => {
    const brief = await build({ ...brandLibrary, description: null });
    expect(brief.purpose).toBe("Capture the brand's expressive DNA.");
  });

  it("lists only THIS space's active playbooks, capped with a total", async () => {
    let brief = await build();
    expect(h.playbookInput).toMatchObject({
      workspaceId: WS,
      status: "active",
    });
    expect(brief.playbooks).toEqual({
      total: 1,
      items: [
        {
          id: "pb-own",
          name: "Build the brand kit",
          description: "Walk the kit.",
        },
      ],
    });
    h.playbooks = Array.from({ length: 11 }, (_, i) => ({
      id: `pb-${i}`,
      name: `P${i}`,
      description: null,
      workspaceId: WS,
    }));
    brief = await build();
    const pbs = brief.playbooks as { items: unknown[]; total: number };
    expect(pbs.total).toBe(11);
    expect(pbs.items).toHaveLength(BRIEF_PLAYBOOK_CAP);
  });

  it("omits empty sections entirely — no nulls, no empty arrays", async () => {
    h.ranked = [row("knowledge"), row("deal", { workspaceId: OTHER })];
    h.facts = {};
    h.playbooks = [];
    const brief = await build({
      id: WS,
      name: "Bare",
      description: null,
      settings: {},
    });
    expect(brief).toEqual({
      workspaceId: WS,
      name: "Bare",
      more: expect.any(String),
    });
  });

  it("a failed read is `unavailable`, never folded into 'none'", async () => {
    h.rankedThrows = true;
    h.playbooksThrow = true;
    const brief = await build();
    expect(brief.keyKinds).toEqual({ status: "unavailable" });
    expect(brief.playbooks).toEqual({ status: "unavailable" });
    // The authored half still arrives.
    expect(brief.persona).toBeDefined();
  });

  it("a template-sized brief fits the HARD byte budget, keeps every kind's slug, and names what it shed", async () => {
    const prose = (n: number) => "x".repeat(n);
    h.ranked = Array.from({ length: 11 }, (_, i) =>
      row(`brand-kind-${i}`, {
        workspaceId: WS,
        entityCount: i,
        description: prose(118),
      })
    );
    h.playbooks = Array.from({ length: 8 }, (_, i) => ({
      id: `00000000-0000-4000-8000-00000000000${i}`,
      name: `Playbook ${i}`,
      description: prose(118),
      workspaceId: WS,
    }));
    const big = {
      ...brandLibrary,
      settings: {
        onboarding: {
          ...brandLibrary.settings.onboarding,
          framing: prose(600),
          expertise: {
            starters: [prose(300), prose(300), prose(300)],
            blindSpots: [prose(300), prose(300), prose(300)],
            bar: prose(300),
          },
        },
      },
    };
    const brief = await build(big);
    expect(briefBytes(brief)).toBeLessThanOrEqual(BRIEF_BUDGET_BYTES);
    // Non-vacuity: the untrimmed input really was over budget.
    expect(brief.trimmed?.[0]).toBe("expertise.starters");
    // The kinds are the reason the brief exists — every slug survives.
    expect(
      (brief.keyKinds as Array<{ slug: string }>).map((k) => k.slug)
    ).toHaveLength(11);
    expect(brief.keyKindsTotal).toBeUndefined();
    // Totals stay true even when a list tail is dropped.
    const pbs = brief.playbooks as { total: number };
    expect(pbs.total).toBe(8);
    expect(Object.keys(brief).at(-1)).toBe("more");
  });

  it("a Brand-Library-shaped brief keeps its persona and every kind inside the 2 KB cap", async () => {
    // Field LENGTHS measured from synap-app `brand-library.yaml` (2026-09-28):
    // framing 372, starters 280/300/297, blindSpots 272/275/241, bar 238,
    // 5 collect rows (what 68/87/64/24/46), 10 owned kinds (desc 77–109).
    // Built through the real assembly from the real YAML it lands at 1987 B
    // and keeps the persona; at the old 1536 B cap it shed the persona AND
    // every kind description — the voice the template declares never arrived.
    const prose = (n: number) => "y".repeat(n);
    const kindDesc = [89, 77, 79, 109, 91, 101, 92, 90, 96, 99];
    const slugs = [
      "brand-identity",
      "brand-color",
      "brand-font",
      "brand-asset",
      "brand-reference",
      "brand-token-set",
      "brand-voice-guide",
      "brand-rule",
      "brand-template",
      "brand-component",
    ];
    h.ranked = slugs.map((slug, i) =>
      row(slug, {
        workspaceId: WS,
        entityCount: 4,
        description: prose(kindDesc[i]!),
      })
    );
    h.playbooks = [];
    const brief = await build({
      ...brandLibrary,
      settings: {
        onboarding: {
          goal: prose(180),
          framing: prose(372),
          expertise: {
            starters: [prose(280), prose(300), prose(297)],
            blindSpots: [prose(272), prose(275), prose(241)],
            bar: prose(238),
          },
          collect: [
            ["brand-identity", 68],
            ["brand-voice-guide", 87],
            ["brand-rule", 64],
            ["brand-color", 24],
            ["brand-font", 46],
          ].map(([profileSlug, n]) => ({
            profileSlug,
            what: prose(n as number),
            cardinality: "few",
          })),
        },
      },
    });
    expect(briefBytes(brief)).toBeLessThanOrEqual(BRIEF_BUDGET_BYTES);
    // Non-vacuity: it WAS over budget, so the ladder ran — and stopped
    // before the persona.
    expect(brief.trimmed).toEqual([
      "expertise.starters",
      "expertise.blindSpots",
      "collect.what",
      "expertise",
      "collect",
      "keyKinds.description:60",
    ]);
    // The persona arrives (capped at the prose cap), and every kind keeps prose.
    expect(brief.persona).toHaveLength(240);
    const kinds = brief.keyKinds as Array<{
      slug: string;
      description?: string;
    }>;
    expect(kinds.every((k) => (k.description?.length ?? 0) === 60)).toBe(true);
    expect((brief.keyKinds as unknown[]).length).toBe(10);
    expect(BRIEF_BUDGET_BYTES).toBe(2048);
  });

  it("a space's SKILLS and rule keys outlive the ladder that once shed rules", async () => {
    // Both readers of this brief — the CLI's `orient` and the IS turn, which
    // PREPENDS the `always` ones — read THIS object. So shedding `skills` does
    // not drop a reminder (as shedding `rules` does: the pod applies those
    // anyway), it drops the feature: the skill is linked and nothing shows it.
    // Measured 2026-10-06: Brand's brief reaches the `rules` rung at 1895 B, so
    // the original placement — skills immediately after rules — shed the skill
    // in exactly the spaces that needed it.
    const prose = (n: number) => "z".repeat(n);
    h.ranked = Array.from({ length: 10 }, (_, i) =>
      row(`kind-${i}`, {
        workspaceId: WS,
        entityCount: 1,
        description: prose(90),
      })
    );
    h.playbooks = Array.from({ length: 8 }, (_, i) => ({
      id: `00000000-0000-4000-8000-00000000000${i}`,
      name: `A long playbook name number ${i} ${prose(60)}`,
      description: prose(118),
      workspaceId: WS,
    }));
    const brief = await build({
      ...brandLibrary,
      settings: {
        onboarding: {
          ...brandLibrary.settings.onboarding,
          purpose: prose(240),
          rules: Array.from({ length: 6 }, (_, i) => ({
            key: `rule-${i}-${prose(24)}`,
          })),
          skills: [
            {
              slug: "creative-director",
              mode: "always",
              when: "every content ask in this space",
            },
          ],
        },
      },
    });

    expect(briefBytes(brief)).toBeLessThanOrEqual(BRIEF_BUDGET_BYTES);
    // Non-vacuity: the ladder really did run past where `rules` used to be
    // shed (the rung right before `playbooks.items`)…
    expect(brief.trimmed).toContain("playbooks.items");
    // …and the rule keys (protected since 2026-12-01) and the space's
    // declared skills survived it.
    expect(brief.trimmed).not.toContain("rules");
    expect(brief.rules).toHaveLength(6);
    expect(brief.trimmed).not.toContain("skills");
    expect(brief.skills).toEqual([
      {
        slug: "creative-director",
        mode: "always",
        when: "every content ask in this space",
      },
    ]);
  });

  it("a space's SKILLS outlive the kind-prose drop too — the LIVE Brand shape reaches the tail", async () => {
    // The test above stops at the `rules` rung. The live Brand brief (2026-10-07,
    // pod build 30f89657) went FURTHER: persona shed, then `fitBrief`'s tail
    // dropped every kind description — `trimmed` ended in "keyKinds.description",
    // a label only the tail pushes. A `skills` rung inside the LADDER fires
    // before that tail, so the skill was shed on the one space that declares it.
    const prose = (n: number) => "z".repeat(n);
    h.ranked = Array.from({ length: 14 }, (_, i) =>
      row(`brand-kind-slug-${i}-${prose(14)}`, {
        workspaceId: WS,
        entityCount: 3,
        description: prose(120),
      })
    );
    const brief = await build({
      ...brandLibrary,
      settings: {
        onboarding: {
          ...brandLibrary.settings.onboarding,
          purpose: prose(240),
          framing: prose(240),
          rules: Array.from({ length: 3 }, (_, i) => ({ key: `rule-${i}` })),
          skills: [{ slug: "creative-director", mode: "on-demand" }],
        },
      },
    });

    expect(briefBytes(brief)).toBeLessThanOrEqual(BRIEF_BUDGET_BYTES);
    // The defect first: the declared skill must not be what got shed…
    expect(brief.trimmed).not.toContain("skills");
    expect(brief.skills).toEqual([
      { slug: "creative-director", mode: "on-demand" },
    ]);
    // …and non-vacuity: this DID reach the tail (the label only the tail pushes).
    expect(brief.trimmed).toContain("keyKinds.description");
    // Kind NAMES are the brief's reason to exist: they outlive the skill.
    expect((brief.keyKinds as unknown[]).length).toBeGreaterThan(1);
  });

  it("the playbook LIST is shed before purpose, persona, the root anchor and the kinds", async () => {
    const prose = (n: number) => "z".repeat(n);
    // Kind prose 80 (was 90): the rule keys below are protected since
    // 2026-12-01, so they now stay where the ladder used to shed them.
    h.ranked = Array.from({ length: 8 }, (_, i) =>
      row(`kind-${i}`, {
        workspaceId: WS,
        entityCount: 1,
        description: prose(80),
      })
    );
    h.playbooks = Array.from({ length: 8 }, (_, i) => ({
      id: `00000000-0000-4000-8000-00000000000${i}`,
      name: `A long playbook name number ${i} ${prose(60)}`,
      description: prose(118),
      workspaceId: WS,
    }));
    const brief = await build({
      ...brandLibrary,
      // No authored description, so the ladder reaches brief.purpose.
      description: null,
      settings: {
        onboarding: {
          purpose: prose(230),
          framing: prose(372),
          anchors: [
            { profileSlug: "kind-0", role: "root", entityId: "e-root" },
            { profileSlug: "kind-1", role: "context", limit: 5 },
          ],
          rules: [{ key: "rule-a", ruleId: "r1" }, { key: "rule-b" }],
        },
      },
    });
    expect(briefBytes(brief)).toBeLessThanOrEqual(BRIEF_BUDGET_BYTES);
    // Non-vacuity: the list really was shed, its total kept.
    expect(brief.trimmed).toContain("playbooks.items");
    // Emptied, never removed: published CLIs read `items.length`.
    expect(brief.playbooks).toEqual({ items: [], total: 8 });
    expect(brief.purpose).toHaveLength(230);
    expect(brief.persona).toBeDefined();
    expect(brief.anchors?.root).toEqual({ kind: "kind-0", entityId: "e-root" });
    const kinds = brief.keyKinds as Array<{ description?: string }>;
    expect(kinds).toHaveLength(8);
    // Kind prose was not touched: the list went first.
    expect(kinds.every((k) => k.description?.length === 80)).toBe(true);
    // The rule keys are protected: never shed.
    expect(brief.rules).toEqual(["rule-a", "rule-b"]);
  });

  it("W3 steady-state fields arrive: anchors, rule keys; the authored description outranks brief.purpose", async () => {
    const brief = await build({
      ...brandLibrary,
      settings: {
        onboarding: {
          ...brandLibrary.settings.onboarding,
          purpose: "Read the brand before generating anything.",
          anchors: [
            { profileSlug: "brand-identity", role: "root", entityId: "e1" },
            { profileSlug: "brand-rule", role: "context" },
            { profileSlug: "brand-rule", role: "context" },
            { profileSlug: "", role: "root" },
          ],
          rules: [{ key: "brand-store-typed", ruleId: "r1" }, { nokey: 1 }],
        },
      },
    });
    // ONE ladder: the user's authored description wins over brief.purpose.
    expect(brief.purpose).toBe(brandLibrary.description);
    expect(brief.anchors).toEqual({
      root: { kind: "brand-identity", entityId: "e1" },
      context: ["brand-rule"],
    });
    expect(brief.rules).toEqual(["brand-store-typed"]);
  });

  describe("context anchors with ids, and fetch hints", () => {
    const uuid = (i: number) =>
      `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
    const withBrief = (onboarding: Record<string, unknown>) =>
      build({
        ...brandLibrary,
        settings: {
          onboarding: { ...brandLibrary.settings.onboarding, ...onboarding },
        },
      });

    it("(a) serves context anchors WITH their entity ids, capped at 8; `context` keeps the kind slugs", async () => {
      const brief = await withBrief({
        anchors: [
          { profileSlug: "brand-identity", role: "root", entityId: "e-root" },
          ...Array.from({ length: 11 }, (_, i) => ({
            profileSlug: `ctx-${i}`,
            role: "context",
            entityId: uuid(i),
          })),
          // No id: only in `context`, never a ref. A repeated id: once.
          { profileSlug: "no-id", role: "context" },
          { profileSlug: "ctx-0", role: "context", entityId: uuid(0) },
        ],
      });
      const refs = brief.anchors?.contextRefs ?? [];
      expect(refs).toHaveLength(8);
      expect(refs[0]).toEqual({ kind: "ctx-0", entityId: uuid(0) });
      expect(refs[7]).toEqual({ kind: "ctx-7", entityId: uuid(7) });
      expect(brief.anchors?.context).toContain("no-id");
      expect(brief.anchors?.context).toContain("ctx-10");
      expect(brief.anchors?.root).toEqual({
        kind: "brand-identity",
        entityId: "e-root",
      });
    });

    it("(b) serves the stored fetch hints, clipped, skipping empty ones", async () => {
      const brief = await withBrief({
        fetch: [
          { profileSlug: "brand-rule", note: "the do's and don'ts" },
          { query: "brand voice", note: "tone" },
          { note: "a hint with nothing to fetch" },
          ...Array.from({ length: 9 }, (_, i) => ({ query: `q${i}` })),
        ],
      });
      expect(brief.fetch).toHaveLength(6);
      expect(brief.fetch?.[0]).toEqual({
        kind: "brand-rule",
        note: "the do's and don'ts",
      });
      expect(brief.fetch?.[1]).toEqual({ query: "brand voice", note: "tone" });
      expect(brief.fetch?.[2]).toEqual({ query: "q0" });
      const none = await build();
      expect(none).not.toHaveProperty("fetch");
      expect(none.anchors?.contextRefs).toBeUndefined();
    });

    it("(c) many anchors and hints hold 2,048 bytes, and go BEFORE rules", async () => {
      const prose = (n: number) => "z".repeat(n);
      h.ranked = Array.from({ length: 8 }, (_, i) =>
        row(`kind-${i}`, {
          workspaceId: WS,
          entityCount: 1,
          description: prose(80),
        })
      );
      const onboarding = {
        purpose: prose(230),
        framing: prose(240),
        anchors: [
          { profileSlug: "kind-0", role: "root", entityId: uuid(99) },
          ...Array.from({ length: 12 }, (_, i) => ({
            profileSlug: `context-kind-${i}`,
            role: "context",
            entityId: uuid(i),
          })),
        ],
        fetch: Array.from({ length: 8 }, (_, i) => ({
          profileSlug: `kind-${i}`,
          query: prose(100),
          note: prose(100),
        })),
        rules: Array.from({ length: 5 }, (_, i) => ({ key: `rule-key-${i}` })),
      };
      const brief = await build({
        ...brandLibrary,
        description: null,
        settings: { onboarding },
      });
      expect(briefBytes(brief)).toBeLessThanOrEqual(BRIEF_BUDGET_BYTES);
      // Non-vacuity: both new parts really were shed, fetch first.
      const t = brief.trimmed ?? [];
      expect(t).toContain("fetch");
      expect(t).toContain("anchors.contextRefs");
      expect(t.indexOf("fetch")).toBeLessThan(t.indexOf("anchors.contextRefs"));
      expect(brief.fetch).toBeUndefined();
      expect(brief.anchors?.contextRefs).toBeUndefined();
      // Rules are protected: still all there, and never named in `trimmed`.
      expect(brief.rules).toHaveLength(5);
      expect(t.some((n) => n.startsWith("rules"))).toBe(false);
      expect(brief.anchors?.root).toEqual({
        kind: "kind-0",
        entityId: uuid(99),
      });
    });

    it("(c2) a brief with a few anchors and hints keeps them all, untrimmed, under budget", async () => {
      const brief = await withBrief({
        anchors: [
          { profileSlug: "brand-rule", role: "context", entityId: uuid(1) },
        ],
        fetch: [{ profileSlug: "brand-color", note: "palette" }],
      });
      expect(brief.trimmed).toBeUndefined();
      expect(brief.anchors?.contextRefs).toHaveLength(1);
      expect(brief.fetch).toHaveLength(1);
      expect(briefBytes(brief)).toBeLessThanOrEqual(BRIEF_BUDGET_BYTES);
    });
  });

  it("a small brief is untrimmed, and a name that only restates the slug is omitted", async () => {
    const brief = await build();
    expect(brief.trimmed).toBeUndefined();
    const kinds = brief.keyKinds as Array<{ slug: string; name?: string }>;
    expect(kinds.find((k) => k.slug === "brand-asset")).not.toHaveProperty(
      "name"
    );
    expect(briefBytes(brief)).toBeLessThanOrEqual(BRIEF_BUDGET_BYTES);
  });
});

describe("the PROTECTED block — purpose, persona, always skill refs, rule keys", () => {
  // The defect (audit 56cda355, 2026-12-01): the IS prepends a space's
  // `always` skills from THIS fitted brief, and `fitBrief`'s tail deleted the
  // whole `skills` list before any kind name — so Content OS's
  // creative-director never reached an agent turn; `rules` went in the ladder.
  const prose = (n: number, c = "p") => c.repeat(n);
  const ALWAYS = { slug: "creative-director", mode: "always" as const };
  const onDemand = (i: number) => ({
    slug: `on-demand-skill-${i}`,
    mode: "on-demand" as const,
    when: `When the ask is about topic number ${i} ${prose(60, "w")}`,
  });
  const contentOsShaped = (over: Record<string, unknown> = {}) => ({
    ...brandLibrary,
    description: null,
    settings: {
      onboarding: {
        ...brandLibrary.settings.onboarding,
        purpose: prose(240),
        framing: prose(372, "f"),
        rules: Array.from({ length: 3 }, (_, i) => ({ key: `rule-key-${i}` })),
        skills: [
          { ...ALWAYS, when: "Every content ask in this space" },
          ...Array.from({ length: 11 }, (_, i) => onDemand(i)),
        ],
        ...over,
      },
    },
  });
  const manyKinds = (n: number, slugLen: number) => {
    h.ranked = Array.from({ length: n }, (_, i) =>
      row(`k${String(i).padStart(2, "0")}-${prose(slugLen, "s")}`, {
        workspaceId: WS,
        entityCount: 2,
        description: prose(118, "d"),
      })
    );
  };

  it("(a) an oversized brief keeps the protected block and sheds the rest in the documented order", async () => {
    manyKinds(12, 20);
    const brief = await build(contentOsShaped());
    expect(briefBytes(brief)).toBeLessThanOrEqual(BRIEF_BUDGET_BYTES);
    // The protected block, value for value (persona clipped at 240 + "…").
    expect(brief.purpose).toBe(prose(240));
    expect(brief.persona).toBe(`${prose(239, "f")}…`);
    expect(brief.rules).toEqual(["rule-key-0", "rule-key-1", "rule-key-2"]);
    expect(brief.skills).toContainEqual(ALWAYS);
    // The documented order: ladder rungs, then kind prose, then the skills'
    // shed-able half (`when`, then the on-demand refs).
    const t = brief.trimmed ?? [];
    const at = (name: string) => {
      expect(t, name).toContain(name);
      return t.indexOf(name);
    };
    expect(at("playbooks.items")).toBeLessThan(at("keyKinds.description:60"));
    expect(at("keyKinds.description:60")).toBeLessThan(
      at("keyKinds.description")
    );
    expect(at("keyKinds.description")).toBeLessThan(at("skills.when"));
    for (const kept of ["rules", "persona", "skills", "purpose"])
      expect(t).not.toContain(kept);
  });

  it("(b) an always and an on-demand skill: only the always ref is protected", async () => {
    // Small brief: both arrive, `when` included.
    const small = await build(
      contentOsShaped({ framing: "short", skills: [ALWAYS, onDemand(0)] })
    );
    expect(small.trimmed ?? []).not.toContain("skills.onDemand");
    expect(small.skills).toEqual([ALWAYS, onDemand(0)]);
    // Over budget down to the skills: the on-demand ref goes, the always
    // ref stays as `{ slug, mode }` — the exact shape the IS filters on.
    // The on-demand refs carry no `when` here, so only the on-demand step
    // can shed them; the kinds are long enough that the tail reaches it.
    manyKinds(12, 60);
    const brief = await build(
      contentOsShaped({
        skills: [
          { ...ALWAYS, when: prose(200, "w") },
          ...Array.from({ length: 11 }, (_, i) => ({
            slug: `on-demand-skill-${i}`,
            mode: "on-demand" as const,
          })),
        ],
      })
    );
    expect(briefBytes(brief)).toBeLessThanOrEqual(BRIEF_BUDGET_BYTES);
    expect(brief.skills).toEqual([ALWAYS]);
    expect(brief.trimmed).toContain("skills.onDemand");
  });

  it("(c) the tail-loop trap: even when the tail reaches kind NAMES, the protected block is still there", async () => {
    // A ladder rung named "last" is not last when a tail runs after it (pod
    // lesson a4cbd3ea). So drive the tail past the skills to the kind NAMES —
    // the last step it has — and assert the block outlived every step.
    manyKinds(12, 60);
    const brief = await build(
      contentOsShaped({
        rules: Array.from({ length: 6 }, (_, i) => ({
          key: `rule-key-${i}-${prose(30, "r")}`,
        })),
      })
    );
    expect(briefBytes(brief)).toBeLessThanOrEqual(BRIEF_BUDGET_BYTES);
    expect(brief.purpose).toBe(prose(240));
    expect(brief.persona).toBe(`${prose(239, "f")}…`);
    expect(brief.rules).toHaveLength(6);
    expect(brief.skills).toEqual([ALWAYS]);
    // Non-vacuity: the tail ran to its final step (only it pushes this).
    expect(brief.trimmed).toContain("keyKinds.items");
    expect(brief.keyKindsTotal).toBe(12);
  });

  // Literal inputs (never derived from the constants asserted on): a ref of
  // 49 bytes is one over the 48-byte bound; `a(i)` is 47 bytes, `r(i)` 48.
  const longRef = "l".repeat(49);
  const a = (i: number) => `a${i}-${"a".repeat(44)}`;
  const r = (i: number) => `r${String(i).padStart(2, "0")}-${"r".repeat(44)}`;
  const lone =
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

  it("(d) over budget, the block shrinks only to its floor: refs beyond it go last first, then the persona is clipped by bytes", async () => {
    manyKinds(12, 60);
    const brief = await build(
      contentOsShaped({
        purpose: "é".repeat(240),
        framing: "é".repeat(240),
        skills: [
          { slug: longRef, mode: "always" },
          ...Array.from({ length: 7 }, (_, i) => ({
            slug: a(i),
            mode: "always" as const,
          })),
          onDemand(0),
        ],
        rules: [
          { key: longRef },
          ...Array.from({ length: 10 }, (_, i) => ({ key: r(i) })),
        ],
      })
    );
    expect(briefBytes(brief)).toBeLessThanOrEqual(2048);
    // The floor: the first four always refs within 48 bytes, the first six
    // rule keys within 48 bytes; the 49-byte refs and the rest are shed.
    expect(brief.skills).toEqual(
      [0, 1, 2, 3].map((i) => ({ slug: a(i), mode: "always" }))
    );
    expect(brief.rules).toEqual([0, 1, 2, 3, 4, 5].map(r));
    // The "+k more": every declared key is counted.
    expect(brief.rulesTotal).toBe(11);
    // Never silent, and in the documented order: kind names, then refs
    // beyond the floor, then the persona clipped by bytes.
    const t = brief.trimmed ?? [];
    const at = (name: string) => {
      expect(t, name).toContain(name);
      return t.indexOf(name);
    };
    expect(at("keyKinds.items")).toBeLessThan(at("rules.bounded"));
    expect(at("rules.bounded")).toBeLessThan(at("skills.always.bounded"));
    expect(at("skills.always.bounded")).toBeLessThan(at("persona:bytes"));
    expect(brief.persona?.endsWith("…")).toBe(true);
    expect(brief.purpose?.startsWith("é".repeat(60))).toBe(true);
  });

  it("(e) 'é' prose: 400 two-byte characters each, 4 always refs and 6 keys in the floor — the brief still fits, by bytes", async () => {
    manyKinds(12, 20);
    const brief = await build(
      contentOsShaped({
        purpose: "é".repeat(400),
        framing: "é".repeat(400),
        skills: Array.from({ length: 4 }, (_, i) => ({
          slug: `always-skill-${i}-${"x".repeat(30)}`,
          mode: "always" as const,
        })),
        rules: Array.from({ length: 6 }, (_, i) => ({
          key: `rule-key-${i}-${"y".repeat(35)}`,
        })),
      })
    );
    expect(briefBytes(brief)).toBeLessThanOrEqual(2048);
    expect(brief.trimmed).toContain("persona:bytes");
    // Inside the floor: nothing protected was dropped to make room.
    expect(brief.skills).toHaveLength(4);
    expect(brief.rules).toHaveLength(6);
    expect(brief.rulesTotal).toBeUndefined();
    expect(brief.persona?.endsWith("…")).toBe(true);
    expect(brief.purpose).toBeDefined();
  });

  it("(f) emoji at the cut: no lone surrogate reaches the wire, and the clip is by whole code points", async () => {
    manyKinds(12, 20);
    const brief = await build(
      contentOsShaped({
        // 239 UTF-16 units would end on a high surrogate.
        purpose: "😀".repeat(200),
        framing: "😀".repeat(200),
        skills: Array.from({ length: 4 }, (_, i) => ({
          slug: `always-skill-${i}-${"x".repeat(30)}`,
          mode: "always" as const,
        })),
        rules: Array.from({ length: 6 }, (_, i) => ({
          key: `rule-key-${i}-${"y".repeat(35)}`,
        })),
      })
    );
    expect(briefBytes(brief)).toBeLessThanOrEqual(2048);
    expect(brief.trimmed).toContain("persona:bytes");
    expect(lone.test(brief.purpose ?? "")).toBe(false);
    expect(lone.test(brief.persona ?? "")).toBe(false);
    expect(JSON.stringify(brief)).not.toMatch(/\\ud[89ab]/i);
  });

  it("(g) CJK prose (3 bytes a character) with one always skill and three rules fits", async () => {
    manyKinds(12, 20);
    const brief = await build(
      contentOsShaped({
        purpose: "漢".repeat(400),
        framing: "語".repeat(400),
        skills: [ALWAYS],
      })
    );
    expect(briefBytes(brief)).toBeLessThanOrEqual(2048);
    expect(brief.trimmed).toContain("persona:bytes");
    expect(brief.skills).toEqual([ALWAYS]);
    expect(brief.rules).toEqual(["rule-key-0", "rule-key-1", "rule-key-2"]);
    expect(brief.persona?.endsWith("…")).toBe(true);
  });

  it("(h) quotes and backslashes (escaped to 2 bytes each) fit, and the clip never splits an escape", async () => {
    manyKinds(12, 20);
    const brief = await build(
      contentOsShaped({
        purpose: '"'.repeat(400),
        framing: "\\".repeat(400),
        skills: Array.from({ length: 4 }, (_, i) => ({
          slug: `always-skill-${i}-${"x".repeat(30)}`,
          mode: "always" as const,
        })),
        rules: Array.from({ length: 6 }, (_, i) => ({
          key: `rule-key-${i}-${"y".repeat(35)}`,
        })),
      })
    );
    expect(briefBytes(brief)).toBeLessThanOrEqual(2048);
    expect(brief.trimmed).toContain("persona:bytes");
    expect(brief.persona).toMatch(/^\\+…$/);
    expect(JSON.parse(JSON.stringify(brief))).toEqual(brief);
  });

  it("(i) a brief that FITS keeps every always ref and every rule key, beyond the floor too", async () => {
    // The IS reads only this brief: an always skill dropped from a brief that
    // had room would never load (review of L0, S1).
    const skills = Array.from({ length: 6 }, (_, i) => ({
      slug: `always-${i}`,
      mode: "always" as const,
    }));
    const brief = await build(
      contentOsShaped({
        framing: "short",
        skills,
        rules: Array.from({ length: 8 }, (_, i) => ({ key: `rule-${i}` })),
      })
    );
    expect(briefBytes(brief)).toBeLessThanOrEqual(2048);
    expect(brief.skills).toEqual(skills);
    expect(brief.rules).toHaveLength(8);
    expect(brief.rulesTotal).toBeUndefined();
    for (const name of ["skills.always.bounded", "rules.bounded"])
      expect(brief.trimmed ?? []).not.toContain(name);
  });

  it("(j) the floor: every field at its worst still fits, and the protected floor is all there", async () => {
    // The arithmetic of FINAL_STEPS, run: the longest name, prose, anchor,
    // refs, kinds and playbooks the doors can hand the builder.
    h.ranked = Array.from({ length: 12 }, (_, i) => {
      const r0 = row(`${String(i).padStart(2, "0")}-${"q".repeat(125)}`, {
        workspaceId: WS,
        entityCount: Number.MAX_SAFE_INTEGER,
        description: "D".repeat(500),
      });
      r0.profile.displayName = "名".repeat(500);
      return r0;
    });
    h.playbooks = Array.from({ length: 30 }, (_, i) => ({
      id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
      name: "P".repeat(300),
      description: "p".repeat(300),
      workspaceId: WS,
    }));
    const brief = await build({
      ...contentOsShaped({
        purpose: "😀".repeat(400),
        framing: '"'.repeat(400),
        anchors: [
          {
            profileSlug: "k".repeat(600),
            role: "root",
            entityId: "e".repeat(600),
          },
          { profileSlug: "c".repeat(300), role: "context" },
        ],
        skills: [
          ...Array.from({ length: 30 }, (_, i) => ({
            slug: `s${String(i).padStart(2, "0")}-${"s".repeat(44)}`,
            mode: "always" as const,
            when: "w".repeat(300),
          })),
          ...Array.from({ length: 10 }, (_, i) => onDemand(i)),
        ],
        rules: Array.from({ length: 30 }, (_, i) => ({
          key: `k${String(i).padStart(2, "0")}-${"é".repeat(22)}`,
        })),
      }),
      name: "名".repeat(5000),
    });
    expect(briefBytes(brief)).toBeLessThanOrEqual(2048);
    // The protected floor survived: 4 always refs, 6 keys, purpose, persona.
    expect(brief.skills).toHaveLength(4);
    expect(brief.rules).toHaveLength(6);
    expect(brief.rulesTotal).toBe(30);
    expect(brief.purpose).toBeDefined();
    expect(brief.persona).toBeDefined();
    // Identity strings were bounded, not the protected block wiped for them.
    expect(Buffer.byteLength(brief.name, "utf8")).toBeLessThanOrEqual(120);
    expect(brief.trimmed).toEqual(
      expect.arrayContaining([
        "rules.bounded",
        "skills.always.bounded",
        "identity.oversized",
        "persona:bytes",
      ])
    );
    console.info("[space-brief floor]", briefBytes(brief), "B");
  });
});

describe("resolveSpacePurpose — one rule for orient, the brief and diagnose", () => {
  it("prefers an authored description, skips a `Domain: x` placeholder, falls back to the goal", () => {
    expect(
      resolveSpacePurpose("  Real purpose. ", { onboarding: { goal: "g" } })
    ).toBe("Real purpose.");
    expect(
      resolveSpacePurpose("Domain: personal", {
        onboarding: { goal: "The goal." },
      })
    ).toBe("The goal.");
    expect(resolveSpacePurpose(null, undefined)).toBeNull();
    // The brief's steady-state purpose precedes the interview goal.
    expect(
      resolveSpacePurpose(null, {
        onboarding: { purpose: " The purpose. ", goal: "g" },
      })
    ).toBe("The purpose.");
  });
});

describe("buildSpaceBrief under a key's grant (the last-line guard)", () => {
  const grantOn = (...spaces: string[]) =>
    ({
      scopes: [
        {
          permissions: ["entity.read"],
          workspaceIds: spaces,
          projectIds: null,
          entityIds: null,
        },
      ],
      clientId: null,
    }) as unknown as KeyGrant;

  it("a space the grant does not name is `unavailable`, never its brief", async () => {
    const brief = await runWithGrant(grantOn(OTHER), () => build());
    expect(brief).toEqual({ status: "unavailable" });
    expect(JSON.stringify(brief)).not.toContain("Brand strategist");
  });

  it("a space the grant names gets its brief, as an unfenced key does", async () => {
    const named = await runWithGrant(grantOn(WS), () => build());
    expect(named.persona).toBeDefined();
    expect(named.persona).toEqual((await build()).persona);
  });
});

describe("declared requests (`intents`) and the 2 KB budget", () => {
  const withIntents = {
    ...brandLibrary,
    settings: {
      onboarding: {
        ...brandLibrary.settings.onboarding,
        // The most the reader keeps: 8 phrases of 80 accented characters.
        intents: Array.from({ length: 8 }, (_, i) => ({
          phrase: `é${String(i).repeat(79)}`,
          locale: "fr",
        })),
      },
    },
  };

  it("never reach the built brief: it is byte-identical with or without them", async () => {
    const plain = await build();
    const declared = await build(withIntents);
    expect(JSON.stringify(declared)).toBe(JSON.stringify(plain));
    expect(JSON.stringify(declared)).not.toMatch(/intents/);
    expect(declared.trimmed).toEqual(plain.trimmed);
    expect(briefBytes(declared)).toBeLessThanOrEqual(BRIEF_BUDGET_BYTES);
  });

  it("do not evict purpose, persona or an always skill, even at the cap", async () => {
    const brief = await build({
      ...withIntents,
      settings: {
        onboarding: {
          ...withIntents.settings.onboarding,
          skills: [{ slug: "creative-director", mode: "always" }],
        },
      },
    });
    expect(brief.purpose).toBeTruthy();
    expect(brief.persona).toBeTruthy();
    expect(JSON.stringify(brief.skills)).toMatch(/creative-director/);
  });
});

describe("fitBrief — the playbook list goes before anchors and fetch, and room is back-filled", () => {
  const id = (i: number) =>
    `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
  const kinds = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      slug: `place-${i}`,
      entityCount: i,
    }));
  const builderShaped = (): BuiltSpaceBrief => ({
    workspaceId: WS,
    name: "Workshop",
    purpose: "p".repeat(240),
    persona: "f".repeat(240),
    anchors: {
      root: { kind: "place-0", entityId: id(900) },
      context: Array.from({ length: 7 }, (_, i) => `place-${i + 1}`),
      contextRefs: Array.from({ length: 7 }, (_, i) => ({
        kind: `place-${i + 1}`,
        entityId: id(i),
      })),
    },
    fetch: [{ kind: "note", query: "latest", note: "Read this first" }],
    rules: ["rule-a", "rule-b"],
    keyKinds: kinds(10),
    playbooks: {
      items: Array.from({ length: 8 }, (_, i) => ({
        id: id(100 + i),
        name: `A playbook name number ${i} for this workshop`,
      })),
      total: 37,
    },
    more: "More: list_playbooks.",
  });

  it("(a) a Builder-like brief keeps the anchor refs and fetch, sheds the playbook list", () => {
    const brief = fitBrief(builderShaped());
    expect(briefBytes(brief)).toBeLessThanOrEqual(BRIEF_BUDGET_BYTES);
    expect(brief.anchors?.contextRefs).toHaveLength(7);
    expect(brief.anchors?.context).toHaveLength(7);
    expect(brief.anchors?.root?.entityId).toBe(id(900));
    expect(brief.fetch).toHaveLength(1);
    expect(brief.trimmed).toContain("playbooks.items");
    expect(brief.trimmed).not.toContain("fetch");
    expect(brief.trimmed).not.toContain("anchors.contextRefs");
    expect(brief.playbooks).toEqual({ items: [], total: 37 });
  });

  it("(b) back-fill: a rung that freed more than it needed is restored from the input, and `trimmed` stops naming it", () => {
    // No playbooks: the ladder sheds `fetch` (small), then `anchors.contextRefs`
    // (large). The second overshoots, so `fetch` fits back.
    const input: BuiltSpaceBrief = {
      ...builderShaped(),
      playbooks: undefined,
    };
    const shedBoth = {
      ...input,
      fetch: undefined,
      anchors: { ...input.anchors, contextRefs: undefined },
      trimmed: ["fetch", "anchors.contextRefs"],
    };
    const budget = briefBytes(shedBoth) + 100;
    expect(briefBytes(input)).toBeGreaterThan(budget);
    const out = fitBrief(input, budget);
    expect(briefBytes(out)).toBeLessThanOrEqual(budget);
    expect(out.fetch).toEqual(input.fetch);
    expect(out.anchors?.contextRefs).toBeUndefined();
    expect(out.trimmed).toEqual(["anchors.contextRefs"]);
  });
});
