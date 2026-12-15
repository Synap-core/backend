/**
 * Exceptions opened from another page (Know-how's "Turn into an exception",
 * lane W4: `/approvals?space=<id>&add=1&fromRule=<id>`). RENDERED
 * (react-dom/server) over a tRPC stub that records every read, with the form
 * replaced by a recorder (a modal draws nothing in node), so each assertion
 * is about what the page READS and what it opens the form WITH.
 *
 * Pinned: add=1 opens the form at once with the space preset and Asks
 * first; fromRule reads that rule and hands its words as the reason, a door
 * back to it; an unknown or unreadable rule opens the form with no reason;
 * without add=1 nothing opens and no rule is read.
 * Not covered: a click, or the create call (`add-exception-model.test.ts`).
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement, ReactNode } from "react";

const h = vi.hoisted(() => ({
  search: "",
  answers: new Map<string, unknown>(),
  failing: new Set<string>(),
  reads: [] as Array<{ path: string; input: unknown; enabled: boolean }>,
  modal: [] as Array<{ initial: unknown; reason: ReactNode }>,
}));

vi.mock("../../../../lib/trpc", () => {
  const leaf = (path: string): unknown =>
    new Proxy(() => undefined, {
      get(_t, key: string) {
        if (key === "useQuery")
          return (input: unknown, opts?: { enabled?: boolean }) => {
            const enabled = opts?.enabled !== false;
            h.reads.push({ path, input, enabled });
            const failed = h.failing.has(path);
            const data = enabled && !failed ? h.answers.get(path) : undefined;
            return {
              data,
              isLoading: false,
              isSuccess: data !== undefined,
              isError: enabled && failed,
              error: null,
              refetch: () => undefined,
            };
          };
        if (key === "useMutation")
          return () => ({
            mutate: vi.fn(),
            mutateAsync: vi.fn(),
            isPending: false,
            isSuccess: false,
            error: null,
          });
        if (key === "useUtils") return () => leaf("utils");
        return leaf(path ? `${path}.${key}` : key);
      },
    });
  return { trpc: leaf("") };
});

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace() {}, push() {} }),
  usePathname: () => "/approvals",
  useSearchParams: () => new URLSearchParams(h.search),
}));

vi.mock("./add-exception-modal", async (orig) => {
  const actual = await orig<typeof import("./add-exception-modal")>();
  return {
    ...actual,
    AddExceptionModal: (props: { initial: unknown; reason: ReactNode }) => {
      h.modal.push({ initial: props.initial, reason: props.reason });
      return <div data-testid="add-exception" />;
    },
  };
});

import ApprovalsPage from "../page";
import { navHref } from "../../../../lib/console-nav";

const SPACE = "11111111-1111-4111-8111-111111111111";
const RULE = "22222222-2222-4222-8222-222222222222";

function render(search: string): void {
  h.search = search;
  h.reads.length = 0;
  h.modal.length = 0;
  h.answers.clear();
  h.failing.clear();
  h.answers.set("governanceRules.listAll", { rules: [] });
  h.answers.set("workspaces.adminListAll", [{ id: SPACE, name: "Brand" }]);
  h.answers.set("skills.getRule", {
    rule: { id: RULE, name: "Never publish on Brand without Antoine’s OK" },
  });
}

const draw = () => renderToStaticMarkup(<ApprovalsPage />);
const ruleReads = () =>
  h.reads.filter((r) => r.path === "skills.getRule" && r.enabled);

describe("Add exception opened from an address", () => {
  it("add=1 opens the form at once, its space preset, Asks first", () => {
    render(`space=${SPACE}&add=1`);
    draw();
    expect(h.modal).toHaveLength(1);
    expect(h.modal[0]!.initial).toMatchObject({
      where: "space",
      workspaceId: SPACE,
      mode: "ask",
    });
    // No rule named: none is read, no reason drawn.
    expect(ruleReads()).toEqual([]);
    expect(h.modal[0]!.reason).toBeNull();
  });

  it("fromRule reads that rule and gives its words as the reason, a door back to it", () => {
    render(`space=${SPACE}&add=1&fromRule=${RULE}`);
    draw();
    expect(ruleReads().map((r) => r.input)).toEqual([{ id: RULE }]);
    const reason = renderToStaticMarkup(h.modal[0]!.reason as ReactElement);
    expect(reason).toContain("Never publish on Brand without Antoine’s OK");
    expect(reason).toContain(`href="${navHref("rules", { focus: RULE })}"`);
    expect(reason).toContain("From the rule");
  });

  it("an unreadable rule opens the form with no reason line", () => {
    render(`add=1&fromRule=${RULE}`);
    h.failing.add("skills.getRule");
    draw();
    expect(h.modal).toHaveLength(1);
    expect(h.modal[0]!.reason).toBeNull();
  });

  it("a malformed rule id is never read, and the form still opens", () => {
    render("add=1&fromRule=not-a-rule");
    draw();
    expect(ruleReads()).toEqual([]);
    expect(h.modal).toHaveLength(1);
  });

  it("without add=1 nothing opens and no rule is read", () => {
    render(`space=${SPACE}&fromRule=${RULE}`);
    draw();
    expect(h.modal).toEqual([]);
    expect(ruleReads()).toEqual([]);
  });
});
