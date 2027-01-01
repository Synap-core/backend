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
 *  - relations.from: only id, both ends and the type cross (rules out "a
 *    relation's metadata or author reaches the frame"), a row with no end is
 *    dropped, `hasMore` follows a full page (rules out "a full page reads as
 *    every link"), its things ride as one list param of at most 50;
 *  - data.spaces (frame contract 40): counts summed by space and kind, an
 *    empty space the viewer reads is kept at 0 (rules out "an empty space
 *    vanishes from the map"), a home space the viewer does not read is kept
 *    unnamed (rules out "a role's home leaks its name"), a link inside one
 *    space is no link between spaces, a link to a space past the cap is
 *    dropped, A→B and B→A are one link; a frame's parse throws on a space
 *    with no count;
 *  - each: a part that is not a list throws (rules out "a failed read is an
 *    empty map").
 */
import { describe, expect, it } from "vitest";
import {
  ENGINE_MAP_MAX_PER_TYPE,
  MAP_HOST_SELECTS,
  dataKindsAnswer,
  dataKindsDrawn,
  dataMapAnswer,
  dataSpacesAnswer,
  DATA_SPACES_MAX_KINDS,
  parseDataSpaces,
  ENGINE_MAP_PERSON_EVENT,
  engineMapAnswer,
  engineMapEveryOf,
  engineMapWhenWords,
  hostShowsMapSelection,
  kindsMapAnswer,
  mapSelectionMeta,
  mergeEngineMaps,
  parseMapSelection,
  RELATIONS_FROM_PAGE_MAX,
  RELATIONS_MEMBERS_PAGE_MAX,
  relationsFromAnswer,
} from "./graph-maps.js";
import {
  CELL_BRIDGE_LIST_PARAMS,
  CELL_BRIDGE_PROJECT_FILTER_OPS,
  CELL_BRIDGE_PROJECT_SPACE_OPS,
  CELL_BRIDGE_READ_OPS,
  CELL_BRIDGE_SPACE_READ_OPS,
  pickBridgeParams,
} from "./read-ops.js";

describe("the pod's maps in the op table", () => {
  it("are pod-wide reads: no space op, not read per space of a project", () => {
    expect(CELL_BRIDGE_READ_OPS["kinds.map"]).toEqual([]);
    expect(CELL_BRIDGE_READ_OPS["data.map"]).toEqual([
      "kind",
      "limit",
      "offset",
      // Frame contract 40: a pod-wide frame narrows it to one space.
      "space",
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

/**
 * Frame contract 25 (decision 5e8b28d8): the When column and the panel's
 * read. Rows rule out "the map shows no events", "two automations on one
 * event draw it twice", "a process started by nothing is claimed by a person
 * when an automation was left out", and "a filter's whole object or a
 * payload reaches the frame".
 */
describe("engineMapAnswer: what wakes it, and what the panel reads (contract 25)", () => {
  const base = {
    joins: [],
    grants: [],
    tools: [
      {
        id: "t-mail",
        name: "Send an email",
        kind: "api",
        status: "error",
        workspaceId: null,
      },
    ],
    capabilities: [],
  };
  const automations = [
    {
      id: "a-pensee",
      name: "Unfold a thought",
      status: "active",
      workspaceId: "w",
      triggerType: "event",
      triggerConfig: {
        eventPattern: "entity.create.completed",
        filters: { profileSlug: "pensee", secretKey: { $eq: "s3cret" } },
      },
      runCount: 2,
      failureCount: 0,
      lastRunAt: "2026-12-08T10:00:00.000Z",
      flowDefinition: {
        nodes: [
          {
            id: "t",
            type: "trigger",
            data: { label: "A thought is written" },
          },
          {
            id: "c",
            type: "condition",
            data: { label: "Has a body", expression: "x.y === 1" },
          },
          {
            id: "r",
            type: "playbook_run",
            data: { playbookId: "p-unfold", label: "Unfold" },
          },
          {
            id: "o",
            type: "output",
            data: {
              label: "Write",
              outputType: "entity_create",
              config: { profileSlug: "note", body: "payload" },
            },
          },
        ],
      },
    },
    {
      id: "a-pensee-2",
      name: "Tag a thought",
      status: "error",
      workspaceId: "w",
      triggerType: "event",
      triggerConfig: {
        eventPattern: "entity.create.completed",
        filters: { profileSlug: "pensee" },
      },
      runCount: 5,
      failureCount: 3,
      lastRunAt: null,
      flowDefinition: {
        nodes: [
          {
            id: "s",
            type: "tool",
            data: { toolId: "t-mail", label: "Send an email" },
          },
        ],
      },
    },
    {
      id: "a-brief",
      name: "Daily client briefing",
      status: "active",
      workspaceId: "w",
      triggerType: "cron",
      triggerConfig: { expression: "0 8 * * *" },
      runCount: 111,
      failureCount: 0,
      lastRunAt: "2026-12-09T08:00:00.000Z",
      flowDefinition: {
        nodes: [
          {
            id: "s",
            type: "capability",
            data: { verbId: "calendar.read", label: "Read today" },
          },
        ],
      },
    },
  ];
  const playbooks = {
    playbooks: [
      {
        id: "p-unfold",
        name: "Unfold a thought",
        status: "active",
        workspaceId: "w",
        stages: [
          { key: "read", name: "Read the thought" },
          { key: "review", name: "Review", gate: { kind: "human" } },
          // A check gate only holds the move in: the step is still an agent's.
          { key: "out", name: "Deliver", gate: { kind: "check" } },
        ],
      },
      {
        id: "p-night",
        name: "Night shift",
        status: "active",
        workspaceId: "w",
      },
      { id: "p-hand", name: "Repurpose", status: "active", workspaceId: "w" },
    ],
    nextCursor: null,
  };

  it("adds one event per distinct trigger, linked to what it wakes or starts", () => {
    const map = engineMapAnswer({ ...base, automations, playbooks });
    const events = map.nodes.filter((n) => n.type === "event");
    expect(events.map((n) => [n.id, n.subtype])).toEqual([
      ["when:event:entity.create.completed:pensee:*", "event"],
      ["when:schedule:morning", "schedule"],
      ["when:person", "manual"],
    ]);
    // The When column comes first.
    expect(map.nodes.slice(0, 3).every((n) => n.type === "event")).toBe(true);
    const of = (rel: string) =>
      map.edges
        .filter((e) => e.relation === rel)
        .map((e) => `${e.source}>${e.target}`);
    expect(of("reacts_to")).toEqual([
      "when:event:entity.create.completed:pensee:*>a-pensee",
      "when:event:entity.create.completed:pensee:*>a-pensee-2",
      "when:schedule:morning>a-brief",
    ]);
    // A process's own schedule is its activator's automation, never read
    // here: a process no automation of the answer starts is a person's.
    expect(of("starts")).toEqual(["when:person>p-night", "when:person>p-hand"]);
    const by = (id: string) => map.nodes.find((n) => n.id === id)!;
    expect(by("p-unfold").startedBy).toBe("automation");
    expect(by("p-night").startedBy).toBe("person");
    expect(by("p-hand").startedBy).toBe("person");
    expect(by("a-brief").trigger).toMatchObject({
      type: "schedule",
      schedule: "0 8 * * *",
      every: "morning",
    });
    // An event node holds what its automations share, never one's schedule.
    expect(by("when:schedule:morning").trigger).toMatchObject({
      schedule: null,
      every: "morning",
    });
  });

  it("carries the panel's read: when, if, steps, writes, runs, stages with who, health", () => {
    const map = engineMapAnswer({ ...base, automations, playbooks });
    const by = (id: string) => map.nodes.find((n) => n.id === id)!;
    const a = by("a-pensee");
    expect(a.trigger).toEqual({
      type: "event",
      event: "entity.create.completed",
      kind: "pensee",
      status: null,
      schedule: null,
      every: null,
      source: null,
      timezone: null,
      label: "A thought is written",
    });
    expect(a.condition).toBe("Has a body");
    expect(a.steps.map((s) => [s.type, s.label])).toEqual([
      ["condition", "Has a body"],
      ["playbook_run", "Unfold"],
      ["output", "Write"],
    ]);
    expect(a.writes).toEqual(["note"]);
    expect(a.runs).toEqual({
      total: 2,
      failed: 0,
      lastAt: "2026-12-08T10:00:00.000Z",
    });
    expect(a.health).toBeNull();
    expect(by("a-pensee-2").health).toBe("error");
    expect(by("a-pensee-2").steps).toEqual([
      { type: "tool", label: "Send an email", tool: "step:tool:t-mail" },
    ]);
    // A granted tool in error is a check that needs a look.
    expect(by("t-mail").health).toBe("warning");
    expect(by("p-unfold").stages).toEqual([
      { label: "Read the thought", who: "agent" },
      { label: "Review", who: "person" },
      { label: "Deliver", who: "agent" },
    ]);
    const text = JSON.stringify(map);
    expect(text).not.toContain("s3cret");
    expect(text).not.toContain("payload");
    expect(text).not.toContain("x.y === 1");
  });

  it("never claims a person starts a process when an automation was left out", () => {
    const many = Array.from(
      { length: ENGINE_MAP_MAX_PER_TYPE + 1 },
      (_, i) => ({
        id: `a${i}`,
        name: `A${i}`,
        status: "active",
        workspaceId: "w",
      })
    );
    const map = engineMapAnswer({ ...base, automations: many, playbooks });
    expect(map.cut).toBe(true);
    expect(map.nodes.find((n) => n.id === "p-hand")!.startedBy).toBeNull();
    expect(map.nodes.some((n) => n.id === ENGINE_MAP_PERSON_EVENT)).toBe(false);
  });

  it("a hand-started automation hangs off the person's event", () => {
    const map = engineMapAnswer({
      ...base,
      playbooks: { playbooks: [], nextCursor: null },
      automations: [
        {
          id: "a-m",
          name: "Clean up",
          status: "active",
          workspaceId: "w",
          triggerType: "manual",
          triggerConfig: {},
        },
      ],
    });
    expect(map.edges.map((e) => e.id)).toContain("reacts_to:when:person:a-m");
  });
});

describe("engineMapAnswer: honest claims across spaces and caps (contract 25 review)", () => {
  const base = { joins: [], grants: [], tools: [], capabilities: [] };
  const pb = (id: string, workspaceId: string | null) => ({
    id,
    name: id,
    status: "active",
    workspaceId,
  });

  it("in a space, says a person starts only a process homed there", () => {
    const map = engineMapAnswer({
      ...base,
      automations: [],
      playbooks: {
        playbooks: [pb("p-home", "w"), pb("p-pod", null)],
        nextCursor: null,
      },
      space: "w",
    });
    const by = (id: string) => map.nodes.find((n) => n.id === id)!;
    expect(by("p-home").startedBy).toBe("person");
    expect(by("p-pod").startedBy).toBeNull();
  });

  it("words an event the backend has no name for from its pattern, naming no domain", () => {
    const words = engineMapWhenWords(
      {
        type: "event",
        event: "acme.order_shipped.completed",
        kind: null,
        status: null,
        schedule: null,
        every: null,
        source: null,
        timezone: null,
        label: null,
      },
      "en"
    );
    expect(words.name).toBe("Acme: order shipped");
  });

  it("keeps an event id a map selection can carry, and writes a facet's role and a create's default kind", () => {
    const long = "x".repeat(150);
    const map = engineMapAnswer({
      ...base,
      playbooks: { playbooks: [], nextCursor: null },
      automations: [
        {
          id: "a",
          name: "a",
          status: "active",
          workspaceId: "w",
          triggerType: "event",
          triggerConfig: {
            eventPattern: long,
            filters: { profileSlug: long, to: long },
          },
          flowDefinition: {
            nodes: [
              {
                id: "o1",
                type: "output",
                data: {
                  outputType: "facet_attach",
                  config: { facetSlug: "lead" },
                },
              },
              {
                id: "o2",
                type: "output",
                data: { outputType: "entity_create", config: {} },
              },
              {
                id: "o3",
                type: "output",
                data: {
                  outputType: "move_named",
                  config: { kinds: ["finding"], lineKey: "Fixes-finding" },
                },
              },
            ],
          },
        },
      ],
    });
    const ev = map.nodes.find((n) => n.type === "event")!;
    expect(ev.id.length).toBeLessThanOrEqual(200);
    expect(
      parseMapSelection({ mapSelection: { type: "event", id: ev.id } })
    ).toEqual({ type: "event", id: ev.id });
    expect(map.nodes.find((n) => n.id === "a")!.writes).toEqual([
      "lead",
      "note",
      "finding",
    ]);
  });

  it("a merged map that was cut, or a space that could not say, claims no person", () => {
    const rest = {
      trigger: null,
      condition: null,
      steps: [],
      stages: [],
      writes: [],
      runs: null,
      health: null,
    };
    const person = {
      ...rest,
      startedBy: null,
      id: ENGINE_MAP_PERSON_EVENT,
      type: "event" as const,
      name: "",
      status: null,
      subtype: "manual",
      workspaceId: null,
    };
    const p = {
      ...rest,
      id: "p",
      type: "playbook" as const,
      name: "p",
      status: null,
      subtype: null,
      workspaceId: null,
    };
    const said = {
      nodes: [person, { ...p, startedBy: "person" as const }],
      edges: [
        {
          id: "s",
          source: ENGINE_MAP_PERSON_EVENT,
          target: "p",
          relation: "starts" as const,
        },
      ],
      cut: false,
    };
    const unsure = {
      nodes: [{ ...p, startedBy: null }],
      edges: [],
      cut: false,
    };
    for (const merged of [
      mergeEngineMaps([said], { cut: true }),
      mergeEngineMaps([said, unsure]),
      mergeEngineMaps([unsure, said]),
    ]) {
      expect(merged.nodes.find((n) => n.id === "p")!.startedBy).toBeNull();
      expect(merged.nodes.some((n) => n.id === ENGINE_MAP_PERSON_EVENT)).toBe(
        false
      );
      expect(merged.edges).toEqual([]);
    }
  });
});

/**
 * Frame contract 27: an event's words come from where its automation is
 * declared (the trigger step's label a catalog authors), never from this
 * generic fold. Rules out "a domain's words hard-coded here" and "the label
 * lost on the event node".
 */
describe("engineMapAnswer: the trigger's own words (contract 27)", () => {
  const automation = (id: string, label: string | null) => ({
    id,
    name: id,
    status: "active",
    workspaceId: "w",
    triggerType: "event",
    triggerConfig: { eventPattern: "acme.order_shipped" },
    triggerLabel: label,
  });

  it("an event says its first automation's trigger label, the generic sub under it", () => {
    const map = engineMapAnswer({
      joins: [],
      grants: [],
      tools: [],
      capabilities: [],
      playbooks: { playbooks: [], nextCursor: null },
      automations: [
        automation("a1", "An order ships"),
        automation("a2", "Something else"),
      ],
    });
    const ev = map.nodes.find((n) => n.type === "event")!;
    expect(ev.trigger?.label).toBe("An order ships");
    expect(engineMapWhenWords(ev.trigger!, "en")).toEqual({
      name: "An order ships",
      sub: "Event",
    });
    // Each automation keeps its own.
    expect(map.nodes.find((n) => n.id === "a2")!.trigger?.label).toBe(
      "Something else"
    );
  });

  it("with no label, the generic words", () => {
    const map = engineMapAnswer({
      joins: [],
      grants: [],
      tools: [],
      capabilities: [],
      playbooks: { playbooks: [], nextCursor: null },
      automations: [automation("a1", null)],
    });
    const ev = map.nodes.find((n) => n.type === "event")!;
    expect(engineMapWhenWords(ev.trigger!, "en").name).toBe(
      "Acme: order shipped"
    );
  });
});

describe("engineMapEveryOf", () => {
  it("words a schedule by its part of the day, else how often", () => {
    expect(engineMapEveryOf("0 5 * * *")).toBe("morning");
    expect(engineMapEveryOf("30 13 * * *")).toBe("afternoon");
    expect(engineMapEveryOf("0 20 * * *")).toBe("evening");
    expect(engineMapEveryOf("0 2 * * *")).toBe("night");
    expect(engineMapEveryOf("15 * * * *")).toBe("hourly");
    expect(engineMapEveryOf("0 9 * * MON")).toBe("weekly");
    expect(engineMapEveryOf("0 9 1 * *")).toBe("monthly");
    expect(engineMapEveryOf("nonsense")).toBe("other");
    expect(engineMapEveryOf(null)).toBe("other");
  });
});

describe("engineMapWhenWords", () => {
  const t = (over: Partial<Parameters<typeof engineMapWhenWords>[0]>) => ({
    type: "event" as const,
    event: null,
    kind: null,
    status: null,
    schedule: null,
    every: null,
    source: null,
    timezone: null,
    label: null,
    ...over,
  });
  it("names an event the way the preview does, in en and fr", () => {
    const kind = (s: string) =>
      s === "post" ? "post" : s === "idea" ? "idea" : "Pensée";
    expect(
      engineMapWhenWords(
        t({ event: "entity.create.completed", kind: "pensee" }),
        "en",
        kind
      )
    ).toEqual({
      name: "A Pensée is created",
      sub: "A record appears",
    });
    expect(
      engineMapWhenWords(
        t({
          event: "entity.transition.completed",
          kind: "post",
          status: "published",
        }),
        "en",
        kind
      ).name
    ).toBe("A post enters Published");
    expect(
      engineMapWhenWords(
        t({ event: "entity.create.completed", kind: "idea" }),
        "en",
        kind
      ).name
    ).toBe("An idea is created");
    expect(
      engineMapWhenWords(t({ type: "schedule", every: "morning" }), "en").name
    ).toBe("Each morning");
    expect(engineMapWhenWords(t({ type: "manual" }), "fr").name).toBe(
      "Une personne le lance"
    );
    expect(
      engineMapWhenWords(
        t({ event: "entity.create.completed", kind: "pensee" }),
        "fr",
        kind
      ).name
    ).toBe("Création : Pensée");
  });
});

/**
 * The data map's choice at rest, shared by the frame and pod admin's panel
 * (contract 25). Rows rule out "a kind linked only to a kind left out is
 * drawn alone" and "a cut answer claims a kind links to nothing".
 */
describe("dataKindsDrawn", () => {
  const answer = {
    kinds: [
      { kind: "knowledge", count: 4100 },
      { kind: "findings", count: 2400 },
      { kind: "people", count: 2000 },
      { kind: "tasks", count: 500 },
      { kind: "files", count: 900 },
      { kind: "empty", count: 0 },
    ],
    links: [
      {
        id: "1",
        source: "knowledge",
        target: "findings",
        relation: "r",
        via: "relation" as const,
        count: 9,
      },
      {
        id: "2",
        source: "findings",
        target: "knowledge",
        relation: "s",
        via: "relation" as const,
        count: 3,
      },
      {
        id: "3",
        source: "people",
        target: "tasks",
        relation: "r",
        via: "relation" as const,
        count: 2,
      },
      {
        id: "4",
        source: "files",
        target: "files",
        relation: "self",
        via: "relation" as const,
        count: 2,
      },
    ],
    total: 9900,
    cut: false,
  };
  it("draws the biggest linked kinds, counts the linked rest and the unlinked", () => {
    expect(dataKindsDrawn(answer)).toEqual({
      drawn: ["knowledge", "findings", "people", "tasks"],
      notDrawn: [],
      unlinked: ["files"],
    });
    // Capped at 3: tasks is left out, so people (linked only to tasks) is pruned too.
    expect(dataKindsDrawn(answer, 3)).toEqual({
      drawn: ["knowledge", "findings"],
      notDrawn: ["people", "tasks"],
      unlinked: ["files"],
    });
  });
  it("claims no unlinked kind from a cut answer", () => {
    expect(dataKindsDrawn({ ...answer, cut: true }).unlinked).toEqual([]);
  });
});

describe("data.kinds in the op table", () => {
  it("is a pod-wide read whose one param narrows it to a space (frame contract 40)", () => {
    expect(CELL_BRIDGE_READ_OPS["data.kinds"]).toEqual(["space"]);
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

  it("carries ONE step of a flow frame's object: a stage key or a flow node id", () => {
    // The process and automation pages' panel (pod admin) reads exactly this.
    expect(
      parseMapSelection(mapSelectionMeta({ type: "step", id: "file-pack" }))
    ).toEqual({ type: "step", id: "file-pack" });
    expect(parseMapSelection({ mapSelection: { type: "step", id: "" } })).toBe(
      undefined
    );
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
      parseMapSelection({ mapSelection: { type: "galaxy", id: "a" } })
    ).toBe(undefined);
    expect(parseMapSelection({ title: "Data" })).toBe(undefined);
    // A space of the data map's bubbles is a selection (frame contract 40).
    expect(
      parseMapSelection({ mapSelection: { type: "space", id: "a" } })
    ).toEqual({ type: "space", id: "a" });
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
 * A project's Engine map (decision 573c6a88): its spaces' answers as one.
 * Rows rule out a pod-wide part counted once per space, and a merged map
 * past the one-space caps (it is cut, and keeps no edge to a part it
 * dropped).
 */
/** The fields of contract 25 a hand-built engine node carries, empty. */
const NODE_REST = {
  trigger: null,
  condition: null,
  steps: [],
  stages: [],
  writes: [],
  runs: null,
  health: null,
  startedBy: null,
} as const;

describe("a map across a project's spaces", () => {
  it("engine: keeps a pod-wide part and an edge once", () => {
    const pb = {
      id: "pb",
      type: "playbook" as const,
      name: "Qualify",
      status: null,
      subtype: null,
      workspaceId: null,
      ...NODE_REST,
    };
    const a1 = {
      id: "a1",
      type: "automation" as const,
      name: "On lead",
      status: null,
      subtype: null,
      workspaceId: "w1",
      ...NODE_REST,
    };
    const a2 = {
      id: "a2",
      type: "automation" as const,
      name: "On deal",
      status: null,
      subtype: null,
      workspaceId: "w2",
      ...NODE_REST,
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

  it("engine: a process one space says a person starts is an automation's once another space shows it", () => {
    const pb = {
      ...NODE_REST,
      id: "pb",
      type: "playbook" as const,
      name: "Qualify",
      status: null,
      subtype: null,
      workspaceId: null,
    };
    const person = {
      ...NODE_REST,
      id: ENGINE_MAP_PERSON_EVENT,
      type: "event" as const,
      name: "",
      status: null,
      subtype: "manual",
      workspaceId: null,
    };
    const a = {
      ...NODE_REST,
      id: "a",
      type: "automation" as const,
      name: "On lead",
      status: null,
      subtype: null,
      workspaceId: "w2",
    };
    const merged = mergeEngineMaps([
      {
        nodes: [person, { ...pb, startedBy: "person" as const }],
        edges: [
          {
            id: `starts:${ENGINE_MAP_PERSON_EVENT}:pb`,
            source: ENGINE_MAP_PERSON_EVENT,
            target: "pb",
            relation: "starts",
          },
        ],
        cut: false,
      },
      {
        nodes: [a, { ...pb, startedBy: "automation" as const }],
        edges: [
          { id: "runs:a:pb", source: "a", target: "pb", relation: "runs" },
        ],
        cut: false,
      },
    ]);
    expect(merged.nodes.find((n) => n.id === "pb")?.startedBy).toBe(
      "automation"
    );
    expect(merged.nodes.some((n) => n.id === ENGINE_MAP_PERSON_EVENT)).toBe(
      false
    );
    expect(merged.edges.map((e) => e.id)).toEqual(["runs:a:pb"]);
  });

  it("engine: holds the one-space caps, cut, with no edge to a dropped part", () => {
    const many = (ws: string, n: number) =>
      Array.from({ length: n }, (_, i) => ({
        id: `${ws}-a${i}`,
        type: "automation" as const,
        name: `A${i}`,
        status: null,
        subtype: null,
        workspaceId: ws,
        ...NODE_REST,
      }));
    const w1 = many("w1", ENGINE_MAP_MAX_PER_TYPE);
    const w2 = many("w2", 1);
    const merged = mergeEngineMaps([
      { nodes: w1, edges: [], cut: false },
      {
        nodes: w2,
        edges: [
          {
            id: "uses:w2-a0:x",
            source: "w2-a0",
            target: "w1-a0",
            relation: "uses",
          },
        ],
        cut: false,
      },
    ]);
    expect(merged.nodes).toHaveLength(ENGINE_MAP_MAX_PER_TYPE);
    expect(merged.edges).toEqual([]);
    expect(merged.cut).toBe(true);
  });
});

describe("relations.from in the op table", () => {
  it("reads the links leaving a list of things, by id: not a space op, never read per space", () => {
    expect(CELL_BRIDGE_READ_OPS["relations.from"]).toEqual([
      "sourceIds",
      "type",
      "limit",
      "offset",
    ]);
    expect(CELL_BRIDGE_LIST_PARAMS.has("sourceIds")).toBe(true);
    expect(CELL_BRIDGE_SPACE_READ_OPS.has("relations.from")).toBe(false);
    expect(CELL_BRIDGE_PROJECT_SPACE_OPS.has("relations.from")).toBe(false);
    expect(CELL_BRIDGE_PROJECT_FILTER_OPS["relations.from"]).toBe("unaffected");
  });

  it("carries its things as one comma-separated list of at most 50, and never the lens", () => {
    const ids = Array.from(
      { length: 50 },
      (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`
    );
    expect(
      pickBridgeParams("relations.from", {
        sourceIds: ids,
        limit: 500,
        workspaceId: "w",
        projectId: "p",
      })
    ).toEqual({ sourceIds: ids.join(","), limit: 500 });
    // 51 things is refused (dropped), never cut to 50.
    expect(
      pickBridgeParams("relations.from", { sourceIds: [...ids, "x"] })
    ).toEqual({});
  });
});

describe("relations.members in the op table", () => {
  it("carries the record and a page, and never the lens or another name for the record", () => {
    expect(RELATIONS_MEMBERS_PAGE_MAX).toBe(100);
    expect(
      pickBridgeParams("relations.members", {
        id: "11111111-1111-4111-8111-111111111111",
        type: "has_track",
        limit: 100,
        offset: 300,
        workspaceId: "w",
        projectId: "p",
        entityId: "22222222-2222-4222-8222-222222222222",
      })
    ).toEqual({
      id: "11111111-1111-4111-8111-111111111111",
      type: "has_track",
      limit: 100,
      offset: 300,
    });
  });
});

describe("relationsFromAnswer", () => {
  const a = "11111111-1111-4111-8111-111111111111";
  const b = "22222222-2222-4222-8222-222222222222";
  it("keeps id, both ends and the type of each link, nothing else", () => {
    const answer = relationsFromAnswer(
      {
        relations: [
          {
            id: "r1",
            sourceEntityId: a,
            targetEntityId: b,
            type: "works_at",
            metadata: { note: "secret-note" },
            createdBy: "user-secret",
          },
          // A dependency edge with no entity on one side is not drawable.
          { id: "r2", sourceEntityId: a, targetEntityId: null, type: "blocks" },
          { id: "r3", sourceEntityId: b, targetEntityId: a },
        ],
      },
      500
    );
    expect(answer).toEqual({
      edges: [
        { id: "r1", source: a, target: b, relation: "works_at" },
        { id: "r3", source: b, target: a, relation: "related" },
      ],
      hasMore: false,
    });
    expect(JSON.stringify(answer)).not.toContain("secret");
  });

  it("says a full page may have more", () => {
    const rows = Array.from({ length: 3 }, (_, i) => ({
      id: `r${i}`,
      sourceEntityId: a,
      targetEntityId: b,
      type: "mentions",
    }));
    expect(relationsFromAnswer({ relations: rows }, 3).hasMore).toBe(true);
    expect(relationsFromAnswer({ relations: rows }, 4).hasMore).toBe(false);
    expect(RELATIONS_FROM_PAGE_MAX).toBe(500);
  });

  it("throws on an answer that was not that read, never 'no links'", () => {
    expect(() => relationsFromAnswer({}, 500)).toThrow(
      /links could not be read/
    );
    expect(() => relationsFromAnswer(null, 500)).toThrow(
      /links could not be read/
    );
  });
});

describe("dataSpacesAnswer", () => {
  const A = "11111111-1111-4111-8111-111111111111";
  const B = "22222222-2222-4222-8222-222222222222";
  const C = "33333333-3333-4333-8333-333333333333";
  const H = "44444444-4444-4444-8444-444444444444";

  it("sums the things by space and kind, most first, and keeps an empty space at 0", () => {
    const a = dataSpacesAnswer({
      counts: [
        { workspaceId: A, kind: "note", count: 5 },
        { workspaceId: A, kind: "task", count: 9 },
        { workspaceId: B, kind: "note", count: 2 },
        { workspaceId: null, kind: "person", count: 3 },
      ],
      spaces: [
        { id: A, name: "Builder", archived: false },
        { id: B, name: "Brand", archived: false },
        { id: C, name: "Empty", archived: true },
      ],
      pairs: [],
    });
    expect(a.spaces).toEqual([
      {
        id: A,
        name: "Builder",
        archived: false,
        count: 14,
        kinds: [
          { kind: "task", count: 9 },
          { kind: "note", count: 5 },
        ],
      },
      {
        id: null,
        name: null,
        archived: false,
        count: 3,
        kinds: [{ kind: "person", count: 3 }],
      },
      {
        id: B,
        name: "Brand",
        archived: false,
        count: 2,
        kinds: [{ kind: "note", count: 2 }],
      },
      { id: C, name: "Empty", archived: true, count: 0, kinds: [] },
    ]);
    expect(a.total).toBe(19);
    expect(a.cut).toBe(false);
  });

  it("keeps a home space the viewer does not read, unnamed", () => {
    const a = dataSpacesAnswer({
      counts: [{ workspaceId: H, kind: "person", count: 1 }],
      spaces: [],
      pairs: [],
    });
    expect(a.spaces).toEqual([
      {
        id: H,
        name: null,
        archived: false,
        count: 1,
        kinds: [{ kind: "person", count: 1 }],
      },
    ]);
  });

  it("counts the links between two spaces once whatever their direction, never a space to itself", () => {
    const a = dataSpacesAnswer({
      counts: [
        { workspaceId: A, kind: "note", count: 1 },
        { workspaceId: B, kind: "note", count: 1 },
        { workspaceId: null, kind: "person", count: 1 },
      ],
      spaces: [
        { id: A, name: "A", archived: false },
        { id: B, name: "B", archived: false },
      ],
      pairs: [
        { source: A, target: B },
        { source: B, target: A },
        { source: A, target: A },
        { source: A, target: null },
        { source: A, target: C },
      ],
    });
    const [lo, hi] = A < B ? [A, B] : [B, A];
    expect(a.links).toEqual([
      { source: lo, target: hi, count: 2 },
      { source: null, target: A, count: 1 },
    ]);
  });

  it("adds counted pairs, and drops a pair counted 0", () => {
    const a = dataSpacesAnswer({
      counts: [
        { workspaceId: A, kind: "note", count: 1 },
        { workspaceId: B, kind: "note", count: 1 },
      ],
      spaces: [],
      pairs: [
        { source: A, target: B, count: 7 },
        { source: B, target: A, count: 3 },
        { source: A, target: null, count: 0 },
      ],
    });
    expect(a.links).toHaveLength(1);
    expect(a.links[0]!.count).toBe(10);
  });

  it("says it was cut when the links read was, or a space holds more kinds than it carries", () => {
    expect(
      dataSpacesAnswer({ counts: [], spaces: [], pairs: [], pairsCut: true })
        .cut
    ).toBe(true);
    const many = Array.from({ length: DATA_SPACES_MAX_KINDS + 1 }, (_, i) => ({
      workspaceId: A,
      kind: `k${i}`,
      count: 1,
    }));
    const a = dataSpacesAnswer({ counts: many, spaces: [], pairs: [] });
    expect(a.cut).toBe(true);
    expect(a.spaces[0]!.kinds).toHaveLength(DATA_SPACES_MAX_KINDS);
    expect(a.spaces[0]!.count).toBe(DATA_SPACES_MAX_KINDS + 1);
  });

  it("throws on a part that was not read", () => {
    expect(() =>
      dataSpacesAnswer({
        counts: null as never,
        spaces: [],
        pairs: [],
      })
    ).toThrow();
  });

  it("a frame's parse reads the answer back, and throws on a space with no count", () => {
    const a = dataSpacesAnswer({
      counts: [{ workspaceId: A, kind: "note", count: 2 }],
      spaces: [{ id: A, name: "A", archived: false }],
      pairs: [],
    });
    expect(parseDataSpaces(JSON.parse(JSON.stringify(a)))).toEqual(a);
    expect(() =>
      parseDataSpaces({
        spaces: [{ id: A, name: "A", kinds: [] }],
        links: [],
        total: 0,
        cut: false,
      })
    ).toThrow();
    expect(() => parseDataSpaces({ links: [] })).toThrow();
  });
});
