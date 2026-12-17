/**
 * Option A (plan f051d7d0): the sentence is a VIEW of the stored steps, never a
 * second copy. These pin the three halves of that view against each other:
 *   - `sentenceFit` says which stored steps the sentence can show;
 *   - `flowToSentenceActions` marks the others (`beyond`) instead of
 *     flattening them into fake actions;
 *   - `toFlowDefinition(actions, base)` writes the sentence back onto the
 *     stored steps, keeping every step it cannot show byte for byte.
 *
 * The property tests at the bottom run seeded random sentences and flows:
 * sentence → steps → sentence is the identity for every flow that fits, and a
 * flow that does not fit keeps its other steps byte-identical when one of its
 * sentence steps is edited.
 */
import { describe, expect, it } from "vitest";

import {
  SentenceFitError,
  flowToSentenceActions,
  makeCapabilityAction,
  makePlaybookRunAction,
  makeSentenceAction,
  sentenceFit,
  toFlowDefinition,
  type RuleFlowDefinition,
  type RuleFlowEdge,
  type RuleFlowNode,
  type SentenceAction,
} from "./sentence.js";

const trigger = (id = "t"): RuleFlowNode => ({
  id,
  type: "trigger",
  position: { x: 0, y: 0 },
  data: { label: "When a deal moves" },
});
const node = (
  id: string,
  type: string,
  data: Record<string, unknown> = {},
  y = 100
): RuleFlowNode => ({ id, type, position: { x: 0, y }, data });
const edge = (
  source: string,
  target: string,
  sourceHandle?: string
): RuleFlowEdge => ({
  id: `${source}->${target}`,
  source,
  target,
  ...(sourceHandle ? { sourceHandle } : {}),
});
const output = (id: string, extra: Record<string, unknown> = {}) =>
  node(id, "output", {
    label: "notification",
    outputType: "notification",
    config: { message: id },
    ...extra,
  });

/** The shape of the catalog's "a reply from a lead" automation: a guard, then one output. */
function guardedFlow(): RuleFlowDefinition {
  return {
    nodes: [
      trigger(),
      node("has-person", "guard", {
        expression: "{{trigger.payload.personId}}",
      }),
      output("engage"),
    ],
    edges: [edge("t", "has-person"), edge("has-person", "engage")],
  };
}

/** A branched shape like the catalog's bookmark enrichment: yes/no exits and a fan-out. */
function branchedFlow(): RuleFlowDefinition {
  return {
    nodes: [
      trigger(),
      node("read", "entity_read", { entityId: "{{trigger.payload.id}}" }),
      node("has-name", "condition", {
        expression: "{{steps.read.name}} != ''",
      }),
      output("link", {
        outputType: "relation_create",
        label: "Link",
        config: { type: "shared_by" },
      }),
      node("classify", "capability", {
        capabilityId: "ai",
        capabilityName: "AI",
        verbId: "ai.generate",
        verbLabel: "Generate",
        inputMapping: { prompt: "Classify" },
      }),
      output("apply", { outputType: "entity_update", config: { tags: "x" } }),
      output("title", { outputType: "entity_update", config: { title: "y" } }),
    ],
    edges: [
      edge("t", "read"),
      edge("read", "has-name"),
      edge("has-name", "link", "yes"),
      edge("link", "classify"),
      edge("has-name", "classify", "no"),
      edge("classify", "apply"),
      edge("classify", "title"),
    ],
  };
}

describe("sentenceFit — which stored steps the sentence can show", () => {
  it("a line written by the sentence fits whole", () => {
    const flow = toFlowDefinition([
      { type: "notify", config: { message: "hi" } },
      makeCapabilityAction("ai", "ai.generate", { prompt: "p" }),
      makePlaybookRunAction("pb-1", { a: 1 }, "builder", "Follow up"),
    ]);
    const fit = sentenceFit(flow, "event");
    expect(fit.fits).toBe(true);
    expect(fit.stepsFit).toBe(true);
    expect(fit.beyond).toEqual([]);
    expect(fit.steps.map((s) => s.nodeId)).toEqual([
      "action-1",
      "action-2",
      "action-3",
    ]);
  });

  it("a webhook or manual WHEN does not fit; event and cron do", () => {
    const flow = toFlowDefinition([{ type: "notify", config: {} }]);
    expect(sentenceFit(flow, "cron").fits).toBe(true);
    expect(sentenceFit(flow, "webhook")).toMatchObject({
      fits: false,
      stepsFit: true,
      trigger: { fits: false, reason: "trigger_type" },
    });
    expect(sentenceFit(flow, "manual").fits).toBe(false);
    // No trigger type given: only the steps are judged.
    expect(sentenceFit(flow).trigger).toBeNull();
  });

  it("a guard is beyond the sentence; the output after it is still a sentence step", () => {
    const fit = sentenceFit(guardedFlow(), "event");
    expect(fit.fits).toBe(false);
    expect(fit.steps).toEqual([
      {
        nodeId: "has-person",
        nodeType: "guard",
        inSentence: false,
        reason: "step_type",
      },
      { nodeId: "engage", nodeType: "output", inSentence: true },
    ]);
  });

  it("yes/no exits, fan-outs and joins are branches, never claimed", () => {
    const fit = sentenceFit(branchedFlow(), "event");
    const reasons = Object.fromEntries(
      fit.steps.map((s) => [s.nodeId, s.inSentence ? "in" : s.reason])
    );
    expect(reasons).toEqual({
      read: "step_type",
      "has-name": "step_type",
      link: "branch", // reached through a `yes` exit
      classify: "join", // reached from two steps
      apply: "branch", // its step leads to two steps
      title: "branch",
    });
    expect(fit.stepsFit).toBe(false);
  });

  it("a step whose stored fields the sentence would not keep is `unread_data`", () => {
    const cases: RuleFlowNode[] = [
      // the reader drops a command's title
      node("s", "command", {
        commandId: "c",
        commandTitle: "Digest",
        inputMapping: {},
        promptOverride: "p",
      }),
      // a legacy command spelling (`input`, no `inputMapping`)
      node("s", "command", { commandId: "c", commandTitle: "", input: "x" }),
      // an output naming no output type
      node("s", "output", { config: {} }),
      // a capability naming a NEED, not a verb
      node("s", "capability", { need: "need:email", inputMapping: {} }),
      // a playbook step naming no playbook would be dropped by the writer
      node("s", "playbook_run", { label: "Run playbook", paramsMapping: {} }),
      // an explicit default mode the reader normalizes away
      node("s", "playbook_run", {
        label: "Run",
        playbookId: "pb",
        mode: "run",
        paramsMapping: {},
      }),
    ];
    for (const step of cases) {
      const fit = sentenceFit({
        nodes: [trigger(), step],
        edges: [edge("t", "s")],
      });
      expect(fit.steps[0], JSON.stringify(step.data)).toMatchObject({
        inSentence: false,
        reason: "unread_data",
      });
    }
  });

  it("fields the sentence does not own (a label, a verb's display name) do not stop a step fitting", () => {
    const flow: RuleFlowDefinition = {
      nodes: [
        trigger(),
        node("s", "capability", {
          label: "Ask the AI",
          verbId: "ai.generate",
          verbLabel: "Generate",
          errorHandling: { onError: "continue" },
          inputMapping: { prompt: "p" },
        }),
      ],
      edges: [edge("t", "s")],
    };
    expect(sentenceFit(flow, "event").fits).toBe(true);
  });

  it("is total: no trigger step, dangling edges or nothing at all never throw", () => {
    expect(sentenceFit(null).stepsFit).toBe(false);
    expect(sentenceFit({ nodes: [], edges: [] }).steps).toEqual([]);
    const noTrigger = sentenceFit({
      nodes: [output("a")],
      edges: [edge("ghost", "a")],
    });
    expect(noTrigger.hasTriggerStep).toBe(false);
    expect(noTrigger.steps[0]).toMatchObject({
      inSentence: false,
      reason: "join",
    });
  });
});

describe("flowToSentenceActions — marks, never flattens", () => {
  it("returns one action per step, the steps it cannot show as marked placeholders", () => {
    const actions = flowToSentenceActions(branchedFlow());
    expect(actions).toHaveLength(6);
    const marked = actions.filter((a) => a.beyond);
    expect(marked.map((a) => [a.nodeId, a.beyond!.reason])).toEqual([
      ["read", "step_type"],
      ["has-name", "step_type"],
      ["link", "branch"],
      ["classify", "join"],
      ["apply", "branch"],
      ["title", "branch"],
    ]);
    // A placeholder carries nothing an editor could mistake for a THEN.
    for (const a of marked) expect(a).toMatchObject({ type: null, config: {} });
  });

  it("a guard no longer reads as a fake action; the output after it reads whole", () => {
    const [guard, engage] = flowToSentenceActions(guardedFlow());
    expect(guard).toEqual({
      type: null,
      config: {},
      nodeId: "has-person",
      beyond: { nodeType: "guard", reason: "step_type" },
    });
    expect(engage).toEqual({
      type: "notify",
      config: { message: "engage" },
      nodeId: "engage",
    });
  });
});

describe("toFlowDefinition(actions, base) — the sentence saved onto the stored steps", () => {
  it("saving with no change returns the stored steps themselves", () => {
    for (const flow of [
      // stored with no steps at all (seen live: a manual dogfood automation)
      { nodes: [], edges: [] },
      guardedFlow(),
      branchedFlow(),
      toFlowDefinition([{ type: "notify", config: { m: 1 } }]),
    ]) {
      expect(toFlowDefinition(flowToSentenceActions(flow), flow)).toBe(flow);
    }
  });

  it("an edited step in a guarded flow keeps its id and position; the guard and the edges stay as stored", () => {
    const flow = guardedFlow();
    const before = JSON.stringify(flow.nodes[1]);
    const actions = flowToSentenceActions(flow).map((a) =>
      a.nodeId === "engage" ? { ...a, config: { message: "edited" } } : a
    );
    const out = toFlowDefinition(actions, flow);
    expect(out.edges).toBe(flow.edges);
    expect(out.nodes[1]).toBe(flow.nodes[1]);
    expect(JSON.stringify(out.nodes[1])).toBe(before);
    expect(out.nodes[2]).toMatchObject({
      id: "engage",
      position: flow.nodes[2]!.position,
      data: { outputType: "notification", config: { message: "edited" } },
    });
  });

  it("a step still pointed at the same target keeps the fields the sentence does not own", () => {
    const flow = branchedFlow();
    // `classify` as a sentence step: a plain line trigger → classify.
    const line: RuleFlowDefinition = {
      nodes: [
        trigger(),
        {
          ...flow.nodes[4]!,
          data: { ...flow.nodes[4]!.data, label: "Classify it" },
        },
      ],
      edges: [edge("t", "classify")],
    };
    const [classify] = flowToSentenceActions(line);
    const edited = toFlowDefinition(
      [
        {
          ...classify!,
          config: { ...classify!.config, prompt: "Classify better" },
        },
      ],
      line
    );
    expect(edited.nodes[1]!.data).toEqual({
      capabilityId: "ai",
      verbId: "ai.generate",
      inputMapping: { prompt: "Classify better" },
      capabilityName: "AI",
      verbLabel: "Generate",
      label: "Classify it",
    });
    // Pointed at another verb, the old display fields would lie: dropped.
    const retargeted = toFlowDefinition(
      [makeCapabilityAction("ai", "ai.summarize", { text: "t" })].map((a) => ({
        ...a,
        nodeId: "classify",
      })),
      line
    );
    expect(retargeted.nodes[1]!.data).toEqual({
      capabilityId: "ai",
      verbId: "ai.summarize",
      inputMapping: { text: "t" },
    });
    // ...but how it runs stays: its error handling is not a display field.
    const guarded: RuleFlowDefinition = {
      ...line,
      nodes: [
        line.nodes[0]!,
        {
          ...line.nodes[1]!,
          data: {
            ...line.nodes[1]!.data,
            errorHandling: { onError: "continue" },
          },
        },
      ],
    };
    const retargetedGuarded = toFlowDefinition(
      [
        {
          ...makeCapabilityAction("ai", "ai.summarize", {}),
          nodeId: "classify",
        },
      ],
      guarded
    );
    expect(retargetedGuarded.nodes[1]!.data).toMatchObject({
      verbId: "ai.summarize",
      errorHandling: { onError: "continue" },
    });
    expect(retargetedGuarded.nodes[1]!.data).not.toHaveProperty("verbLabel");
  });

  it("in one line, actions may be added, removed and reordered; unchanged steps stay the same objects", () => {
    const flow = toFlowDefinition([
      { type: "notify", config: { m: 1 } },
      { type: "notify", config: { m: 2 } },
      { type: "notify", config: { m: 3 } },
    ]);
    const [a1, a2, a3] = flowToSentenceActions(flow);

    const added = toFlowDefinition(
      [
        a1!,
        a2!,
        a3!,
        { type: "create_entity", config: { profileSlug: "task" } },
      ],
      flow
    );
    expect(added.nodes.map((n) => n.id)).toEqual([
      "trigger",
      "action-1",
      "action-2",
      "action-3",
      "action-4",
    ]);
    expect(added.nodes[1]).toBe(flow.nodes[1]);
    expect(added.edges.slice(0, 3)).toEqual(flow.edges);

    const removed = toFlowDefinition([a1!, a3!], flow);
    expect(removed.nodes.map((n) => n.id)).toEqual([
      "trigger",
      "action-1",
      "action-3",
    ]);
    expect(removed.nodes[2]).toBe(flow.nodes[3]);
    expect(removed.edges.map((e) => [e.source, e.target])).toEqual([
      ["trigger", "action-1"],
      ["action-1", "action-3"],
    ]);
    expect(new Set(removed.edges.map((e) => e.id)).size).toBe(2);

    const reordered = toFlowDefinition([a3!, a1!, a2!], flow);
    expect(reordered.nodes.map((n) => n.id)).toEqual([
      "trigger",
      "action-3",
      "action-1",
      "action-2",
    ]);
    expect(reordered.nodes[1]).toBe(flow.nodes[3]);
  });

  it("refuses to add, remove or reorder steps of a flow that is not one line", () => {
    const flow = guardedFlow();
    const actions = flowToSentenceActions(flow);
    // removing the step the sentence cannot show
    expect(() => toFlowDefinition([actions[1]!], flow)).toThrow(
      SentenceFitError
    );
    // removing a sentence step
    expect(() => toFlowDefinition([actions[0]!], flow)).toThrow(
      /only change a step in place/
    );
    // adding one
    expect(() =>
      toFlowDefinition([...actions, { type: "notify", config: {} }], flow)
    ).toThrow(SentenceFitError);
    // reordering
    expect(() => toFlowDefinition([actions[1]!, actions[0]!], flow)).toThrow(
      SentenceFitError
    );
  });

  it("refuses a placeholder edited, invented, unknown or written without the stored steps", () => {
    const flow = guardedFlow();
    const [guard, engage] = flowToSentenceActions(flow);
    expect(() =>
      toFlowDefinition(
        [{ ...guard!, config: { expression: "x" } }, engage!],
        flow
      )
    ).toThrow(/kept as stored/);
    expect(() =>
      toFlowDefinition([guard!, { ...engage!, nodeId: "nope" }], flow)
    ).toThrow(/not one of this automation's steps/);
    expect(() => toFlowDefinition([guard!, engage!])).toThrow(
      /pass the stored steps/
    );
  });

  it("without the stored steps, a step read from them keeps its id; a new or repeated id gets action-<n>", () => {
    const stored: RuleFlowDefinition = {
      nodes: [trigger("trigger"), output("then-1"), output("then-2")],
      edges: [edge("trigger", "then-1"), edge("then-1", "then-2")],
    };
    const [a, b] = flowToSentenceActions(stored);
    const out = toFlowDefinition([
      b!,
      { type: "notify", config: {} },
      { ...a!, nodeId: "then-2" },
      a!,
    ]);
    expect(out.nodes.map((n) => n.id)).toEqual([
      "trigger",
      "then-2",
      "action-1",
      "action-2",
      "then-1",
    ]);
    expect(out.edges.map((e) => [e.source, e.target])).toEqual([
      ["trigger", "then-2"],
      ["then-2", "action-1"],
      ["action-1", "action-2"],
      ["action-2", "then-1"],
    ]);
  });

  it("keeps the flow's other top-level fields (a precondition)", () => {
    const flow = {
      ...toFlowDefinition([{ type: "notify", config: { m: 1 } }]),
      precondition: "x > 1",
    };
    const [a1] = flowToSentenceActions(flow);
    const out = toFlowDefinition(
      [{ ...a1!, config: { m: 2 } }],
      flow
    ) as typeof flow;
    expect(out.precondition).toBe("x > 1");
  });
});

// ── Property tests (seeded, deterministic) ───────────────────────────────────

/** mulberry32: a tiny seeded PRNG so every run checks the same cases. */
function prng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n: number) => Math.floor(next() * n);
  const pick = <T>(xs: readonly T[]): T => xs[int(xs.length)]!;
  const chance = (p: number) => next() < p;
  return { int, pick, chance };
}
type Rng = ReturnType<typeof prng>;

const ALIASES = [
  "notify",
  "create_entity",
  "update_entity",
  "post_message",
  "call_webhook",
] as const;
const RAW_OUTPUTS = [
  "facet_attach",
  "relation_create",
  "set_state",
  "session_update",
  "record_observation",
] as const;

function genValue(r: Rng, depth = 0): unknown {
  switch (r.int(depth > 1 ? 4 : 6)) {
    case 0:
      return `v${r.int(1000)}`;
    case 1:
      return r.int(100);
    case 2:
      return r.chance(0.5);
    case 3:
      return `{{trigger.payload.f${r.int(5)}}}`;
    case 4:
      return [genValue(r, depth + 1), genValue(r, depth + 1)];
    default:
      return { [`k${r.int(5)}`]: genValue(r, depth + 1) };
  }
}

function genParams(r: Rng): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const n = r.int(4);
  for (let i = 0; i < n; i += 1) out[`p${r.int(6)}`] = genValue(r);
  return out;
}

/** A random sentence action in the form the reader gives back. */
function genAction(r: Rng): SentenceAction {
  switch (r.int(5)) {
    case 0:
      return { type: r.pick(ALIASES), config: genParams(r) };
    case 1: {
      const t = r.pick(RAW_OUTPUTS);
      return makeSentenceAction(t, t, genParams(r));
    }
    case 2:
      return makeCapabilityAction(
        r.chance(0.5) ? `cap-${r.int(9)}` : "",
        `verb.v${r.int(9)}`,
        genParams(r)
      );
    case 3: {
      const action = makePlaybookRunAction(
        `pb-${r.int(9)}`,
        genParams(r),
        r.chance(0.5) ? `agent-${r.int(3)}` : undefined,
        r.chance(0.5) ? `Goal ${r.int(9)}` : undefined
      );
      if (r.chance(0.4))
        action.config.__mode = r.pick(["propose", "appointment"] as const);
      if (r.chance(0.3)) action.config.__projectId = `proj-${r.int(9)}`;
      if (r.chance(0.3)) action.config.__worker = { size: "per_thing" };
      return action;
    }
    default:
      return {
        type: "run_command",
        config: { commandId: `cmd-${r.int(9)}`, input: `prompt ${r.int(9)}` },
      };
  }
}

const withoutNodeIds = (actions: SentenceAction[]) =>
  actions.map(({ nodeId: _n, ...rest }) => rest);

const CASES = 400;

describe("property: sentence → steps → sentence is the identity for every flow that fits", () => {
  it(`holds for ${CASES} seeded random sentences`, () => {
    for (let seed = 1; seed <= CASES; seed += 1) {
      const r = prng(seed);
      const actions = Array.from({ length: 1 + r.int(5) }, () => genAction(r));
      const flow = toFlowDefinition(actions);

      const fit = sentenceFit(flow, r.pick(["event", "cron"] as const));
      expect(fit.fits, `seed ${seed}: ${JSON.stringify(fit.beyond)}`).toBe(
        true
      );

      const back = flowToSentenceActions(flow);
      expect(withoutNodeIds(back), `seed ${seed}`).toEqual(actions);

      // Saving the sentence read back changes nothing, byte for byte.
      const saved = toFlowDefinition(back, flow);
      expect(saved, `seed ${seed}`).toBe(flow);
      expect(JSON.stringify(toFlowDefinition(back)), `seed ${seed}`).toBe(
        JSON.stringify(flow)
      );
    }
  });
});

const BEYOND_TYPES = [
  "guard",
  "condition",
  "query",
  "delay",
  "compute",
  "loop",
] as const;

/**
 * A random flow that does NOT fit: a line of sentence steps with steps the
 * sentence cannot show inserted, some with yes/no exits to extra outputs.
 */
function genOtherFlow(r: Rng): RuleFlowDefinition {
  const line = toFlowDefinition(
    Array.from({ length: 1 + r.int(4) }, () => genAction(r))
  );
  const nodes = [...line.nodes];
  const edges: RuleFlowEdge[] = [];
  const chain: string[] = [nodes[0]!.id];
  let extra = 0;
  for (const n of nodes.slice(1)) {
    if (r.chance(0.6)) {
      const id = `x-${(extra += 1)}`;
      const type = r.pick(BEYOND_TYPES);
      nodes.push({
        id,
        type,
        position: { x: 200, y: 50 * extra },
        data: {
          expression: `{{trigger.payload.f${r.int(5)}}}`,
          nested: genParams(r),
        },
      });
      chain.push(id);
      if (type === "condition" && r.chance(0.5)) {
        const side = `side-${extra}`;
        nodes.push(output(side, { config: genParams(r) }));
        edges.push({
          id: `e-${id}-no`,
          source: id,
          target: side,
          sourceHandle: "no",
        });
      }
    }
    chain.push(n.id);
  }
  for (let i = 1; i < chain.length; i += 1) {
    const source = chain[i - 1]!;
    const sourceNode = nodes.find((n) => n.id === source)!;
    edges.push({
      id: `e-${source}-${chain[i]}`,
      source,
      target: chain[i]!,
      ...(sourceNode.type === "condition" ? { sourceHandle: "yes" } : {}),
    });
  }
  if (extra === 0) {
    // Always at least one step the sentence cannot show.
    nodes.push(node("x-last", "guard", { expression: "x" }));
    edges.push({
      id: "e-last",
      source: chain[chain.length - 1]!,
      target: "x-last",
    });
  }
  return { nodes, edges };
}

describe("property: a flow that does not fit keeps its other steps byte-identical when edited through the sentence", () => {
  it(`holds for ${CASES} seeded random flows`, () => {
    for (let seed = 1; seed <= CASES; seed += 1) {
      const r = prng(10_000 + seed);
      const flow = genOtherFlow(r);
      const fit = sentenceFit(flow);
      expect(fit.stepsFit, `seed ${seed}`).toBe(false);
      expect(fit.beyond.length, `seed ${seed}`).toBeGreaterThan(0);

      const storedJson = new Map(
        flow.nodes.map((n) => [n.id, JSON.stringify(n)])
      );
      const edgesJson = JSON.stringify(flow.edges);
      const actions = flowToSentenceActions(flow);
      expect(actions).toHaveLength(flow.nodes.length - 1);

      // Edit one sentence step's params, when there is one.
      const editable = actions.filter((a) => !a.beyond);
      const target = editable.length ? r.pick(editable) : undefined;
      // A command step keeps only its prompt: edit that. Any other step
      // carries its params in its config.
      const editKey = target?.type === "run_command" ? "input" : "pEdited";
      const edited = actions.map((a) =>
        a === target
          ? { ...a, config: { ...a.config, [editKey]: `seed-${seed}` } }
          : a
      );
      const out = toFlowDefinition(edited, flow);

      expect(JSON.stringify(out.edges), `seed ${seed}`).toBe(edgesJson);
      expect(
        out.nodes.map((n) => n.id),
        `seed ${seed}`
      ).toEqual(flow.nodes.map((n) => n.id));
      for (const n of out.nodes) {
        if (n.id === target?.nodeId) continue;
        // Every other step, beyond or not: the same bytes as stored.
        expect(JSON.stringify(n), `seed ${seed} ${n.id}`).toBe(
          storedJson.get(n.id)
        );
      }
      if (target) {
        const written = out.nodes.find((n) => n.id === target.nodeId)!;
        const stored = flow.nodes.find((n) => n.id === target.nodeId)!;
        expect(written.position).toEqual(stored.position);
        const reread = flowToSentenceActions(out).find(
          (a) => a.nodeId === target.nodeId
        )!;
        expect(reread.config[editKey]).toBe(`seed-${seed}`);
      }
    }
  });
});
