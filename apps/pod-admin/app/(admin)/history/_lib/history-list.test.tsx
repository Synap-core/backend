/**
 * History's list in each state of its read: the hook count never depends on
 * the state, a failed read is never drawn as an empty history, and a failed
 * refresh says so above the rows it last read.
 *
 * Next's `useRouter` holds a hook (`useMemo`); the double below does the same
 * and counts its calls. Called only once rows exist, the loaded render ran
 * one more hook than the loading render and React threw #310, the app-wide
 * "This page couldn't load" (`/history` for every viewer with a decision).
 */
import { renderToStaticMarkup } from "react-dom/server";
import { useMemo } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  routerCalls: 0,
  state: {} as Record<string, unknown>,
  input: null as unknown,
  activityInput: null as unknown,
  activityState: {} as Record<string, unknown>,
  search: "",
}));

vi.mock("next/navigation", () => ({
  useRouter: () => {
    h.routerCalls += 1;
    return useMemo(() => ({ push: () => undefined }), []);
  },
  useSearchParams: () => new URLSearchParams(h.search),
  usePathname: () => "/history",
}));

vi.mock("../../../../lib/trpc", () => ({
  trpc: {
    activity: {
      list: {
        useInfiniteQuery: (input: unknown) => {
          h.activityInput = input;
          return h.activityState;
        },
      },
    },
    proposals: {
      list: {
        useInfiniteQuery: (input: unknown) => {
          h.input = input;
          return h.state;
        },
      },
    },
  },
}));

import HistoryError from "../error";
import { HistoryList } from "./history-list";
import { HistoryPage } from "./history-page";
import { en } from "./copy";

function decided(i: number) {
  return {
    id: `p-${i}`,
    status: "rejected",
    proposalType: "create",
    targetType: "contact",
    targetName: `Léa ${i}`,
    approverName: "Alice",
    reviewedAt: "2026-11-28T09:00:00.000Z",
    revertable: false,
    viewerCanReview: true,
  };
}

const READ = {
  isLoading: false,
  isError: false,
  isRefetchError: false,
  isFetchNextPageError: false,
  isFetchingNextPage: false,
  hasNextPage: false,
  error: null,
  data: undefined as unknown,
  refetch: () => undefined,
  fetchNextPage: () => undefined,
};

const page = (items: unknown[]) => ({
  pages: [{ items, pagination: { nextCursor: undefined } }],
});

const STATES: Record<string, Record<string, unknown>> = {
  loading: { ...READ, isLoading: true },
  failed: { ...READ, isError: true, error: new Error("boom") },
  empty: { ...READ, data: page([]) },
  rows: { ...READ, data: page([decided(1), decided(2)]) },
  "refresh failed": {
    ...READ,
    isError: true,
    isRefetchError: true,
    error: new Error("boom"),
    data: page([decided(1)]),
  },
};

function draw(state: string): string {
  h.state = STATES[state]!;
  h.routerCalls = 0;
  return renderToStaticMarkup(<HistoryList />);
}

beforeEach(() => {
  h.routerCalls = 0;
});

describe("HistoryList: one hook count in every state", () => {
  for (const state of Object.keys(STATES)) {
    it(`calls the router's hook once while ${state}`, () => {
      draw(state);
      expect(h.routerCalls).toBe(1);
    });
  }
});

describe("HistoryList: a failed read is not an empty history", () => {
  it("a failed first read says so, with Try again", () => {
    const out = draw("failed");
    expect(out).toContain("Couldn’t load the history.");
    expect(out).toContain("Try again");
    expect(out).not.toContain(en.empty);
  });

  it("an empty read says nothing was decided", () => {
    expect(draw("empty")).toContain(en.empty);
  });

  it("decided rows draw, with no failure line", () => {
    const out = draw("rows");
    expect(out).toContain("Léa 1");
    expect(out).toContain("Léa 2");
    expect(out).not.toContain(en.refreshFailed);
  });

  // Review 0d30741a: rows were buttons (no new tab, read as "button") and
  // named the decider twice.
  it("each row is a link to its page, and names each person once", () => {
    const out = draw("rows");
    expect(out.match(/data-row-door/g)).toHaveLength(2);
    expect(out).toContain('href="/proposal/p-1"');
    expect(out).toContain('href="/proposal/p-2"');
    expect(out).not.toMatch(/<button[^>]*>[^<]*<svg/);
    const row1 =
      out.split('data-row-id="').find((chunk) => chunk.startsWith("p-1")) ?? "";
    expect(row1.match(/Alice/g)).toHaveLength(1);
  });

  it("a failed refresh keeps the last rows and says they are the last read", () => {
    const out = draw("refresh failed");
    expect(out).toContain(en.refreshFailed);
    expect(out).toContain("Try again");
    expect(out).toContain("Léa 1");
  });
});

describe("History's error boundary", () => {
  it("keeps the page's header and offers Try again, not the app-wide error", () => {
    const out = renderToStaticMarkup(
      <HistoryError error={new Error("boom")} retry={() => undefined} />
    );
    expect(out).toContain(en.title);
    expect(out).toContain(en.failed);
    expect(out).toContain("Try again");
  });
});

describe("History narrowed to one record (its history line's Show all)", () => {
  const E = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const act = (i: number, over: Record<string, unknown> = {}) => ({
    id: `proposal:p-${i}`,
    source: "proposal",
    occurredAt: `2026-12-1${i}T09:00:00.000Z`,
    actor: { kind: "agent", id: "a1", name: "Scout" },
    action: "update",
    verb: "Updated",
    title: `Léa ${i}`,
    object: { kind: "entity", id: E, name: null },
    proposalId: `p-${i}`,
    project: null,
    session: null,
    outcome: "succeeded",
    undo: null,
    error: null,
    ...over,
  });

  it("?entity= reads the history line's own read, all time by default, and says so", () => {
    h.activityState = {
      ...READ,
      data: { pages: [{ items: [act(1), act(2)], nextCursor: null }] },
    };
    h.search = `entity=${E}`;
    h.input = null;
    const out = renderToStaticMarkup(<HistoryPage />);
    // One number, one source: `activity.list({ subject })`, never
    // `proposals.list`, and no bound unless a range is picked.
    expect(h.activityInput).toEqual({
      subject: { kind: "entity", id: E },
      limit: 50,
    });
    expect(h.input).toBeNull();
    expect(out).toContain("Léa 1");
    expect(out).toContain("Léa 2");
    expect(out).toContain(en.narrowed);
    expect(out).toContain(`href="/open/entity/${E}"`);
    expect(out).toContain('href="/history"');
  });

  it("a range bounds the read with since and until, cut in the zone", () => {
    h.activityState = {
      ...READ,
      data: { pages: [{ items: [], nextCursor: null }] },
    };
    h.search = `entity=${E}&range=last-7-days`;
    renderToStaticMarkup(<HistoryPage />);
    const input = h.activityInput as { since?: string; until?: string };
    expect(typeof input.since).toBe("string");
    expect(typeof input.until).toBe("string");
    expect(
      (Date.parse(input.until!) - Date.parse(input.since!)) / 86_400_000
    ).toBeGreaterThanOrEqual(6.9);
  });

  it("a failed read is never an empty history", () => {
    h.activityState = { ...READ, isError: true, data: undefined };
    h.search = `entity=${E}`;
    const out = renderToStaticMarkup(<HistoryPage />);
    expect(out).toContain(en.failed);
    h.search = "";
  });

  it("without it, or with a malformed id, the whole history", () => {
    h.state = STATES.rows!;
    for (const search of ["", "entity=not-an-id"]) {
      h.search = search;
      const out = renderToStaticMarkup(<HistoryPage />);
      expect(h.input).not.toHaveProperty("subject");
      expect(out).not.toContain(en.narrowed);
    }
    h.search = "";
  });
});
