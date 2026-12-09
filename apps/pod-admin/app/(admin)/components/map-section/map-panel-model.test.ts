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
 *  - a member shown an admin page's card or the Audit log's door.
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
  dataUnmapped,
  engineDetail,
  enginePartHref,
  engineUnmapped,
  kindDetail,
  mapAnswerOf,
  mapReadInput,
  panelRest,
  panelStateOf,
  scopedCards,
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
  type: "playbook" | "automation" | "tool",
  name = id
) => ({
  id,
  type,
  name,
  status: null,
  subtype: null,
  workspaceId: null,
});

const ENGINE: EngineMapAnswer = {
  nodes: [
    node("a1", "automation", "On a new lead"),
    node("a2", "automation", "Lonely"),
    node("p1", "playbook", "Qualify a lead"),
    node("p2", "playbook", "By hand"),
    node("t1", "tool", "Read a web page"),
    node("t2", "tool", "Unused"),
  ],
  edges: [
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

  it("an automation starts processes and uses tools, never 'started by' them", () => {
    const d = engineDetail(ENGINE, "a1");
    expect(d?.groups.map((g) => [g.key, g.rows.map((r) => r.id)])).toEqual([
      ["starts", ["p1"]],
      ["uses", ["t1"]],
    ]);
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

describe("what the map links to nothing", () => {
  it("data: the kinds whose things link to no other kind (a self-link is not a link)", () => {
    expect(dataUnmapped(DATA)).toEqual([
      { key: "kinds-unlinked", count: 1, page: "kinds" },
    ]);
    expect(dataUnmapped({ ...DATA, kinds: DATA.kinds.slice(0, 3) })).toEqual(
      []
    );
  });

  it("engine: per type, only the types with some", () => {
    expect(engineUnmapped(ENGINE)).toEqual([
      { key: "automations-alone", count: 1, page: "automations" },
      { key: "tools-alone", count: 1, page: "tools" },
    ]);
  });

  it("rest: loading, failed and no map are three facts, never an empty list", () => {
    const rest = (map: Parameters<typeof panelStateOf>[0]["map"]) =>
      panelStateOf({ section: "engine", selection: null, map });
    expect(rest({ state: "loading" })).toEqual({
      mode: "rest",
      unmapped: { state: "loading" },
    });
    expect(rest({ state: "failed" })).toEqual({
      mode: "rest",
      unmapped: { state: "failed" },
    });
    expect(rest({ state: "absent" })).toEqual({
      mode: "rest",
      unmapped: { state: "absent" },
    });
    expect(rest(ready({ section: "engine" as const, answer: ENGINE }))).toEqual(
      {
        mode: "rest",
        unmapped: { state: "ready", rows: engineUnmapped(ENGINE) },
      }
    );
  });

  it("claims nothing is linked to nothing from a cut answer", () => {
    expect(dataUnmapped({ ...DATA, cut: true })).toEqual([]);
    expect(engineUnmapped({ ...ENGINE, cut: true })).toEqual([]);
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

  const restFor = (id: "data" | "engine", role: "admin" | "member") =>
    panelRest(
      buildSectionDashboard({
        pages: sectionFor(navSection(id), role)?.pages ?? [],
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
      "tools",
    ]);
    expect(rest.earlier?.id).toBe("audit");
    expect(restFor("data", "admin").cards.map((c) => c.page.id)).toEqual([
      "kinds",
      "entities",
    ]);
  });

  it("a member: only the cards of pages a member opens, no Earlier door", () => {
    const engine = restFor("engine", "member");
    expect(engine.cards.map((c) => c.page.id)).toEqual([
      "processes",
      "automations",
      "tools",
    ]);
    expect(engine.earlier).toBeNull();
    // Kinds and Entities are admin pages: a member's Data holds no card.
    expect(restFor("data", "member").cards).toEqual([]);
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
  });
});

describe("a section inside a scope", () => {
  const WS = { kind: "workspace", id: "w-1" } as const;
  const PR = { kind: "project", id: "p-1" } as const;

  it("counts from the map's own answer, never the pod's", () => {
    expect(
      scopedCards({ section: "data", answer: DATA }, WS).map((c) => [
        c.key,
        c.count,
      ])
    ).toEqual([
      ["kinds", 4],
      ["records", 60],
    ]);
    expect(
      scopedCards({ section: "engine", answer: ENGINE }, WS).map((c) => [
        c.key,
        c.count,
      ])
    ).toEqual([
      ["processes", 2],
      ["automations", 2],
      ["tools", 2],
    ]);
  });

  it("is a door only to a list that filters to the scope", () => {
    const data = scopedCards({ section: "data", answer: DATA }, WS);
    expect(data.find((c) => c.key === "records")?.href).toBe(
      "/entities?space=w-1&scope=workspace%3Aw-1"
    );
    expect(data.find((c) => c.key === "kinds")?.href).toBeNull();
    const engine = scopedCards({ section: "engine", answer: ENGINE }, WS);
    expect(engine.find((c) => c.key === "processes")?.href).toBe(
      "/processes?space=w-1&scope=workspace%3Aw-1"
    );
    expect(engine.find((c) => c.key === "automations")?.href).toBeNull();
    // A project: no list filters to a project yet.
    expect(
      scopedCards({ section: "data", answer: DATA }, PR).every(
        (c) => c.href === null
      )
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
