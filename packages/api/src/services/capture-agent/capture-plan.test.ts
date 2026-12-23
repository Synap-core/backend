/**
 * A connected plan's PURE preflight: every structural problem at once.
 *
 * Fixture rows are chosen where a plausible wrong rule and the right rule
 * DISAGREE: a relation pointing at a SESSION ref (resolves fine as a ref, wrong
 * kind), a `spawned_from` whose child is an existing session (the producer
 * floors only the parent), two parents for one session, and cycles that close
 * only through in-plan refs.
 */

import { describe, expect, it } from "vitest";
import {
  COMPOSITE_OPERATION_KINDS,
  UPDATE_OPERATION_KINDS,
  type CompositeProposalOperation,
} from "@synap-core/types/proposals";
import {
  captureInputKeyProblems,
  planOperationKeyProblems,
  planSessionEdges,
  sessionOpsRootFirst,
  validatePlanOperations,
} from "./capture-plan.js";

const UUID = "7d4f6c0e-6a1b-4a8e-9a53-3f2b1c0d9e11";

const founderPlan: CompositeProposalOperation[] = [
  { op: "create_entity", ref: "acme", profileSlug: "company", title: "Acme" },
  {
    op: "create_project",
    ref: "p1",
    name: "Acme onboarding",
    subjectRef: "acme",
    evidenceRefs: ["acme"],
  },
  {
    op: "create_session",
    ref: "s0",
    title: "Onboard",
    goal: "Acme live",
    projectRef: "p1",
    subjectRef: "acme",
  },
  {
    op: "create_session",
    ref: "s1",
    goal: "Spec signed",
    parentRef: "s0",
    projectRef: "p1",
  },
  {
    op: "create_session",
    ref: "s2",
    goal: "Import done",
    parentRef: "s0",
    projectRef: "p1",
  },
  {
    op: "create_document",
    ref: "spec",
    title: "Spec",
    content: "# Spec",
    sessionRef: "s1",
  },
  { op: "create_link", type: "blocked_by", fromRef: "s2", toRef: "s1" },
];

const messages = (ops: CompositeProposalOperation[]) =>
  validatePlanOperations(ops).map((p) => p.message);

describe("validatePlanOperations", () => {
  it("accepts the founder's plan: project + root session + two children, one blocked, a spec document", () => {
    expect(validatePlanOperations(founderPlan)).toEqual([]);
  });

  it("refuses a ref of the WRONG kind, not just a missing ref", () => {
    const out = messages([
      ...founderPlan,
      {
        op: "create_relation",
        sourceRef: "acme",
        targetRef: "s0",
        type: "relates_to",
      },
      { op: "create_session", ref: "s3", goal: "x", projectRef: "acme" },
    ]);
    expect(out).toContain(
      'relation targetRef "s0" names a session — relations connect entities only'
    );
    expect(out).toContain(
      'projectRef "acme" names a entity, but must name a project'
    );
  });

  it("a planned session that names goal criteria is told it cannot, never stripped in silence", () => {
    const step = { op: "create_session" as const, ref: "s3", goal: "x" };
    // The capture tool takes loose steps: a field the type does not have.
    const named = { ...step, goalCriterionKeys: ["cov"] };
    expect(messages([named])).toEqual([
      expect.stringMatching(
        /cannot name its goal's criteria \(goalCriterionKeys\).*update_session/
      ),
    ]);
    expect(messages([step])).toEqual([]);
  });

  it("reports EVERY problem at once: unknown ref, both ref+id, over-long title, empty goal, bad UUID", () => {
    const out = messages([
      {
        op: "create_session",
        ref: "s1",
        title: "t".repeat(201),
        goal: "  ",
        parentRef: "nope",
        parentSessionId: UUID,
        blockedBySessionIds: ["not-a-uuid"],
      },
    ]);
    expect(out).toEqual(
      expect.arrayContaining([
        "a session step needs a `goal`",
        expect.stringMatching(/^title must be at most 200 characters/),
        "send parentRef OR parentSessionId, never both",
        'parentRef "nope" names no session in this plan',
        'blockedBySessionIds "not-a-uuid" is not a UUID',
      ])
    );
    expect(out.length).toBeGreaterThanOrEqual(5);
  });

  it("refuses a blocked_by cycle that closes only through in-plan refs", () => {
    const out = messages([
      { op: "create_session", ref: "a", goal: "a", blockedByRefs: ["b"] },
      { op: "create_session", ref: "b", goal: "b" },
      { op: "create_link", type: "blocked_by", fromRef: "b", toRef: "a" },
    ]);
    expect(out.some((m) => /^blocked_by cycle: /.test(m))).toBe(true);
  });

  it("refuses a parent cycle and a second parent", () => {
    const cycle = messages([
      { op: "create_session", ref: "a", goal: "a", parentRef: "b" },
      { op: "create_session", ref: "b", goal: "b", parentRef: "a" },
    ]);
    expect(cycle.some((m) => /^spawned_from cycle: /.test(m))).toBe(true);

    const twoParents = messages([
      { op: "create_session", ref: "a", goal: "a" },
      { op: "create_session", ref: "b", goal: "b" },
      { op: "create_session", ref: "c", goal: "c", parentRef: "a" },
      { op: "create_link", type: "spawned_from", fromRef: "c", toRef: "b" },
    ]);
    expect(twoParents.some((m) => /given 2 parents/.test(m))).toBe(true);
  });

  it("refuses re-parenting an EXISTING session and a link between two existing sessions", () => {
    const out = messages([
      { op: "create_session", ref: "a", goal: "a" },
      {
        op: "create_link",
        type: "spawned_from",
        fromSessionId: UUID,
        toRef: "a",
      },
      {
        op: "create_link",
        type: "blocked_by",
        fromSessionId: UUID,
        toSessionId: "8d4f6c0e-6a1b-4a8e-9a53-3f2b1c0d9e11",
      },
    ]);
    expect(
      out.some((m) =>
        /spawned_from link's `from` \(the child\) must be a session this plan creates/.test(
          m
        )
      )
    ).toBe(true);
    expect(out.some((m) => /must touch a step this plan creates/.test(m))).toBe(
      true
    );
  });

  it("refuses a duplicate ref across kinds and an unknown link type", () => {
    const out = messages([
      { op: "create_entity", ref: "x", profileSlug: "note", title: "x" },
      { op: "create_session", ref: "x", goal: "g" },
      {
        op: "create_link",
        type: "depends_on" as never,
        fromRef: "x",
        toRef: "x",
      },
    ]);
    expect(out).toContain(
      'duplicate ref "x" — every ref must be unique across the whole plan'
    );
    expect(out.some((m) => /is not a plan edge/.test(m))).toBe(true);
  });

  it("refuses an EVENT automation with no trigger pattern — it could never fire", () => {
    const automation = (flow: Record<string, unknown>, triggerType = "event") =>
      ({
        op: "create_automation",
        ref: `a_${triggerType}_${Object.keys(flow).join("_")}`,
        name: "On new client",
        triggerType,
        flowDefinition: { nodes: [], edges: [], ...flow },
      }) as CompositeProposalOperation;
    const missing = messages([automation({})]);
    expect(missing).toEqual([
      'an event automation needs `flowDefinition.triggerConfig.eventPattern` (e.g. "entity.create.completed") — without it the rule can never fire',
    ]);
    expect(
      messages([automation({ triggerConfig: { eventPattern: "  " } })])
    ).toHaveLength(1);
    // A pattern satisfies it; a manual trigger needs none.
    expect(
      messages([
        automation({ triggerConfig: { eventPattern: "entity.created" } }),
        automation({}, "manual"),
      ])
    ).toEqual([]);
  });
});

describe("plan edges and order", () => {
  it("derives parent, blocker and link edges from one list", () => {
    expect(
      planSessionEdges(founderPlan).map(
        (e) => `${e.type}:${JSON.stringify(e.from)}>${JSON.stringify(e.to)}`
      )
    ).toEqual([
      'spawned_from:{"ref":"s1"}>{"ref":"s0"}',
      'spawned_from:{"ref":"s2"}>{"ref":"s0"}',
      'blocked_by:{"ref":"s2"}>{"ref":"s1"}',
    ]);
  });

  it("orders sessions parents-first even when a child is declared before its parent", () => {
    const ops: CompositeProposalOperation[] = [
      { op: "create_session", ref: "child", goal: "c", parentRef: "root" },
      { op: "create_session", ref: "root", goal: "r" },
    ];
    expect(sessionOpsRootFirst(ops)).toEqual([1, 0]);
  });
});

/**
 * ONE body per entity (ticket 9fd9c3d5): an entity whose long `content`
 * becomes its body, plus a document step attached to it, failed at approval
 * and rolled the whole plan back. Refused at filing, naming what to keep.
 */
describe("validatePlanOperations — one body per entity", () => {
  const LONG = "A finding worth a page. ".repeat(40);
  const report = (content?: string): CompositeProposalOperation => ({
    op: "create_entity",
    ref: "report",
    profileSlug: "note",
    title: "Report",
    ...(content !== undefined ? { content } : {}),
  });
  const doc = (ref: string, target: Record<string, string>) =>
    ({
      op: "create_document",
      ref,
      title: ref,
      content: "evidence",
      ...target,
    }) as CompositeProposalOperation;

  it("refuses a document body for an entity whose long content is its body, saying which to keep", () => {
    const problems = validatePlanOperations([
      report(LONG),
      doc("evidence", { entityRef: "report" }),
    ]);
    expect(problems).toEqual([
      expect.objectContaining({
        opIndex: 1,
        ref: "evidence",
        message: expect.stringMatching(/ONE body.*`content`.*sessionRef/),
      }),
    ]);
  });

  it("refuses a second document body for one entity", () => {
    const problems = validatePlanOperations([
      report(),
      doc("a", { entityRef: "report" }),
      doc("b", { entityRef: "report" }),
      doc("c", { entityId: UUID }),
      doc("d", { entityId: UUID }),
    ]);
    expect(problems.map((p) => p.opIndex)).toEqual([2, 4]);
  });

  it("lets a short inline content, a session document and a single body through", () => {
    expect(
      validatePlanOperations([
        report("one line"),
        doc("body", { entityRef: "report" }),
        { op: "create_session", ref: "s", goal: "g" },
        doc("onSession", { sessionRef: "s" }),
      ])
    ).toEqual([]);
  });
});

/**
 * Goals in the plan (pathway plan 368179d7, P7). Rows where a
 * plausible wrong rule passes: a `trackRef` naming a SESSION (a ref that
 * exists, wrong kind), a goal with no project (the start door would refuse it
 * at approval, after the rest applied), a goal cycle that closes only through
 * in-plan refs.
 */
describe("validatePlanOperations — goals", () => {
  const ok: CompositeProposalOperation[] = [
    { op: "create_project", ref: "p1", name: "Fund Synap" },
    {
      op: "create_track",
      ref: "company",
      name: "Fund Synap to seed",
      projectRef: "p1",
    },
    {
      op: "create_track",
      ref: "seed",
      name: "Seed round",
      projectRef: "p1",
      parentRef: "company",
      blockedByTrackIds: [UUID],
    },
    { op: "create_session", ref: "deck", goal: "Deck ready", trackRef: "seed" },
  ];

  it("accepts a goal tree and a session filed in a goal", () => {
    expect(validatePlanOperations(ok, { workspaceId: UUID })).toEqual([]);
  });

  it("refuses a trackRef naming a session, a goal with no project, a goal cycle", () => {
    const messages = validatePlanOperations(
      [
        { op: "create_session", ref: "s1", goal: "A", trackRef: "s2" },
        { op: "create_session", ref: "s2", goal: "B" },
        { op: "create_track", ref: "g1", name: "One", blockedByRefs: ["g2"] },
        {
          op: "create_track",
          ref: "g2",
          name: "Two",
          projectId: UUID,
          blockedByRefs: ["g1"],
        },
      ],
      { workspaceId: UUID }
    ).map((p) => p.message);
    expect(messages).toEqual(
      expect.arrayContaining([
        'trackRef "s2" names a session, but must name a track',
        "a goal lives in a project: give it `projectRef` (a project step) or `projectId`",
        "goal blocked_by cycle: g1 → g2 → g1",
      ])
    );
  });

  it("orders goals parents-first even when a child is declared before its parent", async () => {
    const { trackOpsRootFirst } = await import("./capture-plan.js");
    const order = trackOpsRootFirst([
      {
        op: "create_track",
        ref: "child",
        name: "C",
        projectId: UUID,
        parentRef: "root",
      },
      { op: "create_track", ref: "root", name: "R", projectId: UUID },
    ]);
    expect(order).toEqual([1, 0]);
  });
});

/**
 * A step waits on a decision or a goal; a re-plan edits existing steps.
 * Rows where a plausible wrong rule passes: a `toEntityRef` naming a SESSION
 * (exists, wrong kind), two targets on one link, a cross-kind `spawned_from`,
 * a link from an existing step the plan does NOT re-plan (refused) next to one
 * it does (allowed), and a step update that tries to change a blocker field.
 */
describe("validatePlanOperations — cross-kind waits and re-plan edits", () => {
  const S2 = "0d1e2f3a-4b5c-4d6e-8f7a-8b9c0d1e2f3a";
  const S3 = "5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b";

  it("accepts a step waiting on an in-plan decision and goal, and a re-plan of an existing step", () => {
    const ops: CompositeProposalOperation[] = [
      { op: "create_entity", ref: "d", profileSlug: "decision", title: "Lead" },
      { op: "create_track", ref: "g", name: "Seed", projectId: UUID },
      { op: "create_session", ref: "s", goal: "Term sheet" },
      { op: "create_link", type: "blocked_by", fromRef: "s", toEntityRef: "d" },
      { op: "create_link", type: "blocked_by", fromRef: "s", toTrackRef: "g" },
      {
        op: "update_session",
        ref: "old",
        sessionId: UUID,
        patch: { status: "paused" },
      },
      // From the re-planned existing step: allowed, by id or by its ref.
      {
        op: "create_link",
        type: "blocked_by",
        fromSessionId: UUID,
        toEntityId: S2,
      },
      { op: "create_link", type: "blocked_by", fromRef: "old", toTrackId: S3 },
      {
        op: "remove_link",
        type: "blocked_by",
        fromSessionId: UUID,
        toSessionId: S2,
      },
    ];
    expect(validatePlanOperations(ops)).toEqual([]);
  });

  it("refuses a wrong-kind target, two targets, a cross-kind parent, an un-re-planned existing step, a blocker in a step update", () => {
    const messages = validatePlanOperations([
      { op: "create_session", ref: "s", goal: "A" },
      { op: "create_session", ref: "t", goal: "B" },
      { op: "create_link", type: "blocked_by", fromRef: "s", toEntityRef: "t" },
      {
        op: "create_link",
        type: "blocked_by",
        fromRef: "s",
        toRef: "t",
        toTrackId: S3,
      },
      { op: "create_link", type: "spawned_from", fromRef: "s", toEntityId: S2 },
      {
        op: "create_link",
        type: "blocked_by",
        fromSessionId: S2,
        toEntityId: S3,
      },
      {
        op: "update_session",
        ref: "u",
        sessionId: UUID,
        patch: { blockedBySessionIds: [S2] } as never,
      },
      { op: "remove_link", type: "blocked_by", fromSessionId: UUID },
    ]).map((p) => p.message);
    expect(messages).toEqual(
      expect.arrayContaining([
        'toEntityRef "t" names a session, but must name a entity',
        "a link needs exactly one target: toRef / toSessionId (a session), toEntityRef / toEntityId (a decision), or toTrackRef / toTrackId (a goal)",
        "only a blocked_by link may point at a decision or a goal (a session's parent is a session)",
        "a plan link must touch a step this plan creates — or re-plan that step (`update_session` on it) — otherwise link two existing things through the links door",
        'a step update changes title, goal or status only — not "blockedBySessionIds" (blockers: create_link / remove_link)',
        "a removed link names exactly one of toSessionId, toEntityId, toTrackId",
      ])
    );
  });

  it("keeps the two edge halves apart: a cross-kind link is never a session edge", async () => {
    const { planCrossKindEdges } = await import("./capture-plan.js");
    const ops: CompositeProposalOperation[] = [
      { op: "create_session", ref: "s", goal: "A" },
      { op: "create_link", type: "blocked_by", fromRef: "s", toEntityId: S2 },
    ];
    expect(planSessionEdges(ops)).toEqual([]);
    expect(planCrossKindEdges(ops)).toEqual([
      { opIndex: 1, from: { ref: "s" }, to: { kind: "entity", id: S2 } },
    ]);
  });
});

describe("validatePlanOperations — a wait on one arm of a decision", () => {
  const decision = (options: unknown) =>
    ({
      op: "create_entity",
      ref: "pick",
      profileSlug: "decision",
      title: "Lead investor",
      properties: options === undefined ? {} : { decisionOptions: options },
    }) as CompositeProposalOperation;
  const link = (extra: Record<string, unknown>) =>
    ({
      op: "create_link",
      type: "blocked_by",
      fromRef: "s",
      toEntityRef: "pick",
      ...extra,
    }) as CompositeProposalOperation;
  const step = {
    op: "create_session",
    ref: "s",
    goal: "Term sheet",
  } as CompositeProposalOperation;
  const check = (ops: CompositeProposalOperation[]) =>
    validatePlanOperations(ops, { workspaceId: UUID }).map((p) => p.message);

  it("accepts an option the in-plan decision lists", () => {
    expect(
      check([
        decision([{ label: "Fund A" }, { label: "Fund B" }]),
        step,
        link({ option: "Fund B" }),
      ])
    ).toEqual([]);
  });

  it("refuses an option the in-plan decision does not list, naming the ones it has", () => {
    expect(
      check([decision([{ label: "Fund A" }]), step, link({ option: "Fund Z" })])
    ).toEqual([
      '"Fund Z" is not an option of decision "pick". Its options: "Fund A"',
    ]);
  });

  it("refuses an option on a decision with no options, and on a goal or session wait", () => {
    expect(check([decision(undefined), step, link({ option: "x" })])).toEqual([
      'decision "pick" lists no options (decisionOptions): give it its options, then name one',
    ]);
    expect(
      check([
        step,
        {
          op: "create_session",
          ref: "t",
          goal: "T",
        } as CompositeProposalOperation,
        {
          op: "create_link",
          type: "blocked_by",
          fromRef: "s",
          toRef: "t",
          option: "x",
        } as CompositeProposalOperation,
      ])
    ).toEqual([
      "only a wait on a decision (toEntityRef / toEntityId) can name an option",
    ]);
  });

  it("is a planCrossKindEdges field, so the materializer and the review read the same arm", async () => {
    const { planCrossKindEdges } = await import("./capture-plan.js");
    expect(
      planCrossKindEdges([
        step,
        decision([{ label: "Fund A" }]),
        link({ option: "Fund A" }),
      ])
    ).toEqual([
      expect.objectContaining({
        to: { kind: "entity", ref: "pick" },
        option: "Fund A",
      }),
    ]);
  });
});

describe("validatePlanOperations — a space step", () => {
  const space = (extra: Record<string, unknown>): CompositeProposalOperation =>
    ({
      op: "create_workspace",
      ref: "ws",
      name: "Pensée",
      ...extra,
    }) as CompositeProposalOperation;

  it("accepts a description and relation types the apply reads", () => {
    expect(
      messages([
        space({
          description: "Le point central",
          relationDefs: [
            {
              slug: "supports",
              displayName: "soutient",
              inverseLabel: "soutenue par",
            },
            {
              slug: "same_as",
              displayName: "même idée que",
              isDirectional: false,
            },
          ],
        }),
      ])
    ).toEqual([]);
  });

  it("refuses a key the apply would drop, by name, instead of passing it", () => {
    const out = messages([space({ purpose: "x", persona: "y" })]);
    expect(out.some((m) => m.includes("no `purpose`"))).toBe(true);
    expect(out.some((m) => m.includes("no `persona`"))).toBe(true);
  });

  it("refuses a malformed or repeated relation type", () => {
    const out = messages([
      space({
        relationDefs: [
          { slug: "Bad Slug", displayName: "x" },
          { slug: "ok", displayName: "" },
          { slug: "ok", displayName: "twice" },
          { slug: "k", displayName: "k", colour: "red" },
        ],
      }),
    ]);
    expect(out.join("\n")).toMatch(/relationDefs\[0\]\.slug must match/);
    expect(out.join("\n")).toMatch(/relationDefs\[1\] needs a `displayName`/);
    expect(out.join("\n")).toMatch(/"ok" is declared twice/);
    expect(out.join("\n")).toMatch(/relationDefs\[3\] has no `colour`/);
  });
});

describe("validatePlanOperations — list view types", () => {
  const list = (viewType: string): CompositeProposalOperation =>
    ({
      op: "create_view",
      ref: "v",
      name: "Carte de la pensée",
      viewType,
      scopeProfileSlugs: ["idea"],
    }) as unknown as CompositeProposalOperation;

  it("accepts graph and timeline, the types synap_create_view takes", () => {
    expect(messages([list("graph")])).toEqual([]);
    expect(messages([list("timeline")])).toEqual([]);
  });

  it("still refuses a type nobody can create, naming the valid ones", () => {
    const out = messages([list("hologram")]);
    expect(out.join("\n")).toMatch(/viewType "hologram" is not valid/);
    expect(out.join("\n")).toMatch(/graph, timeline/);
  });
});

/**
 * No operation accepts a field and silently drops it. The op kinds come from
 * the union's own list, so a new kind is driven here without being added.
 */
describe("every operation refuses a key nothing applies", () => {
  // These operations are addressed by their endpoints, not by a `ref`, so a
  // `ref` on them is itself a refused key. A wrong entry here fails the
  // "not blamed" assertion below, so the set cannot drift unseen.
  const NO_REF = new Set(["create_relation", "create_link", "remove_link"]);
  const step = (op: string, extra: Record<string, unknown>) =>
    ({
      op,
      ...(NO_REF.has(op) ? {} : { ref: "x" }),
      ...extra,
    }) as unknown as CompositeProposalOperation;

  it("drives the whole union (non-vacuous)", () => {
    expect(COMPOSITE_OPERATION_KINDS.length).toBeGreaterThanOrEqual(25);
  });

  it.each([...COMPOSITE_OPERATION_KINDS])("%s", (op) => {
    const out = messages([step(op, { bogusField: 1 })]);
    expect(
      out.filter((m) => m.includes("`bogusField`")),
      out.join("\n")
    ).toHaveLength(1);
    // The same step without it is not blamed for a key it did not send.
    expect(messages([step(op, {})]).join("\n")).not.toMatch(/has no `/);
  });

  it.each([...UPDATE_OPERATION_KINDS, "update_session"])(
    "%s: a key of its `patch`",
    (op) => {
      const out = messages([step(op, { patch: { bogusField: 1 } })]);
      expect(out.join("\n")).toMatch(/bogusField/);
    }
  );

  it("names the closest valid key", () => {
    expect(
      messages([step("create_session", { goal: "g", dueby: "2027-03" })])
    ).toEqual([expect.stringContaining("Did you mean `dueBy`?")]);
  });

  it("refuses an operation it does not know", () => {
    expect(planOperationKeyProblems([step("update_banana", {})])).toEqual([
      expect.objectContaining({
        opIndex: 0,
        ref: "x",
        message: expect.stringContaining('"update_banana" is not an operation'),
      }),
    ]);
  });

  it("says why a typed or plausible field is refused", () => {
    const why = (op: string, extra: Record<string, unknown>) =>
      planOperationKeyProblems([step(op, extra)])
        .map((p) => p.message)
        .join("\n");
    expect(why("create_relation", { metadata: { since: 2020 } })).toMatch(
      /stores no `metadata`/
    );
    expect(why("create_skill", { workspaceRef: "ws" })).toMatch(
      /takes no `workspaceRef`.*workspaceId/
    );
    expect(why("create_rule", { workspaceRef: "ws" })).toMatch(
      /takes no `workspaceRef`.*scope\.workspaceId/
    );
  });

  it("keeps a playbook's whole definition, its context skill included", () => {
    expect(
      planOperationKeyProblems([
        step("create_playbook", {
          stages: [],
          expectedOutputs: [],
          activators: [],
          criteria: [],
          runner: null,
          contextSkill: { body: "How" },
        }),
      ])
    ).toEqual([]);
  });
});

describe("a field only the pod sets", () => {
  // [lane, op, field, value]: stored operations carry each of these.
  const SERVER_FIELDS = [
    ["entities", "create_entity", "externalLinks", []],
    ["entities", "create_entity", "bodyAsDocument", true],
    ["entities", "create_entity", "sourceRef", "vault/a.md"],
    ["projects", "create_project", "evidence", { counted: 9 }],
    ["projects", "create_project", "resilient", true],
    ["views", "create_view", "stableKey", "k"],
  ] as const;
  const door = (lane: string, item: Record<string, unknown>) =>
    captureInputKeyProblems({
      entities: lane === "entities" ? [item] : [],
      relations: [],
      plan: lane === "entities" ? {} : { [lane]: [item] },
    });

  it.each(SERVER_FIELDS)(
    "%s: a stored %s keeps `%s`, a caller's is refused",
    (lane, op, field, value) => {
      expect(
        planOperationKeyProblems([{ op, ref: "x", [field]: value } as never])
      ).toEqual([]);
      expect(door(lane, { ref: "x", [field]: value })).toEqual([
        expect.stringContaining(`\`${field}\``),
      ]);
      expect(door(lane, { ref: "x" })).toEqual([]);
    }
  );
});

describe("captureInputKeyProblems: what only the raw input shows", () => {
  it("names an entity's and a relation's unknown key, which the builder drops", () => {
    const out = captureInputKeyProblems({
      entities: [{ ref: "a", profileSlug: "note", propertys: {} }],
      relations: [
        { sourceRef: "a", targetRef: "a", type: "t", metadata: { x: 1 } },
      ],
      plan: {},
    });
    expect(out).toEqual([
      expect.stringMatching(
        /^entities\[0\] "a": .*`propertys`.*Did you mean `properties`/
      ),
      expect.stringMatching(/^relations\[0\]: .*`metadata`/),
    ]);
  });

  it("refuses an op its step array does not carry, instead of filtering it out", () => {
    const out = captureInputKeyProblems({
      entities: [],
      relations: [],
      plan: {
        edits: [{ op: "delete_session", sessionId: UUID }],
        sessions: [{ op: "create_track", ref: "s", goal: "g" }],
        updates: [{ ref: "u" }],
      },
    });
    expect(out).toHaveLength(3);
    expect(out.join("\n")).toMatch(
      /edits\[0\]: `op` must be "update_session" or "remove_link"/
    );
  });
});
