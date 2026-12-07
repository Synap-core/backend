/**
 * Wave 7 slice 4: a change waiting on a document, an entity or a session is
 * decided ON the object's page (design fe9803a4 §3.2 / §3.3, founder F5 and
 * F6). RENDERED (react-dom/server; pod-admin's vitest runs in node) through
 * the real door, the real request body (`ProposalReviewBody`,
 * `place="object"`) and the real decision bar (`DecisionBar`), each read
 * answered here:
 *
 *   - the chip, omitted when nothing waits, a failed read said with Try again;
 *   - opened, the change drawn in place of the object's body, through the
 *     request page's own layer, for a document, an entity and a session;
 *   - Approve reaches `proposals.approve`, Reject `proposals.reject`;
 *   - two waiting: one at a time, oldest first, a picker, the overlap said;
 *   - a request that needs a choice only its page offers: a door, no verbs.
 */
import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("../../../(admin)/components/side-nav-role", () => ({
  useConsoleRole: () => "admin",
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/open/entity/x",
  useRouter: () => ({ replace() {}, push() {} }),
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("next/dynamic", async () => {
  const { default: MarkdownView } = await import("../content/markdown-view");
  return { default: () => MarkdownView };
});

const { state, presses, calls, ids } = vi.hoisted(() => ({
  state: {
    /** `proposals.get` by id. */
    proposals: {} as Record<string, unknown>,
    /** What `documents.get` answers. */
    document: undefined as unknown,
    /** What `focusSessions.get` answers. */
    session: undefined as unknown,
    /** The decision bar's first step, forced (null = its own). */
    barStep: null as null | string,
  },
  presses: new Map<string, () => void>(),
  calls: {
    approve: [] as unknown[],
    reject: [] as unknown[],
    invalidated: [] as string[],
  },
  ids: {
    OLD: "11111111-1111-4111-8111-111111111111",
    NEW: "12121212-1212-4212-8212-121212121212",
    TASK: "77777777-7777-4777-8777-777777777777",
    DOC: "66666666-6666-4666-8666-666666666666",
    SESSION: "2224a34e-2e05-4b09-9e13-adb611258a81",
    AGENT: "55555555-5555-4555-8555-555555555555",
  },
}));

/* The decision bar's step ("verbs" | "confirming" | "rejecting"), forced so a
   static render can show the Reject sheet; every other state is React's. */
vi.mock("react", async (importOriginal) => {
  const real = await importOriginal<typeof import("react")>();
  return {
    ...real,
    useState: ((init: unknown) =>
      init === "verbs" && state.barStep
        ? [state.barStep, () => {}]
        : real.useState(init)) as unknown as typeof real.useState,
  };
});

/* Record each button's press under its text, and render the real one. */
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

const loaded = (data: unknown) => ({
  data,
  isLoading: false,
  isFetching: false,
  error: null,
  isError: false,
  refetch() {},
});

vi.mock("../../../../lib/trpc", async () => ({
  trpc: {
    presence: (
      await import("../../presence/__tests__/trpc-double")
    ).presenceTrpcDouble(),
    useUtils: () => ({
      proposals: {
        invalidate() {},
        get: { getData: () => undefined },
        list: { invalidate: () => calls.invalidated.push("proposals.list") },
        approvalProgress: { invalidate() {} },
      },
      activity: {
        list: { invalidate: () => calls.invalidated.push("activity.list") },
      },
      signals: { invalidate() {} },
    }),
    surfaces: { context: { useQuery: () => ({ data: { brand: null } }) } },
    useQueries: () => [],
    proposals: {
      get: {
        useQuery: ({ proposalId }: { proposalId: string }) =>
          loaded(state.proposals[proposalId]),
      },
      source: {
        useQuery: () => ({
          data: {
            targets: [{ kind: "agent", id: ids.AGENT, label: "Claude-code" }],
          },
          isFetched: true,
        }),
      },
      approve: {
        useMutation: () => ({
          mutate: (input: unknown) => calls.approve.push(input),
          mutateAsync: async (input: unknown) => {
            calls.approve.push(input);
            return {};
          },
          isPending: false,
        }),
      },
      reject: {
        useMutation: () => ({
          mutate: (input: unknown) => calls.reject.push(input),
          isPending: false,
        }),
      },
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
      offers: { useQuery: () => loaded(undefined) },
      approvalProgress: { useQuery: () => loaded(null) },
      repairOptions: {
        useQuery: () => loaded({ repairable: false, missingKind: "widget" }),
      },
      repair: { useMutation: () => ({ mutate() {}, isPending: false }) },
    },
    focusSessions: { get: { useQuery: () => loaded(state.session) } },
    playbooks: { get: { useQuery: () => loaded(undefined) } },
    profiles: { get: { useQuery: () => ({ data: undefined }) } },
    entities: { get: { useQuery: () => loaded(undefined) } },
    lifecycle: { statusOf: { useQuery: () => loaded(undefined) } },
    documents: { get: { useQuery: () => loaded(state.document) } },
    signals: {
      needsYou: { useQuery: () => loaded(undefined) },
      list: { useQuery: () => loaded({ signals: [] }) },
    },
    workspaces: { get: { useQuery: () => ({ data: undefined }) } },
    governanceRules: {
      actionModes: { useQuery: () => ({ data: undefined }) },
      create: { useMutation: () => ({ mutate() {}, isPending: false }) },
      setActionMode: { useMutation: () => ({ mutate() {}, isPending: false }) },
    },
  },
}));

import { resolveActionLabel } from "@synap-core/types/vocabulary";
import {
  ProposedChangesDoor,
  type PendingRead,
  type ProposedChanges,
} from "./proposed-changes";
import {
  oldestFirst,
  overlapping,
  type PendingChange,
} from "./proposed-changes-model";

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

const BODY = "THE-OBJECT-AS-IT-IS-NOW";
const APPROVE = resolveActionLabel("approve");
const REJECT = `${resolveActionLabel("reject", "imperative")}…`;

const base = {
  workspaceId: null,
  status: "pending",
  agentUserId: ids.AGENT,
  governanceReason: null,
  authorName: "Claude-code",
  agentActorName: "Claude-code",
  principal: { kind: "delegated", name: "Grace Hopper" },
  revertable: true,
};

/** An entity update: the task's owner, set by the agent. */
function ownerUpdate(id: string, owner: string, hoursAgo: number) {
  const payload = { properties: { owner } };
  return {
    ...base,
    id,
    targetType: "entity",
    targetId: ids.TASK,
    targetName: "Ship the onboarding",
    proposalType: "update",
    createdAt: new Date(Date.now() - hoursAgo * 3_600_000),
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
          after: owner,
        },
      ],
    },
  };
}

/** The live Markdown document an edit is placed in. */
const GUIDE = [
  "# Onboarding guide",
  "Invite your team by email from Settings.",
  "LAST-PARAGRAPH pay monthly.",
].join("\n\n");

function documentEdit(id: string) {
  const payload = {
    id: ids.DOC,
    title: "Onboarding guide",
    documentId: ids.DOC,
    ops: [{ op: "replace_section", sectionId: "s1", content: "x" }],
    preview: [
      {
        sectionId: null,
        title: null,
        before: "Invite your team by email from Settings.",
        after: "Invite your team from Settings and Members.",
      },
    ],
    baseVersion: 1,
  };
  return {
    ...base,
    id,
    targetType: "document",
    targetId: ids.DOC,
    targetName: "Onboarding guide",
    proposalType: "update",
    createdAt: new Date(Date.now() - 3_600_000),
    data: { data: payload, changeType: "update", targetType: "document" },
    request: {
      targetType: "document",
      targetId: ids.DOC,
      changeType: "update",
      data: payload,
    },
    review: { changes: [] },
  };
}

/** An HTML page (an agent's report) and its whole-page replacement. */
const PAGE_HEAD =
  "<!doctype html><html><head><style>:root{--a:1}</style></head>";
const PAGE_BEFORE = `${PAGE_HEAD}<body><h1>OLD-HEADLINE</h1></body></html>`;
const PAGE_AFTER = `${PAGE_HEAD}<body><h1>NEW-HEADLINE</h1></body></html>`;

function pageReplace(id: string, status = "pending") {
  const payload = {
    id: ids.DOC,
    title: "Weekly report",
    documentId: ids.DOC,
    ops: [{ op: "replace_all", content: PAGE_AFTER }],
    preview: [{ sectionId: null, title: null, before: "old", after: "new" }],
    baseVersion: 1,
  };
  return {
    ...base,
    id,
    status,
    targetType: "document",
    targetId: ids.DOC,
    targetName: "Weekly report",
    proposalType: "update",
    createdAt: new Date(Date.now() - 3_600_000),
    data: {
      data: payload,
      changeType: "update",
      targetType: "document",
      ...(status === "approved"
        ? {
            materialized: {
              documentEdit: {
                documentId: ids.DOC,
                granularity: "body",
                changes: [
                  {
                    before: PAGE_BEFORE,
                    after: PAGE_AFTER,
                    title: null,
                    sectionId: null,
                  },
                ],
              },
            },
          }
        : {}),
    },
    request: {
      targetType: "document",
      targetId: ids.DOC,
      changeType: "update",
      data: payload,
    },
    review: { changes: [] },
  };
}

const iframes = (html: string) => html.match(/<iframe\b[^>]*>/g) ?? [];

function sessionStep(id: string) {
  const payload = { id: ids.SESSION, currentStage: "review" };
  return {
    ...base,
    id,
    targetType: "focus_session",
    targetId: ids.SESSION,
    targetName: "Ship the pricing page",
    proposalType: "update",
    createdAt: new Date(Date.now() - 3_600_000),
    revertable: false,
    sessionStage: { key: "review", label: "Review with the team" },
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
          path: "currentStage",
          label: "CurrentStage",
          operation: "update",
          after: "review",
        },
      ],
    },
  };
}

/** The door's state as an object page holds it, drawn without React state. */
function changes(
  items: PendingChange[],
  over: Partial<ProposedChanges> & { read?: PendingRead } = {}
): ProposedChanges {
  const ordered = oldestFirst(items);
  return {
    read: {
      status: "ok",
      items: ordered,
      more: false,
      overlap: overlapping(ordered),
    },
    open: false,
    shown: ordered[0] ?? null,
    toggle() {},
    pick() {},
    close() {},
    decided() {},
    decidedChangeId: null,
    ...over,
  };
}

const render = (c: ProposedChanges, chip = true) =>
  renderToStaticMarkup(
    <ProposedChangesDoor changes={c} chip={chip}>
      <p>{BODY}</p>
    </ProposedChangesDoor>
  );

beforeEach(() => {
  presses.clear();
  calls.approve.length = 0;
  calls.reject.length = 0;
  calls.invalidated.length = 0;
  state.proposals = {};
  state.barStep = null;
  state.document = {
    document: { type: "markdown", workspaceId: null },
    content: GUIDE,
  };
  state.session = {
    id: ids.SESSION,
    title: "Ship the pricing page",
    currentStage: "build",
    stages: [
      { key: "build", name: "Build the page" },
      { key: "review", name: "Review with the team" },
    ],
    criteria: [],
    expectedOutputs: [],
  };
});

describe("the chip", () => {
  it("nothing waits: nothing is drawn, the object is", () => {
    const html = render(changes([]));
    expect(html).not.toContain("data-proposed-changes");
    expect(text(html)).toContain(BODY);
  });

  it("while the list is read, nothing is drawn yet", () => {
    const html = render(changes([], { read: { status: "loading" } }));
    expect(html).not.toContain("data-proposed-changes");
    expect(text(html)).toContain(BODY);
  });

  it("a failed read says so, with Try again, never 'nothing waits'", () => {
    let retried = 0;
    const html = render(
      changes([], { read: { status: "failed", retry: () => (retried += 1) } })
    );
    expect(html).toContain('data-proposed-changes="failed"');
    expect(text(html)).toContain("Couldn’t check for proposed changes.");
    presses.get("Try again")!();
    expect(retried).toBe(1);
    // The object is still drawn under it.
    expect(text(html)).toContain(BODY);
  });

  it("one waits: '1 proposed change', closed, over the object as it is", () => {
    const html = render(changes([ownerUpdate(ids.OLD, "Ada", 2)]));
    expect(html).toContain('data-proposed-changes="chip"');
    expect(html).toContain('aria-expanded="false"');
    expect(text(html)).toContain("1 proposed change");
    expect(text(html)).toContain(BODY);
    expect(html).not.toContain("data-proposed-change=");
  });

  it("on an entity the history line draws the chip: the door draws none", () => {
    const html = render(changes([ownerUpdate(ids.OLD, "Ada", 2)]), false);
    expect(html).not.toContain("data-proposed-changes");
  });
});

describe("opened on the entity: its fields with the change, the one bar", () => {
  const open = () => {
    const p = ownerUpdate(ids.OLD, "OWNER-AS-ASKED", 2);
    state.proposals[ids.OLD] = p;
    return changes([p], { open: true });
  };

  it("draws the entity's change in place of its body, in the proposed frame", () => {
    const html = render(open());
    expect(text(html)).not.toContain(BODY);
    expect(html).toContain(`data-proposed-change="${ids.OLD}"`);
    expect(html).toContain('data-proposed-frame="proposed"');
    expect(text(html)).toContain("OWNER-AS-ASKED");
    // No door back to the object the reader is on, no Advanced.
    expect(html).not.toContain("data-updated-object");
    expect(text(html)).not.toContain("Proposal id");
    expect(text(html)).toContain("Show as it is now");
  });

  it("Approve goes through proposals.approve, for this request", async () => {
    render(open());
    presses.get(APPROVE)!();
    await vi.waitFor(() => expect(calls.approve).toHaveLength(1));
    expect(calls.approve[0]).toMatchObject({ proposalId: ids.OLD });
  });

  it("Reject goes through proposals.reject, from its sheet", () => {
    const html = render(open());
    expect(text(html)).toContain(REJECT);
    state.barStep = "rejecting";
    const sheet = render(open());
    expect(sheet).toContain('data-refuse-sheet="proposal"');
    presses.get("Reject and tell the AI")!();
    expect(calls.reject).toEqual([{ proposalId: ids.OLD, reason: undefined }]);
  });
});

describe("opened on the document: the whole document, the change in place", () => {
  it("draws the live document with the edit marked, and the bar", () => {
    const p = documentEdit(ids.OLD);
    state.proposals[ids.OLD] = p;
    const html = render(changes([p], { open: true }));
    expect(text(html)).not.toContain(BODY);
    const frame = html.slice(html.indexOf('data-proposed-frame="proposed"'));
    expect(frame).toContain("data-document-inline");
    expect(frame).toMatch(/<del[^>]*>.*email/);
    expect(frame).toMatch(/<ins[^>]*>.*Members/);
    expect(text(frame)).toContain("LAST-PARAGRAPH");
    expect(presses.has(APPROVE)).toBe(true);
    expect(text(html)).toContain(REJECT);
  });

  /* D2 v2 (founder, 7 Dec 2026): on its own page the change is ONE slim bar
     over the document, never the request's head and story. */
  it("one slim bar over it: who asks, 'What changed' folded, the verbs; no request head", () => {
    const p = documentEdit(ids.OLD);
    state.proposals[ids.OLD] = p;
    const html = render(changes([p], { open: true }));
    const bar = html.slice(
      html.indexOf("data-document-change-bar"),
      html.indexOf('data-proposed-frame="proposed"')
    );
    expect(html).toContain('data-document-change-bar="waiting"');
    expect(text(bar)).toContain("Claude-code proposes changes");
    expect(bar).toContain('aria-expanded="false"');
    expect(text(bar)).toContain("What changed");
    expect(bar).toContain(APPROVE);
    expect(html).not.toContain("data-story-head");
    expect(html).not.toContain("data-story-node");
    // The full request stays one door away.
    expect(html).toContain(`/proposal/${ids.OLD}?details=1`);
  });
});

/* S4 (founder, 7 Dec 2026: "the link to an update is a link to the view
   with, inside of it, the update"): an HTML page's update is drawn in the
   page's own full-size frame, Before / After a toggle on that one frame. */
describe("opened on an HTML page: the page's own frame, Before / After", () => {
  beforeEach(() => {
    state.document = {
      document: { type: "html", workspaceId: null },
      content: PAGE_BEFORE,
    };
  });

  /* D1 v2 (founder, 7 Dec 2026): the page is the main view. The proposed
     page itself, full size, under ONE slim bar; comparing versions lives in
     the document's History, never in tabs over the page. */
  it("a pending update draws the proposed page itself, full size, under one slim bar", () => {
    const p = pageReplace(ids.OLD);
    state.proposals[ids.OLD] = p;
    const html = render(changes([p], { open: true }));
    expect(text(html)).not.toContain(BODY);
    // ONE frame, filling the window as the live page's does.
    expect(iframes(html)).toHaveLength(1);
    expect(html).toMatch(/data-frame-fill=""[^>]*>\s*<iframe\b/);
    expect(iframes(html)[0]).toContain("h-full w-full");
    // The proposed page, and nothing to switch it.
    const panel = html.slice(html.indexOf("data-html-update"));
    expect(html).toContain('data-html-side="after"');
    expect(panel).toContain("NEW-HEADLINE");
    expect(panel).not.toContain("OLD-HEADLINE");
    expect(panel).not.toContain('aria-label="Read this change as"');
    expect(text(panel)).not.toContain("Before");
    expect(html).not.toContain("data-html-preview");
    // One slim bar: who asks, as a new version; no request head or story.
    expect(html).toContain('data-document-change-bar="waiting"');
    expect(text(html)).toContain("Claude-code proposes a new version");
    expect(html).not.toContain("data-story-head");
    // Decided on the page, with the one bar.
    expect(presses.has(APPROVE)).toBe(true);
  });

  it("After mounts no bridge, and the frame says so in one line", () => {
    const p = pageReplace(ids.OLD);
    state.proposals[ids.OLD] = p;
    const html = render(changes([p], { open: true }));
    expect(iframes(html)[0]).toContain('data-frame-reads="none"');
    expect(html).not.toContain(`data-frame-reads="document:`);
    expect(text(html)).toContain(
      "Not approved yet: this page reads none of your data."
    );
  });

  it("approved: the live page shows, the change folded and never filling", () => {
    state.proposals[ids.OLD] = {
      ...pageReplace(ids.OLD, "approved"),
      landed: [
        {
          id: ids.DOC,
          kind: "document",
          name: "Weekly report",
          role: "updated",
          next: null,
        },
      ],
    };
    const html = render(changes([], { decidedChangeId: ids.OLD }));
    expect(html).toContain("data-decided-line");
    // The page as it is now, once, after the decided line.
    expect(text(html)).toContain(BODY);
    expect(html.indexOf("data-decided-line")).toBeLessThan(html.indexOf(BODY));
    // What changed, folded: the same frame, inline, reading nothing.
    const fold = html.slice(
      html.indexOf("data-what-changed"),
      html.indexOf(BODY)
    );
    expect(fold).toContain('data-html-side="after"');
    expect(fold).not.toContain("data-frame-fill");
    for (const f of iframes(fold)) {
      expect(f).toContain('data-frame-reads="none"');
    }
  });
});

describe("opened on the session: the step it moves to, on the session", () => {
  it("draws the session layer, and the bar", () => {
    const p = sessionStep(ids.OLD);
    state.proposals[ids.OLD] = p;
    const html = render(changes([p], { open: true }));
    expect(text(html)).not.toContain(BODY);
    expect(html).toContain('data-proposed-session="session"');
    expect(html).toContain("data-session-layer");
    expect(text(html)).toContain("Review with the team");
    expect(presses.has(APPROVE)).toBe(true);
  });
});

describe("several waiting: one at a time, oldest first", () => {
  const two = () => {
    // Listed newest first, as the pod answers.
    const newer = ownerUpdate(ids.NEW, "NEWER-OWNER", 1);
    const older = ownerUpdate(ids.OLD, "OLDER-OWNER", 5);
    state.proposals[ids.NEW] = newer;
    state.proposals[ids.OLD] = older;
    return [newer, older];
  };

  it("the chip counts them and says they overlap", () => {
    const html = render(changes(two()));
    expect(text(html)).toContain("2 proposed changes");
    expect(html).toContain("data-proposed-overlap");
    expect(text(html)).toContain("they overlap");
  });

  it("opened, the oldest is drawn, never both merged, with a picker '1 of 2'", () => {
    const html = render(changes(two(), { open: true }));
    expect(html).toContain(`data-proposed-change="${ids.OLD}"`);
    expect(text(html)).toContain("OLDER-OWNER");
    expect(text(html)).not.toContain("NEWER-OWNER");
    expect(text(html)).toContain("1 of 2");
    const picks = [...html.matchAll(/data-proposed-pick="([^"]+)"/g)].map(
      (m) => m[1]
    );
    expect(picks).toEqual([ids.OLD, ids.NEW]);
    expect(html).toMatch(
      new RegExp(`data-proposed-pick="${ids.OLD}"[^>]*aria-current="true"`)
    );
    expect(html).toContain("data-proposed-overlap-note");
  });

  it("the picked one is drawn alone", () => {
    const items = two();
    const c = changes(items, { open: true });
    const html = render({
      ...c,
      shown: c.read.status === "ok" ? c.read.items[1]! : null,
    });
    expect(text(html)).toContain("NEWER-OWNER");
    expect(text(html)).not.toContain("OLDER-OWNER");
    expect(text(html)).toContain("2 of 2");
  });

  it("two that touch different fields are not said to overlap", () => {
    const a = ownerUpdate(ids.OLD, "Ada", 5);
    const b = {
      ...ownerUpdate(ids.NEW, "x", 1),
      request: { data: { properties: { due: "2026-12-24" } } },
    };
    const html = render(changes([a, b]));
    expect(text(html)).toContain("2 proposed changes");
    expect(html).not.toContain("data-proposed-overlap");
  });
});

describe("a request that needs a choice only its page offers", () => {
  it("a tool run: a door to its request page, never the verbs", () => {
    const p = {
      ...ownerUpdate(ids.OLD, "Ada", 2),
      review: {
        toolRun: { action: "hcloud_create_server", parameters: [] },
      },
    };
    state.proposals[ids.OLD] = p;
    const html = render(changes([p], { open: true }));
    expect(html).toContain("data-decide-there");
    expect(html).toContain(`/proposal/${ids.OLD}`);
    expect(presses.has(APPROVE)).toBe(false);
    expect(text(html)).not.toContain(REJECT);
  });
});

describe("after a decision", () => {
  it("the list and the history are read again, and the page closes the change", async () => {
    const p = ownerUpdate(ids.OLD, "OWNER-AS-ASKED", 2);
    state.proposals[ids.OLD] = p;
    let decided = 0;
    render(changes([p], { open: true, decided: () => (decided += 1) }));
    presses.get(APPROVE)!();
    await vi.waitFor(() => expect(decided).toBe(1));
  });
});

describe("a request the address named, decided: on the object, not the card", () => {
  it("the decided line and 'What changed' folded, then the object as it is", () => {
    state.proposals[ids.OLD] = {
      ...ownerUpdate(ids.OLD, "Ada", 2),
      status: "approved",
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
    };
    const html = render(changes([], { decidedChangeId: ids.OLD }));
    expect(html).toContain("data-decided-line");
    expect(html).toContain("data-what-changed");
    // The object is not drawn inside itself, and is drawn once, after.
    expect(html).not.toContain("data-live-object");
    expect(html.indexOf("data-decided-line")).toBeLessThan(html.indexOf(BODY));
    expect(text(html)).toContain(BODY);
  });

  it("nothing named: only the object", () => {
    expect(render(changes([]))).not.toContain("data-decided-line");
  });
});
