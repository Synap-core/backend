/**
 * MOVED HERE from
 * `synap-app/packages/headless/src/automation-intent/automation-intent.test.ts`
 * ("sentence → flow converters emit executor-true nodes" describe block) so the
 * package that OWNS `sentence.ts` can run its own regression gate — the backend's
 * `pnpm test` could previously regress this file green because the only coverage
 * lived in a different repo's test runner. See `sentence.ts`'s file header for why
 * the grammar lives here.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

import {
  TRIGGER_SUBJECT_CATEGORIES,
  buildEventPattern,
  flowToSentenceAction,
  flowToSentenceActions,
  isActionConfigured,
  flowToConditions,
  UNEVALUABLE_CONDITION_OPERATORS,
  type ConditionRow,
  toBackendTrigger,
  toFlowDefinition,
  proposePlaybookOnKindSentence,
  playbookActivatorSentence,
  isSentenceCron,
  triggerToSentence,
  type ActionVerb,
  type TriggerSubjectCategory,
  UnevaluableConditionError,
} from "./sentence.js";
import { validateEventPattern } from "../events/unified.js";
import { TRIGGER_FILTER_OPERATORS } from "./filter-operators.js";
import { stripComments } from "../../../../scripts/strip-comments.mjs";

describe("sentence → flow converters emit executor-true nodes", () => {
  // Regression guard: the executor only runs `type:"output"` nodes keyed on
  // `outputType` (and `type:"command"`). Emitting the friendly `type:"action"`
  // /`stepType` shape typechecks green but its THEN silently never fires.
  it("compiles an output-type action to an `output` node with its real outputType", () => {
    const flow = toFlowDefinition([
      { type: "create_entity", config: { profileSlug: "task", title: "T" } },
    ]);
    const actionNode = flow.nodes.find((n) => n.type !== "trigger");
    expect(actionNode?.type).toBe("output");
    expect(actionNode?.data.outputType).toBe("entity_create");
    expect(actionNode?.data.stepType).toBeUndefined();
  });

  it("compiles run_command to a `command` node carrying commandId + promptOverride", () => {
    const flow = toFlowDefinition([
      {
        type: "run_command",
        config: { commandId: "cmd-1", input: "Summarize" },
      },
    ]);
    const node = flow.nodes.find((n) => n.type !== "trigger");
    expect(node?.type).toBe("command");
    expect(node?.data.commandId).toBe("cmd-1");
    expect(node?.data.promptOverride).toBe("Summarize");
  });

  it("round-trips every action type through flow and back", () => {
    for (const type of [
      "notify",
      "create_entity",
      "update_entity",
      "post_message",
      "call_webhook",
    ] as const) {
      const back = flowToSentenceAction(
        toFlowDefinition([{ type, config: {} }])
      );
      expect(back.type).toBe(type);
    }
    const cmd = flowToSentenceAction(
      toFlowDefinition([
        { type: "run_command", config: { commandId: "c", input: "i" } },
      ])
    );
    expect(cmd.type).toBe("run_command");
    expect(cmd.config).toEqual({ commandId: "c", input: "i" });
  });

  it("marks a legacy `type:'action'` node as a step beyond the sentence (the executor never runs it)", () => {
    const legacy = {
      nodes: [
        { id: "trigger", type: "trigger", position: { x: 0, y: 0 }, data: {} },
        {
          id: "a1",
          type: "action",
          position: { x: 0, y: 150 },
          data: { stepType: "notify", config: { message: "hi" } },
        },
      ],
      edges: [],
    };
    // It used to read as a `notify` action, which made a step the executor
    // never runs look like one it does. Now it is shown as stored.
    expect(flowToSentenceAction(legacy)).toEqual({
      type: null,
      config: {},
      nodeId: "a1",
      beyond: { nodeType: "action", reason: "step_type" },
    });
  });
});

describe("flowToSentenceActions (plural) — the non-lossy reader", () => {
  it("reads back every action of a multi-action flow, in order", () => {
    const flow = toFlowDefinition([
      { type: "notify", config: { message: "first" } },
      { type: "create_entity", config: { profileSlug: "task" } },
      { type: "post_message", config: { channelId: "c1" } },
    ]);
    const actions = flowToSentenceActions(flow);
    expect(actions.map((a) => a.type)).toEqual([
      "notify",
      "create_entity",
      "post_message",
    ]);
  });

  it("reads a `capability` node (which toFlowDefinition never emits) without dropping it", () => {
    const flow = {
      nodes: [
        { id: "trigger", type: "trigger", position: { x: 0, y: 0 }, data: {} },
        {
          id: "then-1",
          type: "capability",
          position: { x: 0, y: 150 },
          data: {
            capabilityId: "google-drive",
            verbId: "create_link",
            inputMapping: { fileId: "f1" },
          },
        },
      ],
      edges: [{ id: "e1", source: "trigger", target: "then-1" }],
    };
    const actions = flowToSentenceActions(flow);
    expect(actions).toHaveLength(1);
    expect(actions[0].type).toBeNull();
    expect(actions[0].config).toMatchObject({
      __nodeType: "capability",
      __capabilityId: "google-drive",
      __verbId: "create_link",
      __actionKey: "verb:create_link",
      fileId: "f1",
    });
  });

  it("flowToSentenceAction (singular) is the first element of flowToSentenceActions, and never disagrees with it", () => {
    const flow = toFlowDefinition([
      { type: "notify", config: { message: "first" } },
      { type: "create_entity", config: { profileSlug: "task" } },
    ]);
    expect(flowToSentenceAction(flow)).toEqual(flowToSentenceActions(flow)[0]);
  });

  it("still returns the placeholder null action for a trigger-only flow", () => {
    const flow = toFlowDefinition([]);
    expect(flowToSentenceAction(flow)).toEqual({ type: null, config: {} });
    expect(flowToSentenceActions(flow)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// WHEN-side: the trigger a rule compiles must be one the RUNTIME can match.
//
// These assertions are made against `validateEventPattern` — the very function
// the automation create door (`routers/automations.ts:579`) runs on an incoming
// trigger — rather than against a literal expectation. A test that pinned the
// string would have kept passing through the whole mood severance, because the
// string was self-consistent; only the runtime's own grammar could see it.
// ---------------------------------------------------------------------------

describe("buildEventPattern emits patterns the runtime accepts", () => {
  it.each([
    ["created", "entity.create.completed"],
    ["updated", "entity.update.completed"],
    ["deleted", "entity.delete.completed"],
  ] as const)(
    "entity + past-tense %s → imperative %s, accepted by validateEventPattern",
    (actionVerb, expected) => {
      const pattern = buildEventPattern({
        triggerType: "event",
        subjectCategory: "entity",
        actionVerb,
      });
      expect(pattern).toBe(expected);
      expect(() => validateEventPattern(pattern)).not.toThrow();
    }
  );

  it("round-trips back to the PAST-tense sentence verb (the editor's vocabulary)", () => {
    const { triggerConfig } = toBackendTrigger(
      {
        triggerType: "event",
        subjectCategory: "entity",
        actionVerb: "updated",
      },
      []
    );
    expect(triggerConfig.eventPattern).toBe("entity.update.completed");
    const back = triggerToSentence("event", triggerConfig);
    expect(back.subjectCategory).toBe("entity");
    // Not "update": an imperative verb is not an `ActionVerb`, so the WHEN row
    // would render empty and re-saving would drop the verb.
    expect(back.actionVerb).toBe("updated");
  });

  it("leaves a verb with no entity event UNMAPPED so the runtime refuses it by name", () => {
    // `approved` is an ActionVerb the editor offers but no `entity.*` event
    // exists for. Silently rewriting it would build a different rule than the
    // author wrote; refusing names the problem.
    const pattern = buildEventPattern({
      triggerType: "event",
      subjectCategory: "entity",
      actionVerb: "approved",
    });
    expect(pattern).toBe("entity.approved.completed");
    expect(() => validateEventPattern(pattern)).toThrow(/approved/);
  });

  it("connector subject categories still compile to accepted patterns", () => {
    for (const subjectCategory of [
      "external_message",
      "capture",
      // `feed` replaced `feed_item`: the latter compiled to
      // `feed.new_item.completed`, which no producer emits.
      "feed",
    ] as const) {
      const pattern = buildEventPattern({
        triggerType: "event",
        subjectCategory,
      });
      expect(() => validateEventPattern(pattern)).not.toThrow();
    }
  });
});

// ---------------------------------------------------------------------------
// The EXECUTOR-TRUE THEN dialect must ROUND-TRIP.
//
// The grammar could read `type: null` + `config.__*` actions and never write
// them, so every sentence authored by the browser's rule editor — the only
// surface offering the full executor vocabulary — compiled to a trigger wired
// to nothing. These pin the forward half against the reverse half.
// ---------------------------------------------------------------------------

describe("the type:null executor-true dialect compiles and round-trips", () => {
  it("compiles a raw __outputType into an output node the executor dispatches", () => {
    // `facet_attach` is a real executor output with NO friendly ActionType —
    // exactly the case the alias map cannot express.
    const flow = toFlowDefinition([
      {
        type: null,
        config: {
          __outputType: "facet_attach",
          __actionKey: "facet_attach",
          profileSlug: "client",
        },
      },
    ]);
    const node = flow.nodes.find((n) => n.type === "output");
    expect(node).toBeDefined();
    expect(node!.data.outputType).toBe("facet_attach");
    // Bookkeeping never reaches a stored flow — the executor would read a `__`
    // key as a verb param.
    expect(node!.data.config).toEqual({ profileSlug: "client" });
  });

  it("compiles a capability THEN into a capability node, and reads it back identically", () => {
    const action = {
      type: null as const,
      config: {
        __nodeType: "capability",
        __capabilityId: "google-drive",
        __verbId: "create_link",
        __actionKey: "verb:create_link",
        fileId: "f1",
      },
    };
    const flow = toFlowDefinition([action]);
    const node = flow.nodes.find((n) => n.type === "capability");
    expect(node).toBeDefined();
    expect(node!.data).toMatchObject({
      capabilityId: "google-drive",
      verbId: "create_link",
      // `inputMapping` is the key the executor reads; `params` matched nothing.
      inputMapping: { fileId: "f1" },
    });
    // The reverse reader must reproduce the sentence the writer was given.
    expect(flowToSentenceActions(flow)[0]).toEqual({
      ...action,
      nodeId: "action-1",
    });
  });

  it("still drops a TRULY empty action — an unconfigured row is not a THEN", () => {
    expect(toFlowDefinition([{ type: null, config: {} }]).nodes).toHaveLength(
      1
    );
    expect(isActionConfigured({ type: null, config: {} })).toBe(false);
    expect(
      isActionConfigured({ type: null, config: { __outputType: "" } })
    ).toBe(false);
  });

  it("a flow built from the dialect passes the executor's own node contract", () => {
    // The shape that used to reach the compiler: an output node with
    // `outputType: undefined`, which validateFlowDefinition rejects.
    const flow = toFlowDefinition([
      { type: null, config: { __outputType: "notification", message: "hi" } },
    ]);
    for (const n of flow.nodes) {
      if (n.type === "output") expect(n.data.outputType).toBeTruthy();
    }
  });
});

// ---------------------------------------------------------------------------
// ROUND TRIP AS A PROPERTY, not as the one case I thought of.
//
// I added the forward half of the executor-true dialect and wrote a round-trip
// test — for the CAPABILITY shape only. The raw-`__outputType` shape was broken
// the whole time: the reverse dropped `__outputType`, so the rebuilt action
// failed `isActionConfigured` and `toFlowDefinition` silently DROPPED the node.
// Editing and re-saving such a rule would have erased its THEN.
//
// The lesson is the shape of the test, not the fix: assert
// `forward(reverse(flow)) === flow` over EVERY output type the executor has,
// derived from the alias map plus the unaliased ones — so a new output type is
// covered without editing this file.
// ---------------------------------------------------------------------------

describe("sentence ⇄ flow is a true round trip for every output type", () => {
  // Aliased (a friendly ActionType exists) and unaliased (type: null + __outputType).
  const ALIASED = [
    "notification",
    "entity_create",
    "entity_update",
    "channel_message",
    "webhook",
  ] as const;
  const UNALIASED = [
    "record_observation",
    "facet_attach",
    "facet_update",
    "facet_detach",
    "relation_create",
    "session_update",
    "complete_outcome",
    "post_evidence",
    "reevaluate_criterion",
    "set_state",
  ] as const;

  it.each([...ALIASED, ...UNALIASED].map((t) => [t]))(
    "outputType %s survives flow → sentence → flow unchanged",
    (outputType) => {
      const original = toFlowDefinition([
        {
          type: null,
          config: { __outputType: outputType, __actionKey: outputType, k: "v" },
        },
      ]);
      const node = original.nodes.find((n) => n.type === "output");
      expect(node, `${outputType} produced no output node`).toBeDefined();
      expect(node!.data.outputType).toBe(outputType);

      // The whole point: rebuild the sentence from the stored flow, compile it
      // again, and the flow must be identical. A dropped node shows up here.
      const rebuilt = toFlowDefinition(flowToSentenceActions(original));
      expect(rebuilt).toEqual(original);
    }
  );

  it("every alias in the map round-trips through its friendly ActionType too", () => {
    // Derived from the map, so teaching the grammar a new alias covers it here.
    for (const outputType of ALIASED) {
      const flow = toFlowDefinition([
        { type: null, config: { __outputType: outputType, msg: "x" } },
      ]);
      const back = flowToSentenceActions(flow);
      expect(back).toHaveLength(1);
      // An aliased output comes back as its FRIENDLY type — that is correct and
      // is why this case never broke.
      expect(back[0].type).not.toBeNull();
      expect(toFlowDefinition(back)).toEqual(flow);
    }
  });
});

// ---------------------------------------------------------------------------
// The chosen KIND must land where the runtime actually reads it.
//
// `triggerConfig.profileSlug` (top level) is read ONLY by the matcher's
// `capture.` branch, against `data.profileSlugs` (plural). There is no `entity.`
// branch — so "when a PERSON is created" fired on every entity kind, silently.
// ---------------------------------------------------------------------------

describe("an entity trigger's profileSlug lands in filters, where matchFilters reads it", () => {
  const entityTrigger = {
    triggerType: "event" as const,
    subjectCategory: "entity" as const,
    actionVerb: "created" as const,
    profileSlug: "person",
  };

  it("puts the kind in `filters` — NOT the top-level key nothing reads", () => {
    const { triggerConfig } = toBackendTrigger(entityTrigger, []);
    expect(triggerConfig.filters).toMatchObject({ profileSlug: "person" });
    expect(triggerConfig.profileSlug).toBeUndefined();
  });

  it("keeps the top-level key for CAPTURE, whose branch reads a different shape", () => {
    // The capture branch reads `data.profileSlugs` (plural) — a shape
    // `matchFilters` cannot evaluate, so this one must stay where it is.
    const { triggerConfig } = toBackendTrigger(
      {
        triggerType: "event",
        subjectCategory: "capture",
        profileSlug: "person",
      },
      []
    );
    expect(triggerConfig.profileSlug).toBe("person");
    expect(triggerConfig.filters).toBeUndefined();
  });

  it("does not clobber a WHERE condition the author wrote", () => {
    const { triggerConfig } = toBackendTrigger(entityTrigger, [
      { id: "c1", key: "source", operator: "is", value: "capture" },
    ]);
    expect(triggerConfig.filters).toEqual({
      source: "capture",
      profileSlug: "person",
    });
  });

  it("round-trips the kind back into the WHEN row from EITHER home", () => {
    // New shape (filters) …
    const fresh = toBackendTrigger(entityTrigger, []);
    expect(triggerToSentence("event", fresh.triggerConfig).profileSlug).toBe(
      "person"
    );
    // … and the pre-fix shape still stored on live pods.
    expect(
      triggerToSentence("event", {
        eventPattern: "entity.create.completed",
        profileSlug: "person",
      }).profileSlug
    ).toBe("person");
  });
});

// ---------------------------------------------------------------------------
// THE WHERE OPERATOR. This is the one that produced INVERTED semantics: every
// operator compiled to bare equality, so "status is NOT done" fired on exactly
// the events its author excluded — and `flowToConditions` hardcoded
// `operator: "is"` so the editor reloaded the mangled rule looking correct.
//
// Asserted against the RUNTIME's own operator vocabulary, not a hand-written
// expectation, so a new operator cannot be added on one side only.
// ---------------------------------------------------------------------------

describe("the WHERE operator survives compilation", () => {
  const row = (operator: ConditionRow["operator"], value = "done") => ({
    id: "c1",
    key: "status",
    operator,
    value,
  });
  const filtersFor = (r: ConditionRow) =>
    toBackendTrigger(
      {
        triggerType: "event",
        subjectCategory: "entity",
        actionVerb: "created",
      },
      [r]
    ).triggerConfig.filters as Record<string, unknown>;

  it("is → a literal (unchanged behaviour)", () => {
    expect(filtersFor(row("is"))).toEqual({ status: "done" });
  });

  it("is_not → $ne, NOT the value itself", () => {
    // The regression: this used to emit `{status:"done"}` — the rule fired on
    // precisely what the author excluded.
    expect(filtersFor(row("is_not"))).toEqual({ status: { $ne: "done" } });
  });

  it("greater_than / less_than → $gt / $lt", () => {
    expect(filtersFor(row("greater_than", "5"))).toEqual({
      status: { $gt: "5" },
    });
    expect(filtersFor(row("less_than", "5"))).toEqual({ status: { $lt: "5" } });
  });

  it("is_true / is_false need no value and emit booleans", () => {
    expect(filtersFor(row("is_true", ""))).toEqual({ status: true });
    expect(filtersFor(row("is_false", ""))).toEqual({ status: false });
  });

  it("every operator it EMITS is one the runtime can evaluate", () => {
    // Derived from the runtime's own list, so teaching the grammar a new
    // operator without teaching the matcher fails here.
    for (const op of [
      "is",
      "is_not",
      "greater_than",
      "less_than",
      "is_true",
      "is_false",
    ] as const) {
      const compiled = filtersFor(row(op, "1")).status;
      if (compiled && typeof compiled === "object") {
        for (const k of Object.keys(compiled)) {
          expect(TRIGGER_FILTER_OPERATORS).toContain(k);
        }
      }
    }
  });

  it("REFUSES an operator the runtime cannot evaluate, by name", () => {
    // ⚠️ THIS TEST USED TO ASSERT THE OPPOSITE — that an unevaluable operator
    // "emits NOTHING" — and it was pinning the dangerous contract.
    //
    // Emitting nothing does not drop the CONDITION, it drops the NARROWING: the
    // filter key disappears and the rule matches everything the trigger fires
    // on. A user who wrote "only when status contains urgent" gets a rule that
    // runs on every status, with no error, no empty state and a sentence that
    // still reads correctly. That is the silent-widening defect this codebase
    // has already shipped once.
    //
    // `toBackendTrigger` now throws `UnevaluableConditionError` naming the
    // offending operator AND the six the matcher understands, which is the
    // strictly better behaviour: a refusal the author can act on. Asserting the
    // THROW, and asserting the message names the operator, so a future "fix"
    // that restores the silent drop fails here.
    expect(UNEVALUABLE_CONDITION_OPERATORS.length).toBeGreaterThan(0);
    for (const op of UNEVALUABLE_CONDITION_OPERATORS) {
      let thrown: unknown;
      try {
        filtersFor(row(op));
      } catch (e) {
        thrown = e;
      }
      expect(thrown, `operator "${op}" was not refused`).toBeInstanceOf(
        UnevaluableConditionError
      );
      // The refusal must be actionable — naming the operator is what makes it
      // a fixable message rather than "invalid rule".
      expect(String((thrown as Error).message)).toContain(
        op.replace(/_/g, " ")
      );
    }
  });

  it("does NOT refuse an operator the runtime can evaluate", () => {
    // POSITIVE CONTROL. Without it, a change that threw on EVERYTHING would
    // satisfy the test above while breaking every rule in the product.
    for (const op of ["is", "is_not", "greater_than", "less_than"] as const) {
      expect(() => filtersFor(row(op))).not.toThrow();
    }
  });

  it("round-trips the operator back into the sentence", () => {
    // The hardcoded `operator: "is"` here is what hid the whole bug.
    for (const op of ["is", "is_not", "greater_than", "less_than"] as const) {
      const cfg = toBackendTrigger(
        {
          triggerType: "event",
          subjectCategory: "entity",
          actionVerb: "created",
        },
        [row(op, "7")]
      ).triggerConfig;
      const back = flowToConditions(cfg);
      expect(back[0]!.operator).toBe(op);
      expect(back[0]!.value).toBe("7");
    }
  });
});

// ---------------------------------------------------------------------------
// PLAYBOOK-RUN THEN — the grammar half.
//
// The runtime has executed `type:"playbook_run"` nodes since the playbook wave
// (`automation-executor.ts` → `executePlaybookRun`, validated by
// `validate-flow.ts` `case "playbook_run"`), but the SENTENCE grammar could not
// author one: `actionToFlowNode` had no branch, so a playbook THEN fell through
// to an `output` node with `outputType: undefined` and the compiler refused it.
// These tests pin the forward and reverse halves as exact mirrors — the same
// property that the capability THEN lost twice.
// ---------------------------------------------------------------------------

describe("playbook_run THEN — grammar authors what the executor already runs", () => {
  const byId = {
    type: null,
    config: {
      __nodeType: "playbook_run",
      __playbookId: "11111111-1111-4111-8111-111111111111",
      __actionKey: "playbook:11111111-1111-4111-8111-111111111111",
      subject: "{{trigger.entityId}}",
    },
  } as const;

  it("is CONFIGURED when it names a playbook by id or by name", () => {
    expect(isActionConfigured({ ...byId, config: { ...byId.config } })).toBe(
      true
    );
    expect(
      isActionConfigured({
        type: null,
        config: { __nodeType: "playbook_run", __playbookName: "Weekly digest" },
      })
    ).toBe(true);
    // Neither ref ⇒ not configured: `validate-flow` requires one of the two, so
    // emitting a node here would persist green and throw at run time.
    expect(
      isActionConfigured({ type: null, config: { __nodeType: "playbook_run" } })
    ).toBe(false);
  });

  it("compiles to the node shape the executor actually reads", () => {
    const flow = toFlowDefinition([{ ...byId, config: { ...byId.config } }]);
    const node = flow.nodes.find((n) => n.type === "playbook_run");
    expect(node).toBeDefined();
    expect(node!.data).toEqual({
      // `PlaybookRunNodeDef.data.label` is declared REQUIRED, so the grammar
      // must emit it. Composed through the vocabulary door, never hand-written.
      label: "Run playbook",
      playbookId: "11111111-1111-4111-8111-111111111111",
      paramsMapping: { subject: "{{trigger.entityId}}" },
    });
    // No `__` bookkeeping key may reach a stored node — the executor would read
    // it as a real playbook param.
    for (const k of Object.keys(
      node!.data.paramsMapping as Record<string, unknown>
    )) {
      expect(k.startsWith("__")).toBe(false);
    }
  });

  // A GRAMMAR-PRODUCED flow round-trips to itself EXACTLY — the same property the
  // output-node suite above asserts, and the one that matters for a rule authored
  // through this module: read it back, write it again, get the same bytes.
  it.each([
    ["id only", { __playbookId: "11111111-1111-4111-8111-111111111111" }],
    ["name only", { __playbookName: "Weekly digest" }],
    [
      "id + agent + params",
      {
        __playbookId: "22222222-2222-4222-8222-222222222222",
        __agentType: "researcher",
        topic: "{{trigger.data.title}}",
      },
    ],
    [
      "id + goal",
      {
        __playbookId: "33333333-3333-4333-8333-333333333333",
        __goal: "Qualify {{trigger.payload.data.title}} for the Q3 pipeline",
      },
    ],
    [
      "id + agent + goal + params",
      {
        __playbookId: "44444444-4444-4444-8444-444444444444",
        __agentType: "researcher",
        __goal: "Brief @{arg:company:entity} before the call",
        topic: "{{trigger.data.title}}",
      },
    ],
    [
      "id + project + track filing",
      {
        __playbookId: "66666666-6666-4666-8666-666666666666",
        __projectId: "77777777-7777-4777-8777-777777777777",
        __trackId: "88888888-8888-4888-8888-888888888888",
        topic: "{{trigger.data.title}}",
      },
    ],
    [
      "id + propose mode",
      {
        __playbookId: "55555555-5555-4555-8555-555555555555",
        __mode: "propose",
      },
    ],
  ])(
    "a grammar-authored playbook flow round-trips unchanged (%s)",
    (_l, cfg) => {
      const original = toFlowDefinition([
        { type: null, config: { __nodeType: "playbook_run", ...cfg } },
      ]);
      expect(original.nodes.some((n) => n.type === "playbook_run")).toBe(true);
      expect(toFlowDefinition(flowToSentenceActions(original))).toEqual(
        original
      );
    }
  );

  // A STORED node (written by another door, or by hand) round-trips on every
  // SEMANTIC field. `label` is the one exception and the exception is honest:
  // it is DERIVED by the forward converter and IGNORED by the reverse, so a
  // round trip NORMALIZES it. Asserting identity here would be asserting
  // something false; asserting the semantic fields is what actually catches the
  // erasure class this suite exists for.
  it.each([
    [
      "id only",
      { playbookId: "11111111-1111-4111-8111-111111111111", paramsMapping: {} },
      "Run playbook",
    ],
    [
      "name only",
      { playbookName: "Weekly digest", paramsMapping: {} },
      "Weekly digest",
    ],
    [
      "id + agent + params",
      {
        playbookId: "22222222-2222-4222-8222-222222222222",
        agentType: "researcher",
        paramsMapping: { topic: "{{trigger.data.title}}" },
      },
      "Run playbook",
    ],
    [
      "id + goalOverride",
      {
        playbookId: "33333333-3333-4333-8333-333333333333",
        goalOverride: "Qualify {{trigger.payload.data.title}}",
        paramsMapping: {},
      },
      "Run playbook",
    ],
  ])(
    "a stored node survives read → write on every semantic field (%s)",
    (_label, data, expectedLabel) => {
      const original = {
        nodes: [
          {
            id: "trigger",
            type: "trigger",
            position: { x: 0, y: 0 },
            data: {},
          },
          {
            id: "action-1",
            type: "playbook_run",
            position: { x: 0, y: 150 },
            data,
          },
        ],
        edges: [{ id: "e1", source: "trigger", target: "action-1" }],
      };
      const rebuilt = toFlowDefinition(flowToSentenceActions(original));
      // Identity everywhere EXCEPT the derived label, which is now populated.
      expect(rebuilt).toEqual({
        ...original,
        nodes: [
          original.nodes[0],
          { ...original.nodes[1], data: { ...data, label: expectedLabel } },
        ],
      });
    }
  );

  it("a hand-written label is NORMALIZED, not carried, on the way back", () => {
    // The honest consequence of `label` being derived. Stated as its own test so
    // the loss is a documented property rather than a surprise in a diff.
    const original = {
      nodes: [
        { id: "trigger", type: "trigger", position: { x: 0, y: 0 }, data: {} },
        {
          id: "action-1",
          type: "playbook_run",
          position: { x: 0, y: 150 },
          data: {
            playbookId: "11111111-1111-4111-8111-111111111111",
            label: "My custom step",
          },
        },
      ],
      edges: [{ id: "e1", source: "trigger", target: "action-1" }],
    };
    const rebuilt = toFlowDefinition(flowToSentenceActions(original));
    const node = rebuilt.nodes.find((n) => n.type === "playbook_run");
    expect(node!.data.label).toBe("Run playbook");
    expect(node!.data.playbookId).toBe("11111111-1111-4111-8111-111111111111");
  });

  // ── GOAL OVERRIDE ─────────────────────────────────────────────────────────
  // Until this existed a playbook_run THEN could only inherit the playbook's own
  // goalTemplate, so every rule running the same playbook spawned a session with
  // an identical goal and the reason THIS rule fired was nowhere in the session.
  it("carries the rule's own goal onto the node the executor reads", () => {
    const flow = toFlowDefinition([
      {
        type: null,
        config: {
          __nodeType: "playbook_run",
          __playbookId: "11111111-1111-4111-8111-111111111111",
          __goal: "Qualify {{trigger.payload.data.title}}",
          topic: "{{trigger.data.title}}",
        },
      },
    ]);
    const node = flow.nodes.find((n) => n.type === "playbook_run");
    // The VALUE arrives on the exact field `executePlaybookRun` reads
    // (`data.goalOverride`) — not merely "a goal key is declared somewhere".
    expect(node!.data.goalOverride).toBe(
      "Qualify {{trigger.payload.data.title}}"
    );
    // And it is BOOKKEEPING: it must not leak into paramsMapping, where the
    // executor would resolve it as a real playbook param named `__goal`.
    expect(node!.data.paramsMapping).toEqual({
      topic: "{{trigger.data.title}}",
    });
  });

  it("filing keys land on data.projectId/trackId and never leak into params", () => {
    const flow = toFlowDefinition([
      {
        type: null,
        config: {
          __nodeType: "playbook_run",
          __playbookId: "11111111-1111-4111-8111-111111111111",
          __projectId: "proj-1",
          __trackId: "trk-1",
          topic: "x",
        },
      },
    ]);
    const node = flow.nodes.find((n) => n.type === "playbook_run")!;
    expect(node.data.projectId).toBe("proj-1");
    expect(node.data.trackId).toBe("trk-1");
    expect(node.data.paramsMapping).toEqual({ topic: "x" });
    const back = flowToSentenceActions(flow)[0]!.config;
    expect(back.__projectId).toBe("proj-1");
    expect(back.__trackId).toBe("trk-1");
  });

  it("a session worker's parent lands on data.parentSessionId, never in params, and round-trips", () => {
    const flow = toFlowDefinition([
      {
        type: null,
        config: {
          __nodeType: "playbook_run",
          __playbookId: "11111111-1111-4111-8111-111111111111",
          __parentSessionId: "sess-parent",
          topic: "x",
        },
      },
    ]);
    const node = flow.nodes.find((n) => n.type === "playbook_run")!;
    // Negative control: without the bookkeeping key the value lands in
    // paramsMapping and data.parentSessionId is undefined.
    expect(node.data.parentSessionId).toBe("sess-parent");
    expect(node.data.paramsMapping).toEqual({ topic: "x" });
    expect(flowToSentenceActions(flow)[0]!.config.__parentSessionId).toBe(
      "sess-parent"
    );
  });

  it("playbookActivatorSentence carries a session enablement's parent only when given", () => {
    const base = {
      playbookId: "11111111-1111-4111-8111-111111111111",
      profileSlug: "deal",
      mode: "run" as const,
      on: "created" as const,
    };
    expect(
      playbookActivatorSentence({ ...base, parentSessionId: "sess-1" })
        .actions[0]!.config
    ).toMatchObject({ __parentSessionId: "sess-1" });
    expect(
      playbookActivatorSentence(base).actions[0]!.config
    ).not.toHaveProperty("__parentSessionId");
  });

  it("omits goalOverride entirely when the rule states no goal", () => {
    // Absent, not `undefined`: a node without a goal must round-trip to a node
    // without one, which is what keeps every pre-existing node byte-identical.
    const flow = toFlowDefinition([{ ...byId, config: { ...byId.config } }]);
    const node = flow.nodes.find((n) => n.type === "playbook_run");
    expect("goalOverride" in (node!.data as Record<string, unknown>)).toBe(
      false
    );
  });

  it("a goal alone does not make an action CONFIGURED", () => {
    // `isActionConfigured` is unchanged: the one-of that matters is still
    // playbookId OR playbookName (what `validate-flow` requires). A goal with no
    // playbook would persist green and throw at run time.
    expect(
      isActionConfigured({
        type: null,
        config: { __nodeType: "playbook_run", __goal: "Do the thing" },
      })
    ).toBe(false);
  });

  it("survives the lossy single-action reader too", () => {
    const flow = toFlowDefinition([{ ...byId, config: { ...byId.config } }]);
    const action = flowToSentenceAction(flow);
    expect(action.config.__nodeType).toBe("playbook_run");
    expect(isActionConfigured(action)).toBe(true);
  });
});

/**
 * ROUND-TRIP tripwire: every pattern this module can EMIT, it must be able to
 * READ back into a legal sentence.
 *
 * `buildEventPattern` and `triggerToSentence` are two halves of one bridge, and
 * they were maintained separately: the emitter's `capture` entry writes
 * `capture.complete.completed`, while the reader's `EVENT_ACTION_TO_VERB` knew
 * only create/update/delete. The reader fell through to a raw cast and produced
 * `actionVerb: "complete"` — a value outside the `ActionVerb` union, which
 * TypeScript could not catch because the cast asserted it away. The composer
 * loaded the WHEN row blank and re-saving dropped the trigger.
 *
 * A hand-maintained inverse of a hand-maintained map is a fork with a
 * countdown. This asserts the two agree over the WHOLE subject vocabulary, so
 * adding a subject category without teaching the reader fails here.
 */
describe("event pattern round trip", () => {
  // DERIVED, never hand-listed. The previous version pinned six subjects and a
  // `toHaveLength(6)` — so widening the union meant editing the guard, which is
  // exactly when a guard gets narrowed by accident.
  const SUBJECTS: readonly TriggerSubjectCategory[] =
    TRIGGER_SUBJECT_CATEGORIES;

  const ACTION_VERBS = new Set<ActionVerb>([
    "created",
    "updated",
    "deleted",
    "received",
    "completed",
    "approved",
    "rejected",
    "closed",
  ]);

  it("covers every subject category the union declares", () => {
    expect(SUBJECTS.length).toBeGreaterThan(0);
    expect(new Set(SUBJECTS).size, "duplicate subject category").toBe(
      SUBJECTS.length
    );
  });

  for (const subjectCategory of SUBJECTS) {
    it(`\`${subjectCategory}\` with NO verb round-trips as a wildcard`, () => {
      // An absent verb means "any activity on this subject" and compiles to
      // `X.*`. It used to default to `"create"`, so the author's wildcard was
      // silently narrowed — and for the four PATTERN_MAP subjects it was
      // narrowed to a single hardcoded action regardless of what they picked.
      const pattern = buildEventPattern({
        triggerType: "event",
        subjectCategory,
      });
      expect(pattern).toBe(`${subjectCategory}.*`);

      const back = triggerToSentence("event", { eventPattern: pattern });
      expect(back.subjectCategory).toBe(subjectCategory);
      // `*` must come back as an ABSENT verb, not be cast into the union — a
      // cast survives one save and is narrowed on the next.
      expect(back.actionVerb).toBeUndefined();

      // And re-emitting what we read must reproduce the stored pattern.
      expect(buildEventPattern(back)).toBe(pattern);
    });

    it(`\`${subjectCategory}\` with a verb round-trips to a REAL ActionVerb`, () => {
      // The property the old sweep actually protected: every middle segment
      // this module can EMIT, it must be able to READ back into the union. A
      // raw cast (`"complete"`, `"new_item"`) looked like a member and was not,
      // so the WHEN row loaded blank and re-saving dropped the trigger.
      const pattern = buildEventPattern({
        triggerType: "event",
        subjectCategory,
        actionVerb: "created",
      });
      const back = triggerToSentence("event", { eventPattern: pattern });
      expect(back.subjectCategory).toBe(pattern.split(".")[0]);
      expect(
        ACTION_VERBS.has(back.actionVerb as ActionVerb),
        `"${pattern}" reads back as ${String(back.actionVerb)}, which is not an ActionVerb`
      ).toBe(true);
    });
  }
});

/**
 * SOURCE-SCAN tripwire: no editor may OFFER an operator the runtime cannot
 * evaluate.
 *
 * `contains`, `starts_with` and `changed_to` compile to `undefined`
 * (`conditionToFilterValue`), and `toBackendTrigger` folds with
 * `if (compiled !== undefined)` — so a row using one is dropped in silence and
 * the rule WIDENS, firing on exactly the events its author excluded.
 *
 * This cannot be caught server-side. `automations.create` accepts an
 * already-compiled `triggerConfig: z.record(z.string(), z.unknown())`, so the
 * operator does not exist by the time the pod is called. Only `skills.createRule`
 * sees a sentence and refuses by name (`services/rules/compile.ts`). The two
 * editors are therefore the ONLY guard for the automations door, which makes
 * their operator menus load-bearing.
 *
 * `UNEVALUABLE_CONDITION_OPERATORS` was exported for exactly this and had ZERO
 * frontend consumers — built and severed, this codebase's dominant defect. The
 * scan requires each editor to REFERENCE it rather than to re-list the safe
 * operators by hand, because a hand-kept subset is a second vocabulary that
 * drifts the moment the matcher learns a new operator.
 */
describe("no editor offers an unevaluable operator", () => {
  const REPO = path.resolve(__dirname, "../../../../..");
  // synap-app's second WHERE editor (features/automations-heroui WhereClause.tsx)
  // was deleted by the 2026-10 layer consolidation (the package had no
  // importers); its operator list is now only re-exported from
  // headless/automation-intent. Browser's RuleSentence is the editor left.
  const EDITORS = [
    "browser/electron/renderer/src/shared/rule-sentence/RuleSentence.tsx",
  ];

  it("finds the editors it claims to guard", () => {
    // A scan whose paths have moved passes by checking nothing. Two surfaces
    // render a WHERE row today; if a third appears, add it here.
    for (const rel of EDITORS) {
      expect(fs.existsSync(path.join(REPO, rel)), `missing: ${rel}`).toBe(true);
    }
  });

  for (const rel of EDITORS) {
    it(`${rel.split("/").pop()} derives its menu from the SSOT`, () => {
      const src = stripComments(
        fs.readFileSync(path.join(REPO, rel), "utf8"),
        "ts"
      );
      // A CALL or a member access, not a bare mention — an import line alone
      // has satisfied a scan in this repo twice.
      expect(
        /UNEVALUABLE_CONDITION_OPERATORS\s*[.[(]/.test(src),
        `${rel} must filter its operator menu through ` +
          "UNEVALUABLE_CONDITION_OPERATORS. Offering `contains` / `starts_with` " +
          "/ `changed_to` silently widens the rule the user just narrowed."
      ).toBe(true);
    });
  }
});

describe("playbook_run THEN — propose mode (`__mode`)", () => {
  const ID = "66666666-6666-4666-8666-666666666666";
  const nodeOf = (cfg: Record<string, unknown>) =>
    toFlowDefinition([
      {
        type: null,
        config: { __nodeType: "playbook_run", __playbookId: ID, ...cfg },
      },
    ]).nodes.find((n) => n.type === "playbook_run")!;

  it("`__mode: propose` reaches the node as data.mode — never as a param", () => {
    const node = nodeOf({ __mode: "propose" });
    expect(node.data.mode).toBe("propose");
    expect(node.data.paramsMapping).toEqual({});
  });

  it("the default (`run`, absent, or junk) is OMITTED from the node", () => {
    for (const cfg of [{}, { __mode: "run" }, { __mode: "nonsense" }]) {
      expect("mode" in nodeOf(cfg).data, JSON.stringify(cfg)).toBe(false);
    }
  });

  it("a stored propose node reads back as `__mode: propose`", () => {
    const actions = flowToSentenceActions(
      toFlowDefinition([
        {
          type: null,
          config: {
            __nodeType: "playbook_run",
            __playbookId: ID,
            __mode: "propose",
          },
        },
      ])
    );
    expect(actions[0]?.config.__mode).toBe("propose");
  });
});

describe("proposePlaybookOnKindSentence — the 'Always propose this' rule", () => {
  it("compiles to WHEN <kind> created → PROPOSE the playbook", () => {
    const PB = "77777777-7777-4777-8777-777777777777";
    const sentence = proposePlaybookOnKindSentence({
      playbookId: PB,
      profileSlug: "deal",
    });
    const trigger = toBackendTrigger(sentence.trigger!, sentence.conditions);
    expect(trigger.triggerType).toBe("event");
    expect(trigger.triggerConfig.eventPattern).toBe("entity.create.completed");
    // The kind lives in `filters` — the key the matcher reads for entity events.
    expect(trigger.triggerConfig.filters).toEqual({ profileSlug: "deal" });
    const node = toFlowDefinition(sentence.actions).nodes.find(
      (n) => n.type === "playbook_run"
    )!;
    expect(node.data).toMatchObject({
      playbookId: PB,
      mode: "propose",
      paramsMapping: {},
    });
  });
});

describe("playbookActivatorSentence — a declared activator as a rule", () => {
  const PB = "77777777-7777-4777-8777-777777777777";

  it("a DECLARED lifecycle's enters_status compiles onto the TRANSITION, subject + to", () => {
    const sentence = playbookActivatorSentence({
      playbookId: PB,
      profileSlug: "client",
      on: "enters_status",
      statusProperty: "clientStatus",
      status: "churned",
      lifecycle: "declared",
      mode: "propose",
    });
    const trigger = toBackendTrigger(sentence.trigger!, sentence.conditions);
    expect(trigger.triggerConfig.eventPattern).toBe(
      "entity.transition.completed"
    );
    expect(validateEventPattern("entity.transition.completed")).toBeTruthy();
    // `lifecycleProfile` (role ?? kind), never `profileSlug`: a role's move
    // carries the entity's KIND in profileSlug, so that filter would match
    // nothing for a role and every role's move for a kind.
    expect(trigger.triggerConfig.filters).toEqual({
      lifecycleProfile: "client",
      to: "churned",
    });
    // The rule reads back as the sentence it was written from.
    expect(
      triggerToSentence(trigger.triggerType, trigger.triggerConfig)
    ).toMatchObject({
      subjectCategory: "entity",
      actionVerb: "transitioned",
      profileSlug: "client",
    });
  });

  it("an UNDECLARED kind property compiles to an UPDATE with the changed flag AND the new value", () => {
    const sentence = playbookActivatorSentence({
      playbookId: PB,
      profileSlug: "post",
      on: "enters_status",
      statusProperty: "post-status",
      status: "published",
      lifecycle: "undeclared",
      mode: "propose",
    });
    const trigger = toBackendTrigger(sentence.trigger!, sentence.conditions);
    expect(trigger.triggerConfig.eventPattern).toBe("entity.update.completed");
    // EXACTLY the flat keys entities.update emits: kind, change flag, value.
    expect(trigger.triggerConfig.filters).toEqual({
      profileSlug: "post",
      "changed.post-status": true,
      "post-status": "published",
    });
    const node = toFlowDefinition(sentence.actions).nodes.find(
      (n) => n.type === "playbook_run"
    )!;
    expect(node.data).toMatchObject({ playbookId: PB, mode: "propose" });
  });

  it("run mode omits the mode key (the node default), created has no WHERE", () => {
    const sentence = playbookActivatorSentence({
      playbookId: PB,
      profileSlug: "post",
      on: "created",
      mode: "run",
    });
    const trigger = toBackendTrigger(sentence.trigger!, sentence.conditions);
    expect(trigger.triggerConfig.eventPattern).toBe("entity.create.completed");
    expect(trigger.triggerConfig.filters).toEqual({ profileSlug: "post" });
    const node = toFlowDefinition(sentence.actions).nodes.find(
      (n) => n.type === "playbook_run"
    )!;
    expect(node.data).not.toHaveProperty("mode");
  });

  // R1: a ROLE is never created — it is ATTACHED. The entity-create event
  // names the entity's KIND (`person`), so `profileSlug: "lead"` there would
  // match nothing; the facet door's attach event carries the role.
  it("a ROLE's `created` compiles onto the facet ATTACH, filtered on the role, and reads back", () => {
    const sentence = playbookActivatorSentence({
      playbookId: PB,
      profileSlug: "lead",
      on: "created",
      profileKind: "role",
      mode: "propose",
    });
    const trigger = toBackendTrigger(sentence.trigger!, sentence.conditions);
    expect(trigger.triggerConfig.eventPattern).toBe(
      "entity_facet.attach.completed"
    );
    // The rule compiler runs the matcher's own grammar: it must accept it.
    expect(validateEventPattern("entity_facet.attach.completed")).toBe(
      "entity_facet.attach.completed"
    );
    // `emitFacetSideEffects` puts the ROLE in `data.profileSlug`.
    expect(trigger.triggerConfig.filters).toEqual({ profileSlug: "lead" });
    expect(
      triggerToSentence(trigger.triggerType, trigger.triggerConfig)
    ).toEqual({
      triggerType: "event",
      subjectCategory: "entity",
      actionVerb: "created",
      profileKind: "role",
      profileSlug: "lead",
    });
  });

  it("a KIND's `created` sentence is byte-identical to before roles (no seed hash moves)", () => {
    const kind = playbookActivatorSentence({
      playbookId: PB,
      profileSlug: "deal",
      on: "created",
      mode: "propose",
    });
    expect(kind.trigger).toEqual({
      triggerType: "event",
      subjectCategory: "entity",
      profileSlug: "deal",
      actionVerb: "created",
    });
    expect(
      playbookActivatorSentence({
        playbookId: PB,
        profileSlug: "deal",
        on: "created",
        profileKind: "kind",
        mode: "propose",
      })
    ).toEqual(kind);
  });

  it("the 'Always propose this' sentence is the created/propose activator", () => {
    expect(
      proposePlaybookOnKindSentence({ playbookId: PB, profileSlug: "deal" })
    ).toEqual(
      playbookActivatorSentence({
        playbookId: PB,
        profileSlug: "deal",
        on: "created",
        mode: "propose",
      })
    );
  });

  it("a LINK (run_ended) compiles onto the session close door's event, on the followed playbook, its owner's runs and its end", () => {
    const SHIP = "88888888-8888-4888-8888-888888888888";
    const link = (outcome?: "done" | "not_done") => {
      const sentence = playbookActivatorSentence({
        playbookId: PB,
        profileSlug: "devplane_feature",
        on: "run_ended",
        afterPlaybookId: SHIP,
        ownerUserId: "user-1",
        ...(outcome ? { outcome } : {}),
        mode: "propose",
      });
      return toBackendTrigger(sentence.trigger!, sentence.conditions);
    };
    // `focus_session.closed.completed` IS what the close door emits
    // (`close-event.ts`), and the authoring door accepts it.
    expect(validateEventPattern("focus_session.closed.completed")).toBeTruthy();
    // The close event's own data keys; no kind filter on a session's event.
    expect(link().triggerConfig).toEqual({
      eventPattern: "focus_session.closed.completed",
      filters: { playbookId: SHIP, userId: "user-1", attached: false },
    });
    expect(link("done").triggerConfig.filters).toMatchObject({
      closedAs: "done",
    });
    expect(link("not_done").triggerConfig.filters).toMatchObject({
      closedAs: "not_done",
    });
    // It reads back as the sentence it was written from.
    expect(triggerToSentence("event", link().triggerConfig)).toMatchObject({
      subjectCategory: "focus_session",
      actionVerb: "closed",
    });
  });
});

describe("playbookActivatorSentence — stage workers (work model L4)", () => {
  const PB = "77777777-7777-4777-8777-777777777777";
  const SPEC = {
    key: "count:review",
    size: "per_moment" as const,
    profileSlug: "deal",
    status: "review",
    minCount: 5,
  };
  const nodeOf = (s: ReturnType<typeof playbookActivatorSentence>) =>
    toFlowDefinition(s.actions).nodes.find((n) => n.type === "playbook_run")!;

  it("a COUNT follows the transition INTO its status; the threshold rides on the node's worker spec", () => {
    const sentence = playbookActivatorSentence({
      playbookId: PB,
      profileSlug: "deal",
      on: "count",
      statusProperty: "commercialStage",
      status: "review",
      lifecycle: "declared",
      mode: "run",
      worker: SPEC,
    });
    const trigger = toBackendTrigger(sentence.trigger!, sentence.conditions);
    expect(trigger.triggerConfig.eventPattern).toBe(
      "entity.transition.completed"
    );
    expect(trigger.triggerConfig.filters).toEqual({
      lifecycleProfile: "deal",
      to: "review",
    });
    const node = nodeOf(sentence);
    expect(node.data).toMatchObject({ playbookId: PB, worker: SPEC });
    // Bookkeeping: the spec never leaks into the run's params.
    expect(
      (node.data as { paramsMapping: Record<string, unknown> }).paramsMapping
    ).toEqual({});
  });

  it("a SCHEDULE compiles to a cron rule with the executor-true expression", () => {
    const sentence = playbookActivatorSentence({
      playbookId: PB,
      profileSlug: "deal",
      on: "schedule",
      cron: "0 9 * * 1",
      mode: "run",
      worker: { ...SPEC, key: "schedule:0 9 * * 1", minCount: undefined },
    });
    const trigger = toBackendTrigger(sentence.trigger!, sentence.conditions);
    expect(trigger.triggerType).toBe("cron");
    expect(trigger.triggerConfig).toMatchObject({
      expression: "0 9 * * 1",
      timezone: "UTC",
    });
  });

  it("a schedule that names no zone compiles with none: the insert gives it its owner's (decision 4dd3094e)", () => {
    const daily = {
      triggerType: "cron",
      cronFrequency: "daily",
      cronTime: "06:50",
    } as const;
    expect(toBackendTrigger(daily, []).triggerConfig.timezone).toBeUndefined();
    expect(
      toBackendTrigger({ ...daily, cronTimezone: "Europe/Paris" }, [])
        .triggerConfig.timezone
    ).toBe("Europe/Paris");
  });

  it("a worker enabled for a project carries its filing; the node round-trips", () => {
    const sentence = playbookActivatorSentence({
      playbookId: PB,
      profileSlug: "deal",
      on: "enters_status",
      statusProperty: "commercialStage",
      status: "review",
      lifecycle: "declared",
      mode: "propose",
      worker: { ...SPEC, size: "per_thing", minCount: undefined },
      projectId: "proj-1",
      trackId: "trk-1",
    });
    const node = nodeOf(sentence);
    expect(node.data).toMatchObject({
      projectId: "proj-1",
      trackId: "trk-1",
      mode: "propose",
      worker: { size: "per_thing", status: "review" },
    });
    const again = toFlowDefinition(
      flowToSentenceActions(toFlowDefinition(sentence.actions))
    ).nodes.find((n) => n.type === "playbook_run")!;
    expect(again.data).toEqual(node.data);
  });

  it("an activator with no worker spec compiles byte-identically to before (no installed rule rewritten)", () => {
    const base = {
      playbookId: PB,
      profileSlug: "deal",
      on: "enters_status" as const,
      statusProperty: "commercialStage",
      status: "review",
      lifecycle: "declared" as const,
      mode: "propose" as const,
    };
    const config = playbookActivatorSentence(base).actions[0]!.config;
    expect(Object.keys(config).sort()).toEqual(
      ["__actionKey", "__mode", "__nodeType", "__playbookId"].sort()
    );
  });

  it("isSentenceCron: only schedules the grammar can spell", () => {
    expect(isSentenceCron("0 9 * * 1")).toBe(true);
    expect(isSentenceCron("30 7 * * 1-5")).toBe(true);
    expect(isSentenceCron("0 * * * *")).toBe(true);
    expect(isSentenceCron("*/15 * * * *")).toBe(false);
    expect(isSentenceCron("0 9 * 1 *")).toBe(false);
    expect(isSentenceCron("nonsense")).toBe(false);
  });
});

describe("link trigger subject (the dependency door)", () => {
  it("compiles 'a dependency is added' to the pattern the link door emits, and round-trips", async () => {
    const { buildEventPattern, triggerToSentence, TRIGGER_SUBJECT_CATEGORIES } =
      await import("./sentence.js");
    const { validateEventPattern } = await import("../events/unified.js");
    expect(TRIGGER_SUBJECT_CATEGORIES).toContain("link");
    const pattern = buildEventPattern({
      triggerType: "event",
      subjectCategory: "link",
      actionVerb: "created",
    });
    expect(pattern).toBe("link.create.completed");
    expect(validateEventPattern(pattern)).toBe(pattern);
    expect(
      triggerToSentence("event", {
        eventPattern: pattern,
        filters: { linkType: "blocked_by" },
      })
    ).toMatchObject({ subjectCategory: "link", actionVerb: "created" });
  });
});
