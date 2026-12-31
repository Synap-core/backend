/**
 * S1 (founder, 7 Dec 2026: "the link to an update is a link to the view
 * with, inside of it, the update"): a change waiting on a rule or a skill is
 * drawn and decided ON its page (`/open/skill/<id>?change=<request>`), the
 * door the document, entity and session pages draw. RENDERED through the
 * real page (`SkillObject`), the real door, the real request body and the
 * real decision bar, each read answered here:
 *
 *   - nothing waits: the instructions as they are;
 *   - the address names a waiting change: it is drawn in place of the
 *     instructions, in the proposed frame, with the one bar;
 *   - Approve reaches `proposals.approve` bound to the revision the page
 *     drew (a skill update acts on its own: page-only, `expectedRevision`).
 *
 * The ONE rule of a request on its object (decision 89d5beaa, audit
 * 7b470540): waiting, the text change and ONE line above the bar, never
 * the requester chips or a reason section; decided, reached by its address
 * (a rule's page has no history line), ONE line with a door to the
 * request's details, then the rule: never "What it made", "Start: …" or
 * the change folded above it.
 */
import { createElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("../../../(admin)/components/side-nav-role", () => ({
  useConsoleRole: () => "admin",
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/open/skill/x",
  useRouter: () => ({ replace() {}, push() {} }),
  useSearchParams: () => new URLSearchParams(state.search),
}));

vi.mock("next/dynamic", async () => {
  const { default: MarkdownView } = await import("../content/markdown-view");
  return { default: () => MarkdownView };
});

vi.mock("../../presence/use-request-doors", () => ({
  useSetSkillApproved: () => ({ mutate() {}, isPending: false, error: null }),
}));

const { state, presses, calls, ids } = vi.hoisted(() => ({
  state: {
    search: "",
    /** `proposals.list` (pending, by target). */
    waiting: [] as unknown[],
    /** `skills.opening`, and what the row is. */
    opening: null as unknown,
    category: "rule",
    /** `proposals.get` by id. */
    proposals: {} as Record<string, unknown>,
  },
  presses: new Map<string, () => void>(),
  calls: { approve: [] as unknown[], undo: [] as unknown[] },
  ids: {
    SKILL: "77777777-7777-4777-8777-777777777777",
    CHANGE: "11111111-1111-4111-8111-111111111111",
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
        list: { invalidate() {} },
        approvalProgress: { invalidate() {} },
      },
      activity: { list: { invalidate() {} } },
      signals: { invalidate() {} },
      skills: { get: { invalidate() {} }, list: { invalidate() {} } },
      knowhow: {
        reachesNow: { invalidate() {} },
        overview: { invalidate() {} },
      },
    }),
    surfaces: { context: { useQuery: () => ({ data: { brand: null } }) } },
    useQueries: () => [],
    personalities: {
      list: { useQuery: () => loaded({ personalities: [] }) },
    },
    skills: {
      // Who opened it to every space (`skill-opened.tsx`).
      opening: { useQuery: () => loaded(state.opening) },
      undoOpening: {
        useMutation: () => ({
          mutate: (input: unknown) => calls.undo.push(input),
          isPending: false,
          error: null,
        }),
      },
      // A pod admin's ⋯ menu on a Know-how page (`edit-form.tsx`).
      delete: { useMutation: () => ({ mutate() {}, isPending: false }) },
      // Know-how's rule body (`object-parts.tsx`): what the rule joins and runs.
      getRule: {
        useQuery: () =>
          loaded({
            rule: {
              id: ids.SKILL,
              form: "prose",
              rule: { intent: "x", behaviours: [] },
            },
            divergence: { diverged: false, behaviours: [] },
          }),
      },
      get: {
        useQuery: () =>
          loaded({
            skill: {
              id: ids.SKILL,
              name: "ui-start",
              slug: state.category === "rule" ? "rules/ui-start" : "send-mail",
              kind: "instruction",
              category: state.category,
              approved: true,
              approvedStatus: "approved",
              workspaceId: null,
              body: "LIVE-BODY of the rule as it is now.",
              createdAt: new Date(Date.now() - 86_400_000),
            },
          }),
      },
    },
    workspaces: {
      list: { useQuery: () => loaded([]) },
      get: { useQuery: () => ({ data: undefined }) },
    },
    proposals: {
      list: {
        useQuery: () =>
          loaded({ items: state.waiting, pagination: { hasMore: false } }),
      },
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
      offers: { useQuery: () => loaded(undefined) },
      approvalProgress: { useQuery: () => loaded(null) },
      repairOptions: {
        useQuery: () => loaded({ repairable: false, missingKind: "widget" }),
      },
      repair: { useMutation: () => ({ mutate() {}, isPending: false }) },
    },
    focusSessions: { get: { useQuery: () => loaded(undefined) } },
    playbooks: { get: { useQuery: () => loaded(undefined) } },
    profiles: { get: { useQuery: () => ({ data: undefined }) } },
    entities: { get: { useQuery: () => loaded(undefined) } },
    lifecycle: { statusOf: { useQuery: () => loaded(undefined) } },
    documents: { get: { useQuery: () => loaded(undefined) } },
    signals: {
      needsYou: { useQuery: () => loaded(undefined) },
      list: { useQuery: () => loaded({ signals: [] }) },
    },
    governanceRules: {
      actionModes: { useQuery: () => ({ data: undefined }) },
      create: { useMutation: () => ({ mutate() {}, isPending: false }) },
      setActionMode: { useMutation: () => ({ mutate() {}, isPending: false }) },
    },
  },
}));

import { resolveActionLabel } from "@synap-core/types/vocabulary";
import { SkillObject } from "./skill-object";
import type { ObjectFrame } from "./object-frame";

const APPROVE = resolveActionLabel("approve");

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

/** The page's body only: the frame draws its children, nothing else. */
const FRAME: ObjectFrame = {
  loading: (label) => <p>{label}</p>,
  failure: () => <p>FAILED</p>,
  object: (props) => <main>{props.children as ReactNode}</main>,
};

/** An agent's edit of the rule's text (shaped like proposal f6cfb602). */
function ruleEdit() {
  const data = { id: ids.SKILL, body: "AFTER-BODY the rule as the AI asks." };
  return {
    id: ids.CHANGE,
    workspaceId: null,
    status: "pending",
    targetType: "skill",
    targetId: ids.SKILL,
    targetName: "ui-start",
    proposalType: "update",
    agentUserId: ids.AGENT,
    governanceReason: null,
    createdAt: new Date(Date.now() - 3 * 3_600_000),
    authorName: "Claude-code",
    agentActorName: "Claude-code",
    principal: { kind: "delegated", name: "Grace Hopper" },
    revertable: true,
    revisionHistory: [{ at: "2026-12-07T08:00:00.000Z" }],
    data: { data, changeType: "update", targetType: "skill" },
    request: {
      targetType: "skill",
      targetId: ids.SKILL,
      changeType: "update",
      data,
    },
    review: {
      changes: [
        {
          path: "body",
          label: "Body",
          operation: "update",
          before: "LIVE-BODY of the rule as it is now.",
          after: data.body,
          valueType: "string",
        },
      ],
    },
  };
}

const render = () =>
  renderToStaticMarkup(<SkillObject id={ids.SKILL} frame={FRAME} />);

beforeEach(() => {
  presses.clear();
  calls.approve.length = 0;
  state.search = "";
  state.waiting = [];
  state.proposals = {};
  state.opening = null;
  state.category = "rule";
  calls.undo.length = 0;
});

describe("a skill a person opened to every space", () => {
  const opening = (more: object = {}) => ({
    skillName: "send_mail",
    at: new Date(),
    by: { id: "p", name: "Ann" },
    own: false,
    spaces: [{ id: "s", name: "Mailroom" }],
    privateSpaces: 0,
    mayUndo: true,
    ...more,
  });
  const drawn = (o: unknown) => {
    state.category = "howto";
    state.opening = o;
    return text(render());
  };

  it("says who and from where, and Undo reaches the pod", () => {
    const out = drawn(opening());
    expect(out).toContain("Ann opened send_mail to every space");
    expect(out).toContain("it was in Mailroom");
    presses.get("Undo")!();
    expect(calls.undo).toEqual([{ id: ids.SKILL }]);
  });

  it("a reader who may not undo it gets no button; any other skill says nothing", () => {
    expect(
      drawn(opening({ spaces: [], privateSpaces: 1, mayUndo: false }))
    ).toContain("Ann opened send_mail");
    expect(presses.has("Undo")).toBe(false);
    expect(drawn(null)).not.toContain("to every space");
  });

  it("names no private space, only that there is one", () => {
    expect(drawn(opening({ spaces: [], privateSpaces: 1 }))).toContain(
      "it was in a private space"
    );
  });
});

describe("a change waiting on a rule, drawn and decided on its page", () => {
  it("nothing waits: the instructions as they are, no change drawn", () => {
    const html = render();
    expect(text(html)).toContain("LIVE-BODY");
    expect(html).not.toContain("data-proposed-change=");
    expect(html).not.toContain("data-proposed-changes");
  });

  it("one waits: the chip says so over the instructions", () => {
    const p = ruleEdit();
    state.waiting = [p];
    state.proposals[p.id] = p;
    const html = render();
    expect(html).toContain('data-proposed-changes="chip"');
    expect(text(html)).toContain("1 proposed change");
    expect(text(html)).toContain("LIVE-BODY");
  });

  it("the address names it (`?change=`): drawn in place of the instructions, in the proposed frame", () => {
    const p = ruleEdit();
    state.waiting = [p];
    state.proposals[p.id] = p;
    state.search = `change=${p.id}`;
    const html = render();
    expect(html).toContain(`data-proposed-change="${p.id}"`);
    expect(html).toContain('data-proposed-frame="proposed"');
    expect(text(html)).toContain("AFTER-BODY");
    expect(text(html)).toContain("Show as it is now");
    expect(presses.has(APPROVE)).toBe(true);
  });

  it("Approve reaches proposals.approve for this request, bound to the revision drawn", async () => {
    const p = ruleEdit();
    state.waiting = [p];
    state.proposals[p.id] = p;
    state.search = `change=${p.id}`;
    render();
    presses.get(APPROVE)!();
    await vi.waitFor(() => expect(calls.approve).toHaveLength(1));
    expect(calls.approve[0]).toMatchObject({
      proposalId: ids.CHANGE,
      expectedRevision: 1,
    });
  });
});

describe("the request on the rule's page, said once", () => {
  it("waiting: the change, then ONE line who asked, then the bar; no chips, no reason section", () => {
    const p = { ...ruleEdit(), governanceReason: "agent_policy" };
    state.waiting = [p];
    state.proposals[p.id] = p;
    state.search = `change=${p.id}`;
    const html = render();
    expect(html.split("data-change-line").length - 1).toBe(1);
    const line = html.indexOf("data-change-line");
    expect(line).toBeGreaterThan(html.indexOf("AFTER-BODY"));
    expect(html.indexOf("data-review-decision")).toBeGreaterThan(line);
    expect(html).not.toContain("data-story-head");
    expect(html).not.toContain("data-head-part");
    expect(html).not.toContain('aria-label="Why"');
  });

  it("decided, reached by its address: ONE line with Details, then the rule as it is", () => {
    const p = {
      ...ruleEdit(),
      status: "approved",
      approverName: "you",
      reviewedAt: new Date(Date.now() - 60_000),
      landed: [
        {
          id: ids.SKILL,
          kind: "skill",
          name: "ui-start",
          role: "updated",
          next: null,
        },
      ],
    };
    state.proposals[p.id] = p;
    state.search = `change=${p.id}`;
    const html = render();
    const live = html.indexOf("LIVE-BODY");
    expect(live).toBeGreaterThan(-1);
    const top = html.slice(0, live);
    expect(top.split("data-decided-line").length - 1).toBe(1);
    expect(top).toContain(`data-request-details="${ids.CHANGE}"`);
    expect(top).toContain(`href="/proposal/${ids.CHANGE}?details=1"`);
    expect(top).not.toContain("data-what-changed");
    expect(top).not.toContain("data-made");
    expect(top).not.toContain("data-start-work");
    expect(top).not.toContain("AFTER-BODY");
    expect(html).not.toContain("data-review-decision");
  });
});

describe("Know-how's parts on a rule's page (founder, 10–11 Dec 2026)", () => {
  it("draws a plain-words rule as its words alone: nothing joined, nothing run, no Tool history line", () => {
    const out = text(render());
    expect(out).toContain("LIVE-BODY");
    expect(out).not.toContain("Agents know");
    expect(out).not.toContain("Runs");
    // A Tool's "why there is no history" never shows on a Know-how page.
    expect(out).not.toContain("no history to show");
  });

  it("offers an admin the door to make the pod stop it (Exceptions)", () => {
    const html = render();
    // Exceptions' Add form, opened with this rule named (W3's address). A
    // pod-wide rule names no space.
    expect(html).toContain(`href="/approvals?add=1&amp;fromRule=${ids.SKILL}"`);
  });
});
