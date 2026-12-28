/**
 * Wave 7 slice 3: a pending session update is drawn ON the session, a
 * pending process update ON its steps (design fe9803a4 §2.6, §6.5; decision
 * D1: matched by KEY). Rendered through the real page (`ProposalReview`),
 * the session and the process read as the viewer reads them
 * (`focusSessions.get`, `playbooks.get`), each answer driven here:
 *
 *   - a step move, outputs added / renamed / marked done / withdrawn, a
 *     criterion rewritten, added, dropped, the rest folded in place;
 *   - a process step rewritten, added, removed, the rest folded;
 *   - F7: a viewer who may not read the session or the process sees only
 *     what the request sets, with one line saying why;
 *   - a failed read says so, with Try again;
 *   - decided: the page draws what the request set, and an approved entity
 *     still folds its change under the live entity ("What changed").
 *
 * Fixtures are `proposals.get`'s wire shape (`before`, `review.changes` as
 * `routers/proposals/changes.ts` builds them), names invented.
 */
import { createElement } from "react";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("../../(admin)/components/side-nav-role", () => ({
  useConsoleRole: () => "admin",
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/proposal",
  useRouter: () => ({ replace() {}, push() {} }),
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("next/dynamic", async () => {
  const { default: MarkdownView } =
    await import("../../_lib/object/content/markdown-view");
  return { default: () => MarkdownView };
});

/* The entity body's sections that read on their own (the approved fold). */
vi.mock("../../_lib/object/views/work-section", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../_lib/object/views/work-section")
  >()),
  WorkSection: () => null,
}));
vi.mock("../../_lib/object/views/rules-around-section", () => ({
  RulesAroundSection: () => null,
}));
vi.mock("../../_lib/object/surfaces-section", () => ({
  SurfacesSection: () => null,
}));
vi.mock("../../_lib/object/connected-objects", () => ({
  ConnectedObjects: () => null,
}));
// The members section reads `relations.members`: not this suite's subject.
vi.mock("../../_lib/object/members-section", () => ({
  MembersSection: () => null,
}));
vi.mock("../../_lib/object/content/rendered-object", () => ({
  RenderedObject: (props: { subject: { slot: string }; fallback: unknown }) =>
    createElement(
      "div",
      { "data-rendered-object": props.subject.slot },
      props.fallback as never
    ),
}));

type Read = { data?: unknown; isLoading?: boolean; error?: unknown };

const { state, presses, reads, ids } = vi.hoisted(() => ({
  state: {
    proposal: null as unknown,
    /** What `focusSessions.get` answers. */
    session: { data: undefined } as Read,
    /** What `playbooks.get` answers. */
    playbook: { data: undefined } as Read,
    entity: { data: undefined } as Read,
  },
  presses: new Map<string, () => void>(),
  /** Which reads the page made, and the refetches it asked for. */
  reads: { session: 0, playbook: 0, refetch: 0 },
  ids: {
    PROPOSAL: "11111111-1111-4111-8111-111111111111",
    SESSION: "2224a34e-2e05-4b09-9e13-adb611258a81",
    PLAYBOOK: "33333333-3333-4333-8333-333333333333",
    TASK: "77777777-7777-4777-8777-777777777777",
    AGENT: "55555555-5555-4555-8555-555555555555",
  },
}));

vi.mock("@heroui/react", async (importOriginal) => {
  const real = await importOriginal<typeof import("@heroui/react")>();
  const Button = (props: Record<string, unknown>) => {
    const key =
      (props["data-verb"] as string | undefined) ??
      (typeof props.children === "string" ? props.children : undefined);
    if (key && typeof props.onPress === "function") {
      presses.set(key, props.onPress as () => void);
    }
    return createElement(real.Button, props as never);
  };
  return { ...real, Button, addToast: () => "", closeToast() {} };
});

const answer = (read: Read) => ({
  data: read.data,
  isLoading: read.isLoading ?? false,
  error: read.error ?? null,
  refetch() {
    reads.refetch += 1;
  },
});

vi.mock("../../../lib/trpc", async () => ({
  trpc: {
    presence: (
      await import("../../_lib/presence/__tests__/trpc-double")
    ).presenceTrpcDouble(),
    useUtils: () => ({
      proposals: { invalidate() {}, get: { getData: () => undefined } },
      signals: { invalidate() {} },
    }),
    surfaces: { context: { useQuery: () => ({ data: { brand: null } }) } },
    useQueries: () => [],
    proposals: {
      get: {
        useQuery: () => ({
          data: state.proposal,
          isLoading: false,
          error: null,
          refetch() {},
        }),
      },
      source: {
        useQuery: () => ({
          data: {
            targets: [{ kind: "agent", id: ids.AGENT, label: "Claude-code" }],
          },
        }),
      },
      approve: {
        useMutation: () => ({
          mutate() {},
          mutateAsync: async () => ({}),
          isPending: false,
        }),
      },
      reject: { useMutation: () => ({ mutate() {}, isPending: false }) },
      revert: {
        useMutation: () => ({
          mutateAsync: async () => ({ success: true }),
          isPending: false,
        }),
      },
      reopen: {
        useMutation: () => ({
          mutateAsync: async () => ({}),
          isPending: false,
        }),
      },
      revise: { useMutation: () => ({ mutate() {}, isPending: false }) },
      offers: {
        useQuery: () => ({
          data: undefined,
          isLoading: false,
          error: null,
          refetch() {},
        }),
      },
      approvalProgress: {
        useQuery: () => ({
          data: null,
          isError: false,
          isFetching: false,
          refetch() {},
        }),
      },
    },
    focusSessions: {
      get: {
        useQuery: () => {
          reads.session += 1;
          return answer(state.session);
        },
      },
    },
    playbooks: {
      get: {
        useQuery: () => {
          reads.playbook += 1;
          return answer(state.playbook);
        },
      },
    },
    profiles: { get: { useQuery: () => ({ data: undefined }) } },
    entities: { get: { useQuery: () => answer(state.entity) } },
    lifecycle: {
      statusOf: {
        useQuery: () => ({ data: undefined, isLoading: false, error: null }),
      },
    },
    documents: {
      get: {
        useQuery: () => ({ data: undefined, isLoading: false, error: null }),
      },
    },
    signals: {
      needsYou: {
        useQuery: () => ({
          data: {
            rows: { needs_you: [] },
            context: { timelineItems: 4, sessions: {}, rows: {} },
          },
          isError: false,
          refetch() {},
        }),
      },
      list: {
        useQuery: () => ({
          data: { signals: [] },
          isLoading: false,
          error: null,
        }),
      },
    },
    workspaces: { get: { useQuery: () => ({ data: undefined }) } },
    governanceRules: {
      actionModes: { useQuery: () => ({ data: undefined }) },
      create: { useMutation: () => ({ mutate() {}, isPending: false }) },
      setActionMode: { useMutation: () => ({ mutate() {}, isPending: false }) },
    },
  },
}));

import { ProposalReview } from "./ProposalReview";

const render = () =>
  renderToStaticMarkup(
    <ProposalReview proposalId={ids.PROPOSAL} identity="Grace Hopper" details />
  );

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

/** The `<li>` carrying `attr="key"`, up to its close (rows do not nest). */
function rowOf(html: string, attr: string, key: string): string {
  const at = html.indexOf(`${attr}="${key}"`);
  if (at < 0) return "";
  const start = html.lastIndexOf("<li", at);
  return html.slice(start, html.indexOf("</li>", at) + 5);
}
const markOf = (row: string) => row.match(/data-layer-mark="(\w+)"/)?.[1];
/** The rows folded as unchanged. */
const foldsOf = (html: string) =>
  [...html.matchAll(/<details data-unchanged-fold[\s\S]*?<\/details>/g)].map(
    (m) => m[0]
  );

// ── A session update ────────────────────────────────────────────────────────

const C = (key: string, statement: string) => ({
  key,
  statement,
  check: { kind: "judge" },
});

/** The session as it is now: what `focusSessions.get` answers. */
const SESSION_NOW = {
  id: ids.SESSION,
  title: "Ship the pricing page",
  currentStage: "build",
  stages: [
    { key: "build", name: "Build the page" },
    { key: "review", name: "Review with the team" },
  ],
  criteria: [
    { key: "live", statement: "Page live on staging", required: true },
    { key: "prices", statement: "Prices match the sheet", required: true },
    { key: "shots", statement: "Screenshots attached", required: true },
  ],
  evaluations: [{ criterionKey: "live", verdict: "pass" }],
  expectedOutputs: [
    { key: "pr", label: "PR backend#1450" },
    { key: "draft", label: "Draft screenshots" },
    { key: "page", label: "Pricing page" },
    { key: "notes", label: "Notes" },
    { key: "memo", label: "Memo" },
  ],
};

function sessionUpdate(status = "pending", retireReason?: string) {
  const before = {
    criteria: [
      C("live", "Page live on staging"),
      C("prices", "Prices match the sheet"),
      C("shots", "Screenshots attached"),
    ],
    expectedOutputs: SESSION_NOW.expectedOutputs,
  };
  const payload = {
    id: ids.SESSION,
    currentStage: "review",
    completeOutput: "pr",
    retireOutput: "draft",
    ...(retireReason ? { retireReason } : {}),
    criteria: [
      C("live", "Page live on staging"),
      C("prices", "Prices match the memo"),
      C("fr", "A French version exists"),
    ],
    expectedOutputs: [
      { key: "page", label: "Pricing page live" },
      // Same LABEL as an output the session has, another KEY: a new one.
      { key: "notes-2", label: "Notes", kind: "document" },
    ],
  };
  return {
    id: ids.PROPOSAL,
    workspaceId: null,
    targetType: "focus_session",
    targetId: ids.SESSION,
    targetName: "Ship the pricing page",
    proposalType: "update",
    status,
    agentUserId: ids.AGENT,
    governanceReason: null,
    createdAt: new Date(Date.now() - 3_600_000),
    reviewedAt: status === "pending" ? null : new Date(Date.now() - 60_000),
    authorName: "Claude-code",
    agentActorName: "Claude-code",
    approverName: status === "pending" ? null : "Grace Hopper",
    principal: { kind: "delegated", name: "Grace Hopper" },
    revertable: false,
    ...(status === "pending" ? { before } : {}),
    sessionStage: { key: "review", label: "Review with the team" },
    sessionOutputs: [
      { key: "pr", label: "PR backend#1450" },
      { key: "draft", label: "Draft screenshots" },
    ],
    data: { data: payload, changeType: "update", targetType: "focus_session" },
    request: {
      targetType: "focus_session",
      targetId: ids.SESSION,
      changeType: "update",
      data: payload,
    },
    review: {
      changes: [
        {
          path: "criteria",
          label: "Criteria",
          operation: "update",
          after: payload.criteria,
        },
        {
          path: "expectedOutputs",
          label: "ExpectedOutputs",
          operation: "update",
          after: payload.expectedOutputs,
        },
        {
          path: "currentStage",
          label: "CurrentStage",
          operation: "update",
          after: "review",
        },
      ],
    },
  };
}

// ── A process update ────────────────────────────────────────────────────────

const STAGES_NOW = [
  { key: "scope", name: "Scope the repo", goal: "Read the landing rule." },
  {
    key: "classify",
    name: "Classify with evidence",
    goal: "Run the classifier.",
  },
  { key: "ship", name: "Ship the cleanup", goal: "Open the pull request." },
];

function playbookUpdate(status = "pending") {
  const stages = [
    {
      key: "scope",
      name: "Scope the repo",
      goal: "Read the landing rule. Start from the finding.",
      tools: ["synap_ask"],
    },
    {
      key: "classify",
      name: "Classify with evidence",
      goal: "Run the classifier.",
    },
    { key: "verify", name: "Verify on the devbox", goal: "Gate the branch." },
  ];
  const payload = { description: "Clean every branch.", stages };
  return {
    id: ids.PROPOSAL,
    workspaceId: null,
    targetType: "playbook",
    targetId: ids.PLAYBOOK,
    targetName: "Repo cleanup",
    proposalType: "update",
    status,
    agentUserId: ids.AGENT,
    governanceReason: null,
    createdAt: new Date(Date.now() - 3_600_000),
    authorName: "Claude-code",
    agentActorName: "Claude-code",
    principal: { kind: "delegated", name: "Grace Hopper" },
    revertable: false,
    data: { data: payload, changeType: "update", targetType: "playbook" },
    request: {
      targetType: "playbook",
      targetId: ids.PLAYBOOK,
      changeType: "update",
      data: payload,
    },
    review: {
      changes: [
        {
          path: "description",
          label: "Description",
          operation: "update",
          before: "Clean the branches.",
          after: "Clean every branch.",
        },
        ...stages.map((s) => ({
          path: `stages.${s.key}`,
          label: s.name,
          operation: "update",
          before: STAGES_NOW.find((n) => n.key === s.key)?.goal,
          after: s.goal,
        })),
      ],
    },
  };
}

beforeEach(() => {
  presses.clear();
  reads.session = 0;
  reads.playbook = 0;
  reads.refetch = 0;
  state.session = { data: SESSION_NOW };
  state.playbook = {
    data: { id: ids.PLAYBOOK, name: "Repo cleanup", stages: STAGES_NOW },
  };
  state.entity = { data: undefined };
});

describe("a pending session update is drawn on the session", () => {
  it("in the proposed frame, the step moving from the one it is on", () => {
    state.proposal = sessionUpdate();
    const html = render();
    expect(reads.session).toBeGreaterThan(0);
    expect(html).toContain('data-proposed-session="session"');
    const frame = html.slice(html.indexOf('data-proposed-frame="proposed"'));
    expect(frame).toContain("data-session-layer");
    const step = html.slice(
      html.indexOf("data-session-step"),
      html.indexOf("</div>", html.indexOf("data-session-step"))
    );
    // From the step the session is on, by its name, to the one it moves to.
    expect(text(step)).toMatch(/Build the page .*Review with the team/);
    expect(step).toMatch(/<del[^>]*>.*Build the page/);
    expect(step).toMatch(/<ins[^>]*>.*Review with the team/);
  });

  it("outputs matched by KEY: renamed, added, marked done, withdrawn; the rest folded", () => {
    state.proposal = sessionUpdate();
    const html = render();
    const page = rowOf(html, "data-session-output", "page");
    expect(markOf(page)).toBe("change");
    expect(page).toMatch(/<ins[^>]*>.*Pricing page live/);
    expect(page).toMatch(/<del data-layer-before[^>]*>.*Pricing page</);
    // Same label as "notes", another key: a new output, never "notes" renamed.
    expect(markOf(rowOf(html, "data-session-output", "notes-2"))).toBe("add");
    expect(markOf(rowOf(html, "data-session-output", "notes"))).toBe("same");
    const pr = rowOf(html, "data-session-output", "pr");
    expect(pr).toContain('data-output-act="complete"');
    const draft = rowOf(html, "data-session-output", "draft");
    expect(draft).toContain('data-output-act="withdraw"');
    expect(draft).toMatch(/<del[^>]*>.*Draft screenshots/);
    // What it leaves as it is: in place, folded, never dropped.
    const folded = foldsOf(html).join("");
    expect(folded).toContain('data-session-output="notes"');
    expect(folded).toContain('data-session-output="memo"');
    expect(folded).not.toContain('data-session-output="page"');
  });

  it("what counts as done: rewritten with the old struck, added, dropped, kept folded", () => {
    state.proposal = sessionUpdate();
    const html = render();
    const prices = rowOf(html, "data-session-criterion", "prices");
    expect(markOf(prices)).toBe("change");
    expect(prices).toMatch(/<ins[^>]*>.*Prices match the memo/);
    expect(prices).toMatch(
      /<del data-layer-before[^>]*>.*Prices match the sheet/
    );
    expect(markOf(rowOf(html, "data-session-criterion", "fr"))).toBe("add");
    const shots = rowOf(html, "data-session-criterion", "shots");
    expect(markOf(shots)).toBe("remove");
    expect(shots).toMatch(/<del[^>]*>.*Screenshots attached/);
    // Kept as it was: folded, with its verdict now.
    const live = rowOf(html, "data-session-criterion", "live");
    expect(markOf(live)).toBe("same");
    expect(foldsOf(html).join("")).toContain('data-session-criterion="live"');
    // Never the payload's machine words.
    expect(text(html)).not.toMatch(/ExpectedOutputs|CurrentStage|"key"/);
    // The corner counts the changes: step, 2 criteria + 1 dropped, 4 outputs.
    expect(text(html)).toContain("Proposed · 8 changes");
  });

  it("a withdrawal says why, in the agent's words, drawn as plain text", () => {
    const why = "Superseded by the video <img src=x onerror=alert(1)>";
    state.proposal = sessionUpdate("pending", why);
    const html = render();
    const reason = html.slice(html.indexOf("data-withdraw-reason"));
    expect(text(reason)).toContain("Why");
    expect(text(reason)).toContain("Superseded by the video");
    // Escaped text, never markup.
    expect(html).not.toContain("<img src=x");
    // Absent when the agent gave none: no empty line.
    state.proposal = sessionUpdate();
    expect(render()).not.toContain("data-withdraw-reason");
    // Still said where the session cannot be read.
    state.session = { error: { data: { code: "NOT_FOUND" } } };
    state.proposal = sessionUpdate("pending", "Superseded by the video");
    expect(render()).toContain("data-withdraw-reason");
  });

  it("F7: a viewer who may not read the session sees only what the request sets, and why", () => {
    state.session = { error: { data: { code: "NOT_FOUND" } } };
    // The pod resolves no `before` and no names for such a viewer either.
    state.proposal = {
      ...sessionUpdate(),
      before: undefined,
      sessionStage: undefined,
      sessionOutputs: undefined,
    };
    const html = render();
    expect(html).toContain('data-proposed-session="hidden"');
    expect(html).toContain("data-layer-floor");
    expect(text(html)).toContain("You can’t open this");
    // What the request sets, and nothing of the session as it is.
    expect(html).toContain("data-session-update");
    expect(html).not.toContain("data-session-layer");
    expect(text(html)).not.toContain("Memo");
  });

  it("a failed read says so, with Try again, and still shows what it sets", () => {
    state.session = { error: { data: { code: "INTERNAL_SERVER_ERROR" } } };
    state.proposal = sessionUpdate();
    const html = render();
    expect(html).toContain('data-proposed-session="failed"');
    expect(html).toContain("data-layer-unread");
    expect(html).toContain("data-session-update");
    expect(html).not.toContain("data-layer-floor");
    presses.get("Try again")!();
    expect(reads.refetch).toBe(1);
  });

  it("decided: the request's change as it was set, never the session read", () => {
    state.proposal = sessionUpdate("approved");
    const html = render();
    expect(reads.session).toBe(0);
    expect(html).toContain("data-session-update");
    expect(html).not.toContain("data-proposed-session");
    expect(html).not.toContain('data-proposed-frame="proposed"');
  });
});

/** An agent's hand-off (`assign_agent`) or removal (`remove_agent`), as filed. */
function rosterChange(
  proposalType: "assign_agent" | "remove_agent",
  status = "pending"
) {
  const payload = {
    id: ids.SESSION,
    goal: "Ship the pricing page",
    sessionName: "Ship the pricing page",
    [proposalType === "assign_agent" ? "addAgentId" : "removeAgentId"]:
      "66666666-6666-4666-8666-666666666666",
    agentName: "Codex on devbox",
  };
  return {
    ...sessionUpdate(status),
    proposalType,
    data: { data: payload, targetType: "focus_session" },
    request: {
      targetType: "focus_session",
      targetId: ids.SESSION,
      data: payload,
    },
    review: { changes: [] },
  };
}

describe("a hand-off reads as a session update with one roster line", () => {
  it("pending: on the session, the agent it is handed to, added", () => {
    state.proposal = rosterChange("assign_agent");
    const html = render();
    expect(html).toContain('data-proposed-session="session"');
    const line = html.slice(html.indexOf('data-session-roster="added"'));
    expect(line).toMatch(/Hands it to/);
    expect(line).toMatch(/<ins[^>]*>.*Codex on devbox/);
    // Never the payload's machine words or the agent's id.
    expect(text(html)).not.toMatch(/AddAgentId|66666666/);
    expect(text(html)).toContain("Proposed · 1 change");
  });

  it("pending: its other half, the agent taken off, struck", () => {
    state.proposal = rosterChange("remove_agent");
    const html = render();
    const line = html.slice(html.indexOf('data-session-roster="removed"'));
    expect(line).toMatch(/Takes off/);
    expect(line).toMatch(/<del[^>]*>.*Codex on devbox/);
    expect(text(html)).not.toMatch(/RemoveAgentId|66666666/);
  });

  it("decided: the roster line the request set, never the session read", () => {
    state.proposal = rosterChange("assign_agent", "approved");
    const html = render();
    expect(reads.session).toBe(0);
    expect(html).toContain('data-session-roster="added"');
    expect(text(html)).toContain("Codex on devbox");
  });
});

describe("a pending process update is drawn on its steps", () => {
  it("the rewritten step framed with its fields marked; added, removed; the rest folded", () => {
    state.proposal = playbookUpdate();
    const html = render();
    expect(reads.playbook).toBeGreaterThan(0);
    expect(html).toContain('data-proposed-stages="stages"');
    const scope = rowOf(html, "data-stage", "scope");
    expect(markOf(scope)).toBe("change");
    expect(scope).toContain('data-proposed-frame="proposed"');
    const goal = scope.slice(scope.indexOf('data-stage-field="goal"'));
    expect(goal).toMatch(/data-layer-mark="change"/);
    expect(goal).toMatch(
      /<del data-layer-before[^>]*>.*Read the landing rule\.</
    );
    expect(goal).toMatch(/<ins data-layer-after[^>]*>.*Start from the finding/);
    expect(scope).toMatch(/data-stage-field="tools" data-layer-mark="add"/);
    // The name did not change: not listed as a change.
    expect(scope).not.toContain('data-stage-field="name"');
    expect(markOf(rowOf(html, "data-stage", "verify"))).toBe("add");
    const ship = rowOf(html, "data-stage", "ship");
    expect(markOf(ship)).toBe("remove");
    expect(ship).toMatch(/<del[^>]*>Ship the cleanup/);
    // Kept as it was: folded to its name, in its place.
    expect(foldsOf(html).join("")).toContain('data-stage="classify"');
    expect(text(rowOf(html, "data-stage", "classify"))).toContain(
      "2. Classify with evidence"
    );
    // The steps are no longer listed again as the record's fields.
    expect(html).not.toContain('data-record-field="stages.scope"');
    expect(html).toContain('data-record-field="description"');
  });

  it("F7: only the steps the request sets, plain, and why", () => {
    state.playbook = { error: { data: { code: "NOT_FOUND" } } };
    state.proposal = playbookUpdate();
    const html = render();
    expect(html).toContain('data-proposed-stages="hidden"');
    expect(html).toContain("data-layer-floor");
    const stages = html.slice(html.indexOf("data-proposed-stages"));
    expect(stages).not.toContain("data-proposed-frame");
    expect(stages).not.toMatch(/data-layer-mark="(add|change|remove)"/);
    expect(text(stages)).toContain("Verify on the devbox");
    expect(text(stages)).not.toContain("Ship the cleanup");
  });

  it("a failed read says so, with Try again", () => {
    state.playbook = { error: { data: { code: "INTERNAL_SERVER_ERROR" } } };
    state.proposal = playbookUpdate();
    const html = render();
    expect(html).toContain('data-proposed-stages="failed"');
    expect(html).toContain("data-layer-unread");
    presses.get("Try again")!();
    expect(reads.refetch).toBe(1);
  });
});

describe("the approved fold is unchanged", () => {
  it("an approved entity update is the entity live, its change folded under it", () => {
    state.entity = {
      data: {
        entity: {
          id: ids.TASK,
          title: "Ship the onboarding",
          profileSlug: "task",
          workspaceId: null,
          documentId: null,
          properties: { owner: "OWNER-NOW" },
          updatedAt: new Date(),
        },
        profile: { slug: "task", displayName: "Task" },
        effectiveProperties: [{ slug: "owner", valueType: "string" }],
      },
    };
    const payload = { properties: { owner: "OWNER-AS-ASKED" } };
    state.proposal = {
      ...sessionUpdate("approved"),
      targetType: "entity",
      targetId: ids.TASK,
      targetName: "Ship the onboarding",
      revertable: true,
      sessionStage: undefined,
      sessionOutputs: undefined,
      landed: [
        {
          id: ids.TASK,
          kind: "entity",
          name: "Ship the onboarding",
          role: "updated",
          profileSlug: "task",
          next: null,
        },
      ],
      data: { data: payload, changeType: "update", targetType: "entity" },
      request: {
        targetType: "entity",
        targetId: ids.TASK,
        changeType: "update",
        data: payload,
      },
      review: {
        changes: [
          {
            path: "properties.owner",
            label: "Owner",
            operation: "update",
            before: "OWNER-BEFORE",
            after: "OWNER-AS-ASKED",
          },
        ],
      },
    };
    const html = render();
    expect(html).toContain('data-live-object="entity"');
    const fold = html.slice(html.indexOf("data-what-changed"));
    expect(html.indexOf("data-what-changed")).toBeGreaterThan(-1);
    expect(text(fold)).toContain("OWNER-AS-ASKED");
    expect(reads.session).toBe(0);
    expect(reads.playbook).toBe(0);
  });
});
