/**
 * The proposal review as the founder dogfooded it (2026-10-23, an agent's
 * "Create <person>" the pod's duplicate door had matched to an existing
 * person), RENDERED (react-dom/server; pod-admin's vitest runs in node) and
 * DRIVEN: every button's `onPress` is recorded as it renders, then pressed, and
 * the `proposals.approve` input that reaches the tRPC client is asserted —
 * the real path from the verb on screen to the pod.
 *
 * What v1 got wrong, each pinned here:
 *  - the twin the pod found was never shown, and the plain Approve kept both;
 *  - the change was a column of chipped values, the record's name a "Title"
 *    row, and `ResolvedWorkspaceId: empty` a fact;
 *  - "Always asks a person" + a paragraph; "Can be undone" + a paragraph;
 *  - the agent's words unlabelled.
 *
 * Fixtures are the wire shape `proposals.get` returns (`data.duplicateCheck`
 * at the top beside the request envelope; `review.changes` as
 * `routers/proposals/changes.ts` built it BEFORE it stripped
 * `resolvedWorkspaceId`, so an older pod's row is covered too), invented names.
 */
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import {
  GOVERNANCE_POLICY_SENTENCES,
  placeDoubleSentence,
} from "@synap-core/types/proposals";
import { resolveActionLabel } from "@synap-core/types/vocabulary";

vi.mock("../../(admin)/components/side-nav-role", () => ({
  useConsoleRole: () => state.role,
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/proposal",
  useRouter: () => ({ replace() {}, push() {} }),
}));

const { state, presses, approveCalls, ids } = vi.hoisted(() => ({
  state: {
    proposal: null as unknown,
    defs: [] as unknown[],
    role: "admin" as "admin" | "member",
  },
  presses: new Map<string, () => void>(),
  approveCalls: [] as unknown[],
  ids: {
    PROPOSAL: "11111111-1111-4111-8111-111111111111",
    NEW: "22222222-2222-4222-8222-222222222222",
    TWIN: "33333333-3333-4333-8333-333333333333",
    TWIN_2: "44444444-4444-4444-8444-444444444444",
    AGENT: "55555555-5555-4555-8555-555555555555",
  },
}));

/* Record each button's press under a stable key — a verb button's
   `data-verb`, else its text — and render the real HeroUI button. */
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
  return { ...real, Button };
});

vi.mock("../../../lib/trpc", async () => ({
  trpc: {
    presence: (
      await import("../../_lib/presence/__tests__/trpc-double")
    ).presenceTrpcDouble(),
    // The approve hook reads the page's cached request (proof up front).
    useUtils: () => ({ proposals: { get: { getData: () => undefined } } }),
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
          mutate: (input: unknown) => approveCalls.push(input),
          mutateAsync: async (input: unknown) => approveCalls.push(input),
          isPending: false,
        }),
      },
      reject: { useMutation: () => ({ mutate() {}, isPending: false }) },
      // A capture's items may be left out (`ProposedItem`).
      rejectItem: { useMutation: () => ({ mutate() {}, isPending: false }) },
      restoreItem: { useMutation: () => ({ mutate() {}, isPending: false }) },
      revise: { useMutation: () => ({ mutate() {}, isPending: false }) },
      // Nothing is applying in the background (`approval-progress`).
      // What work can start once it applied: none here.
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
    // Not for this reader to do: the card keeps the request's own line.
    tracks: {
      requestedMove: {
        useQuery: () => ({ data: undefined, isLoading: false }),
      },
    },
    profiles: {
      get: {
        useQuery: (_input: unknown, opts: { enabled?: boolean }) => ({
          data: opts?.enabled ? { effectiveProperties: state.defs } : undefined,
        }),
      },
    },
    entities: { get: { useQuery: () => ({ data: undefined }) } },
    /* A pending session update reads the session to draw the change on it
       (`ProposedSession`, covered in `proposed-session.test.tsx`). Here the
       viewer may not read it, so the page draws what the request sets. */
    focusSessions: {
      get: {
        useQuery: () => ({
          data: undefined,
          isLoading: false,
          error: { data: { code: "NOT_FOUND" } },
          refetch() {},
        }),
      },
    },
    // A decided (or expired) proposal's page offers the next door from
    // Review's rows: nothing waits here.
    signals: {
      needsYou: {
        // The request story's context read (`useRequestContext`): no row
        // stands for this proposal, so its story has no Before or Next.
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
        useQuery: () => ({ data: undefined, isLoading: true, error: null }),
      },
    },
    workspaces: {
      get: { useQuery: () => ({ data: undefined }) },
      // The reader's own spaces, which name who can decide. Here the read fails.
      list: {
        useQuery: () => ({
          data: undefined,
          isError: true,
          error: { message: "no answer" },
        }),
      },
    },
    governanceRules: {
      actionModes: { useQuery: () => ({ data: undefined }) },
      create: { useMutation: () => ({ mutate() {}, isPending: false }) },
      setActionMode: { useMutation: () => ({ mutate() {}, isPending: false }) },
    },
  },
}));

import { ProposalReview } from "./ProposalReview";
import { ApproveConfirm, approvePressAct } from "./ApproveConfirm";
import { alwaysEn, en as PAGE_EN } from "./copy";
import { undoMark } from "./proposal-review-model";
import { en as REQUEST_EN } from "../../_lib/request/copy";

/** A proposal's one trigger, reject (the vocabulary door's verb), and the rule menu's. */
const REFUSE = `${resolveActionLabel("reject", "imperative")}…`;
const NEVER = alwaysEn["never.trigger"];
const ALWAYS = alwaysEn["always.trigger"];

const TWIN = {
  ref: "record",
  id: ids.TWIN,
  kind: "person",
  title: "Ada Lovelace",
  why: "same_name",
};

/** The founder's row, names invented: a person create with a same-name twin. */
function personCreate(duplicateCheck: unknown) {
  const record = {
    id: ids.NEW,
    title: "Ada Lovelace",
    global: false,
    properties: { role: "CTO", started: "2026-10-01" },
    profileSlug: "person",
    resolvedWorkspaceId: null,
  };
  return {
    id: ids.PROPOSAL,
    workspaceId: null,
    targetType: "entity",
    targetId: ids.NEW,
    targetName: "Ada Lovelace",
    proposalType: "create",
    status: "pending",
    agentUserId: ids.AGENT,
    governanceReason: duplicateCheck ? "POSSIBLE_DUPLICATE" : null,
    createdAt: new Date(Date.now() - 3 * 3_600_000),
    authorName: "Claude-code",
    agentActorName: "Claude-code",
    principal: { kind: "delegated", name: "Grace Hopper" },
    revertable: true,
    data: {
      data: record,
      changeType: "create",
      targetType: "entity",
      reasoning: "Same kind and name as a person you have; check the twin.",
      ...(duplicateCheck ? { duplicateCheck } : {}),
    },
    request: {
      targetType: "entity",
      targetId: ids.NEW,
      changeType: "create",
      data: record,
      reasoning: "Same kind and name as a person you have; check the twin.",
    },
    review: {
      reasoning: "Same kind and name as a person you have; check the twin.",
      changes: [
        {
          path: "title",
          label: "Title",
          operation: "create",
          after: "Ada Lovelace",
        },
        {
          path: "profileSlug",
          label: "ProfileSlug",
          operation: "create",
          after: "person",
        },
        {
          path: "properties.role",
          label: "Role",
          operation: "create",
          after: "CTO",
        },
        {
          path: "properties.started",
          label: "Started",
          operation: "create",
          after: "2026-10-01",
        },
        {
          path: "resolvedWorkspaceId",
          label: "ResolvedWorkspaceId",
          operation: "create",
          after: null,
        },
      ],
    },
  };
}

/** A capture graph whose one new person has a record twin. */
function graphCapture() {
  const data = {
    operations: [
      {
        op: "create_entity",
        ref: "e0",
        profileSlug: "person",
        title: "Ada Lovelace",
        properties: { role: "CTO" },
      },
      {
        op: "create_entity",
        ref: "e1",
        profileSlug: "company",
        title: "Analytical Engines",
      },
    ],
    duplicateCheck: {
      status: "possible",
      subject: "entity",
      candidates: [{ ...TWIN, forRef: "e0", forTitle: "Ada Lovelace" }],
    },
  };
  return {
    ...personCreate(null),
    proposalType: "create",
    targetName: "Ada Lovelace",
    governanceReason: "POSSIBLE_DUPLICATE",
    data,
    request: { targetType: "entity", changeType: "create", data },
    review: { reasoning: undefined, changes: [] },
  };
}

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

/**
 * The page's words with each control's accessible name: a rule menu is the
 * chevron segment of its verb's split button, named only by its aria-label.
 */
const named = (html: string) =>
  `${text(html)} ${[...html.matchAll(/aria-label="([^"]*)"/g)]
    .map((m) => text(m[1]!))
    .join(" ")}`;

const render = () =>
  renderToStaticMarkup(
    <ProposalReview proposalId={ids.PROPOSAL} identity="Grace Hopper" details />
  );

const press = (key: string) => {
  const fn = presses.get(key);
  expect(fn, `a button "${key}" was rendered`).toBeTypeOf("function");
  fn!();
};

beforeEach(() => {
  presses.clear();
  approveCalls.length = 0;
  state.defs = [];
  state.role = "admin";
});

describe("a create the pod matched to an existing record", () => {
  const withTwin = () =>
    personCreate({ status: "possible", subject: "entity", candidates: [TWIN] });

  it("shows the existing record as a door, with why it matched", () => {
    state.proposal = withTwin();
    const html = render();
    const twins = html.slice(html.indexOf("data-review-twins"));
    expect(twins).toContain(`href="/open/entity/${ids.TWIN}"`);
    expect(text(twins)).toMatch(/Looks like Ada Lovelace Same name/);
  });

  it("offers the four verbs INSTEAD of a plain Approve or an always-approve", () => {
    state.proposal = withTwin();
    const seen = text(render());
    for (const verb of [
      "Fill empty fields",
      "Use existing",
      "Overwrite with these",
      "Keep both",
    ]) {
      expect(seen).toContain(verb);
    }
    expect(presses.has("Approve")).toBe(false);
    expect(seen).not.toMatch(/\bApprove\b/);
    expect(seen).toContain(REFUSE);
  });

  it("the verb pressed is the resolution the pod receives", () => {
    state.proposal = withTwin();
    render();
    press("keep_existing");
    press("separate");
    expect(approveCalls).toEqual([
      {
        proposalId: ids.PROPOSAL,
        identityResolution: {
          verb: "keep_existing",
          existingEntityId: ids.TWIN,
        },
      },
      { proposalId: ids.PROPOSAL, identityResolution: { verb: "separate" } },
    ]);
  });

  it("several twins: a record is picked before a record-bound verb exists", () => {
    state.proposal = personCreate({
      status: "possible",
      subject: "entity",
      candidates: [
        TWIN,
        { ...TWIN, id: ids.TWIN_2, why: "same_identity", sample: true },
      ],
    });
    const seen = text(render());
    expect(seen).toContain("Which record is it?");
    expect(seen).toContain("Pick the record first.");
    expect(seen).toContain("Same identity · Sample");
    expect(presses.has("fill_empty")).toBe(false);
    press("separate");
    expect(approveCalls).toEqual([
      { proposalId: ids.PROPOSAL, identityResolution: { verb: "separate" } },
    ]);
  });
});

describe("a create with no twin", () => {
  it("keeps the plain Approve, and sends no resolution", () => {
    state.proposal = personCreate(null);
    const seen = text(render());
    expect(seen).not.toContain("Looks like");
    expect(seen).not.toContain("Keep both");
    press("Approve");
    expect(approveCalls).toEqual([{ proposalId: ids.PROPOSAL }]);
  });
});

describe("Refuse and never allow", () => {
  it("an agent's change offers it beside Reject", () => {
    state.proposal = personCreate(null);
    const seen = named(render());
    expect(seen).toContain(REFUSE);
    expect(seen).toContain(NEVER);
    // A proposal's verb is Reject everywhere (the verb follows the object):
    // never an ask's Refuse.
    expect(seen).not.toMatch(/\bRefuse\b/);
  });

  it("a person's own change does not: a person is never refused", () => {
    state.proposal = { ...personCreate(null), agentUserId: null };
    expect(named(render())).not.toContain(NEVER);
  });

  it("stays beside a change that acts on its own: never narrows", () => {
    state.proposal = skillUpdate();
    const seen = named(render());
    expect(seen).not.toContain(ALWAYS);
    expect(seen).toContain(NEVER);
  });

  it("a member is offered neither rule: the rule door is a pod admin's", () => {
    state.role = "member";
    state.proposal = personCreate(null);
    const seen = named(render());
    expect(seen).toContain(REFUSE);
    expect(seen).not.toContain(NEVER);
    expect(seen).not.toContain(ALWAYS);
  });
});

describe("Advanced (ids and the raw request) is a pod admin's", () => {
  it("a pod admin sees it", () => {
    state.role = "admin";
    state.proposal = personCreate(null);
    expect(text(render())).toMatch(/\bDetails\b/);
  });

  it("a member does not: no ids, no raw JSON", () => {
    state.role = "member";
    state.proposal = personCreate(null);
    expect(text(render())).not.toMatch(/\bDetails\b/);
  });
});

describe("the approve is bound to the revision this page drew", () => {
  it("sends the length of the revision history it rendered", () => {
    // An agent revised it twice before the page loaded; a third revise after
    // it drew makes the pod refuse this approve (CONFLICT) instead of
    // approving what the person never read.
    const at = new Date().toISOString();
    state.proposal = {
      ...personCreate(null),
      revisionHistory: [
        { at, by: null, before: {}, patch: {} },
        { at, by: null, before: {}, patch: {} },
      ],
    };
    render();
    press("Approve");
    expect(approveCalls).toEqual([
      { proposalId: ids.PROPOSAL, expectedRevision: 2 },
    ]);
  });
});

describe("a capture graph with a twin", () => {
  it("draws one card per new item, the choice inside its item's card", () => {
    state.proposal = graphCapture();
    const html = render();
    const ada = html.slice(
      html.indexOf('data-proposed-record="e0"'),
      html.indexOf('data-proposed-record="e1"')
    );
    expect(ada).toContain('data-item-choice="e0"');
    expect(ada).toContain(`href="/open/entity/${ids.TWIN}"`);
    expect(text(html)).toContain("Analytical Engines");
  });

  it("its Approve sends one choice per item, keyed by the item's ref", () => {
    state.proposal = graphCapture();
    render();
    press("Approve");
    expect(approveCalls).toEqual([
      {
        proposalId: ids.PROPOSAL,
        identityResolutionByRef: {
          e0: { verb: "fill_empty", existingEntityId: ids.TWIN },
        },
      },
    ]);
  });
});

describe("a plan with a project that is the twin of a space", () => {
  const plan = (doubles?: unknown) => {
    const data = {
      operations: [
        {
          op: "create_project",
          ref: "p",
          name: "Plongée & océan",
        },
      ],
    };
    return {
      ...personCreate(null),
      proposalType: "import.graph",
      targetName: "Plongée & océan",
      data,
      // The pod's answer for this reader, beside the request.
      ...(doubles ? { placeDoubles: [doubles] } : {}),
      request: { targetType: "entity", changeType: "create", data },
      // The pod's projection of the steps (`routers/proposals/display.ts`).
      review: {
        reasoning: undefined,
        changes: [],
        graph: {
          isPlan: true,
          planStepCount: 1,
          entities: [],
          relations: [],
          projects: [{ ref: "p", name: "Plongée & océan" }],
        },
      },
    };
  };
  const space = { why: "doubles_space", id: "s1", name: "Voile & océan" };

  it("says so where the person approves, in the pod's words", () => {
    state.proposal = plan(space);
    expect(text(render())).toContain(
      placeDoubleSentence(space as Parameters<typeof placeDoubleSentence>[0])
    );
  });

  it("a plan with none says nothing", () => {
    state.proposal = plan();
    expect(render()).not.toContain("data-place-double");
  });
});

describe("where approving files the record", () => {
  const PROJECT = { id: "p1", name: "Apollo" };
  const drawn = (filing: unknown, more: Record<string, unknown> = {}) => {
    state.proposal = { ...personCreate(null), filing, ...more };
    return render();
  };

  it("names the project before the decision", () => {
    const html = drawn({ status: "read", into: [PROJECT], notThere: false });
    expect(text(html)).toContain(
      "Will be filed in Apollo: its members will be able to read it."
    );
  });

  it("a project the reader cannot file into, and a failed read, are each said", () => {
    expect(text(drawn({ status: "read", into: [], notThere: true }))).toContain(
      PAGE_EN["review.filesNotThere"]
    );
    expect(text(drawn({ status: "unknown" }))).toContain(
      PAGE_EN["review.filesUnknown"]
    );
  });

  it("no project, or not theirs to decide: nothing is said", () => {
    expect(drawn(undefined)).not.toContain("data-request-filing");
    expect(
      drawn(
        { status: "read", into: [PROJECT], notThere: false },
        { viewerCanReview: false }
      )
    ).not.toContain("data-request-filing");
  });

  it("not theirs to decide, and their spaces could not be read: the page says they can't decide", () => {
    const html = drawn(undefined, {
      viewerCanReview: false,
      viewerCanReviewReason: "not-authorized: requires admin",
      workspaceId: "w1",
    });
    expect(html).toContain("data-cannot-decide");
    expect(text(html)).toContain(REQUEST_EN["cannotDecide.unknown"]);
  });
});

describe("the record card", () => {
  it("one record is named once, by the page header, and drawn without a box", () => {
    state.proposal = personCreate(null);
    const html = render();
    // The header carries the name and, by its glyph, the kind.
    expect(html).toContain('data-proposal-mark="person"');
    expect(
      text(html.slice(html.indexOf("<h1"), html.indexOf("</h1>")))
    ).toContain('Create "Ada Lovelace"');
    // No card inside the card: no second heading, no second kind mark.
    const card = html.slice(html.indexOf("data-proposed-record"));
    expect(card).toContain("data-record-inline");
    expect(card).not.toMatch(/<h2[^>]*>Ada Lovelace<\/h2>/);
    expect(card).not.toContain("data-record-kind");
    expect(html).not.toContain('data-record-field="title"');
    expect(html).not.toContain('data-record-field="profileSlug"');
  });

  it("says in one sentence what approving does", () => {
    state.proposal = personCreate(null);
    const html = render();
    const said = html.slice(html.indexOf("data-change-sentence"));
    expect(text(said.slice(0, said.indexOf("</p>")))).toContain(
      "Adds the person “Ada Lovelace”"
    );
  });

  it("a capture's summary is its author's note, by name, never the title", () => {
    const summary = "Harmless note about Ada Lovelace";
    const data = {
      summary,
      graphSource: "capture",
      operations: [
        {
          op: "create_entity",
          ref: "e0",
          profileSlug: "person",
          title: "Ada Lovelace",
        },
      ],
    };
    state.proposal = {
      ...personCreate(null),
      proposalType: "import.graph",
      targetName: null,
      data,
      request: { targetType: "entity", changeType: "create", data },
      review: {
        changes: [],
        graph: {
          entities: [
            {
              ref: "e0",
              profileSlug: "person",
              title: "Ada Lovelace",
              propertyCount: 0,
              hasContent: false,
            },
          ],
          relations: [],
        },
      },
    };
    const html = render();
    const note = html.slice(html.indexOf("data-review-note"));
    expect(text(note.slice(0, note.indexOf("</figure>")))).toMatch(
      /Note from Claude-code Harmless note about Ada Lovelace/
    );
    expect(
      text(html.slice(html.indexOf("<h1"), html.indexOf("</h1>")))
    ).not.toContain("Harmless");
  });

  it("machine keys and empty values never show", () => {
    state.proposal = personCreate(null);
    const html = render();
    // The card only — the raw request in Advanced keeps every key.
    const card = text(
      html.slice(
        html.indexOf("data-proposed-record"),
        html.indexOf("data-review-decision")
      )
    );
    expect(card).toContain("CTO");
    expect(card).not.toMatch(/ResolvedWorkspaceId|Resolved workspace/i);
    expect(card).not.toMatch(/\bempty\b/);
  });

  it("a property is labelled by its definition, values read as plain text", () => {
    state.proposal = personCreate(null);
    state.defs = [
      {
        id: "d1",
        slug: "role",
        valueType: "string",
        uiHints: { displayName: "Job title" },
      },
      { id: "d2", slug: "started", valueType: "date" },
    ];
    const html = render();
    const role = html.slice(
      html.indexOf('data-record-field="properties.role"'),
      html.indexOf('data-record-field="properties.started"')
    );
    expect(text(role)).toContain("Job title CTO");
    // Plain text, not a chip.
    expect(role).toContain('<span class="break-words">CTO</span>');
    // A date reads as a date, not as the stored string.
    expect(text(html)).not.toContain("2026-10-01");
  });
});

describe("why, the note and undo", () => {
  const withTwin = () =>
    personCreate({ status: "possible", subject: "entity", candidates: [TWIN] });

  it("the reason is ONE mark; its sentence waits behind it", () => {
    state.proposal = withTwin();
    const html = render();
    expect(html).toContain('data-review-mark="Possible duplicate"');
    expect(text(html)).not.toContain(
      GOVERNANCE_POLICY_SENTENCES.POSSIBLE_DUPLICATE
    );
    expect(text(html)).not.toMatch(/Always asks a person/);
  });

  it("the agent's words are labelled as theirs, without naming them again (the head does)", () => {
    state.proposal = withTwin();
    const seen = text(render());
    expect(seen).toMatch(/Their note Same kind and name as a person you have/);
    expect(seen.split("Claude-code").length - 1).toBe(1);
  });

  it("an undoable change draws no undo copy at all", () => {
    state.proposal = withTwin();
    const seen = text(render());
    expect(seen).not.toMatch(/Can be undone|undo it from its history/);
  });

  it("a proposal whose only reason is the default 'asks' class draws no reason chip", () => {
    state.proposal = {
      ...personCreate(null),
      governanceReason: "WRITES_REQUIRE_PROPOSAL",
    };
    const html = render();
    expect(html).not.toContain("data-review-mark");
    expect(text(html)).not.toMatch(
      /Asks by default|Always asks a person|Agent asks first/
    );
    expect(text(html)).not.toContain(
      GOVERNANCE_POLICY_SENTENCES.WRITES_REQUIRE_PROPOSAL
    );
    // The requester's own words still show; only the class chip is gone.
    expect(text(html)).toContain(
      "Their note Same kind and name as a person you have"
    );
  });
});

/** An agent's rewrite of a skill's instructions: it acts on its own. */
function skillUpdate() {
  const before = "## Creative director\n\nKeep the brand voice.";
  const after =
    "## Creative director\n\nWrite every caption in the brief's words.";
  const request = { id: ids.NEW, body: after };
  return {
    ...personCreate(null),
    targetType: "skill",
    targetName: "creative-director",
    proposalType: "update",
    governanceReason: null,
    data: { data: request, changeType: "update", targetType: "skill" },
    request: { targetType: "skill", changeType: "update", data: request },
    review: {
      reasoning: undefined,
      changes: [
        { path: "body", label: "Body", operation: "update", before, after },
      ],
    },
  };
}

describe("a skill rewrite (acts on its own)", () => {
  it("names the skill, and reads the rewrite as what changes", () => {
    state.proposal = skillUpdate();
    const seen = text(render());
    expect(seen).toContain("creative-director");
    // Drawn word by word or paragraph by paragraph: either way both sides
    // are named and both are there.
    expect(seen).toContain("Removed");
    expect(seen).toMatch(/\bbrand\b/);
    expect(seen).toContain("Added");
    expect(seen).toMatch(/\bcaption\b/);
  });

  it("offers Approve, never 'Always approve…' beside it", () => {
    state.proposal = skillUpdate();
    const seen = named(render());
    expect(presses.has("Approve")).toBe(true);
    expect(seen).not.toContain(ALWAYS);
    // A plain change keeps the split.
    state.proposal = personCreate(null);
    expect(named(render())).toContain(ALWAYS);
  });
});

// Design c38564eb §3: a request a floor routed offers no "Always approve"
// (the rule would be saved and never fire); it says which floor instead,
// and "Always reject" stays (a deny is above the floors).
describe("a request a floor routed", () => {
  it("offers no Always approve, says why, and keeps Always reject", () => {
    state.proposal = {
      ...personCreate(null),
      proposalType: "update",
      governanceReason: "AGENT_SET_OFF_AUTOMATION",
    };
    const html = render();
    const seen = named(html);
    expect(seen).not.toContain(ALWAYS);
    expect(seen).toContain(NEVER);
    expect(text(html)).toContain(
      "No exception can skip this: An AI's change set off one of your automations"
    );
  });

  it("a reason a rule reaches keeps Always approve", () => {
    state.proposal = {
      ...personCreate(null),
      governanceReason: "WRITES_REQUIRE_PROPOSAL",
    };
    expect(named(render())).toContain(ALWAYS);
  });
});

/* Review 8a3cf0d7 must-fix 1: the object page dropped the bar over a change
   it could not draw, but its door led here, where Approve and Reject were
   still offered over nothing. The request's own page keeps the same rule. */
describe("the request's own page over a change nothing draws", () => {
  /** An automation's field set to a machine key: no view draws it. */
  function machineKeySet() {
    const payload = { properties: { ownerId: ids.AGENT } };
    return {
      ...personCreate(null),
      proposalType: "update",
      targetName: null,
      data: { data: payload, changeType: "update", targetType: "entity" },
      request: {
        targetType: "entity",
        targetId: ids.NEW,
        changeType: "update",
        data: payload,
      },
      review: {
        changes: [
          {
            path: "properties.ownerId",
            label: "Owner",
            operation: "update",
            after: ids.AGENT,
          },
        ],
      },
    };
  }

  it("no bar, no Approve: the fields it changes by name, and no door back to itself", () => {
    state.proposal = machineKeySet();
    const html = render();
    expect(html).not.toContain("data-review-decision");
    expect(presses.has("Approve")).toBe(false);
    expect(html).toContain("data-empty-change");
    expect(text(html)).toContain("It changes: Owner");
    // On its own page, the door would lead here.
    expect(html).not.toContain("data-empty-change-door");
  });

  it("anti-vacuity: a change the page draws keeps its bar", () => {
    state.proposal = personCreate(null);
    const html = render();
    expect(html).toContain("data-review-decision");
    expect(html).not.toContain("data-empty-change");
    expect(presses.has("Approve")).toBe(true);
  });
});

describe("a proposal whose moment passed", () => {
  it("is history: Expired, and no Approve", () => {
    state.proposal = { ...personCreate(null), lifetimeHours: 1 };
    const seen = named(render());
    expect(seen).toContain("Expired");
    expect(presses.has("Approve")).toBe(false);
    expect(seen).not.toContain(ALWAYS);
  });

  it("inside its lifetime it is still a decision", () => {
    state.proposal = { ...personCreate(null), lifetimeHours: 24 };
    render();
    expect(presses.has("Approve")).toBe(true);
  });
});

describe("a long capture", () => {
  function bigCapture(n: number) {
    const data = {
      operations: Array.from({ length: n }, (_, i) => ({
        op: "create_entity",
        ref: `e${i}`,
        profileSlug: "person",
        title: `Person ${i}`,
      })),
    };
    return {
      ...graphCapture(),
      governanceReason: null,
      data,
      request: { targetType: "entity", changeType: "create", data },
    };
  }

  it("caps each kind, then 'Show all N'", () => {
    state.proposal = bigCapture(8);
    const html = render();
    expect(html.match(/data-proposed-record=/g)).toHaveLength(5);
    expect(text(html)).toMatch(/Show all 8 /);
  });

  it("pins the decision bar to the window, on the card's own opaque surface", () => {
    state.proposal = bigCapture(8);
    const html = render();
    const bar = html.slice(html.indexOf("data-review-decision"));
    const cls = bar.slice(bar.indexOf('class="'), bar.indexOf(">"));
    expect(cls).toContain("sticky");
    expect(cls).toContain("bottom-0");
    // The story's footer ground (`STORY_FOOTER`): the card's surface, never
    // a see-through tint.
    expect(cls).toContain("bg-content1");
  });
});

describe("a request to turn an agent's skill on (capability.enable)", () => {
  const SKILL = "66666666-6666-4666-8666-666666666666";
  const CODE = [
    "async function run(args) {",
    '  return callProvider("gmail", "send", { to: args.to });',
    "}",
  ].join("\n");
  function turnOnRequest(unreadSkills: number) {
    const data = { skillIds: [SKILL], targetName: "mail_digest" };
    return {
      ...personCreate(null),
      proposalType: "capability.enable",
      targetType: "skill",
      targetId: SKILL,
      targetName: "mail_digest",
      governanceReason: null,
      data,
      request: { targetType: "skill", changeType: "update", data },
      review: {
        reasoning: "I wrote this skill; it turns on only when you say so.",
        changes: [],
        turnsOn: {
          skills: [
            {
              id: SKILL,
              name: "mail_digest",
              kind: "code",
              executionMode: "sandbox",
              code: CODE,
              body: "Sends the morning digest.",
              reach: { hosts: [], connections: ["Gmail"], unreadSteps: 0 },
            },
          ],
          unreadSkills,
        },
      },
    };
  }

  it("draws the skill's whole code and what it can reach", () => {
    state.proposal = turnOnRequest(0);
    const page = text(render());
    for (const line of CODE.split("\n")) expect(page).toContain(line.trim());
    expect(page).toContain("Can reach");
    expect(page).toContain("your existing Gmail connection");
    expect(page).not.toMatch(/cannot read/);
  });

  it("counts a skill in the request the reader cannot read", () => {
    state.proposal = turnOnRequest(1);
    expect(text(render())).toContain(
      "It also turns on 1 skill you cannot read."
    );
  });
});

describe("a tool run (founder dogfood 2026-10-30, proposal 4b5e040e)", () => {
  const USER_DATA = [
    "#cloud-config",
    "package_update: true",
    "packages:",
    "  - curl",
    "  - jq",
  ].join("\n");
  const parameters = {
    name: "sillage",
    image: "ubuntu-24.04",
    location: "nbg1",
    userData: USER_DATA,
    serverType: "cx23",
    apiToken: "tok_live_123",
  };
  /** The wire shape `proposals.get` returns for a `capability.run`. */
  function toolRun(review: Record<string, unknown>) {
    const data = {
      verbId: "hcloud_create_server",
      skillId: ids.NEW,
      summary: "Run hcloud create server",
      parameters,
      workspaceId: null,
    };
    return {
      ...personCreate(null),
      targetType: "capability",
      targetId: ids.NEW,
      targetName: undefined,
      proposalType: "capability.run",
      governanceReason: "CAPABILITY_PROPOSE",
      revertable: false,
      data,
      objectRefs: {
        skillId: { id: ids.NEW, kind: "skill", name: "hcloud_create_server" },
      },
      request: {
        targetType: "capability",
        targetId: ids.NEW,
        changeType: "run",
        summary: "Run hcloud create server",
        proposalType: "capability.run",
      },
      review: {
        summary: "Run hcloud create server",
        changes: [
          {
            path: "verbId",
            label: "VerbId",
            operation: "update",
            after: "hcloud_create_server",
          },
          {
            path: "skillId",
            label: "SkillId",
            operation: "update",
            after: ids.NEW,
          },
          {
            path: "parameters",
            label: "Parameters",
            operation: "update",
            after: parameters,
          },
        ],
        ...review,
      },
    };
  }
  const call = {
    action: "Create server",
    tool: "Hetzner cloud",
    description: "Create a server on Hetzner Cloud",
    parameters: [
      {
        key: "serverType",
        label: "Server type",
        description: "Hetzner server type",
        value: "cx23",
      },
      { key: "name", label: "Name", value: "sillage" },
      { key: "image", label: "Image", value: "ubuntu-24.04" },
      { key: "location", label: "Location", value: "nbg1" },
      { key: "userData", label: "User data", value: USER_DATA },
      { key: "apiToken", label: "Api token", secret: true },
    ],
  };

  it("is titled by its action and its tool, never 'Run Tool'", () => {
    state.proposal = toolRun({ toolRun: call });
    const page = text(render());
    expect(page).toContain("Create server · Hetzner cloud");
    expect(page).not.toMatch(/Run Tool/);
  });

  it("shows every argument's value, the whole script, and no secret", () => {
    state.proposal = toolRun({ toolRun: call });
    const html = render();
    const page = text(html);
    expect(page).toContain("What it sends");
    expect(page).toContain("Create a server on Hetzner Cloud");
    for (const v of ["cx23", "sillage", "ubuntu-24.04", "nbg1"]) {
      expect(page).toContain(v);
    }
    for (const line of USER_DATA.split("\n"))
      expect(page).toContain(line.trim());
    expect(html).toContain('data-tool-run-arg="userData"');
    expect(page).toContain("Hidden — a credential");
    expect(page).not.toContain("tok_live_123");
  });

  it("says what it does in one line and keeps the rest behind Details", () => {
    state.proposal = toolRun({ toolRun: call });
    const html = render();
    expect(html).toContain('data-tool-run-consequence=""');
    expect(text(html)).toContain("Create server through Hetzner cloud");
    expect(html).toContain('data-tool-run-details=""');
    const at = html.indexOf("data-tool-run-details");
    expect(html.slice(at)).toContain("Create a server on Hetzner Cloud");
    expect(html.slice(0, at)).not.toContain("Create a server on Hetzner Cloud");
  });

  it("draws no generic record card: no 'Untitled', no 'Skill ID', no key-name list", () => {
    state.proposal = toolRun({ toolRun: call });
    const html = render();
    const page = text(html);
    expect(html).not.toContain("data-proposed-record");
    expect(page).not.toMatch(/Untitled/);
    expect(page).not.toMatch(/Skill ID/i);
    expect(page).not.toContain("Name, Image, Location");
  });

  it("an older pod with no toolRun keeps the card it drew before", () => {
    state.proposal = toolRun({});
    const html = render();
    expect(html).toContain("data-proposed-record");
    expect(html).not.toContain("data-tool-run");
  });
});

// Founder, 17 Nov 2026, on a phone: "the user actions should be in one row
// … we remove text or things that should be not needed, or as progressive
// disclosure, appearing only when needed, or when a user does an action".
describe("the decision bar on a phone: one row of verbs, nothing else", () => {
  const barOf = (html: string) => {
    const at = html.indexOf("data-review-decision");
    return html.slice(at, html.indexOf("Details", at));
  };
  /** The one verb row's own markup, up to its own closing tag (each split
   *  button is a nested `div role="group"`, so the row ends where the div
   *  depth returns to zero, not at the first `</div>`). */
  const rowOf = (html: string) => {
    const at = html.indexOf("data-decision-verbs");
    expect(at, "the verb row is drawn").toBeGreaterThanOrEqual(0);
    const tags = /<div\b|<\/div>/g;
    tags.lastIndex = html.lastIndexOf("<div", at);
    let depth = 0;
    for (let m = tags.exec(html); m; m = tags.exec(html)) {
      depth += m[0] === "</div>" ? -1 : 1;
      if (depth === 0) return html.slice(at, m.index);
    }
    return html.slice(at);
  };

  it("Approve and Reject are split buttons in ONE row; each chevron is named and 44 px", () => {
    state.proposal = personCreate(null);
    const row = rowOf(render());
    expect(row).toContain(">Approve<");
    expect(row).toContain(REFUSE);
    for (const name of [alwaysEn["always.trigger"], NEVER]) {
      const chevron = row
        .split("<button")
        .find((b) => b.includes(`aria-label="${name}"`));
      expect(chevron, name).toBeTruthy();
      expect(chevron).toMatch(/min-h-11/);
      expect(chevron).toMatch(/min-w-11/);
    }
    // Approve, its chevron, Reject, its chevron: in reading order.
    expect(row.indexOf(">Approve<")).toBeLessThan(
      row.indexOf(alwaysEn["always.trigger"])
    );
    expect(row.indexOf(alwaysEn["always.trigger"])).toBeLessThan(
      row.indexOf(REFUSE)
    );
    expect(row.indexOf(REFUSE)).toBeLessThan(row.indexOf(NEVER));
  });

  it("without a rule menu the verbs are plain buttons, no chevron", () => {
    state.role = "member";
    state.proposal = personCreate(null);
    const row = rowOf(render());
    expect(row).toContain(">Approve<");
    expect(row).toContain(REFUSE);
    expect(row).not.toContain("data-rule-menu");
  });

  it("a wide bar keeps the full row: the labelled 'always' and 'never' follow the verbs, and the bar's width picks the form", () => {
    state.proposal = personCreate(null);
    const html = render();
    const row = rowOf(html);
    const buttons = row.split("<button").slice(1);
    const labelled = buttons.filter((b) =>
      b.includes('data-rule-trigger="labelled"')
    );
    const chevrons = buttons.filter((b) =>
      b.includes('data-rule-trigger="chevron"')
    );
    // Desktop (founder, 18 Nov 2026): [Approve] [Reject…] [always ▾] [never ▾],
    // each rule trigger named by its own words, after the two verbs.
    expect(labelled).toHaveLength(2);
    expect(labelled[0]).toContain(`>${alwaysEn["always.trigger"]}<`);
    expect(labelled[1]).toContain(`>${NEVER}<`);
    expect(row.indexOf('data-rule-trigger="labelled"')).toBeGreaterThan(
      row.indexOf(REFUSE)
    );
    for (const b of labelled) expect(b).toContain("rq-full-only");
    // The phone's chevrons are the same two menus, shown in the other form.
    expect(chevrons).toHaveLength(2);
    for (const b of chevrons) expect(b).toContain("rq-split-only");
    // The row sits in the container whose width decides, and that width is a
    // real rule: below it the chevrons, from it the labelled four.
    expect(html).toContain('<div class="rq-verbs"><div data-decision-verbs=""');
    const css = readFileSync(
      new URL("../../globals.css", import.meta.url),
      "utf8"
    );
    expect(css).toMatch(/\.rq-verbs \{\s*container-type: inline-size;/);
    expect(css).toMatch(
      /\.rq-verbs \.rq-full-only,\s*\.rq-verbs svg\.rq-lead \{\s*display: none;/
    );
    const wide = [
      ...css.matchAll(/@container \(min-width: (\d+)px\) \{([\s\S]*?)\n\}/g),
    ].filter((m) => m[2].includes(".rq-verbs"));
    expect(wide, "one width rule for the verbs").toHaveLength(1);
    // The four measured 600 px in one row (Geist, en): the rule starts where
    // they fit, and at or under the /proposal card's 616 px bar, so the
    // desktop page shows them (founder, 18 Nov 2026).
    expect(Number(wide[0][1])).toBeGreaterThanOrEqual(600);
    expect(Number(wide[0][1])).toBeLessThanOrEqual(616);
    expect(wide[0][2]).toMatch(
      /\.rq-verbs \.rq-split-only \{\s*display: none;/
    );
    expect(wide[0][2]).toMatch(
      /\.rq-verbs \.rq-full-only \{\s*display: inline-flex;/
    );
  });

  it("a change that acts on its own: no 'always' in either form, 'never' in both", () => {
    state.proposal = skillUpdate();
    const row = rowOf(render());
    expect(row).not.toContain('data-rule-menu="always"');
    expect(row.match(/data-rule-menu="never"/g)).toHaveLength(2);
  });

  it("the bar says no sentence: no consequence line, no 'You decide as', no audit line", () => {
    state.proposal = { ...personCreate(null), revertable: false };
    const bar = barOf(render());
    const seen = text(bar);
    expect(bar).not.toContain("data-review-refusing");
    expect(seen).not.toMatch(/If you approve|If you reject|You decide as/);
    expect(seen).not.toMatch(/Recorded in the/);
    // "Can't be undone" waits for the press: no chip in the bar.
    expect(seen).not.toMatch(/Can't be undone|can’t be undone/);
    expect(bar).not.toContain("data-review-mark");
  });

  it("an irreversible change: the first press on Approve asks, it does not approve", () => {
    state.proposal = { ...personCreate(null), revertable: false };
    render();
    press("Approve");
    expect(approveCalls).toEqual([]);
  });

  it("a reversible change approves in one press, as before", () => {
    state.proposal = personCreate(null);
    render();
    press("Approve");
    expect(approveCalls).toEqual([{ proposalId: ids.PROPOSAL }]);
  });

  it("the press reads the undo mark: unmarked approves, marked confirms", () => {
    expect(approvePressAct(undoMark(true))).toBe("approve");
    expect(approvePressAct(undoMark(false))).toBe("confirm");
    // Unmeasured is treated as permanent (S12).
    expect(approvePressAct(undoMark(null))).toBe("confirm");
  });

  it("the named confirm: '<verb> · can't be undone', Cancel beside it, the one sentence", () => {
    const confirmed: string[] = [];
    const html = renderToStaticMarkup(
      <ApproveConfirm
        verb="Approve"
        undo={undoMark(false)!}
        loading={false}
        disabled={false}
        onConfirm={() => confirmed.push("confirm")}
        onCancel={() => confirmed.push("cancel")}
      />
    );
    const seen = text(html);
    expect(seen).toContain(PAGE_EN["undo.cannot"]);
    expect(html).toContain("data-approve-cancel");
    expect(seen).not.toMatch(/Are you sure|\bYes\b|\bNo\b/);
    press("Approve · can’t be undone");
    press(PAGE_EN["decide.confirmCancel"]);
    expect(confirmed).toEqual(["confirm", "cancel"]);
  });

  it("Reject's effect is said in its step: nothing is applied", () => {
    expect(REQUEST_EN["refuse.reassure"]).toMatch(
      /reject \{Nothing is applied\./
    );
  });

  it("once decided, the outcome says where it is kept: the Audit log (a door) for an admin, Activity for a member", () => {
    state.proposal = { ...personCreate(null), status: "approved" };
    const recordedIn = (html: string) => {
      const at = html.indexOf("data-recorded-in");
      expect(at, "the outcome says where it is kept").toBeGreaterThanOrEqual(0);
      return html.slice(at, html.indexOf("</span>", at) + 7);
    };
    const admin = recordedIn(render());
    expect(text(admin)).toContain("Recorded in the Audit log");
    expect(admin).toContain('href="/audit"');
    state.role = "member";
    const member = recordedIn(render());
    // A member reads "Activity", never "Audit log", and gets no door to it.
    expect(text(member)).toContain("Recorded in Activity.");
    expect(text(member)).not.toContain("Audit log");
    expect(member).not.toContain('href="/audit"');
  });
});

/*
 * Founder dogfood, 29 Nov 2026: "Archive Automation" over an "Untitled ·
 * Automation" card whose one field named the automation ("Automation ID →
 * Generate report"): the kind written four times, the name hidden in a field.
 * The row is that proposal's shape: no stored name, the pod's ref to it.
 */
function automationArchive() {
  const id = "4f0c2a1e-1d2b-4c3d-8e9f-0a1b2c3d4e5f";
  const base = personCreate(null);
  return {
    ...base,
    targetType: "automation",
    targetId: id,
    targetName: null,
    proposalType: "archive",
    revertable: false,
    data: {
      data: { automationId: id },
      changeType: "archive",
      targetType: "automation",
    },
    request: {
      targetType: "automation",
      targetId: id,
      changeType: "archive",
      data: { automationId: id },
    },
    review: {
      changes: [
        {
          path: "automationId",
          label: "Automation ID",
          operation: "create",
          after: id,
        },
      ],
    },
    objectRefs: {
      automationId: { id, kind: "automation", name: "Generate report" },
    },
  };
}

describe("an automation archive names its automation once", () => {
  it("the header names it by the pod's ref; no card repeats it", () => {
    state.proposal = automationArchive();
    const html = render();
    expect(html).toContain('data-proposal-mark="automation"');
    expect(html).toContain('data-change-badge="archive"');
    expect(
      text(html.slice(html.indexOf("<h1"), html.indexOf("</h1>")))
    ).toContain('Archive "Generate report"');
    const page = text(html);
    expect(page).not.toMatch(/Untitled/);
    expect(page).not.toMatch(/Archive Automation/);
    // The only field pointed back at the automation: nothing left to box.
    expect(html).not.toContain("data-proposed-record");
  });
});

/*
 * Founder dogfood, 29 Nov 2026 (the "Move" page): the raw payload as fields
 * ("To: merged · Property: changeStatus · Expected from: ready"), a "Closes
 * it" chip nobody could read, and "What it made" repeating the object the
 * title names. The row is that proposal's shape, approved.
 */
function mergedMove() {
  const id = "0b6c2d1e-4f3a-4b5c-8d7e-9f0a1b2c3d4e";
  const base = personCreate(null);
  const payload = {
    entityId: id,
    property: "changeStatus",
    expectedFrom: "ready",
    to: "merged",
  };
  return {
    ...base,
    targetType: "entity",
    targetId: id,
    targetName: "lab/dev-flow-lab#7 Lane K dry-run change",
    proposalType: "transition",
    status: "approved",
    governanceReason: "LIFECYCLE_TERMINAL",
    data: { data: payload, changeType: "transition", targetType: "entity" },
    request: {
      targetType: "entity",
      targetId: id,
      changeType: "transition",
      data: payload,
    },
    review: {
      changes: [
        { path: "to", label: "To", operation: "set", after: "merged" },
        {
          path: "property",
          label: "Property",
          operation: "set",
          after: "changeStatus",
        },
        {
          path: "expectedFrom",
          label: "Expected from",
          operation: "set",
          after: "ready",
        },
      ],
    },
    statusMove: {
      property: "changeStatus",
      from: { key: "ready", label: "Ready", category: "active" },
      to: { key: "merged", label: "Merged", category: "done" },
      subjectKind: "dev_flow_lab_change",
      subjectName: "lab/dev-flow-lab#7 Lane K dry-run change",
    },
    landed: [
      {
        id,
        kind: "entity",
        name: "lab/dev-flow-lab#7 Lane K dry-run change",
        role: "updated",
        profileSlug: "dev_flow_lab_change",
      },
    ],
  };
}

describe("a lifecycle move reads as the move", () => {
  it("draws Ready → Merged, final, never the raw payload or a 'Closes it' chip", () => {
    // Still to decide: approved, the page is the entity itself, the move
    // folded under it (`proposed-entity.test.tsx`).
    state.proposal = { ...mergedMove(), status: "pending", landed: [] };
    const html = render();
    expect(
      text(html.slice(html.indexOf("<h1"), html.indexOf("</h1>")))
    ).toContain('Move "lab/dev-flow-lab#7 Lane K dry-run change" to Merged');
    // The header's glyph is the moved thing's kind, from the pod's move.
    expect(html).toContain('data-proposal-mark="dev_flow_lab_change"');
    const move = html.slice(html.indexOf("data-status-move"));
    expect(move).toContain('data-status-key="ready"');
    expect(move).toContain('data-status-key="merged"');
    expect(move).toContain("data-status-final");
    const page = text(html);
    expect(page).not.toMatch(/changeStatus|Expected from|Closes it/);
    // The move is drawn on the entity, in its status slot, inside the
    // proposed frame (W7 slice 2): never a card of its own beside it.
    const frame = html.indexOf('data-proposed-frame="proposed"');
    const record = html.indexOf('data-proposed-op="move"');
    const slot = html.indexOf("data-status-slot");
    expect(frame).toBeGreaterThan(-1);
    expect(frame).toBeLessThan(record);
    expect(record).toBeLessThan(slot);
    expect(slot).toBeLessThan(html.indexOf("data-status-move"));
    // Read: the move stands alone (no fields to mark), and an unanswered
    // read is never said as a failed one.
    expect(html).not.toContain("data-layer-unread");
  });

  /* Approved, its object's one door is the decided line's Open, never a
     "What it made" row: pinned with the live entity it now is, in
     `proposed-entity.test.tsx` ("has exactly ONE Open door"). */
});

/*
 * Founder, 4 Dec 2026 (request 4520800f): an AI asked Fixing → Fixed, then
 * Fixing → Verified; the pod merged them into ONE request with its path, and
 * the finding has since moved to Fixed. The card says where it stands and
 * what approving now does; a path still to walk offers "Approve to Verified"
 * (the primary) and "Stop at Fixed", and each sends what it says.
 */
function findingPath(movedSince?: unknown) {
  const base = mergedMove();
  const FIXING = { key: "fixing", label: "Fixing", category: "active" };
  const FIXED = { key: "fixed", label: "Fixed", category: "done" };
  const VERIFIED = { key: "verified", label: "Verified", category: "done" };
  return {
    ...base,
    status: "pending",
    landed: [],
    targetName: "Events reads hash all of a person's sessions",
    statusMove: {
      property: "status",
      from: FIXING,
      to: VERIFIED,
      path: [FIXED, VERIFIED],
      ...(movedSince ? { movedSince } : {}),
      subjectKind: "finding",
      subjectName: "Events reads hash all of a person's sessions",
    },
  };
}

describe("a move asked in two steps, and a thing that moved since", () => {
  it("draws the path and its two verbs; each sends what it says", () => {
    state.proposal = findingPath();
    const html = render();
    const move = html.slice(html.indexOf("data-status-move"));
    expect(move).toContain('data-status-via="fixed"');
    expect(move.indexOf('data-status-key="fixing"')).toBeLessThan(
      move.indexOf('data-status-key="fixed"')
    );
    expect(move.indexOf('data-status-key="fixed"')).toBeLessThan(
      move.indexOf('data-status-key="verified"')
    );
    expect(html).not.toContain("data-moved-since");
    press("Approve to Verified");
    expect(approveCalls).toEqual([{ proposalId: ids.PROPOSAL }]);
    approveCalls.length = 0;
    expect(text(html)).toContain("Stop at Fixed");
    press("stop-at:fixed");
    expect(approveCalls).toEqual([
      { proposalId: ids.PROPOSAL, stopAt: "fixed" },
    ]);
  });

  it("moved forward since: says so, and the stop already passed is gone", () => {
    state.proposal = findingPath({
      now: { key: "fixed", label: "Fixed", category: "done" },
      applies: true,
      remaining: ["verified"],
    });
    const html = render();
    expect(html).toContain('data-moved-since="applies"');
    expect(text(html)).toContain(
      "Moved since to Fixed · approving moves it Fixed → Verified"
    );
    expect(presses.has("stop-at:fixed")).toBe(false);
    press(resolveActionLabel("approve"));
    expect(approveCalls).toEqual([{ proposalId: ids.PROPOSAL }]);
  });

  it("moved back since: says it can't, and what to do", () => {
    state.proposal = findingPath({
      now: { key: "open", label: "Open", category: "open" },
      applies: false,
      refusal: "moved_back",
    });
    const html = render();
    expect(html).toContain('data-moved-since="refused"');
    expect(text(html)).toContain("Reject it, or ask for it again.");
    expect(presses.has("stop-at:fixed")).toBe(false);
  });
});

/*
 * Founder, 29 Nov 2026: a session update (the most common proposal) drew
 * "Criteria" and "ExpectedOutputs" as raw arrays and "Complete output:
 * pull-request". The row is a real `focus_session/update`'s shape.
 */
function sessionUpdate() {
  const id = "2224a34e-2e05-4b09-9e13-adb611258a81";
  const base = personCreate(null);
  const was = {
    criteria: [
      { key: "kept", statement: "Typecheck passes", check: { kind: "judge" } },
      {
        key: "gone",
        statement: "Screenshots attached",
        check: { kind: "judge" },
      },
    ],
    expectedOutputs: [{ key: "pull-request", label: "Backend PR #1420" }],
  };
  const payload = {
    id,
    sessionName: "Words lane: shared words follow-ups",
    currentStage: "pr-opened",
    completeOutput: "pull-request",
    criteria: [
      was.criteria[0],
      {
        key: "new",
        statement: "The refused word lives in the vocabulary",
        check: { kind: "judge" },
      },
    ],
    expectedOutputs: [
      {
        key: "commit-browser-61dbf0a6",
        kind: "commit",
        label: "browser@61dbf0a6 refactor(settings): switch words",
        ref: { url: "https://github.com/Synap-core/browser/commit/61dbf0a6" },
      },
    ],
  };
  return {
    ...base,
    targetType: "focus_session",
    targetId: id,
    targetName: "Words lane: shared words follow-ups",
    proposalType: "update",
    governanceReason: null,
    before: was,
    data: { data: payload, changeType: "update", targetType: "focus_session" },
    request: {
      targetType: "focus_session",
      targetId: id,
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
          path: "completeOutput",
          label: "CompleteOutput",
          operation: "update",
          after: "pull-request",
        },
      ],
    },
  };
}

describe("a session update reads as what it changes", () => {
  it("draws the step, what it marks done, the outputs and criteria it adds or drops", () => {
    state.proposal = sessionUpdate();
    const html = render();
    const view = html.slice(html.indexOf("data-session-update"));
    const seen = text(view);
    expect(seen).toContain("Pr opened");
    expect(seen).toContain("Backend PR #1420");
    expect(view).toContain('data-session-output="commit-browser-61dbf0a6"');
    expect(view).toContain(
      'href="https://github.com/Synap-core/browser/commit/61dbf0a6"'
    );
    expect(view).toMatch(/data-session-criterion="new" data-change="added"/);
    expect(view).toMatch(/data-session-criterion="gone" data-change="removed"/);
    // The criterion kept as it was is counted, not repeated.
    expect(view).not.toContain('data-session-criterion="kept"');
    // Never the payload's machine words or a raw array.
    const page = text(html);
    expect(page).not.toMatch(
      /ExpectedOutputs|CompleteOutput|pull-request|"key"/
    );
    expect(html).not.toContain("data-proposed-record");
  });
});

describe("an agent's request to move a goal", () => {
  it("is drawn as the move, in the reader's words, never as a field of the payload", () => {
    const says =
      "Moves this goal to a project you cannot see. With 3 jobs, 1 worker.";
    const payload = { id: ids.NEW, name: "Ship it", movesTo: says };
    state.proposal = {
      ...(sessionUpdate() as Record<string, unknown>),
      targetType: "track",
      targetId: ids.NEW,
      targetName: "Ship it",
      before: undefined,
      data: { data: payload, changeType: "update", targetType: "track" },
      request: {
        targetType: "track",
        targetId: ids.NEW,
        changeType: "update",
        data: payload,
      },
      review: {
        changes: [
          {
            path: "movesTo",
            label: "MovesTo",
            operation: "update",
            after: says,
          },
        ],
      },
    };
    const html = render();
    const page = text(html);
    expect(page).toContain(says);
    expect(page).toContain("couldn\u2019t be shown to you");
    expect(page).not.toContain("MovesTo");
    expect(html).not.toContain("data-proposed-record");
  });
});
