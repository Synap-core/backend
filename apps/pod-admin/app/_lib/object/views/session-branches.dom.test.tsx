// @vitest-environment jsdom
/**
 * The branches tree nests: a row discloses ITS sub-sessions (one more
 * `focusSessions.browse` read, keyed by that row), to depth, each level capped
 * with its own "Show all". Without the nesting a grandchild is unreachable
 * from the page: the flat list showed one level and no way down.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const h = vi.hoisted(() => ({
  /** parentSessionId -> the rows `browse` answers; `more` = hasMore. */
  table: {} as Record<
    string,
    { items: Array<Record<string, unknown>>; more?: boolean }
  >,
  calls: [] as Array<{ parentSessionId: string; limit: number }>,
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children: React.ReactNode;
  }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock("../../../../lib/trpc", () => ({
  trpc: {
    focusSessions: {
      browse: {
        useQuery: (
          input: { parentSessionId: string; limit: number },
          opts?: { enabled?: boolean }
        ) => {
          if (opts?.enabled === false)
            return { data: undefined, isLoading: false, error: null };
          h.calls.push({
            parentSessionId: input.parentSessionId,
            limit: input.limit,
          });
          const hit = h.table[input.parentSessionId] ?? { items: [] };
          return {
            data: {
              items: hit.items,
              pagination: { hasMore: !!hit.more },
            },
            isLoading: false,
            isFetching: false,
            error: null,
            refetch: () => undefined,
          };
        },
      },
    },
  },
}));

import { BranchLevel } from "./session-branches";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const ROOT = "r0000000-0000-4000-8000-000000000000";
const A = "a0000000-0000-4000-8000-000000000000";
const G = "9a000000-0000-4000-8000-000000000000";
const AGENT = "ag000000-0000-4000-8000-000000000000";

const item = (id: string, title: string, extra = {}) => ({
  id,
  title,
  status: "active",
  origin: "agent",
  agentIds: [AGENT],
  participants: [{ id: AGENT, name: "Claude Code" }],
  ...extra,
});

let root: Root | null = null;
const hrefFor = (id: string) => `/open/session/${id}`;

function mount(el: React.ReactElement) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(el));
}

beforeEach(() => {
  h.table = {};
  h.calls = [];
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

describe("BranchLevel", () => {
  it("draws a level with its agent and discloses a row's own sub-sessions", () => {
    h.table[ROOT] = { items: [item(A, "Lane A")] };
    h.table[A] = { items: [item(G, "Grandchild")] };
    mount(<BranchLevel parentId={ROOT} hrefFor={hrefFor} />);
    expect(document.body.textContent).toContain("Lane A");
    expect(document.body.textContent).toContain("by Claude Code");
    // The grandchild is not read until its parent row is disclosed.
    expect(document.body.textContent).not.toContain("Grandchild");
    expect(h.calls.map((c) => c.parentSessionId)).toEqual([ROOT]);

    const expand = document.querySelector<HTMLButtonElement>(
      `[data-branch-row="${A}"] button[aria-expanded]`
    )!;
    act(() => expand.click());
    expect(document.body.textContent).toContain("Grandchild");
    expect(h.calls.map((c) => c.parentSessionId)).toContain(A);
    // The nested level sits inside its parent's row.
    expect(
      document.querySelector(
        `[data-branch-row="${A}"] [data-branch-row="${G}"]`
      )
    ).not.toBeNull();
  });

  it("says a disclosed row opened nothing, and caps a level with its own Show all", () => {
    h.table[ROOT] = { items: [item(A, "Lane A")], more: true };
    mount(<BranchLevel parentId={ROOT} hrefFor={hrefFor} />);
    act(() =>
      document
        .querySelector<HTMLButtonElement>(
          `[data-branch-row="${A}"] button[aria-expanded]`
        )!
        .click()
    );
    expect(document.body.textContent).toContain("It opened no sub-sessions.");
    const showAll = [...document.querySelectorAll("button")].find((b) =>
      /Show all sub-sessions/.test(b.textContent ?? "")
    )!;
    act(() => showAll.click());
    expect(
      h.calls.some((c) => c.parentSessionId === ROOT && c.limit === 100)
    ).toBe(true);
  });

  it("seeded from the packet only while the level loads: every first-level row shows its agent", () => {
    h.table[ROOT] = { items: [item(A, "Seeded lane")], more: true };
    mount(
      <BranchLevel
        parentId={ROOT}
        hrefFor={hrefFor}
        seed={{
          rows: [
            {
              key: A,
              id: A,
              title: "Seeded lane",
              mark: null,
              forOutput: null,
              forOutputLabel: null,
            },
          ],
          total: 3,
        }}
      />
    );
    // The first level reads its own page (the agent is not on the packet row).
    expect(h.calls).toEqual([{ parentSessionId: ROOT, limit: 10 }]);
    expect(document.body.textContent).toContain("by Claude Code");
    const showAll = [...document.querySelectorAll("button")].find((b) =>
      /Show all 3 sub-sessions/.test(b.textContent ?? "")
    )!;
    h.table[ROOT] = { items: [item(A, "Seeded lane"), item(G, "Other")] };
    act(() => showAll.click());
    expect(h.calls.at(-1)).toEqual({ parentSessionId: ROOT, limit: 100 });
    expect(document.body.textContent).toContain("Other");
  });
});
