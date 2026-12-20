/**
 * The panel beside a section's map (decision 573c6a88). Rows rule out:
 *  - a selection of the other section's map opening a detail (the Engine
 *    panel showing a kind);
 *  - a failed map read drawn as an empty detail, or a node the answer does
 *    not hold drawn as a blank panel;
 *  - a kind's links double-counted per relation, or a self-link listed as a
 *    link to another kind;
 *  - an engine part's links read in the wrong direction (an automation
 *    "started by" the process it starts);
 *  - more than NEEDS_CAP needs rows at rest, or the count of the rest lost;
 *  - a member shown an admin page's card or the Audit log's door;
 *  - (round 2) an event's selection left at rest, an automation's read
 *    losing its When, If or the process it starts, a card counting what a
 *    cut answer cannot claim, or a card a door to a list outside the scope.
 */
import { describe, expect, it } from "vitest";
import type {
  DataKindsAnswer,
  EngineMapAnswer,
  EngineMapNode,
} from "@synap-core/types/cell-bridge";
import { navSection, sectionFor } from "../../../../lib/console-nav";
import type { NeedsYouRow } from "../../home/_lib/needs-you";
import {
  buildSectionDashboard,
  type SectionDashboard,
  type SectionReads,
} from "../section-dashboard-model";
import {
  NEEDS_CAP,
  capped,
  dailyTimeOf,
  engineDetail,
  enginePartHref,
  kindDetail,
  mapAnswerOf,
  mapReadInput,
  panelRest,
  panelStateOf,
  restCards,
  riverDetail,
  selectionFits,
} from "./map-panel-model";

const DATA: DataKindsAnswer = {
  kinds: [
    { kind: "note", count: 40 },
    { kind: "person", count: 12 },
    { kind: "company", count: 5 },
    { kind: "recipe", count: 3 },
  ],
  links: [
    {
      id: "r:note:person:mentions",
      source: "note",
      target: "person",
      relation: "mentions",
      via: "relation",
      count: 7,
    },
    {
      id: "p:note:person:author",
      source: "note",
      target: "person",
      relation: "author",
      via: "property",
      count: 3,
    },
    {
      id: "r:person:company:works_at",
      source: "person",
      target: "company",
      relation: "works_at",
      via: "relation",
      count: 4,
    },
    {
      id: "r:note:note:links_to",
      source: "note",
      target: "note",
      relation: "links_to",
      via: "relation",
      count: 9,
    },
  ],
  total: 60,
  cut: false,
};

const node = (
  id: string,
  type: EngineMapNode["type"],
  name = id,
  more: Partial<EngineMapNode> = {}
): EngineMapNode => ({
  id,
  type,
  name,
  status: null,
  subtype: null,
  workspaceId: null,
  trigger: null,
  condition: null,
  steps: [],
  stages: [],
  writes: [],
  runs: null,
  health: null,
  startedBy: null,
  ...more,
});

const EVENT_TRIGGER = {
  type: "event" as const,
  event: "entity.create.completed",
  kind: "lead",
  status: null,
  schedule: null,
  every: null,
  source: null,
  timezone: null,
  label: null,
};

const ENGINE: EngineMapAnswer = {
  nodes: [
    node("ev", "event", "", { trigger: EVENT_TRIGGER, subtype: "event" }),
    node("a1", "automation", "On a new lead", {
      trigger: EVENT_TRIGGER,
      condition: "Has an owner",
      health: "error",
      steps: [
        { type: "condition", label: "Has an owner", tool: null },
        { type: "playbook_run", label: "Qualify", tool: null },
      ],
    }),
    node("a2", "automation", "Lonely", {
      steps: [
        { type: "capability", label: "Read it", tool: "t1" },
        { type: "output", label: "Write a note", tool: null },
      ],
      writes: ["note"],
    }),
    // Runs its own steps too: steps-only counts it, never the automation that starts a process.
    node("a3", "automation", "Tidy up"),
    node("p1", "playbook", "Qualify a lead", {
      startedBy: "automation",
      stages: [
        { label: "Score", who: "agent" },
        { label: "Review", who: "person" },
      ],
    }),
    node("p2", "playbook", "By hand", { startedBy: "person" }),
    node("t1", "tool", "Read a web page"),
    node("t2", "tool", "Unused"),
  ],
  edges: [
    {
      id: "reacts_to:ev:a1",
      source: "ev",
      target: "a1",
      relation: "reacts_to",
    },
    { id: "runs:a1:p1", source: "a1", target: "p1", relation: "runs" },
    { id: "grants:p1:t1", source: "p1", target: "t1", relation: "grants" },
    { id: "uses:a1:t1", source: "a1", target: "t1", relation: "uses" },
    { id: "grants:p2:t1", source: "p2", target: "t1", relation: "grants" },
  ],
  cut: false,
};

const ready = <T>(value: T) => ({ state: "ready" as const, value });

describe("a selection belongs to its own section's map", () => {
  it("the data map selects kinds, the engine map its parts", () => {
    expect(selectionFits("data", { type: "kind", id: "note" })).toBe(true);
    expect(selectionFits("data", { type: "playbook", id: "p1" })).toBe(false);
    expect(selectionFits("engine", { type: "kind", id: "note" })).toBe(false);
    expect(selectionFits("engine", { type: "tool", id: "t1" })).toBe(true);
    expect(selectionFits("engine", { type: "event", id: "ev" })).toBe(true);
    expect(selectionFits("data", { type: "event", id: "ev" })).toBe(false);
    expect(selectionFits("engine", null)).toBe(false);
    // A thing of the whole graph belongs to neither section.
    expect(selectionFits("engine", { type: "entity", id: "e1" })).toBe(false);
    expect(selectionFits("data", { type: "entity", id: "e1" })).toBe(false);
  });

  it("another section's selection leaves the panel at rest", () => {
    const state = panelStateOf({
      section: "engine",
      selection: { type: "kind", id: "note" },
      map: ready({ section: "engine" as const, answer: ENGINE }),
    });
    expect(state.mode).toBe("rest");
  });
});

describe("the selected node's detail", () => {
  it("a kind: links out and in summed per kind, most first, no self-link", () => {
    expect(kindDetail(DATA, "note")).toEqual({
      type: "kind",
      kind: "note",
      count: 40,
      out: [{ kind: "person", links: 10 }],
      in: [],
    });
    expect(kindDetail(DATA, "person")).toEqual({
      type: "kind",
      kind: "person",
      count: 12,
      out: [{ kind: "company", links: 4 }],
      in: [{ kind: "note", links: 10 }],
    });
    expect(kindDetail(DATA, "nope")).toBeNull();
  });

  it("an automation reads top to bottom: when, if, the process it starts with who runs each stage", () => {
    const d = engineDetail(ENGINE, "a1");
    expect(d?.groups).toEqual([]);
    expect(d?.flow).toEqual({
      when: EVENT_TRIGGER,
      condition: "Has an owner",
      process: ENGINE.nodes.find((n) => n.id === "p1"),
      stages: [
        { label: "Score", who: "agent" },
        { label: "Review", who: "person" },
      ],
      steps: [],
      writes: [],
    });
  });

  it("an automation that runs its own steps lists them with their tools, never its If or a process", () => {
    const d = engineDetail(ENGINE, "a2");
    expect(d?.flow?.process).toBeNull();
    expect(d?.flow?.steps.map((st) => [st.label, st.tool?.id ?? null])).toEqual(
      [
        ["Read it", "t1"],
        ["Write a note", null],
      ]
    );
    expect(d?.flow?.writes).toEqual(["note"]);
  });

  it("an event starts its automations; a process is started by its event and its automations", () => {
    expect(
      engineDetail(ENGINE, "ev")?.groups.map((g) => [
        g.key,
        g.rows.map((r) => r.id),
      ])
    ).toEqual([["starts", ["a1"]]]);
    expect(engineDetail(ENGINE, "ev")?.flow).toBeNull();
  });

  it("a process is started by automations and uses tools", () => {
    expect(
      engineDetail(ENGINE, "p1")?.groups.map((g) => [
        g.key,
        g.rows.map((r) => r.id),
      ])
    ).toEqual([
      ["startedBy", ["a1"]],
      ["uses", ["t1"]],
    ]);
    // Started by nothing: the group is there, empty (the panel says "by hand").
    expect(engineDetail(ENGINE, "p2")?.groups[0]).toEqual({
      key: "startedBy",
      rows: [],
    });
  });

  it("a tool is used by processes and automations, each once", () => {
    expect(
      engineDetail(ENGINE, "t1")?.groups.map((g) => [
        g.key,
        g.rows.map((r) => r.id).sort(),
      ])
    ).toEqual([["usedBy", ["a1", "p1", "p2"]]]);
  });

  it("a failed map read is said as failed, a node it does not hold as missing", () => {
    expect(
      panelStateOf({
        section: "data",
        selection: { type: "kind", id: "note" },
        map: { state: "failed" },
      })
    ).toEqual({
      mode: "selected",
      selection: { type: "kind", id: "note" },
      detail: { state: "failed" },
    });
    expect(
      panelStateOf({
        section: "data",
        selection: { type: "kind", id: "gone" },
        map: ready({ section: "data" as const, answer: DATA }),
      })
    ).toMatchObject({ mode: "selected", detail: { state: "missing" } });
    expect(
      panelStateOf({
        section: "data",
        selection: { type: "kind", id: "note" },
        map: { state: "loading" },
      })
    ).toMatchObject({ mode: "selected", detail: { state: "loading" } });
    expect(
      panelStateOf({
        section: "data",
        selection: { type: "kind", id: "note" },
        map: ready({ section: "data" as const, answer: DATA }),
      })
    ).toMatchObject({ mode: "selected", detail: { state: "ready" } });
  });
});

describe("the panel's cards at rest (round 2, option A)", () => {
  const POD = { kind: "pod" } as const;
  const ALL = [
    { id: "kinds" },
    { id: "entities" },
    { id: "automations" },
    { id: "processes" },
  ] as const;

  it("data: kinds, things, linked not drawn and linked to nothing, from the map's own answer", () => {
    const cards = restCards(
      { section: "data", answer: DATA },
      { scope: POD, pages: ALL, member: false }
    );
    expect(cards.map((c) => [c.key, c.count, c.href])).toEqual([
      ["kinds", 4, "/kinds"],
      ["records", 60, "/entities"],
      ["notDrawn", 0, "/kinds"],
      ["unlinked", 1, "/kinds"],
    ]);
  });

  it("engine: automations with their errors, the processes they start, steps only, started by a person", () => {
    const cards = restCards(
      { section: "engine", answer: ENGINE },
      { scope: POD, pages: ALL, member: false }
    );
    expect(cards.map((c) => [c.key, c.count, c.errors])).toEqual([
      ["automations", 3, 1],
      ["processes", 1, 0],
      ["stepsOnly", 2, 0],
      ["byPerson", 1, 0],
    ]);
  });

  it("a cut answer's counts are floors, said with a plus", () => {
    const cut = restCards(
      { section: "engine", answer: { ...ENGINE, cut: true } },
      { scope: POD, pages: ALL, member: false }
    );
    expect(cut.every((c) => c.atLeast)).toBe(true);
    expect(
      restCards(
        { section: "engine", answer: ENGINE },
        { scope: POD, pages: ALL, member: false }
      ).some((c) => c.atLeast)
    ).toBe(false);
  });

  it("no 'started by a person' card when a process could not say what starts it", () => {
    const unsure = {
      ...ENGINE,
      nodes: ENGINE.nodes.map((n) =>
        n.id === "p2" ? { ...n, startedBy: null } : n
      ),
    };
    expect(
      restCards(
        { section: "engine", answer: unsure },
        { scope: POD, pages: ALL, member: false }
      ).map((c) => c.key)
    ).not.toContain("byPerson");
  });

  it("a cut answer claims no 'linked to nothing' and no 'steps only'", () => {
    expect(
      restCards(
        { section: "data", answer: { ...DATA, cut: true } },
        { scope: POD, pages: ALL, member: false }
      ).map((c) => c.key)
    ).toEqual(["kinds", "records", "notDrawn"]);
    expect(
      restCards(
        { section: "engine", answer: { ...ENGINE, cut: true } },
        { scope: POD, pages: ALL, member: false }
      ).map((c) => c.key)
    ).toEqual(["automations", "processes", "byPerson"]);
  });

  it("a member sees two cards, doors only to the pages they open", () => {
    const cards = restCards(
      { section: "data", answer: DATA },
      { scope: POD, pages: [{ id: "entities" }], member: true }
    );
    expect(cards.map((c) => [c.key, c.href])).toEqual([
      ["kinds", null],
      ["records", "/entities"],
    ]);
  });

  it("rest: loading, failed and no map are three facts, never zeros", () => {
    const rest = (map: Parameters<typeof panelStateOf>[0]["map"]) =>
      panelStateOf({ section: "engine", selection: null, map });
    expect(rest({ state: "loading" })).toEqual({
      mode: "rest",
      map: { state: "loading" },
    });
    expect(rest({ state: "failed" })).toEqual({
      mode: "rest",
      map: { state: "failed" },
    });
    expect(rest({ state: "absent" })).toEqual({
      mode: "rest",
      map: { state: "absent" },
    });
    // Another section's answer is no answer for this one.
    expect(rest(ready({ section: "data" as const, answer: DATA }))).toEqual({
      mode: "rest",
      map: { state: "failed" },
    });
  });

  it("a daily schedule reads as its time", () => {
    expect(dailyTimeOf("0 5 * * *")).toBe("05:00");
    expect(dailyTimeOf("30 8 * * *")).toBe("08:30");
    expect(dailyTimeOf("0 9 * * MON")).toBeNull();
    expect(dailyTimeOf(null)).toBeNull();
  });
});

describe("the panel at rest", () => {
  const row = (key: string) =>
    ({ key, tone: "attention" }) as unknown as NeedsYouRow;

  it(`shows at most ${NEEDS_CAP} needs rows and counts the rest`, () => {
    const dashboard: SectionDashboard = {
      needsRead: "ready",
      needs: ["a", "b", "c", "d", "e"].map(row),
      cards: [],
      next: [],
      earlier: null,
    };
    const rest = panelRest(dashboard);
    expect(rest.needs.shown.map((r) => r.key)).toEqual(["a", "b", "c"]);
    expect(rest.needs.more).toBe(2);
    expect(capped([1, 2], 3)).toEqual({ shown: [1, 2], more: 0 });
  });

  const reads: SectionReads = {
    diagnose: { state: "ready", value: [] },
    stats: {
      state: "ready",
      value: { entityCount: 10, userCount: 1, agentCount: 0 },
    },
    backups: { state: "ready", value: { status: "ok", lastBackupAt: null } },
    updates: { state: "ready", value: null },
    intelligence: { state: "ready", value: { connected: true, paused: false } },
    latestError: { state: "ready", value: null },
    automationsInError: { state: "ready", value: false },
  } as unknown as SectionReads;

  const restFor = (
    id: "data" | "engine",
    role: "admin" | "member",
    opens: "admin" | "member" = role
  ) =>
    panelRest(
      buildSectionDashboard({
        pages: sectionFor(navSection(id), role, opens)?.pages ?? [],
        reads,
        audience: role,
        now: Date.parse("2026-12-09T12:00:00Z"),
      })
    );

  it("an admin: every page's card and the Earlier door", () => {
    const rest = restFor("engine", "admin");
    expect(rest.cards.map((c) => c.page.id)).toEqual([
      "processes",
      "automations",
    ]);
    expect(rest.earlier?.id).toBe("audit");
    expect(restFor("data", "admin").cards.map((c) => c.page.id)).toEqual([
      "kinds",
      "entities",
      "documents",
      "pages",
    ]);
  });

  it("a member: only the cards of pages a member opens, no Earlier door", () => {
    // Engine is in the member console (founder, 15 Dec 2026): its pages
    // are a member's to open (route-policy MEMBER_CONSOLE_PATHS).
    const engine = restFor("engine", "member");
    expect(engine.cards.map((c) => c.page.id)).toEqual([
      "processes",
      "automations",
    ]);
    expect(engine.earlier).toBeNull();
    // Kinds and Entities are admin pages: a member's Data holds the one
    // pages they open, Documents (their own floor; founder, 17 Dec 2026)
    // and Pages (a member path since the Display split, 20 Dec 2026).
    expect(restFor("data", "member").cards.map((c) => c.page.id)).toEqual([
      "documents",
      "pages",
    ]);
  });

  it("an owner who keeps operations off: every card of Data, no Earlier door", () => {
    // Shown the member console, the admin gate kept: the pages they open
    // are all of Data's; the Audit log (Running the pod) is not offered.
    const data = restFor("data", "member", "admin");
    expect(data.cards.map((c) => c.page.id)).toEqual([
      "kinds",
      "entities",
      "documents",
      "pages",
    ]);
    expect(data.earlier).toBeNull();
  });
});

describe("the map's answer, as the panel reads it", () => {
  it("takes only its own op's shape; anything else is a failure, not an empty map", () => {
    expect(mapAnswerOf("data", DATA)).toEqual({
      section: "data",
      answer: DATA,
    });
    expect(mapAnswerOf("engine", ENGINE)).toEqual({
      section: "engine",
      answer: ENGINE,
    });
    expect(mapAnswerOf("data", ENGINE)).toBeNull();
    expect(mapAnswerOf("engine", DATA)).toBeNull();
    expect(mapAnswerOf("data", null)).toBeNull();
    expect(mapAnswerOf("data", [])).toBeNull();
  });
});

describe("an engine part's own page", () => {
  const n = (over: Partial<EngineMapNode>): EngineMapNode => ({
    ...node("x", "tool"),
    ...over,
  });

  it("a tool an automation calls by name opens the Tools list, never a page that cannot find it", () => {
    for (const subtype of ["capability", "skill", "tool"]) {
      expect(
        enginePartHref(
          n({ id: `step:${subtype}:send-email`, subtype }),
          "admin"
        )
      ).toBe("/tools");
    }
  });

  it("a granted capability or tool opens its object page; automations and processes their console page", () => {
    expect(
      enginePartHref(n({ id: "c-1", subtype: "capability" }), "admin")
    ).toBe("/open/capability/c-1");
    expect(enginePartHref(n({ id: "t-1", subtype: "mcp" }), "admin")).toBe(
      "/open/tool/t-1"
    );
    expect(enginePartHref(node("a1", "automation"), "admin")).toBe(
      "/automations/a1"
    );
    expect(enginePartHref(node("a1", "automation"), "member")).toBe(
      "/open/automation/a1"
    );
    expect(enginePartHref(node("p1", "playbook"), "admin")).toBe(
      "/processes/p1"
    );
    // An event is no object: what it starts is its door.
    expect(enginePartHref(node("ev", "event"), "admin")).toBeNull();
  });
});

describe("a section inside a scope", () => {
  const WS = { kind: "workspace", id: "w-1" } as const;
  const PR = { kind: "project", id: "p-1" } as const;
  const ALL = [
    { id: "kinds" },
    { id: "entities" },
    { id: "automations" },
    { id: "processes" },
  ] as const;

  it("is a door only to a list that filters to the scope", () => {
    const data = restCards(
      { section: "data", answer: DATA },
      { scope: WS, pages: ALL, member: false }
    );
    expect(data.find((c) => c.key === "records")?.href).toBe(
      "/entities?space=w-1&scope=workspace%3Aw-1"
    );
    expect(data.find((c) => c.key === "kinds")?.href).toBeNull();
    const engine = restCards(
      { section: "engine", answer: ENGINE },
      { scope: WS, pages: ALL, member: false }
    );
    expect(engine.find((c) => c.key === "processes")?.href).toBe(
      "/processes?space=w-1&scope=workspace%3Aw-1"
    );
    expect(engine.find((c) => c.key === "automations")?.href).toBeNull();
    // A project: no list filters to a project yet.
    expect(
      restCards(
        { section: "data", answer: DATA },
        { scope: PR, pages: ALL, member: false }
      ).every((c) => c.href === null)
    ).toBe(true);
  });
});

describe("the scope reaches the map's read", () => {
  const KEY = "cell:synap-renderers:data-map";

  it("a space reads in its lens, a project with its project lens, the pod in neither", () => {
    expect(mapReadInput("data", KEY, { kind: "workspace", id: "w-1" })).toEqual(
      {
        surface: { kind: "cell", typeKey: KEY },
        op: "data.kinds",
        params: {},
        workspaceId: "w-1",
      }
    );
    expect(mapReadInput("engine", KEY, { kind: "project", id: "p-1" })).toEqual(
      {
        surface: { kind: "cell", typeKey: KEY },
        op: "engine.map",
        params: {},
        workspaceId: null,
        projectId: "p-1",
      }
    );
    expect(mapReadInput("data", KEY, { kind: "pod" })).toEqual({
      surface: { kind: "cell", typeKey: KEY },
      op: "data.kinds",
      params: {},
      workspaceId: null,
    });
  });
});

describe("a pick of the Engine's river (frame contract 42)", () => {
  const auto = (id: string, name: string, more: Partial<EngineMapNode>) =>
    node(id, "automation", name, {
      status: "active",
      trigger: { ...EVENT_TRIGGER, type: "schedule", event: null, kind: null },
      autonomy: "run",
      produces: "written",
      creates: ["report"],
      runs: { total: 10, failed: 0, lastAt: null },
      ...more,
    });
  const RIVER: EngineMapAnswer = {
    nodes: [
      // A copy may create another kind: the panel reads every copy, as the frame does.
      auto("r1", "Generate report", { creates: ["memo"] }),
      auto("r2", "Generate report", {
        runs: { total: 40, failed: 0, lastAt: null },
      }),
      auto("r3", "Daily brief", {
        status: "error",
        health: "error",
        autonomy: "alone",
      }),
      auto("r4", "Old one", { status: "archived" }),
      node("p9", "playbook", "By hand", { startedBy: "person" }),
    ],
    edges: [],
    cut: false,
  };

  it("belongs to the Engine's map", () => {
    expect(selectionFits("engine", { type: "river", id: "box:1:run" })).toBe(
      true
    );
    expect(selectionFits("data", { type: "river", id: "box:1:run" })).toBe(
      false
    );
  });

  it("lists a box's live automations, copies as one line led by the busiest", () => {
    const d = riverDetail(RIVER, "box:2:written")!;
    expect(d.total).toBe(3);
    expect(d.rows.map((r) => [r.lead.id, r.copies])).toEqual([
      ["r3", 1],
      ["r2", 2],
    ]);
    expect(d.errors).toBe(1);
    expect([...d.created].sort()).toEqual(["memo", "report"]);
  });

  it("a band holds what both its ends hold; the processes a person starts are in no pick", () => {
    expect(riverDetail(RIVER, "band:1:run:written")!.total).toBe(2);
    expect(riverDetail(RIVER, "skip")).toBeNull();
    expect(riverDetail(RIVER, "box:0:person")).toBeNull();
    expect(riverDetail(RIVER, "box:2:process")).toBeNull();
  });

  it("is missing, never blank, for a pick that names nothing", () => {
    const state = panelStateOf({
      section: "engine",
      selection: { type: "river", id: "box:1:agent" },
      map: ready({ section: "engine" as const, answer: RIVER }),
    });
    expect(state).toMatchObject({
      mode: "selected",
      detail: { state: "missing" },
    });
    expect(riverDetail(RIVER, "lane:9")).toBeNull();
  });
});
