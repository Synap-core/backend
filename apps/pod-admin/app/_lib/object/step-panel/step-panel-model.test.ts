/**
 * The step panel's model: which step a selection names inside its page's
 * object, and what the panel says of it. Each row rules out one way the
 * panel would lie: a step drawn from another object's selection, a failed
 * read shown as "makes nothing", a status token leaked, a trigger counted as
 * a step.
 */
import { describe, expect, it } from "vitest";
import type { ProcessRead, ProcessStep } from "@synap-core/types/processes";
import type { AutomationNode } from "@synap-core/types/automations";
import { humanizeToken } from "@synap-core/types/vocabulary";
import { PR_MOVES_ITS_CHANGE_FLOW } from "./pr-moves-its-change.fixture";
import {
  HIDDEN_MARK,
  automationStepDetail,
  automationStepFacts,
  mayEditProcess,
  processStepDetail,
  stepEditInput,
  stepEditOf,
  stepEditSavable,
  stepEditSourceOf,
  stepSaveAnswer,
  stepSaveFailure,
  stepClosesBeside,
  stepMakesOf,
} from "./step-panel-model";

const step = (key: string, over: Partial<ProcessStep> = {}): ProcessStep => ({
  key,
  name: key,
  goal: null,
  category: "work",
  runner: null,
  runnerKind: "ai",
  tools: [],
  requires: [],
  gate: null,
  subjectStatus: null,
  onApproved: null,
  ...over,
});

const READ: Pick<ProcessRead, "steps" | "moves"> = {
  steps: [
    step("read-marks"),
    step("look-closer"),
    step("file-pack", {
      name: "File one pack",
      goal: "One call with every justified item.",
      tools: ["gh pr view --json state"],
      requires: ["pod_hygiene"],
      subjectStatus: "in_review",
      onApproved: "not_in_lifecycle",
    }),
    step("report"),
  ],
  moves: {
    profileSlug: "finding",
    states: [
      { key: "in_review", label: "In review", category: "active", ownedBy: [] },
    ],
  } as unknown as ProcessRead["moves"],
};

describe("processStepDetail", () => {
  it("finds the step a `step` selection names, with its place among the steps", () => {
    const d = processStepDetail(READ, { type: "step", id: "file-pack" });
    expect(d?.step.name).toBe("File one pack");
    expect([d?.index, d?.total]).toEqual([3, 4]);
  });

  it("is no panel for another selection type, an unknown key, or none", () => {
    // A `playbook` selection whose id equals a step key is still not a step.
    expect(
      processStepDetail(READ, { type: "playbook", id: "file-pack" })
    ).toBeNull();
    expect(processStepDetail(READ, { type: "step", id: "gone" })).toBeNull();
    expect(processStepDetail(READ, null)).toBeNull();
  });

  it("lists what it uses (tools, then requires), a command kept as written", () => {
    const d = processStepDetail(READ, { type: "step", id: "file-pack" })!;
    expect(d.uses.map((u) => [u.key, u.command])).toEqual([
      ["gh pr view --json state", true],
      ["pod_hygiene", false],
    ]);
    expect(d.uses[0]!.label).toBe("gh pr view --json state");
  });

  it("says a status in the kind's word, and humanizes one the lifecycle does not name", () => {
    const d = processStepDetail(READ, { type: "step", id: "file-pack" })!;
    expect(d.movesTo).toBe("In review");
    expect(d.onceApproved).toBe("Not in lifecycle");
    const none = processStepDetail(READ, { type: "step", id: "report" })!;
    expect([none.movesTo, none.onceApproved]).toEqual([null, null]);
    // A failed lifecycle read (moves null) still never leaks the token.
    const bare = processStepDetail(
      { steps: READ.steps, moves: null },
      { type: "step", id: "file-pack" }
    )!;
    expect(bare.movesTo).toBe("In review");
  });
});

describe("stepMakesOf", () => {
  const playbook = {
    id: "11111111-1111-4111-8111-111111111111",
    name: "Analyze pod health",
    stages: [
      {
        key: "file-pack",
        name: "File one pack",
        goal: "g",
        expectedOutputs: [
          { key: "pack", kind: "proposal_set", label: "Cleanup pack" },
          { kind: "output", label: "A note" },
        ],
      },
      { key: "report", name: "Report", goal: "g" },
    ],
  };

  it("reads the selected step's outputs; the read's default kind adds nothing", () => {
    const makes = stepMakesOf({ data: playbook, isError: false }, "file-pack");
    expect(makes).toEqual({
      state: "ready",
      outputs: [
        { key: "pack", label: "Cleanup pack", kind: "Proposal set" },
        { key: "1:A note", label: "A note", kind: null },
      ],
    });
  });

  it("a step that makes nothing is ready and empty, never failed", () => {
    expect(stepMakesOf({ data: playbook, isError: false }, "report")).toEqual({
      state: "ready",
      outputs: [],
    });
  });

  it("a failed read, or an answer that is no playbook, is failed, never empty", () => {
    expect(
      stepMakesOf({ data: undefined, isError: true }, "file-pack")
    ).toEqual({ state: "failed" });
    expect(
      stepMakesOf({ data: { nope: true }, isError: false }, "file-pack")
    ).toEqual({ state: "failed" });
  });

  it("a read still out is loading, not empty", () => {
    expect(
      stepMakesOf({ data: undefined, isError: false }, "file-pack")
    ).toEqual({ state: "loading" });
  });
});

describe("automationStepDetail", () => {
  const FLOW = {
    nodes: [
      { id: "t", type: "trigger", data: { label: "GitHub posts an event" } },
      {
        id: "which",
        type: "switch",
        data: {
          label: "Which GitHub event",
          expression: "{{trigger.payload.event}}",
          cases: [
            { value: "pull_request", label: "A pull request" },
            { value: "workflow_run" },
            { label: "no value" },
          ],
        },
      },
      { id: "cond", type: "condition", data: {} },
      "not a node",
    ],
    edges: [],
  };

  it("finds the node by its id: its words, what it looks at, its branches", () => {
    const d = automationStepDetail(FLOW, { type: "step", id: "which" })!;
    expect(d.title).toBe("Which GitHub event");
    expect(d.kind).toBe("Switch");
    expect(d.looksAt).toBe("{{trigger.payload.event}}");
    expect(d.branches).toEqual([
      { value: "pull_request", label: "A pull request" },
      { value: "workflow_run", label: "workflow_run" },
    ]);
  });

  it("counts steps without what starts the automation", () => {
    const which = automationStepDetail(FLOW, { type: "step", id: "which" })!;
    expect([which.index, which.total]).toEqual([1, 2]);
    const trigger = automationStepDetail(FLOW, { type: "step", id: "t" })!;
    expect([trigger.index, trigger.total]).toEqual([null, 2]);
  });

  it("a node with no label is named by its kind; no fields is no fields", () => {
    const d = automationStepDetail(FLOW, { type: "step", id: "cond" })!;
    expect([d.title, d.kind]).toEqual(["Condition", "Condition"]);
    expect([d.looksAt, d.branches, d.facts]).toEqual([null, [], []]);
  });

  it("is no panel for another type, an unknown id, or a flow that is not one", () => {
    expect(
      automationStepDetail(FLOW, { type: "automation", id: "which" })
    ).toBeNull();
    expect(automationStepDetail(FLOW, { type: "step", id: "gone" })).toBeNull();
    expect(
      automationStepDetail(undefined, { type: "step", id: "which" })
    ).toBeNull();
  });
});

describe("stepClosesBeside (one side per screen)", () => {
  it("a step selected while an object is open beside closes it", () => {
    expect(
      stepClosesBeside(
        { type: "step", id: "file-pack" },
        "?beside=playbook%3Aabc"
      )
    ).toBe(true);
  });

  it("nothing open beside, a cleared step, or another selection closes nothing", () => {
    expect(
      stepClosesBeside({ type: "step", id: "file-pack" }, "?tab=runs")
    ).toBe(false);
    expect(stepClosesBeside(null, "?beside=playbook%3Aabc")).toBe(false);
    expect(
      stepClosesBeside({ type: "playbook", id: "p" }, "?beside=playbook%3Aabc")
    ).toBe(false);
  });
});

describe("what an automation step does (founder, 14 Dec 2026: the panel drew no data)", () => {
  const detail = (id: string) =>
    automationStepDetail(PR_MOVES_ITS_CHANGE_FLOW, { type: "step", id })!;
  const fields = (id: string) => detail(id).facts.map((f) => f.field);
  const fact = (id: string, field: string) =>
    detail(id).facts.find((f) => f.field === field)?.value;

  it("every step of his automation says something beyond its head", () => {
    const steps = PR_MOVES_ITS_CHANGE_FLOW.nodes.filter(
      (n) => n.type !== "trigger"
    );
    // The automation as stored: 19 steps, 9 of which drew a head alone.
    expect(steps).toHaveLength(19);
    const silent = steps
      .map((n) => detail(n.id))
      .filter(
        (d) =>
          d.looksAt === null && d.branches.length === 0 && d.facts.length === 0
      )
      .map((d) => d.id);
    expect(silent).toEqual([]);
  });

  it("a write says what it does, on which record, and what it sets", () => {
    expect(fields("upsert")).toEqual([
      "outputType",
      "title",
      "dedupeBy",
      "properties",
    ]);
    expect(fact("upsert", "outputType")).toEqual({
      kind: "text",
      text: "Create a change",
      mono: false,
    });
    expect(fact("upsert", "dedupeBy")).toEqual({
      kind: "text",
      text: "prRef",
      mono: true,
    });
    const sets = fact("move", "properties");
    expect(sets?.kind).toBe("rows");
    expect(sets?.kind === "rows" ? sets.rows : []).toContainEqual({
      key: "changeStatus",
      label: "Change status",
      value: "{{steps.when-merged.output.value}}",
    });
    expect(fields("move")).toEqual(["outputType", "entityId", "properties"]);
    expect(fact("move", "outputType")).toMatchObject({
      text: "Update a record",
    });
  });

  it("a pick, a read and a guard say their own fields, in their order", () => {
    expect(fields("when-draft")).toEqual(["when", "ifTrue", "ifFalse"]);
    expect(fact("when-draft", "ifTrue")).toMatchObject({ text: "working" });
    expect(fields("find")).toEqual(["profileSlug", "filter", "limit"]);
    expect(fact("find", "limit")).toMatchObject({ text: "1" });
    const requires = fact("open-change", "checks");
    expect(requires?.kind === "list" ? requires.items : []).toEqual([
      "No change at this head commit (an older push, a fork, or a pull request this flow never saw): nothing moves.",
      "The change is a draft, merged or closed: a verdict does not move it.",
    ]);
  });

  it("what the head and the branch fields already say is not said twice", () => {
    // What starts the flow is no step: the frame never selects it.
    const steps = PR_MOVES_ITS_CHANGE_FLOW.nodes.filter(
      (n) => n.type !== "trigger"
    );
    expect(steps).toHaveLength(19);
    for (const n of steps) {
      const said = fields(n.id);
      for (const elsewhere of ["label", "expression", "cases", "config"]) {
        expect(said, n.id).not.toContain(elsewhere);
      }
    }
  });

  // One sample per node kind of the flow's own type: a kind added to
  // `AutomationNode` does not compile here until it has one.
  const SAMPLES: Record<
    Exclude<AutomationNode["type"], "trigger">,
    Record<string, unknown>
  > = {
    command: {
      commandId: "intelligence_execute",
      commandTitle: "Summarise the thread",
      inputMapping: { thread: "{{trigger.payload.id}}" },
    },
    condition: { label: "It merged", expression: "a == b" },
    delay: { duration: "5m" },
    output: {
      label: "Tell me",
      outputType: "notification",
      config: { message: "Done" },
    },
    loop: {
      label: "Each",
      iteratorExpression: "{{steps.find.output.entities}}",
      itemVariable: "item",
    },
    transform: { label: "Shape", expression: "{{a}}" },
    fetch: {
      label: "Call",
      method: "POST",
      url: "https://example.com/hook",
      headers: {},
      body: "{}",
    },
    query: { label: "Find", profileSlug: "task", filter: "{}", limit: 5 },
    messages_query: { label: "Messages", limit: 20 },
    runs_query: { label: "Runs", status: "failed" },
    proposals_query: { label: "Requests", status: "pending" },
    switch: {
      label: "Which",
      expression: "{{x}}",
      cases: [{ value: "a", label: "A" }],
    },
    skill: {
      label: "Skill",
      skillId: "s-1",
      skillTitle: "Write a recap",
      inputMapping: {},
    },
    capability: {
      verbId: "ai.generate",
      inputMapping: { prompt: "Say hello" },
    },
    sub_automation: {
      label: "Then",
      automationId: "a-1",
      automationName: "Notify",
      payloadMapping: {},
    },
    playbook_run: {
      label: "Run",
      playbookId: "p-1",
      playbookName: "Fix a finding",
      mode: "propose",
    },
    entity_read: { entityId: "{{trigger.payload.id}}" },
    related_entities: {
      entityId: "{{trigger.payload.id}}",
      direction: "outbound",
    },
    compute: { operation: "add", left: 1, right: 2 },
    select: { when: "{{x}}", ifTrue: "a", ifFalse: "b" },
    claim: { namespace: "pr", key: "{{trigger.payload.id}}" },
    guard: {
      checks: [{ path: "a.b", exists: true, message: "It must exist." }],
    },
  };

  it("every node kind draws at least one field beyond its head", () => {
    const kinds = Object.keys(SAMPLES) as Array<keyof typeof SAMPLES>;
    expect(kinds.length).toBeGreaterThanOrEqual(22);
    for (const type of kinds) {
      const d = automationStepDetail(
        { nodes: [{ id: "n", type, data: SAMPLES[type] }] },
        { type: "step", id: "n" }
      )!;
      const drawn = (d.looksAt ? 1 : 0) + d.branches.length + d.facts.length;
      expect(drawn, type).toBeGreaterThan(0);
    }
  });

  it("a step that runs a process or an automation is a door to it; a name alone is words", () => {
    expect(automationStepFacts("playbook_run", SAMPLES.playbook_run)).toEqual([
      {
        field: "playbookId",
        value: {
          kind: "door",
          object: "playbook",
          id: "p-1",
          name: "Fix a finding",
        },
      },
      { field: "mode", value: { kind: "text", text: "propose", mono: true } },
    ]);
    expect(
      automationStepFacts("sub_automation", SAMPLES.sub_automation)[0]
    ).toEqual({
      field: "automationId",
      value: { kind: "door", object: "automation", id: "a-1", name: "Notify" },
    });
    expect(
      automationStepFacts("playbook_run", { playbookName: "Fix a finding" })
    ).toEqual([
      {
        field: "playbookId",
        value: { kind: "text", text: "Fix a finding", mono: false },
      },
    ]);
  });

  it("a kind this page does not know still shows its data, labelled by its keys", () => {
    const facts = automationStepFacts("teleport", {
      label: "Beam it",
      destination: "Mars base",
      retries: 3,
      crew: ["Ada", "Lin"],
      plan: { legs: [{ from: "a", to: "b" }] },
    });
    expect(facts.map((f) => f.field)).toEqual([
      "destination",
      "retries",
      "crew",
      "plan",
    ]);
    expect(facts[0]!.value).toEqual({
      kind: "text",
      text: "Mars base",
      mono: false,
    });
    expect(facts[2]!.value).toEqual({ kind: "list", items: ["Ada", "Lin"] });
    const plan = facts[3]!.value;
    expect(plan.kind === "text" ? JSON.parse(plan.text) : null).toEqual({
      legs: [{ from: "a", to: "b" }],
    });
  });

  it("a field that holds nothing is not drawn", () => {
    expect(
      automationStepFacts("query", {
        profileSlug: "task",
        filter: "  ",
        orderBy: null,
        scope: undefined,
        relationTypes: [],
        inputMapping: {},
      }).map((f) => f.field)
    ).toEqual(["profileSlug"]);
  });

  it("a yes/no, and a count of tokens, is a setting whatever its field is called", () => {
    expect(
      automationStepFacts("capability", { maxTokens: 2000, useToken: true })
    ).toEqual([
      { field: "maxTokens", value: { kind: "text", text: "2000", mono: true } },
      { field: "useToken", value: { kind: "text", text: "true", mono: true } },
    ]);
  });

  describe("a secret is named, never drawn", () => {
    const SECRETS = [
      "Bearer live-abc123def456ghi789",
      "hunter2-password",
      "sk-live-0123456789abcdefghij",
      "s3cr3t-in-the-url",
      "ghp_0123456789abcdefghijABCDEFGHIJ",
      "conn-row-id-42",
      "nested-token-value",
      "basic-in-list-value-000000",
    ];
    const NODES = [
      {
        id: "call",
        type: "fetch",
        data: {
          label: "Call the API",
          method: "POST",
          url: "https://user:hunter2-password@api.example.com/v1/items?page=2&access_token=s3cr3t-in-the-url",
          headers: {
            Authorization: "Bearer live-abc123def456ghi789",
            "X-Trace": "plain-header-value",
          },
          body: '{"ok":true}',
        },
      },
      {
        id: "cap",
        type: "capability",
        data: {
          verbId: "http.post",
          connectionId: "conn-row-id-42",
          credentialRef: { provider: "github", id: "conn-row-id-42" },
          inputMapping: {
            apiKey: "sk-live-0123456789abcdefghij",
            note: "ghp_0123456789abcdefghijABCDEFGHIJ",
            repo: "Synap-core/backend",
          },
        },
      },
      {
        id: "odd",
        type: "teleport",
        data: {
          plan: { legs: [{ to: "b", token: "nested-token-value" }] },
          keys: ["Basic basic-in-list-value-000000", "fine"],
        },
      },
    ];
    const drawn = (id: string) =>
      automationStepDetail({ nodes: NODES }, { type: "step", id })!;

    it("no secret value reaches what the panel draws", () => {
      const all = JSON.stringify(NODES.map((n) => drawn(n.id)));
      // The scan can see what it hunts: every secret IS in the stored nodes.
      const stored = JSON.stringify(NODES);
      for (const secret of SECRETS) expect(stored, secret).toContain(secret);
      for (const secret of SECRETS) expect(all, secret).not.toContain(secret);
      // Non-vacuous: what is not a secret IS drawn from the same nodes.
      for (const plain of [
        "Synap-core/backend",
        "page=2",
        '{\\"ok\\":true}',
        "fine",
      ]) {
        expect(all, plain).toContain(plain);
      }
    });

    it("its field is still named: set, not shown", () => {
      const headers = drawn("call").facts.find((f) => f.field === "headers")!;
      // Every header's value is hidden, a plain-looking one too.
      expect(headers.value).toEqual({
        kind: "rows",
        rows: [
          { key: "Authorization", label: "Authorization", value: null },
          { key: "X-Trace", label: "X-Trace", value: null },
        ],
      });
      const cap = drawn("cap").facts;
      expect(cap.find((f) => f.field === "connectionId")?.value).toEqual({
        kind: "hidden",
      });
      expect(cap.find((f) => f.field === "credentialRef")?.value).toEqual({
        kind: "hidden",
      });
      const inputs = cap.find((f) => f.field === "inputMapping")!.value;
      expect(inputs.kind === "rows" ? inputs.rows : []).toEqual([
        { key: "apiKey", label: humanizeToken("apiKey"), value: null },
        { key: "note", label: "Note", value: null },
        { key: "repo", label: "Repo", value: "Synap-core/backend" },
      ]);
      expect(drawn("call").facts.find((f) => f.field === "url")?.value).toEqual(
        {
          kind: "text",
          text: `https://${HIDDEN_MARK}@api.example.com/v1/items?page=2&access_token=${HIDDEN_MARK}`,
          mono: true,
        }
      );
    });
  });
});

/**
 * Every shape a node can hold a credential in, each masked whatever its field
 * is called. All values are made up. Each row is red with the masking of
 * backend #1919 (by field name, five value prefixes, a URL's sign-in part and
 * query under `url` only): the negative control of this table.
 */
describe("a secret is never drawn, whatever shape or field holds it", () => {
  const JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJlLXBhcnQ";
  const GOOGLE = "AIzaSyFAKEfakeFAKEfake0123456789abcde";
  const GITHUB = "ghp_FAKEfakeFAKEfakeFAKEfake0123";
  const SK = "sk-fake-0123456789abcdefghij";
  const SLACK = "xoxb-0000000000-fakefakefake";
  type Shape = [
    name: string,
    type: string,
    data: Record<string, unknown>,
    secrets: string[],
    plain: string[],
  ];
  const SHAPES: Shape[] = [
    [
      "(a) a token in a URL path: a Slack incoming webhook",
      "fetch",
      { url: "https://hooks.slack.com/services/T0/B0/XXXX" },
      ["T0/B0/XXXX", "XXXX"],
      ["hooks.slack.com/services/"],
    ],
    [
      "(a) a token in a URL path: a Telegram bot",
      "fetch",
      {
        url: "https://api.telegram.org/bot123456:AAHfakeTelegramTokenabcDEF123/sendMessage",
      },
      ["123456:AAH", "AAHfakeTelegramTokenabcDEF123"],
      ["api.telegram.org", "sendMessage"],
    ],
    [
      "(a) a token in a URL path: a Discord webhook",
      "fetch",
      {
        url: "https://discord.com/api/webhooks/112233445566778899/abcDEFdiscordTail_42",
      },
      ["112233445566778899", "abcDEFdiscordTail_42"],
      ["discord.com/api/webhooks/"],
    ],
    [
      "(a) a token in a URL path: a long generated segment",
      "fetch",
      {
        url: "https://api.example.com/v1/run/9f8e7d6c5b4a39281706f5e4d3c2b1a0/start",
      },
      ["9f8e7d6c5b4a39281706f5e4d3c2b1a0"],
      ["api.example.com/v1/run/", "/start"],
    ],
    [
      "(b) a fetch body that is a JSON string",
      "fetch",
      { body: '{"api_key":"abc-short","name":"Ada Lovelace"}' },
      ["abc-short"],
      ["Ada Lovelace"],
    ],
    [
      "(b) a JSON string body, nested, a number included",
      "fetch",
      {
        body: '{"auth":{"pin":4821337,"password":"pw-nested-1"},"city":"Paris"}',
      },
      ["4821337", "pw-nested-1"],
      ["Paris"],
    ],
    [
      "(b) a JSON-like body a template keeps from parsing",
      "fetch",
      { body: '{"token": "tmpl-tok-1", "id": {{trigger.id}}}' },
      ["tmpl-tok-1"],
      ["trigger.id"],
    ],
    [
      "(b) a form-encoded body",
      "fetch",
      { body: "a=1&token=form-tok-123&grant_type=refresh" },
      ["form-tok-123"],
      ["a=1", "grant_type=refresh"],
    ],
    [
      "(c) query names off the list: key, sig, code",
      "fetch",
      {
        url: `https://maps.example.com/api?key=${GOOGLE}&sig=sig-val-1&code=oauth-code-1&page=3`,
      },
      [GOOGLE, "sig-val-1", "oauth-code-1"],
      ["maps.example.com/api", "page=3"],
    ],
    [
      "(c) a signed URL",
      "fetch",
      {
        url: "https://bucket.s3.amazonaws.com/reports/file.pdf?X-Amz-Signature=deadbeef0011&X-Amz-Credential=AKIAFAKE%2F2026&Expires=1700000000",
      },
      ["deadbeef0011", "AKIAFAKE", "1700000000"],
      ["reports/file.pdf"],
    ],
    [
      "(d) an Authorization line inside a prompt",
      "command",
      {
        promptOverride: `Call the API with Authorization: Bearer ${JWT} and report the status.`,
      },
      [JWT, "eyJhbGciOiJIUzI1NiJ9"],
      ["Call the API with", "and report the status"],
    ],
    [
      "(d) a Basic credential and a bare JWT inside a body",
      "fetch",
      {
        body: `curl -H 'Authorization: Basic dXNlcjpodW50ZXIy' then send ${JWT} along`,
      },
      ["dXNlcjpodW50ZXIy", JWT],
      ["then send"],
    ],
    [
      "(d) a Bearer credential in the middle of a text",
      "teleport",
      { note: "use Bearer live-abc123def456ghi789 for this call" },
      ["live-abc123def456ghi789"],
      ["for this call"],
    ],
    [
      "(d) tokens that say what they are, with no label",
      "command",
      {
        promptOverride: `Keys: ${GOOGLE}, ${SLACK}, ${GITHUB}, ${SK}. Use them.`,
      },
      [GOOGLE, SLACK, GITHUB, SK],
      ["Use them"],
    ],
    [
      "(d) a private key block",
      "fetch",
      {
        body: "-----BEGIN RSA PRIVATE KEY-----\nMIIEfakePrivateKeyBody0123\n-----END RSA PRIVATE KEY-----\nthen sign",
      },
      ["MIIEfakePrivateKeyBody0123"],
      ["then sign"],
    ],
    [
      "(e) a URL under a field not called url",
      "capability",
      {
        verbId: "http.post",
        inputMapping: {
          endpoint:
            "https://svc:pw-in-endpoint@host.example/x?access_token=tok-in-endpoint",
          repo: "Synap-core/backend",
        },
      },
      ["pw-in-endpoint", "tok-in-endpoint"],
      ["host.example/x", "Synap-core/backend"],
    ],
    [
      "(e) a URL inside a text",
      "command",
      {
        promptOverride:
          "Post to https://hooks.slack.com/services/T0AAA/B0BBB/XXXXtail when done",
      },
      ["T0AAA", "B0BBB", "XXXXtail"],
      ["Post to", "when done"],
    ],
    [
      "(e) a connection string",
      "teleport",
      { databaseUrl: "postgres://app:dsn-pass-77@db.internal:5432/app" },
      ["dsn-pass-77"],
      ["db.internal:5432/app"],
    ],
    [
      "(f) a number under a field named after a secret",
      "capability",
      {
        verbId: "http.post",
        otp: 991177,
        inputMapping: { pin: 482193, password: 12345678, retries: 3 },
      },
      ["991177", "482193", "12345678"],
      ["Retries"],
    ],
    [
      "a webhook write: its URL, its headers, its secret",
      "output",
      {
        outputType: "webhook",
        config: {
          url: "https://example.com/in?secret=whsec-q-1",
          headers: { "X-Signature": "hdr-sig-1" },
          secret: "conf-secret-1",
          body: { event: "created" },
        },
      },
      ["whsec-q-1", "hdr-sig-1", "conf-secret-1"],
      ["example.com/in", "created"],
    ],
    [
      "a cookie, as a field and as a line of a text",
      "fetch",
      {
        cookie: "sid=cookie-field-1",
        body: "GET /me\nCookie: sid=cookie-in-text-1; theme=dark\nAccept: json",
      },
      ["cookie-field-1", "cookie-in-text-1"],
      ["GET /me", "Accept: json"],
    ],
    [
      "a signing secret inside a group",
      "teleport",
      { webhook: { signingSecret: "sign-sec-1", path: "/incoming" } },
      ["sign-sec-1"],
      ["/incoming"],
    ],
    [
      "a key in a mapping, a body or a query is a credential",
      "capability",
      {
        verbId: "maps.geocode",
        inputMapping: { key: "map-key-1", q: "Paris" },
      },
      ["map-key-1"],
      ["Paris"],
    ],
    [
      "the step's name, what it looks at and its branches",
      "switch",
      {
        label: `Deploy with ${GITHUB}`,
        expression: `{{trigger.key}} == "${SK}"`,
        cases: [
          { value: SLACK, label: "Bearer case-abc123def456ghi789" },
          { value: "open", label: "Open" },
        ],
      },
      [GITHUB, SK, SLACK, "case-abc123def456ghi789"],
      ["Deploy with", "trigger.key", "Open"],
    ],
    [
      "a long generated value under a harmless name",
      "teleport",
      { note: "9f8e7d6c5b4a39281706f5e4d3c2b1a09f8e7d6c", city: "Paris" },
      ["9f8e7d6c5b4a39281706f5e4d3c2b1a09f8e7d6c"],
      ["Paris"],
    ],
    [
      "a flag that names a credential, and what it is given",
      "teleport",
      {
        args: [
          "--region",
          "eu",
          "--token",
          "tok-after-flag-1",
          "--password=pw-flag-eq-1",
        ],
      },
      ["tok-after-flag-1", "pw-flag-eq-1"],
      ["--region", "eu"],
    ],
    [
      "a guard's sentence",
      "guard",
      { checks: [{ path: "a", message: `Token ${SK} is missing` }] },
      [SK],
      ["is missing"],
    ],
  ];

  it.each(SHAPES)("%s", (_name, type, data, secrets, plain) => {
    const nodes = [{ id: "n", type, data }];
    const all = JSON.stringify(
      automationStepDetail({ nodes }, { type: "step", id: "n" })
    );
    // The scan can see what it hunts: every secret IS in the stored node.
    const stored = JSON.stringify(nodes);
    for (const secret of secrets) expect(stored, secret).toContain(secret);
    for (const secret of secrets) expect(all, secret).not.toContain(secret);
    // Not "hide everything": what is no secret in the same node is drawn.
    for (const said of plain) expect(all, said).toContain(said);
  });

  it("a number under a secret's name is set, not shown; a count of tokens is drawn", () => {
    expect(
      automationStepFacts("capability", { pin: 4821, maxTokens: 2000 })
    ).toEqual([
      { field: "pin", value: { kind: "hidden" } },
      { field: "maxTokens", value: { kind: "text", text: "2000", mono: true } },
    ]);
  });

  it("what holds no secret is drawn as stored", () => {
    const HARMLESS = {
      note: "Summarise the ticket with a basic understanding of the customer and list next steps.",
      entityId: "0b9d5c1e-6a3f-4e2b-9c7d-1f2e3a4b5c6d",
      outputKey: "pull-request",
      slug: "ship-a-change-deployed",
      at: "2026-12-14T09:19:14.592Z",
      owner: "ada@example.com",
      file: "packages/jobs/src/workers/steps/fetch.ts",
      link: "https://api.example.com/items/{{trigger.id}}/notes?page=2&limit=50",
      // A claim's own name (`key` beside `namespace`), not a credential.
      key: "invoice:{{trigger.id}}",
      mapping: "{{steps.fetch_1.body.items}}",
      model: "claude-sonnet-4-5-20250929",
      body: '{"ok":true,"items":[1,2]}',
      form: "a=1&b=two",
    };
    const facts = automationStepFacts("teleport", HARMLESS);
    expect(
      Object.fromEntries(
        facts.map((f) => [
          f.field,
          f.value.kind === "text" ? f.value.text : f.value,
        ])
      )
    ).toEqual(HARMLESS);
    expect(JSON.stringify(facts)).not.toContain(HIDDEN_MARK);
  });
});

describe("editing a process step (the mockup's states 3 and 4)", () => {
  const STORED = [
    {
      key: "read-marks",
      name: "Read the marks",
      category: "started",
      goal: "Load the skill.",
      tools: ["load_skill"],
    },
    {
      key: "file-pack",
      name: "File one pack",
      category: "started",
      goal: "One call with every justified item.",
      tier: "standard",
      tools: ["pod_hygiene.propose_pack"],
      expectedOutputs: [
        { kind: "proposal", label: "Cleanup pack", optional: true },
      ],
      somethingThisPageDoesNotKnow: { kept: true },
    },
    { key: "report", name: "Report", category: "started" },
  ];
  const SOURCE = { stages: STORED, version: 7 };

  it("sends the WHOLE stored list with this one stage's name and instruction changed", () => {
    const input = stepEditInput("pb-1", SOURCE, "file-pack", {
      name: "  File the pack ",
      goal: " One call. Never twice.\n",
    })!;
    expect(input.id).toBe("pb-1");
    expect(input.expectedVersion).toBe(7);
    expect(input.stages).toHaveLength(3);
    // Every other stage is the stored object, untouched.
    expect(input.stages[0]).toBe(STORED[0]);
    expect(input.stages[2]).toBe(STORED[2]);
    // The edited one keeps every field it had, the unknown one too.
    expect(input.stages[1]).toEqual({
      ...STORED[1],
      name: "File the pack",
      goal: "One call. Never twice.",
    });
    // The stored list itself is not written to.
    expect(STORED[1]!.name).toBe("File one pack");
  });

  it("an emptied instruction removes the key; a step the list no longer holds is no input", () => {
    const input = stepEditInput("pb-1", SOURCE, "file-pack", {
      name: "File one pack",
      goal: "   ",
    })!;
    expect("goal" in input.stages[1]!).toBe(false);
    expect(input.stages[1]!.tools).toEqual(["pod_hygiene.propose_pack"]);
    expect(
      stepEditInput("pb-1", SOURCE, "gone", { name: "x", goal: "" })
    ).toBeNull();
  });

  it("a save stands on a whole read: stages and the version, or it is not ready", () => {
    expect(
      stepEditSourceOf({ data: { stages: STORED, version: 7 }, isError: false })
    ).toEqual({ state: "ready", stages: STORED, version: 7 });
    expect(stepEditSourceOf({ data: undefined, isError: false })).toEqual({
      state: "loading",
    });
    expect(stepEditSourceOf({ data: undefined, isError: true })).toEqual({
      state: "failed",
    });
    // A read with no version, or stages that are not a list of stages, is
    // never a base to write a whole list from.
    for (const data of [
      { stages: STORED },
      { stages: "nope", version: 7 },
      { stages: [..."ab"], version: 7 },
      null,
    ]) {
      expect(stepEditSourceOf({ data, isError: false }).state).toBe("failed");
    }
  });

  it("only a change with a name is worth saving", () => {
    const s = { name: "File one pack", goal: "One call." };
    expect(stepEditOf(s)).toEqual({ name: "File one pack", goal: "One call." });
    expect(stepEditOf({ name: "Report", goal: null }).goal).toBe("");
    expect(stepEditSavable(s, stepEditOf(s))).toBe(false);
    expect(
      stepEditSavable(s, { name: "File one pack ", goal: " One call." })
    ).toBe(false);
    expect(stepEditSavable(s, { name: "", goal: "Other" })).toBe(false);
    expect(stepEditSavable(s, { name: "File it", goal: "One call." })).toBe(
      true
    );
    expect(stepEditSavable(s, { name: "File one pack", goal: "" })).toBe(true);
  });

  it("reads the door's answer: applied, or sent for review (a success), never an unknown as saved", () => {
    expect(stepSaveAnswer({ status: "updated", playbook: {} })).toEqual({
      state: "saved",
    });
    expect(
      stepSaveAnswer({
        status: "proposed",
        proposalId: "prop-1",
        playbook: null,
      })
    ).toEqual({ state: "proposed", proposalId: "prop-1" });
    expect(stepSaveAnswer({ status: "proposed" }).state).toBe("failed");
    expect(stepSaveAnswer(undefined).state).toBe("failed");
  });

  it("reads the door's refusal as what it is", () => {
    const refusal = (code: string, message = "m") =>
      Object.assign(new Error(message), { data: { code } });
    expect(stepSaveFailure(refusal("CONFLICT"))).toEqual({ state: "conflict" });
    expect(stepSaveFailure(refusal("FORBIDDEN"))).toEqual({ state: "refused" });
    expect(stepSaveFailure(refusal("UNAUTHORIZED"))).toEqual({
      state: "signed-out",
    });
    expect(stepSaveFailure(refusal("BAD_REQUEST", "stage 2: name"))).toEqual({
      state: "failed",
      detail: "stage 2: name",
    });
    expect(stepSaveFailure("boom")).toEqual({ state: "failed", detail: null });
  });

  it("who may edit is who the door lets write: a writing role in the process's space", () => {
    for (const role of ["owner", "admin", "editor"]) {
      expect(mayEditProcess("ws-1", role), role).toBe(true);
    }
    for (const role of ["viewer", "guest", "", null, undefined]) {
      expect(mayEditProcess("ws-1", role), String(role)).toBe(false);
    }
    // A pod-wide process is refused by the door for everyone.
    expect(mayEditProcess(null, "owner")).toBe(false);
  });
});
