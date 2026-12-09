/**
 * The pod's maps (frame contract 17): each fold is an allowlist that keeps
 * only edges between returned nodes and throws on a part that was not read.
 *
 * Rows, each ruling out a wrong outcome:
 *  - kinds.map: a relation to a kind the viewer does not read is dropped
 *    (rules out "an edge reveals a hidden kind"), a relation type the viewer
 *    does not read is dropped, a role links to the kinds it applies to,
 *    counts by slug, `count: null` when not counted (rules out "not counted
 *    reads as 0");
 *  - data.map: no preview crosses, an edge to a thing not returned is
 *    dropped, a property link says `via: property`, `cut` follows the
 *    server's `complete`;
 *  - engine.map: an automation runs a playbook through its flow, the
 *    playbook's flow automation and a join row (once), a grant to a tool or
 *    capability the viewer reads is an edge and one to an unread tool is not;
 *    no flow definition or trigger setting crosses;
 *  - each: a part that is not a list throws (rules out "a failed read is an
 *    empty map").
 */
import { describe, expect, it } from "vitest";
import {
  MAP_HOST_SELECTS,
  dataKindsAnswer,
  dataMapAnswer,
  engineMapAnswer,
  hostShowsMapSelection,
  kindsMapAnswer,
  mapSelectionMeta,
  mergeDataKinds,
  mergeEngineMaps,
  parseMapSelection,
} from "./graph-maps.js";
import {
  CELL_BRIDGE_PROJECT_SPACE_OPS,
  CELL_BRIDGE_READ_OPS,
  CELL_BRIDGE_SPACE_READ_OPS,
} from "./read-ops.js";

describe("the pod's maps in the op table", () => {
  it("are pod-wide reads: no space op, not read per space of a project", () => {
    expect(CELL_BRIDGE_READ_OPS["kinds.map"]).toEqual([]);
    expect(CELL_BRIDGE_READ_OPS["data.map"]).toEqual([
      "kind",
      "limit",
      "offset",
    ]);
    expect(CELL_BRIDGE_READ_OPS["engine.map"]).toEqual([]);
    for (const op of ["kinds.map", "data.map", "engine.map"] as const) {
      expect(CELL_BRIDGE_SPACE_READ_OPS.has(op)).toBe(false);
      expect(CELL_BRIDGE_PROJECT_SPACE_OPS.has(op)).toBe(false);
    }
  });
});

describe("kindsMapAnswer", () => {
  const profiles = {
    profiles: [
      {
        id: "p-person",
        slug: "person",
        displayName: "Person",
        profileKind: "kind",
        uiHints: { icon: "user", secret: "x" },
        workspaceId: null,
        defaultValues: { leak: true },
      },
      { id: "p-company", slug: "company", displayName: "Company" },
      {
        id: "p-client",
        slug: "client",
        displayName: "Client",
        profileKind: "role",
        applicableKinds: ["person", "company", "hidden-kind"],
      },
    ],
  };
  const relationDefs = {
    relationDefs: [
      { id: "d-works", slug: "works_at", displayName: "Works at" },
      {
        id: "d-knows",
        slug: "knows",
        displayName: "Knows",
        isDirectional: false,
      },
    ],
  };
  const relations = [
    {
      id: "r1",
      sourceProfileId: "p-person",
      targetProfileId: "p-company",
      relationDefId: "d-works",
    },
    {
      id: "r2",
      sourceProfileId: "p-person",
      targetProfileId: "p-person",
      relationDefId: "d-knows",
    },
    // A kind the viewer does not read.
    {
      id: "r3",
      sourceProfileId: "p-person",
      targetProfileId: "p-hidden",
      relationDefId: "d-works",
    },
    // A relation type the viewer does not read.
    {
      id: "r4",
      sourceProfileId: "p-person",
      targetProfileId: "p-company",
      relationDefId: "d-hidden",
    },
  ];

  it("keeps the kinds, their counts and only the links between kinds read", () => {
    const map = kindsMapAnswer({
      profiles,
      counts: { counts: { person: 4, company: 2 } },
      relations,
      relationDefs,
    });
    expect(map.kinds).toEqual([
      {
        id: "p-person",
        slug: "person",
        name: "Person",
        profileKind: "kind",
        icon: "user",
        count: 4,
        workspaceId: null,
      },
      {
        id: "p-company",
        slug: "company",
        name: "Company",
        profileKind: "kind",
        icon: null,
        count: 2,
        workspaceId: null,
      },
      {
        id: "p-client",
        slug: "client",
        name: "Client",
        profileKind: "role",
        icon: null,
        count: 0,
        workspaceId: null,
      },
    ]);
    expect(map.links).toEqual([
      {
        id: "relation:person:company:works_at",
        source: "person",
        target: "company",
        relation: "works_at",
        label: "Works at",
        directional: true,
        via: "relation",
      },
      {
        id: "relation:person:person:knows",
        source: "person",
        target: "person",
        relation: "knows",
        label: "Knows",
        directional: false,
        via: "relation",
      },
      {
        id: "role:client:person",
        source: "client",
        target: "person",
        relation: "applies_to",
        label: null,
        directional: true,
        via: "role",
      },
      {
        id: "role:client:company",
        source: "client",
        target: "company",
        relation: "applies_to",
        label: null,
        directional: true,
        via: "role",
      },
    ]);
    expect(map.cut).toBe(false);
  });

  it("says a kind was not counted (null), never 0", () => {
    const map = kindsMapAnswer({
      profiles,
      counts: null,
      relations: [],
      relationDefs,
    });
    expect(map.kinds.map((k) => k.count)).toEqual([null, null, null]);
  });

  it("throws on a part that was not read", () => {
    expect(() =>
      kindsMapAnswer({
        profiles: {},
        counts: null,
        relations: [],
        relationDefs,
      })
    ).toThrow(/kinds could not be read/);
    expect(() =>
      kindsMapAnswer({
        profiles,
        counts: null,
        relations: null,
        relationDefs,
      })
    ).toThrow(/relations could not be read/);
  });
});

describe("dataMapAnswer", () => {
  it("keeps id, kind, title, roles and space, and edges between returned things", () => {
    const map = dataMapAnswer({
      nodes: [
        {
          id: "a",
          type: "person",
          title: "Ada",
          preview: "private notes",
          workspaceId: "w",
          facetSlugs: ["client"],
        },
        {
          id: "b",
          type: "company",
          title: null,
          preview: null,
          workspaceId: null,
          facetSlugs: [],
        },
      ],
      edges: [
        {
          edgeClass: "semantic",
          sourceEntityId: "a",
          targetEntityId: "b",
          type: "works_at",
        },
        {
          edgeClass: "structural",
          sourceEntityId: "b",
          targetEntityId: "a",
          propertySlug: "owner",
        },
        {
          edgeClass: "semantic",
          sourceEntityId: "a",
          targetEntityId: "not-returned",
          type: "knows",
        },
      ],
      total: 9,
      pagination: { limit: 2, offset: 0, hasMore: true },
      complete: false,
      truncationReason: "node_limit",
    });
    expect(map.nodes).toEqual([
      {
        id: "a",
        kind: "person",
        title: "Ada",
        roles: ["client"],
        workspaceId: "w",
      },
      { id: "b", kind: "company", title: null, roles: [], workspaceId: null },
    ]);
    expect(JSON.stringify(map)).not.toContain("private notes");
    expect(map.edges).toEqual([
      {
        id: "r:a:b:works_at",
        source: "a",
        target: "b",
        relation: "works_at",
        via: "relation",
      },
      {
        id: "p:b:a:owner",
        source: "b",
        target: "a",
        relation: "owner",
        via: "property",
      },
    ]);
    expect(map).toMatchObject({ total: 9, hasMore: true, cut: true });
  });

  it("throws when the graph was not read", () => {
    expect(() => dataMapAnswer({ nodes: [] })).toThrow(
      /links could not be read/
    );
    expect(() => dataMapAnswer(null)).toThrow(/things could not be read/);
  });
});

describe("engineMapAnswer", () => {
  const parts = {
    playbooks: {
      playbooks: [
        {
          id: "pb1",
          name: "Ship a change",
          status: "active",
          workspaceId: "w",
          flowAutomationId: "au2",
          stages: [{ key: "x" }],
        },
        { id: "pb2", name: "Triage", status: "draft", workspaceId: null },
      ],
      nextCursor: null,
    },
    automations: {
      automations: [
        {
          id: "au1",
          name: "Nightly",
          status: "active",
          workspaceId: "w",
          triggerConfig: { secret: "hook-url" },
          flowDefinition: {
            nodes: [
              { id: "n1", type: "playbook_run", data: { playbookId: "pb1" } },
              {
                id: "n2",
                type: "playbook_run",
                data: { playbookId: "pb-hidden" },
              },
            ],
          },
        },
        { id: "au2", name: "Flow of pb1", status: "active", workspaceId: "w" },
      ],
    },
    joins: [
      { playbookId: "pb2", automationId: "au1" },
      { playbookId: "pb1", automationId: "au1" },
    ],
    grants: [
      {
        fromType: "playbook",
        fromId: "pb1",
        toType: "tool",
        toId: "t1",
        linkType: "grants",
      },
      {
        fromType: "playbook",
        fromId: "pb1",
        toType: "capability",
        toId: "c1",
        linkType: "grants",
      },
      // A tool the viewer does not read: no node, no edge.
      {
        fromType: "playbook",
        fromId: "pb2",
        toType: "tool",
        toId: "t-hidden",
        linkType: "grants",
      },
    ],
    tools: [
      {
        id: "t1",
        name: "GitHub",
        kind: "mcp",
        status: "active",
        workspaceId: null,
        config: { token: "x" },
      },
    ],
    capabilities: [{ id: "c1", name: "Messaging", workspaceId: "w" }],
  };

  it("draws playbooks, automations and tools, linked by runs and grants", () => {
    const map = engineMapAnswer(parts);
    expect(map.nodes.map((n) => [n.type, n.id, n.subtype])).toEqual([
      ["playbook", "pb1", null],
      ["playbook", "pb2", null],
      ["automation", "au1", null],
      ["automation", "au2", null],
      ["tool", "t1", "mcp"],
      ["tool", "c1", "capability"],
    ]);
    expect(map.edges.map((e) => e.id)).toEqual([
      "runs:au1:pb1",
      "runs:au2:pb1",
      "runs:au1:pb2",
      "grants:pb1:t1",
      "grants:pb1:c1",
    ]);
    const text = JSON.stringify(map);
    expect(text).not.toContain("hook-url");
    expect(text).not.toContain("token");
    expect(text).not.toContain("t-hidden");
    expect(text).not.toContain("pb-hidden");
    expect(map.cut).toBe(false);
  });

  it("says it was cut when more playbooks exist than it read", () => {
    const map = engineMapAnswer({
      ...parts,
      playbooks: { ...parts.playbooks, nextCursor: "next" },
    });
    expect(map.cut).toBe(true);
  });

  it("throws on a part that was not read", () => {
    expect(() => engineMapAnswer({ ...parts, grants: undefined })).toThrow(
      /tools could not be read/
    );
    expect(() => engineMapAnswer({ ...parts, automations: {} })).toThrow(
      /automations could not be read/
    );
  });

  // Rules out "tools appear only when a playbook is granted one" (the live
  // pod had no grant, so its engine showed no tool) and "two automations
  // calling one verb draw it twice".
  it("draws the tools an automation's flow calls, one node per tool, linked by uses", () => {
    const map = engineMapAnswer({
      ...parts,
      grants: [],
      tools: [],
      capabilities: [],
      automations: {
        automations: [
          {
            id: "au1",
            name: "Nightly",
            status: "active",
            workspaceId: "w",
            flowDefinition: {
              nodes: [
                { id: "t", type: "trigger", data: { label: "Every night" } },
                {
                  id: "s1",
                  type: "capability",
                  data: {
                    verbId: "messaging.send",
                    label: "Tell the team",
                    parameters: { apiKey: "sk-secret" },
                  },
                },
                {
                  id: "s2",
                  type: "skill",
                  data: { skillId: "sk-1", label: "Summarise the day" },
                },
                // A step naming no tool draws nothing.
                { id: "s3", type: "capability", data: { label: "Empty" } },
              ],
            },
          },
          {
            id: "au2",
            name: "Morning",
            status: "active",
            workspaceId: "w",
            flowDefinition: {
              nodes: [
                {
                  id: "s1",
                  type: "capability",
                  data: { verbId: "messaging.send" },
                },
                { id: "s2", type: "skill", data: { skillName: "research" } },
              ],
            },
          },
        ],
      },
    });
    const tools = map.nodes.filter((n) => n.type === "tool");
    expect(tools.map((n) => [n.id, n.name, n.subtype])).toEqual([
      ["step:capability:messaging.send", "messaging.send", "capability"],
      ["step:skill:sk-1", "Summarise the day", "skill"],
      ["step:skill:research", "research", "skill"],
    ]);
    expect(
      map.edges.filter((e) => e.relation === "uses").map((e) => e.id)
    ).toEqual([
      "uses:au1:step:capability:messaging.send",
      "uses:au1:step:skill:sk-1",
      "uses:au2:step:capability:messaging.send",
      "uses:au2:step:skill:research",
    ]);
    expect(JSON.stringify(map)).not.toContain("sk-secret");
  });
});

describe("data.kinds in the op table", () => {
  it("is a pod-wide read with no params", () => {
    expect(CELL_BRIDGE_READ_OPS["data.kinds"]).toEqual([]);
    expect(CELL_BRIDGE_SPACE_READ_OPS.has("data.kinds")).toBe(false);
    expect(CELL_BRIDGE_PROJECT_SPACE_OPS.has("data.kinds")).toBe(false);
  });
});

describe("dataKindsAnswer", () => {
  const overview = {
    kindClusters: [
      { kind: "note", count: 3, roles: [{ role: "draft", count: 1 }] },
      { kind: "person", count: 40, roles: [] },
      { kind: "company", count: 12, roles: [] },
    ],
    relationBundles: [
      {
        edgeClass: "semantic",
        type: "works_at",
        sourceKind: "person",
        targetKind: "company",
        count: 9,
      },
      {
        edgeClass: "structural",
        type: "about",
        sourceKind: "note",
        targetKind: "person",
        count: 21,
      },
      // A kind the answer does not hold: the link is dropped.
      {
        edgeClass: "semantic",
        type: "knows",
        sourceKind: "person",
        targetKind: "secret",
        count: 5,
      },
    ],
    totals: {
      entities: 55,
      semanticRelations: 14,
      structuralLinks: 21,
      relationBundles: 3,
    },
  };

  it("keeps each kind's count and the links between kinds it holds, most first", () => {
    const answer = dataKindsAnswer(overview);
    expect(answer.kinds).toEqual([
      { kind: "person", count: 40 },
      { kind: "company", count: 12 },
      { kind: "note", count: 3 },
    ]);
    expect(answer.links).toEqual([
      {
        id: "p:note:person:about",
        source: "note",
        target: "person",
        relation: "about",
        via: "property",
        count: 21,
      },
      {
        id: "r:person:company:works_at",
        source: "person",
        target: "company",
        relation: "works_at",
        via: "relation",
        count: 9,
      },
    ]);
    expect(answer.total).toBe(55);
    expect(answer.cut).toBe(false);
    // Roles stay out: the answer names kinds and links only.
    expect(JSON.stringify(answer)).not.toContain("draft");
  });

  it("caps the kinds, drops the links of a kind left out and says it was cut", () => {
    const kindClusters = Array.from({ length: 305 }, (_, i) => ({
      kind: `k${i}`,
      count: 1000 - i,
    }));
    const answer = dataKindsAnswer({
      kindClusters,
      relationBundles: [
        {
          edgeClass: "semantic",
          type: "rel",
          sourceKind: "k0",
          targetKind: "k304",
          count: 1,
        },
      ],
      totals: {},
    });
    expect(answer.kinds).toHaveLength(300);
    expect(answer.kinds[0]).toEqual({ kind: "k0", count: 1000 });
    expect(answer.links).toEqual([]);
    expect(answer.cut).toBe(true);
    // Not counted by the server: the sum of every kind read.
    expect(answer.total).toBe(
      kindClusters.reduce((sum, k) => sum + k.count, 0)
    );
  });

  it("throws on a part that was not read", () => {
    expect(() =>
      dataKindsAnswer({ ...overview, kindClusters: undefined })
    ).toThrow(/kinds could not be read/);
    expect(() =>
      dataKindsAnswer({ ...overview, relationBundles: null })
    ).toThrow(/links between kinds could not be read/);
  });
});

/**
 * The selected node of a map (decision 573c6a88): the frame names it in a
 * context-update's meta and the host reads it back. Rows rule out: a
 * malformed selection read as "cleared" (it would close the panel the
 * person opened), an unknown type selected, another meta key read as a
 * selection, and a host filter other than the one value read as "the host
 * shows the selection" (the frame would stop drilling for a host with no
 * panel).
 */
describe("a map's selected node", () => {
  it("round-trips through the context-update meta", () => {
    const sel = { type: "kind", id: "note" } as const;
    expect(parseMapSelection(mapSelectionMeta(sel))).toEqual(sel);
    expect(
      parseMapSelection(mapSelectionMeta({ type: "automation", id: "a-1" }))
    ).toEqual({ type: "automation", id: "a-1" });
  });

  it("reads null as cleared and nothing else as cleared", () => {
    expect(parseMapSelection(mapSelectionMeta(null))).toBeNull();
    expect(parseMapSelection({ mapSelection: { type: "kind" } })).toBe(
      undefined
    );
    expect(parseMapSelection({ mapSelection: "note" })).toBe(undefined);
    expect(parseMapSelection({ mapSelection: { type: "kind", id: "" } })).toBe(
      undefined
    );
    expect(
      parseMapSelection({ mapSelection: { type: "kind", id: "x".repeat(201) } })
    ).toBe(undefined);
  });

  it("ignores an unknown type and a meta that names no selection", () => {
    expect(
      parseMapSelection({ mapSelection: { type: "space", id: "a" } })
    ).toBe(undefined);
    expect(parseMapSelection({ title: "Data" })).toBe(undefined);
    expect(parseMapSelection(null)).toBe(undefined);
    expect(parseMapSelection([{ mapSelection: null }])).toBe(undefined);
  });

  it("is shown by the host only under its one filter value", () => {
    expect(hostShowsMapSelection(MAP_HOST_SELECTS)).toBe(true);
    expect(hostShowsMapSelection({ selection: "frame" })).toBe(false);
    expect(hostShowsMapSelection({})).toBe(false);
    expect(hostShowsMapSelection(undefined)).toBe(false);
  });
});

/**
 * A project's map (decision 573c6a88): its spaces' answers as one. Rows rule
 * out a pod-wide part counted once per space, a kind's things or a link's
 * count taken from one space only, and a cut space hidden in the merge.
 */
describe("a map across a project's spaces", () => {
  it("data: sums each kind and each link by id, and the totals", () => {
    const a = {
      kinds: [
        { kind: "lead", count: 3 },
        { kind: "note", count: 1 },
      ],
      links: [
        {
          id: "r:lead:note:mentions",
          source: "lead",
          target: "note",
          relation: "mentions",
          via: "relation" as const,
          count: 2,
        },
      ],
      total: 4,
      cut: false,
    };
    const b = {
      kinds: [{ kind: "lead", count: 5 }],
      links: [
        {
          id: "r:lead:note:mentions",
          source: "lead",
          target: "note",
          relation: "mentions",
          via: "relation" as const,
          count: 1,
        },
      ],
      total: 5,
      cut: true,
    };
    expect(mergeDataKinds([a, b])).toEqual({
      kinds: [
        { kind: "lead", count: 8 },
        { kind: "note", count: 1 },
      ],
      links: [{ ...a.links[0], count: 3 }],
      total: 9,
      cut: true,
    });
    expect(mergeDataKinds([])).toEqual({
      kinds: [],
      links: [],
      total: 0,
      cut: false,
    });
  });

  it("engine: keeps a pod-wide part and an edge once", () => {
    const pb = {
      id: "pb",
      type: "playbook" as const,
      name: "Qualify",
      status: null,
      subtype: null,
      workspaceId: null,
    };
    const a1 = {
      id: "a1",
      type: "automation" as const,
      name: "On lead",
      status: null,
      subtype: null,
      workspaceId: "w1",
    };
    const a2 = {
      id: "a2",
      type: "automation" as const,
      name: "On deal",
      status: null,
      subtype: null,
      workspaceId: "w2",
    };
    const merged = mergeEngineMaps([
      {
        nodes: [pb, a1],
        edges: [
          { id: "runs:a1:pb", source: "a1", target: "pb", relation: "runs" },
        ],
        cut: false,
      },
      {
        nodes: [pb, a2],
        edges: [
          { id: "runs:a2:pb", source: "a2", target: "pb", relation: "runs" },
        ],
        cut: false,
      },
    ]);
    expect(merged.nodes.map((n) => n.id)).toEqual(["pb", "a1", "a2"]);
    expect(merged.edges.map((e) => e.id)).toEqual(["runs:a1:pb", "runs:a2:pb"]);
    expect(merged.cut).toBe(false);
  });
});
