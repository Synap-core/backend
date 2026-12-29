/**
 * A FAILED REQUEST, drawn through the ONE reader of who fixes it now
 * (`failureHandlingView`, decision A1, founder 3 Dec 2026), RENDERED
 * (react-dom/server; pod-admin's vitest runs in node), on the whole review:
 *  - sent back to the AI that asked: its state line, NO Approve (nor any
 *    verb) while the AI holds it, and no repair asked of the pod;
 *  - the person's: "Needs you: …" and exactly ONE action, the bar empty;
 *  - a failed read of what can be fixed says so, with Try again, beside the
 *    one action; never "nothing to fix";
 *  - CONTROL: a failure the pod never stamped draws as before (Approve).
 */
import { createElement } from "react";
import { describe, expect, it, beforeEach, afterEach, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";
import { resolveActionLabel } from "@synap-core/types/vocabulary";

vi.mock("../../(admin)/components/side-nav-role", () => ({
  useConsoleRole: () => "admin",
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/proposal",
  useRouter: () => ({ replace() {}, push() {} }),
}));

const { state, menuProps } = vi.hoisted(() => ({
  state: {
    proposal: null as unknown,
    approving: false,
    rejecting: false,
    /** The repair-options read failed. */
    repairFailed: false,
    /** The repair-options read was asked (enabled). */
    repairAsked: [] as boolean[],
  },
  menuProps: {
    always: null as null | Record<string, unknown>,
    never: null as null | Record<string, unknown>,
  },
}));

/* The real menus, with their props recorded. */
vi.mock("./AlwaysApproveMenu", async (importOriginal) => {
  const real = await importOriginal<typeof import("./AlwaysApproveMenu")>();
  return {
    ...real,
    AlwaysApproveMenu: (props: Record<string, unknown>) => {
      menuProps.always = props;
      return createElement(real.AlwaysApproveMenu, props as never);
    },
    RejectNeverMenu: (props: Record<string, unknown>) => {
      menuProps.never = props;
      return createElement(real.RejectNeverMenu, props as never);
    },
  };
});

vi.mock("../../../lib/trpc", async () => ({
  trpc: {
    presence: (
      await import("../../_lib/presence/__tests__/trpc-double")
    ).presenceTrpcDouble(),
    useUtils: () => ({}),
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
      source: { useQuery: () => ({ data: { targets: [] } }) },
      approve: {
        useMutation: () => ({
          mutate() {},
          mutateAsync: async () => ({}),
          isPending: state.approving,
        }),
      },
      reject: {
        useMutation: () => ({
          mutate() {},
          mutateAsync: async () => ({}),
          isPending: state.rejecting,
        }),
      },
      revise: {
        useMutation: () => ({
          mutate() {},
          mutateAsync: async () => ({}),
          isPending: false,
        }),
      },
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
      repairOptions: {
        useQuery: (_input: unknown, opts?: { enabled?: boolean }) => {
          state.repairAsked.push(opts?.enabled !== false);
          return state.repairFailed
            ? { data: undefined, isError: true, isLoading: false, refetch() {} }
            : {
                data: { repairable: false, missingKind: "widget" },
                isError: false,
                isLoading: false,
                refetch() {},
              };
        },
      },
      repair: { useMutation: () => ({ mutate() {}, isPending: false }) },
    },
    profiles: {
      get: { useQuery: () => ({ data: undefined }) },
    },
    entities: { get: { useQuery: () => ({ data: undefined }) } },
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
      list: { useQuery: () => ({ data: [] }) },
    },
    governanceRules: {
      actionModes: { useQuery: () => ({ data: undefined }) },
      create: { useMutation: () => ({ mutate() {}, isPending: false }) },
      setActionMode: { useMutation: () => ({ mutate() {}, isPending: false }) },
    },
  },
}));

import { ProposalReview } from "./ProposalReview";
import { en as pageEn } from "./copy";

const REFUSE_TRIGGER = new RegExp(
  `${resolveActionLabel("reject", "imperative")}…`
);
const AGENT = "55555555-5555-4555-8555-555555555555";
const ID = "11111111-1111-4111-8111-111111111111";
const AT = new Date(Date.now() - 2 * 60_000).toISOString();

/** A failed create, its stamp as the pod writes it (`failureHandlingStamp`). */
function failedRequest(
  handling: null | {
    owner: string;
    why: string;
    errorClass: string;
    attempt?: number;
    maxAttempts?: number;
    nextAt?: string;
    provider?: string;
  }
) {
  const record = {
    id: "22222222-2222-4222-8222-222222222222",
    title: "Ada Lovelace",
    global: false,
    properties: { role: "CTO" },
    profileSlug: "person",
    resolvedWorkspaceId: null,
  };
  const errorClass = handling?.errorClass ?? "validation";
  return {
    id: ID,
    workspaceId: null,
    targetType: "entity",
    targetId: record.id,
    targetName: "Ada Lovelace",
    proposalType: "create",
    status: "approval_failed",
    rejectionReason: "Couldn’t apply: the email is not valid.",
    agentUserId: AGENT,
    governanceReason: null,
    createdAt: new Date(Date.now() - 3_600_000),
    authorName: "Claude-code",
    agentActorName: "Claude-code",
    principal: { kind: "delegated", name: "Grace Hopper" },
    revertable: false,
    data: {
      data: record,
      changeType: "create",
      targetType: "entity",
      failure: {
        errorClass,
        ...(handling
          ? {
              handling: {
                ...handling,
                at: AT,
                errorId: "f-1",
                errorClass,
                returns: {},
              },
            }
          : {}),
      },
    },
    request: {
      targetType: "entity",
      targetId: record.id,
      changeType: "create",
      data: record,
    },
    review: { changes: [] },
  };
}

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

/** Every button's visible words. */
const buttons = (html: string) =>
  html
    .split("<button")
    .slice(1)
    .map((chunk) =>
      text(chunk.split("</button>")[0]!.replace(/^[^>]*>/, "")).trim()
    );

const render = () =>
  renderToStaticMarkup(
    <ProposalReview proposalId={ID} identity="Grace Hopper" />
  );

beforeEach(() => {
  state.approving = false;
  state.rejecting = false;
  state.repairFailed = false;
  state.repairAsked = [];
  menuProps.always = null;
  menuProps.never = null;
});
afterEach(() => setAmbientCatalogLocale("en"));

describe("a failed request this person may not decide", () => {
  it.each([
    [
      "the person's one action",
      { owner: "person", why: "unreachable", errorClass: "transient" },
    ],
    ["unstamped, with repairs", null],
  ])("%s: what went wrong stays, every fix goes, and why", (_n, handling) => {
    state.proposal = {
      ...failedRequest(handling),
      viewerCanReview: false,
      viewerCanReviewReason: "session-only",
    };
    const html = render();
    const seen = text(html);
    expect(seen).toContain("the email is not valid");
    expect(seen).toContain(
      "You can’t decide this because you aren’t part of the job it was filed in."
    );
    expect(html.match(/data-cannot-decide/g)).toHaveLength(1);
    expect(html).not.toContain("data-failure-action");
    expect(seen).not.toContain("Needs you: try it again");
    expect(buttons(html).some((b) => /\bApprove\b/.test(b))).toBe(false);
    expect(buttons(html).some((b) => REFUSE_TRIGGER.test(b))).toBe(false);
    // Nothing of a repair is even asked of the pod.
    expect(state.repairAsked).not.toContain(true);
  });
});

describe("sent back to the AI that asked", () => {
  it("says so, offers no verb, and asks the pod for no repair", () => {
    state.proposal = failedRequest({
      owner: "ai",
      why: "returned",
      errorClass: "validation",
    });
    const html = render();
    const seen = text(html);
    expect(html).toContain('data-failure-handling="sent_back"');
    expect(seen).toContain(
      "There was a problem: sent back to Claude-code to fix"
    );
    expect(seen).toContain("2m ago");
    // The reason stays readable.
    expect(seen).toContain("the email is not valid");
    // No Approve, no Reject, no rule menu, no one action.
    const verbs = buttons(html);
    expect(verbs.some((b) => /\bApprove\b/.test(b))).toBe(false);
    expect(verbs.some((b) => REFUSE_TRIGGER.test(b))).toBe(false);
    expect(html).not.toContain("data-failure-action");
    // Nothing to repair while the AI holds it.
    expect(state.repairAsked).not.toContain(true);
    expect(seen).not.toContain(pageEn["repair.checking"]);
  });
});

describe("the person's, with one action", () => {
  it("Needs you: try it again — one button, the bar empty", () => {
    state.proposal = failedRequest({
      owner: "person",
      why: "unreachable",
      errorClass: "transient",
    });
    const html = render();
    const seen = text(html);
    expect(html).toContain('data-failure-handling="needs_you"');
    expect(seen).toContain("Needs you: try it again");
    expect(seen).toContain("Claude-code isn’t working on this anymore");
    expect(html.match(/data-failure-action="/g)).toHaveLength(1);
    expect(html).toContain('data-failure-action="try_again"');
    const verbs = buttons(html);
    expect(verbs.some((b) => /\bApprove\b/.test(b))).toBe(false);
    expect(verbs.some((b) => REFUSE_TRIGGER.test(b))).toBe(false);
  });

  it("after the loop cap: Dismiss, and why it came back", () => {
    state.proposal = failedRequest({
      owner: "person",
      why: "loop_cap",
      errorClass: "validation",
    });
    const html = render();
    expect(text(html)).toContain("Claude-code couldn’t fix it twice");
    expect(html).toContain('data-failure-action="dismiss"');
    expect(html.match(/data-failure-action="/g)).toHaveLength(1);
  });

  it("a failed read of what can be fixed says so, beside the one action", () => {
    state.repairFailed = true;
    state.proposal = failedRequest({
      owner: "person",
      why: "loop_cap",
      errorClass: "validation",
    });
    const html = render();
    const seen = text(html);
    expect(seen).toContain(pageEn["repair.loadFailed"]);
    expect(buttons(html)).toContain("Try again");
    expect(html).toContain('data-failure-action="dismiss"');
  });
});

describe("tried again on its own (A5), then the person's", () => {
  it("retrying: which try comes next, and nothing to press", () => {
    state.proposal = failedRequest({
      owner: "system",
      why: "retrying",
      errorClass: "transient",
      attempt: 2,
      maxAttempts: 3,
      nextAt: new Date(Date.now() + 9 * 60_000 + 30_000).toISOString(),
    });
    const html = render();
    const seen = text(html);
    expect(html).toContain('data-failure-handling="retrying"');
    expect(seen).toContain("There was a problem: trying again on its own");
    expect(seen).toContain("Try 2 of 3, next in 9m");
    const verbs = buttons(html);
    expect(verbs.some((b) => /\bApprove\b/.test(b))).toBe(false);
    expect(verbs.some((b) => REFUSE_TRIGGER.test(b))).toBe(false);
    expect(html).not.toContain("data-failure-action");
    expect(state.repairAsked).not.toContain(true);
  });

  it("after the last try: Try again, one button, and how often it tried", () => {
    state.proposal = failedRequest({
      owner: "person",
      why: "retries_done",
      errorClass: "transient",
    });
    const html = render();
    expect(text(html)).toContain("Needs you: try it again");
    expect(text(html)).toContain("Tried 3 times on its own");
    expect(html).toContain('data-failure-action="try_again"');
    expect(html.match(/data-failure-action="/g)).toHaveLength(1);
  });
});

describe("waiting on a connection (A6)", () => {
  it("says it goes ahead by itself once connected", () => {
    state.proposal = failedRequest({
      owner: "person",
      why: "awaiting_connection",
      errorClass: "no_connection",
      provider: "gmail",
    });
    const html = render();
    const seen = text(html);
    expect(html).toContain('data-failure-handling="needs_you"');
    expect(seen).toContain("Needs you: connect the account it uses");
    expect(seen).toContain("It goes ahead by itself once it is connected");
  });
});

describe("CONTROL: a failure the pod never stamped", () => {
  it("draws as before: the decision bar's Approve, no handling line", () => {
    state.proposal = failedRequest(null);
    const html = render();
    expect(html).not.toContain("data-failure-handling");
    expect(buttons(html).some((b) => /\bApprove\b/.test(b))).toBe(true);
    expect(state.repairAsked).toContain(true);
  });
});
