/**
 * The Engine's river (frame contract 42): the ONE rule that places an
 * automation in "how far it goes alone" and "what it produces", read from
 * its stored flow, and the river counted from an `engine.map` answer.
 *
 * The fixture is the shape of every live automation of the founder's pod
 * (17 Dec 2026, 98 of 124): the counts below are the ones the founder
 * validated in the round 4 preview (document 9adbdc3e, "Set 2"), and the
 * box no automation fits ("Nothing yet") holds at most one.
 */
import { describe, expect, it } from "vitest";
import fixture from "./engine-river.fixture.json";
import {
  classifyEngineFlow,
  engineAttentionOf,
  engineRiverBoxWords,
  engineRiverCreatedKinds,
  engineRiverFoldCopies,
  engineRiverMembers,
  engineRiverModel,
  engineRiverPickId,
  engineRiverWhenOf,
  parseEngineRiverPick,
  type EngineRiverPick,
} from "./engine-river.js";
import {
  engineMapAnswer,
  engineMapTriggerOf,
  type EngineMapNode,
} from "./graph-maps.js";

type Shape = (typeof fixture.automations)[number];

/** Each automation of the fixture, as many times as it occurs. */
const founder: Shape[] = fixture.automations.flatMap((a) =>
  Array.from({ length: a.n }, () => a)
);

const tally = (values: string[]) =>
  values.reduce<Record<string, number>>(
    (acc, v) => ({ ...acc, [v]: (acc[v] ?? 0) + 1 }),
    {}
  );

const out = (outputType: string, profileSlug?: string) => ({
  type: "output",
  data: { outputType, config: profileSlug ? { profileSlug } : {} },
});
const cap = (verbId: string, extra: Record<string, unknown> = {}) => ({
  type: "capability",
  data: { verbId, ...extra },
});
const run = (extra: Record<string, unknown> = {}) => ({
  type: "playbook_run",
  data: { playbookId: "p1", ...extra },
});

describe("classifyEngineFlow: what it produces", () => {
  it("a process run, before anything else it does", () => {
    expect(
      classifyEngineFlow("event", [
        cap("ai.generate"),
        out("entity_create"),
        run(),
      ]).produces
    ).toBe("process");
  });

  it("a report or summary: a document written, or a record from text an AI wrote", () => {
    expect(classifyEngineFlow("cron", [cap("document.update")]).produces).toBe(
      "written"
    );
    expect(
      classifyEngineFlow("cron", [
        cap("ai.generate"),
        out("entity_create", "report"),
      ]).produces
    ).toBe("written");
    expect(
      classifyEngineFlow("cron", [
        { type: "command" },
        out("entity_create", "post"),
      ]).produces
    ).toBe("written");
  });

  it("a message, when every output only tells", () => {
    expect(classifyEngineFlow("event", [out("notification")]).produces).toBe(
      "message"
    );
    expect(
      classifyEngineFlow("cron", [{ type: "command" }, out("channel_message")])
        .produces
    ).toBe("message");
  });

  it("data in or out: the pod's edge crossed and nothing created", () => {
    for (const steps of [
      [cap("wttj_watch")],
      [cap("unipile_list_messages"), cap("channel.ingest")],
      [out("record_observation")],
      [{ type: "fetch" }, out("entity_update")],
      [cap("message.interpret")],
      [out("webhook")],
    ])
      expect(classifyEngineFlow("event", steps).produces).toBe("outside");
  });

  it("a new record (its kinds), even fed from outside; `note` when the step names none", () => {
    expect(
      classifyEngineFlow("cron", [
        cap("http.get_json"),
        out("entity_create", "growth-metric"),
      ])
    ).toEqual({
      autonomy: "alone",
      produces: "created",
      creates: ["growth-metric"],
    });
    expect(
      classifyEngineFlow("webhook", [
        out("entity_create"),
        out("facet_attach"),
        out("notification"),
      ]).creates
    ).toEqual(["note"]);
  });

  it("a record changed: any other output", () => {
    for (const o of [
      "entity_update",
      "facet_attach",
      "facet_update",
      "relation_create",
      "session_update",
      "move_named",
    ])
      expect(classifyEngineFlow("event", [out(o)]).produces).toBe("changed");
  });

  it("nothing, for an empty flow; the trigger node is not a step", () => {
    expect(classifyEngineFlow("manual", []).produces).toBe("nothing");
    expect(
      classifyEngineFlow("manual", [{ type: "trigger", data: {} }]).produces
    ).toBe("nothing");
  });
});

describe("classifyEngineFlow: how far it goes alone", () => {
  it("waits for you when only a person presses Run, whatever it does", () => {
    expect(
      classifyEngineFlow("manual", [run({ mode: "propose" })]).autonomy
    ).toBe("run");
  });

  it("only tells you when every output is a message", () => {
    expect(classifyEngineFlow("event", [out("notification")]).autonomy).toBe(
      "tell"
    );
    expect(
      classifyEngineFlow("event", [out("notification"), out("entity_update")])
        .autonomy
    ).toBe("alone");
  });

  it("proposes when a process or a tool it runs waits for a person's yes", () => {
    expect(
      classifyEngineFlow("event", [run({ mode: "propose" })]).autonomy
    ).toBe("propose");
    expect(
      classifyEngineFlow("event", [
        cap("entity.update", { execMode: "propose" }),
      ]).autonomy
    ).toBe("propose");
  });

  it("hands to a named agent when a process it starts is handed to one", () => {
    expect(
      classifyEngineFlow("cron", [run({ handToAgentId: "set" })]).autonomy
    ).toBe("agent");
  });

  it("acts on its own otherwise (a run mode is its own)", () => {
    expect(classifyEngineFlow("cron", [run({ mode: "run" })]).autonomy).toBe(
      "alone"
    );
    expect(classifyEngineFlow("event", [out("entity_update")]).autonomy).toBe(
      "alone"
    );
  });
});

describe("the founder's pod (17 Dec 2026): the validated counts", () => {
  const classes = founder.map((a) =>
    classifyEngineFlow(a.triggerType, a.steps)
  );

  it("places all 98 live automations, every one in one box of each column", () => {
    expect(founder).toHaveLength(98);
    expect(tally(classes.map((c) => c.autonomy))).toEqual({
      alone: 41,
      run: 30,
      propose: 11,
      tell: 8,
      agent: 8,
    });
    expect(tally(classes.map((c) => c.produces))).toEqual({
      process: 38,
      written: 29,
      outside: 8,
      message: 8,
      created: 7,
      changed: 7,
      nothing: 1,
    });
  });

  it("leaves at most one automation in no box of what it produces", () => {
    expect(
      classes.filter((c) => c.produces === "nothing").length
    ).toBeLessThanOrEqual(1);
  });

  it("groups what wakes them into the When boxes", () => {
    const when = founder.map((a) =>
      engineRiverWhenOf(
        engineMapTriggerOf(a.triggerType, {
          eventPattern: a.event ?? undefined,
        })
      )
    );
    expect(tally(when)).toEqual({
      schedule: 38,
      hand: 30,
      changes: 11,
      outside: 10,
      created: 9,
    });
  });
});

/** The founder's automations as `engine.map` rows, plus `person` processes a person starts. */
function founderAnswer(person = 0) {
  const automations = founder.map((a, i) => ({
    id: `a${i}`,
    name: `Automation ${i}`,
    status: a.status,
    workspaceId: null,
    triggerType: a.triggerType,
    triggerConfig: a.event ? { eventPattern: a.event } : {},
    flowDefinition: { nodes: a.steps },
    runCount: 10,
    failureCount: 0,
    lastRunAt: null,
  }));
  const playbooks = Array.from({ length: person }, (_, i) => ({
    id: `p${i}`,
    name: `Process ${i}`,
    status: "active",
    workspaceId: null,
  }));
  return engineMapAnswer({
    playbooks: { playbooks, nextCursor: null },
    automations,
    joins: [],
    grants: [],
    tools: [],
    capabilities: [],
  });
}

describe("engine.map carries the river (frame contract 42)", () => {
  it("stamps each automation with its autonomy, what it produces and the kinds it creates", () => {
    const answer = founderAnswer();
    const autos = answer.nodes.filter((n) => n.type === "automation");
    expect(autos).toHaveLength(98);
    for (const n of autos) {
      expect(n.autonomy).not.toBeNull();
      expect(n.produces).not.toBeNull();
      expect(Array.isArray(n.creates)).toBe(true);
    }
    for (const n of answer.nodes.filter((x) => x.type !== "automation"))
      expect([n.autonomy, n.produces]).toEqual([null, null]);
  });

  it("classifies a folded row that names the processes it runs but no steps as a process run", () => {
    const answer = engineMapAnswer({
      playbooks: {
        playbooks: [{ id: "p1", name: "P", status: "active" }],
        nextCursor: null,
      },
      automations: [
        {
          id: "a1",
          name: "A",
          status: "active",
          triggerType: "cron",
          runsPlaybooks: [{ playbookId: "p1" }],
        },
      ],
      joins: [],
      grants: [],
      tools: [],
      capabilities: [],
    });
    expect(answer.nodes.find((n) => n.id === "a1")?.produces).toBe("process");
  });
});

describe("engineRiverModel", () => {
  const model = engineRiverModel(founderAnswer(70));
  const counts = (c: 0 | 1 | 2) =>
    Object.fromEntries(model.columns[c].map((b) => [b.key, b.count]));

  it("counts only automations in the three columns, in the river's order; the person's processes apart", () => {
    expect(model.columns[0].map((b) => b.key)).toEqual([
      "schedule",
      "created",
      "changes",
      "outside",
      "hand",
    ]);
    expect(counts(0)).toEqual({
      schedule: 38,
      created: 9,
      changes: 11,
      outside: 10,
      hand: 30,
    });
    expect(model.columns[1].map((b) => b.key)).toEqual([
      "run",
      "tell",
      "propose",
      "alone",
      "agent",
    ]);
    expect(counts(1)).toEqual({
      run: 30,
      tell: 8,
      propose: 11,
      alone: 41,
      agent: 8,
    });
    expect(counts(2)).toEqual({
      written: 29,
      created: 7,
      changed: 7,
      message: 8,
      outside: 8,
      process: 38,
    });
    expect(model.personStarted).toBe(70);
    expect(model.nothing).toBe(1);
    expect(model.unclassified).toBe(0);
  });

  it("bands carry every automation from When to how far alone, and every drawn one onward", () => {
    const sum = (c: 0 | 1) =>
      model.bands
        .filter((b) => b.column === c)
        .reduce((s, b) => s + b.count, 0);
    expect(sum(0)).toBe(98);
    expect(sum(1)).toBe(97);
  });

  it("leaves archived automations out, and says how many a pod before 42 did not classify", () => {
    const answer = founderAnswer();
    const [first, second] = answer.nodes.filter(
      (n) => n.type === "automation"
    ) as [EngineMapNode, EngineMapNode];
    first.status = "archived";
    delete second.autonomy;
    const m = engineRiverModel(answer);
    expect(m.automations).toHaveLength(96);
    expect(m.unclassified).toBe(1);
  });

  it("names the members of a box and a band", () => {
    const box: EngineRiverPick = { kind: "box", column: 1, key: "propose" };
    expect(engineRiverMembers(model, box)).toHaveLength(11);
    const band = model.bands.find(
      (b) => b.column === 1 && b.source === "run" && b.target === "written"
    )!;
    expect(
      engineRiverMembers(model, {
        kind: "band",
        column: 1,
        source: "run",
        target: "written",
      })
    ).toHaveLength(band.count);
  });

  it("each box counts exactly the automations it holds: a process run is never inflated by the person's processes", () => {
    for (const column of [0, 1, 2] as const)
      for (const b of model.columns[column])
        expect(
          engineRiverMembers(model, { kind: "box", column, key: b.key })
        ).toHaveLength(b.count);
    // "Run by hand" is automations (a manual trigger): it stays in When with its count; only the
    // processes a person starts with no automation in between leave the river.
    const hand = engineRiverMembers(model, {
      kind: "box",
      column: 0,
      key: "hand",
    });
    expect(hand).toHaveLength(30);
    expect(hand.every((n) => n.type === "automation")).toBe(true);
    expect(hand.every((n) => n.trigger?.type === "manual")).toBe(true);
    const none = engineRiverModel(founderAnswer(0));
    expect(none.personStarted).toBe(0);
    expect(none.columns).toEqual(model.columns);
    expect(none.bands).toEqual(model.bands);
  });

  it("says the kinds a new record is of, most first", () => {
    const created = engineRiverMembers(model, {
      kind: "box",
      column: 2,
      key: "created",
    });
    const kinds = engineRiverCreatedKinds(created);
    expect(kinds.length).toBeGreaterThan(0);
    expect(engineRiverBoxWords(2, "created", "en", kinds).sub).toMatch(
      /^Kinds: /
    );
  });
});

describe("a river pick as a map selection id", () => {
  it("round-trips a box and a band, and refuses what names none (the person's ribbon is gone)", () => {
    const picks: EngineRiverPick[] = [
      { kind: "box", column: 0, key: "schedule" },
      { kind: "band", column: 1, source: "alone", target: "process" },
    ];
    for (const p of picks)
      expect(parseEngineRiverPick(engineRiverPickId(p))).toEqual(p);
    for (const bad of [
      "",
      "skip",
      "box:3:x",
      "box:1",
      "band:2:a:b",
      "lane:0:x",
    ])
      expect(parseEngineRiverPick(bad)).toBeNull();
  });
});

describe("which automation needs a look", () => {
  const node = (
    status: string,
    total: number,
    failed: number,
    health: "error" | null = null
  ) =>
    ({ status, health, runs: { total, failed, lastAt: null } }) as Pick<
      EngineMapNode,
      "status" | "health" | "runs"
    >;

  it("in error, or active and failing at least 3 runs and a tenth of them", () => {
    expect(engineAttentionOf(node("error", 4, 4, "error"))).toBe("error");
    expect(engineAttentionOf(node("active", 20, 3))).toBe("warning");
    expect(engineAttentionOf(node("active", 40, 3))).toBeNull();
    expect(engineAttentionOf(node("active", 5, 2))).toBeNull();
    expect(engineAttentionOf(node("paused", 10, 9))).toBeNull();
  });
});

describe("copies of one automation read as one line", () => {
  it("leads with the one in error, then the busiest, and counts the copies", () => {
    const mk = (
      id: string,
      name: string,
      total: number,
      health: "error" | null = null
    ) =>
      ({
        id,
        name,
        status: health ? "error" : "active",
        health,
        runs: { total, failed: 0, lastAt: null },
      }) as EngineMapNode;
    const folded = engineRiverFoldCopies([
      mk("1", "Generate report", 2),
      mk("2", "Generate report", 9),
      mk("3", "Generate report", 1),
      mk("4", "Daily brief", 5, "error"),
    ]);
    expect(folded.map((f) => [f.lead.id, f.copies])).toEqual([
      ["4", 1],
      ["2", 3],
    ]);
  });
});
