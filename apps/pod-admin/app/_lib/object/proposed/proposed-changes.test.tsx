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
 *
 * And the ONE rule of a request on its object (founder, 7 Dec 2026,
 * decision 89d5beaa; audit 7b470540): waiting, the change and ONE line
 * above the bar (never the requester chips, a reason section or the
 * request's story), for every change a page opens; decided here, ONE line
 * ("Approved by you · Undo") and no toast, whichever way it was opened;
 * decided earlier, nothing above an object whose history line holds it,
 * else one line with a door to its details; never "What it made", never
 * "Start: …", never the full request (a session's included).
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
    /** What `proposals.approve` answers. */
    approveAnswer: {} as unknown,
    /** What `proposals.offers` answers (the "Start: …" exit). */
    offers: undefined as unknown,
    /** What a re-read of `proposals.get` answers (after a decision). */
    getRefetch: undefined as unknown,
  },
  presses: new Map<string, () => void>(),
  calls: {
    approve: [] as unknown[],
    reject: [] as unknown[],
    invalidated: [] as string[],
    toasts: [] as unknown[],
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
  return {
    ...real,
    Button,
    addToast: (toast: unknown) => {
      calls.toasts.push(toast);
      return "";
    },
    closeToast() {},
  };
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
        useQuery: ({ proposalId }: { proposalId: string }) => ({
          ...loaded(state.proposals[proposalId]),
          refetch: () => state.getRefetch,
        }),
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
            return state.approveAnswer;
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
      offers: { useQuery: () => loaded(state.offers) },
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
import { NextStepAction } from "../next-step";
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
    justDecidedId: null,
    historyLine: false,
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
  calls.toasts.length = 0;
  state.proposals = {};
  state.barStep = null;
  state.approveAnswer = {};
  state.offers = undefined;
  state.getRefetch = undefined;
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

  it("draws the entity's change in place of its body, inside its own view (no request frame)", () => {
    const html = render(open());
    expect(text(html)).not.toContain(BODY);
    expect(html).toContain(`data-proposed-change="${ids.OLD}"`);
    expect(html).toContain('data-change-in-view="entity"');
    expect(html).not.toContain("data-proposed-frame");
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

describe("opened on the document: the whole document, the change inside its view", () => {
  it("draws the live document with the edit marked, and the bar", () => {
    const p = documentEdit(ids.OLD);
    state.proposals[ids.OLD] = p;
    const html = render(changes([p], { open: true }));
    expect(text(html)).not.toContain(BODY);
    expect(html).toContain('data-change-in-view="document"');
    expect(html).not.toContain("data-proposed-frame");
    const frame = html.slice(html.indexOf("data-change-view"));
    expect(frame).toContain("data-document-inline");
    expect(frame).toMatch(/<del[^>]*>.*email/);
    expect(frame).toMatch(/<ins[^>]*>.*Members/);
    expect(text(frame)).toContain("LAST-PARAGRAPH");
    expect(presses.has(APPROVE)).toBe(true);
    expect(text(html)).toContain(REJECT);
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

  it("a pending update draws the proposed page itself, full size, with no Before / After tabs", () => {
    const p = pageReplace(ids.OLD);
    state.proposals[ids.OLD] = p;
    const html = render(changes([p], { open: true }));
    expect(text(html)).not.toContain(BODY);
    // ONE frame, filling the window as the live page's does.
    expect(iframes(html)).toHaveLength(1);
    expect(html).toMatch(/data-frame-fill=""[^>]*>\s*<iframe\b/);
    expect(iframes(html)[0]).toContain("h-full w-full");
    // The proposed page and nothing to switch it: comparing versions is the
    // document's History (D1 v2, founder 7 Dec 2026).
    const panel = html.slice(html.indexOf("data-html-update"));
    expect(panel).not.toContain('aria-label="Read this change as"');
    expect(text(panel)).not.toContain("Before");
    expect(html).toContain('data-html-side="after"');
    expect(panel).toContain("NEW-HEADLINE");
    expect(panel).not.toContain("OLD-HEADLINE");
    // No preview tabs any more: no Result, no side-by-side boxes.
    expect(text(panel)).not.toContain("Result");
    expect(text(panel)).not.toContain("Before | After");
    expect(html).not.toContain("data-html-preview");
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

  it("the decided line stands 8px clear of the object under it (whiteboard report, problem 13)", () => {
    state.proposals[ids.OLD] = pageReplace(ids.OLD, "approved");
    const html = render(changes([], { decidedChangeId: ids.OLD }));
    const line = html.indexOf('data-testid="object-request-line"');
    expect(line).toBeGreaterThan(-1);
    // The wrapper carries the gap and holds the decided line; the object
    // comes after it, outside it.
    expect(html.slice(Math.max(0, line - 40), line)).toContain('class="mb-2"');
    expect(html.indexOf("data-decided-line")).toBeGreaterThan(line);
    expect(html.indexOf(BODY)).toBeGreaterThan(
      html.indexOf("data-decided-line")
    );
  });

  it("approved: the live page shows under ONE line, nothing of the change above it", () => {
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
    // No second page above it: the change is the request's details.
    expect(html).not.toContain("data-what-changed");
    expect(iframes(html)).toHaveLength(0);
    expect(html).toContain(`data-request-details="${ids.OLD}"`);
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

/** Everything a request draws above its object, before the object itself. */
const above = (html: string) => html.slice(0, html.indexOf(`<p>${BODY}`));
const count = (html: string, mark: string) => html.split(mark).length - 1;
/** An undo button, as the decided line draws it. */
const UNDO = 'data-verb="undo"';

/** The task's update, approved by you, landed on the task. */
function approvedOwner() {
  return {
    ...ownerUpdate(ids.OLD, "Ada", 2),
    status: "approved",
    approverName: "you",
    reviewedAt: new Date(Date.now() - 60_000),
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
}

/** The task an approved create made, with a step that needs the person. */
function approvedCreate() {
  const payload = {
    title: "Ship the onboarding",
    properties: { owner: "Ada" },
  };
  return {
    ...base,
    id: ids.OLD,
    status: "approved",
    reviewedAt: new Date(Date.now() - 60_000),
    targetType: "entity",
    targetId: null,
    targetName: "Ship the onboarding",
    proposalType: "create",
    createdAt: new Date(Date.now() - 3_600_000),
    data: { data: payload, changeType: "create", targetType: "entity" },
    request: { targetType: "entity", changeType: "create", data: payload },
    review: { changes: [] },
    landed: [
      {
        id: ids.TASK,
        kind: "entity",
        name: "Ship the onboarding",
        role: "created",
        profileSlug: "task",
        next: { action: "answer", reason: "owed_slot", sessionId: ids.SESSION },
      },
    ],
  };
}

/* Review 0d30741a: "Next step: Review" on the object went to `/proposal/<id>`,
   which reloaded the same page; the chip beside it opened the change in
   place. One door, one behaviour. */
describe("a door inside the object's body opens its waiting change in place", () => {
  it("the next step's Review picks the change on this page, never a reload", () => {
    const p = ownerUpdate(ids.OLD, "Ada", 2);
    const picked: string[] = [];
    const html = renderToStaticMarkup(
      <ProposedChangesDoor
        changes={changes([p], { pick: (id: string) => picked.push(id) })}
        chip={false}
      >
        <NextStepAction act={{ kind: "review", proposalId: ids.OLD }} />
      </ProposedChangesDoor>
    );
    expect(html).toContain(`data-next-step-review="${ids.OLD}"`);
    expect(html).not.toContain(`href="/proposal/${ids.OLD}"`);
    presses.get("next-step-review")!();
    expect(picked).toEqual([ids.OLD]);
  });

  it("a request not waiting on this page keeps its own page's door", () => {
    const html = renderToStaticMarkup(
      <ProposedChangesDoor changes={changes([])} chip={false}>
        <NextStepAction act={{ kind: "review", proposalId: ids.NEW }} />
      </ProposedChangesDoor>
    );
    expect(html).toContain(`href="/proposal/${ids.NEW}"`);
  });
});

/** An automation's request that sets one field (live: request d4407543). */
function fieldSet(id: string, path: string, label: string, after: unknown) {
  const key = path.replace(/^properties\./, "");
  const payload = { properties: { [key]: after } };
  return {
    ...ownerUpdate(id, "unused", 2),
    data: { data: payload, changeType: "update", targetType: "entity" },
    request: {
      targetType: "entity",
      targetId: ids.TASK,
      changeType: "update",
      data: payload,
    },
    review: { changes: [{ path, label, operation: "update", after }] },
  };
}

/* Review 0d30741a must-fix 1: Approve and Reject were offered over an empty
   change view (a field set to a bare id was dropped). The bar is drawn only
   over a change the page draws. */
describe("never the verbs over a change nothing draws", () => {
  it("a field set to an item the pod did not name: its row, then the bar", () => {
    const p = fieldSet(ids.OLD, "properties.session", "Session", ids.SESSION);
    state.proposals[ids.OLD] = p;
    const html = render(changes([p], { open: true }));
    expect(text(html)).toContain("Session");
    expect(text(html)).toContain("Another item (not named here)");
    expect(html).not.toContain(ids.SESSION);
    expect(count(html, "data-review-decision")).toBe(1);
    expect(html).not.toContain("data-empty-change");
  });

  it("a change the page cannot draw: no bar, its fields by name, the request's door", () => {
    // A machine key is never drawn as a field: the view draws nothing.
    const p = fieldSet(ids.OLD, "properties.ownerId", "Owner", ids.AGENT);
    state.proposals[ids.OLD] = p;
    const html = render(changes([p], { open: true }));
    expect(html).not.toContain("data-review-decision");
    expect(text(html)).not.toContain(APPROVE);
    expect(text(html)).not.toContain(REJECT);
    expect(html).toContain("data-empty-change");
    expect(text(html)).toContain("It changes: Owner");
    expect(html).toContain(`href="/proposal/${ids.OLD}?details=1"`);
  });
});

/* Review round 2 (8a3cf0d7): pod admin never said when a waiting change
   ends if nobody decides. Its one line says it, from the pod's end time. */
describe("the change's one line says when it ends", () => {
  it('an ending change: who, when, and "Ends <date> if nobody decides"', () => {
    const p = {
      ...ownerUpdate(ids.OLD, "Ada", 2),
      fate: { kind: "until_decided", endsAt: "2026-12-29T10:00:00.000Z" },
    };
    state.proposals[ids.OLD] = p;
    const html = render(changes([p], { open: true }));
    const line = html.slice(html.indexOf("data-change-line"));
    expect(line).toMatch(/data-change-ends="">Ends [^<]+ if nobody decides</);
  });

  it("one that waits with no end says none", () => {
    const p = {
      ...ownerUpdate(ids.OLD, "Ada", 2),
      fate: { kind: "until_decided" },
    };
    state.proposals[ids.OLD] = p;
    const html = render(changes([p], { open: true }));
    expect(html).toContain("data-change-line");
    expect(html).not.toContain("data-change-ends");
  });
});

/* The ONE rule, waiting: the change and one line above the bar, on every
   page a change opens on. */
describe("waiting, opened on its object: the change, ONE line, the bar", () => {
  const theRule = (html: string) => {
    // One line says who asked, before the one bar.
    expect(count(html, "data-change-line")).toBe(1);
    expect(count(html, "data-review-decision")).toBe(1);
    expect(html.indexOf("data-change-line")).toBeLessThan(
      html.indexOf("data-review-decision")
    );
    expect(text(html.slice(html.indexOf("data-change-line")))).toContain(
      "Claude-code"
    );
    // No requester chips, no reason and note section, no request story.
    expect(html).not.toContain("data-story-head");
    expect(html).not.toContain("data-head-part");
    expect(html).not.toContain("data-story-node");
    expect(html).not.toContain('aria-label="Why"');
  };

  it("a session's step: the session layer, then the line", () => {
    const p = { ...sessionStep(ids.OLD), governanceReason: "agent_policy" };
    state.proposals[ids.OLD] = p;
    const html = render(changes([p], { open: true }));
    expect(html).toContain('data-proposed-session="session"');
    theRule(html);
  });

  it("an HTML page's rewrite: the page's own frame, then the line", () => {
    state.document = {
      document: { type: "html", workspaceId: null },
      content: PAGE_BEFORE,
    };
    const p = pageReplace(ids.OLD);
    state.proposals[ids.OLD] = p;
    const html = render(changes([p], { open: true }));
    expect(iframes(html)).toHaveLength(1);
    theRule(html);
  });

  it("an entity's change: drawn in its own view, then the line", () => {
    const p = ownerUpdate(ids.OLD, "OWNER-AS-ASKED", 2);
    state.proposals[ids.OLD] = p;
    const html = render(changes([p], { open: true }));
    expect(html).toContain('data-change-in-view="entity"');
    theRule(html);
  });
});

describe("decided here: ONE line where the bar was, no toast", () => {
  it("Approve on the object says it on the page, never in a toast too", async () => {
    const p = ownerUpdate(ids.OLD, "OWNER-AS-ASKED", 2);
    state.proposals[ids.OLD] = p;
    state.approveAnswer = { success: true };
    const decided: string[] = [];
    render(
      changes([p], { open: true, decided: (id: string) => decided.push(id) })
    );
    presses.get(APPROVE)!();
    await vi.waitFor(() => expect(decided).toEqual([ids.OLD]));
    expect(calls.toasts).toHaveLength(0);
  });

  // Review 0d30741a: the toast is left to the page's line, so a re-read
  // that fails would leave no word that it was approved.
  it("a re-read that fails after Approve still says it was decided", async () => {
    const p = ownerUpdate(ids.OLD, "OWNER-AS-ASKED", 2);
    state.proposals[ids.OLD] = p;
    state.approveAnswer = { success: true };
    state.getRefetch = Promise.resolve({ isError: true });
    render(changes([p], { open: true }));
    presses.get(APPROVE)!();
    await vi.waitFor(() => expect(calls.toasts).toHaveLength(1));
    expect(JSON.stringify(calls.toasts[0])).toContain("Decided.");
  });

  it("an answer the line cannot say (it failed) keeps its toast", async () => {
    const p = ownerUpdate(ids.OLD, "OWNER-AS-ASKED", 2);
    state.proposals[ids.OLD] = p;
    state.approveAnswer = { success: false };
    let decided = 0;
    render(changes([p], { open: true, decided: () => (decided += 1) }));
    presses.get(APPROVE)!();
    await vi.waitFor(() => expect(decided).toBe(1));
    expect(calls.toasts).toHaveLength(1);
  });

  it("one line with one Undo, then the object; nothing else of the request", () => {
    state.proposals[ids.OLD] = approvedOwner();
    state.offers = {
      status: "ok",
      offers: [
        { kind: "process", playbookId: ids.SESSION, name: "Work a take" },
      ],
    };
    const html = render(changes([], { justDecidedId: ids.OLD }));
    const top = above(html);
    expect(count(top, "data-decided-line")).toBe(1);
    expect(count(html, UNDO)).toBe(1);
    expect(top).not.toContain("data-what-changed");
    expect(top).not.toContain("data-made");
    expect(top).not.toContain("data-start-work");
    expect(top).not.toContain("data-head-part");
    expect(top).not.toContain("data-request-details");
    expect(text(html)).toContain(BODY);
  });

  it("the same result whether it was opened through the chip or the address", () => {
    state.proposals[ids.OLD] = approvedOwner();
    // Through the chip: the address named nothing.
    const chip = render(changes([], { justDecidedId: ids.OLD }));
    // Through `?change=`: the address names it too.
    const address = render(
      changes([], { justDecidedId: ids.OLD, decidedChangeId: ids.OLD })
    );
    expect(address).toBe(chip);
    // On a page with a history line as well.
    expect(
      render(
        changes([], {
          justDecidedId: ids.OLD,
          decidedChangeId: ids.OLD,
          historyLine: true,
        })
      )
    ).toBe(chip);
  });
});

describe("undone here: the request waits again, the keyboard is not lost", () => {
  it("the panel drawn again takes the focus the Undo had (it unmounted)", () => {
    // Decided on this page, then undone: its own read says it waits again.
    state.proposals[ids.OLD] = { ...approvedOwner(), status: "pending" };
    const html = render(changes([], { justDecidedId: ids.OLD }));
    expect(html).toContain("data-took-focus");
    expect(html).toMatch(/data-proposed-change="[^"]+"[^>]*tabindex="-1"/);
  });

  it("reached by a link and still waiting: it takes nothing (the reader did not just act)", () => {
    state.proposals[ids.OLD] = { ...approvedOwner(), status: "pending" };
    const html = render(changes([], { decidedChangeId: ids.OLD }));
    expect(html).not.toContain("data-took-focus");
  });
});

describe("decided earlier, reached by a link", () => {
  it("a page with a history line: nothing above the object (the line holds it)", () => {
    state.proposals[ids.OLD] = approvedOwner();
    const html = render(
      changes([], { decidedChangeId: ids.OLD, historyLine: true })
    );
    expect(above(html)).toBe("");
    expect(html).not.toContain("data-decided-line");
    expect(count(html, UNDO)).toBe(0);
  });

  it("a page without one: ONE line with a door to the request's details", () => {
    state.proposals[ids.OLD] = approvedOwner();
    const html = render(changes([], { decidedChangeId: ids.OLD }));
    const top = above(html);
    expect(count(top, "data-decided-line")).toBe(1);
    expect(top).toContain(`data-request-details="${ids.OLD}"`);
    expect(top).toContain(`href="/proposal/${ids.OLD}?details=1"`);
    expect(top).not.toContain("data-what-changed");
    expect(top).not.toContain("data-head-part");
  });

  it("a session's request: its one line, never the full request", () => {
    state.proposals[ids.OLD] = {
      ...sessionStep(ids.OLD),
      status: "approved",
      approverName: "you",
      reviewedAt: new Date(Date.now() - 60_000),
    };
    const html = render(changes([], { decidedChangeId: ids.OLD }));
    const top = above(html);
    expect(count(top, "data-decided-line")).toBe(1);
    expect(top).toContain(`data-request-details="${ids.OLD}"`);
    // Not the request: no chips, no change, no outcome bar.
    expect(top).not.toContain("data-head-part");
    expect(top).not.toContain("data-proposed-session");
    expect(top).not.toContain("data-session-layer");
    expect(top).not.toContain("data-review-decision");
    expect(top).not.toContain("data-end-reason");
  });
});

describe("an approved create, on the object it made", () => {
  it("never lists the page's own object, never a second Needs you, never Start", () => {
    state.proposals[ids.OLD] = approvedCreate();
    state.offers = {
      status: "ok",
      offers: [
        { kind: "process", playbookId: ids.SESSION, name: "Work a take" },
      ],
    };
    for (const over of [
      { justDecidedId: ids.OLD },
      { decidedChangeId: ids.OLD },
    ]) {
      const top = above(render(changes([], over)));
      expect(top).not.toContain("data-made");
      expect(top).not.toContain(ids.TASK);
      expect(top).not.toContain("data-start-work");
      expect(top).not.toContain("Work a take");
    }
    // On the entity's page (its history line): the object alone.
    expect(
      above(
        render(changes([], { decidedChangeId: ids.OLD, historyLine: true }))
      )
    ).toBe("");
  });
});

describe("after a decision", () => {
  it("the list and the history are read again, and the page closes the change", async () => {
    const p = ownerUpdate(ids.OLD, "OWNER-AS-ASKED", 2);
    state.proposals[ids.OLD] = p;
    const decided: string[] = [];
    render(
      changes([p], { open: true, decided: (id: string) => decided.push(id) })
    );
    presses.get(APPROVE)!();
    await vi.waitFor(() => expect(decided).toEqual([ids.OLD]));
  });
});

describe("nothing named", () => {
  it("only the object", () => {
    expect(render(changes([]))).not.toContain("data-decided-line");
  });
});
