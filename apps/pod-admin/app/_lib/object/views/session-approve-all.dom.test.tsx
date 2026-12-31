// @vitest-environment jsdom
/**
 * A session's "Approve all", pressed in a real DOM: it asks first, names a
 * request the list left part of out, with a door to all of it, and still
 * takes it (founder, 30 Dec 2026). The rule itself: `proposed-sweep.test.ts`.
 *
 * Stood in: the tRPC client, and the approve door (it says yes to each id).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const LONG = "7a000000-0000-4000-8000-000000000001";
const SHORT = "7a000000-0000-4000-8000-000000000002";
const SESSION = "44444444-4444-4444-8444-444444444444";

const h = vi.hoisted(() => ({
  items: [] as unknown[],
  sent: [] as string[][],
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/sessions/x",
  useRouter: () => ({ replace() {}, push() {} }),
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("../../receipt/decision-receipt-toast", () => ({
  showReceipt: () => {},
}));
vi.mock("../../presence/use-sensitivity", () => ({
  usePodSensitivity: () => null,
}));
vi.mock("../../presence/use-approve", () => ({
  useBatchApproveProposals: () => ({
    isPending: false,
    mutateAsync: async (input: { proposalIds: string[] }) => {
      h.sent.push(input.proposalIds);
      return {
        results: input.proposalIds.map((proposalId) => ({
          proposalId,
          success: true,
        })),
      };
    },
  }),
}));
vi.mock("../../../../lib/trpc", () => {
  const node = (path: string[]): unknown =>
    new Proxy(() => undefined, {
      get(_target, prop) {
        if (typeof prop !== "string") return undefined;
        if (prop === "useQuery")
          return () => ({
            isLoading: false,
            isError: false,
            error: null,
            refetch: () => undefined,
            data:
              path.join(".") === "proposals.list"
                ? { items: h.items, pagination: { hasMore: false } }
                : undefined,
          });
        if (prop === "useMutation")
          return () => ({ mutate() {}, isPending: false });
        if (prop === "useUtils") return () => node(["utils"]);
        return node([...path, prop]);
      },
      apply: () => Promise.resolve(),
    });
  return { trpc: node([]) };
});

import { ProposedChangesSection } from "./session-needs-you";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const waiting = (id: string, targetName: string, over = {}) => ({
  id,
  status: "pending",
  proposalType: "update",
  targetType: "document",
  targetName,
  data: {},
  createdAt: "2026-12-29T10:00:00.000Z",
  viewerCanReview: true,
  revisionHistory: [],
  class: "objectWork",
  lifetimeHours: null,
  revertable: true,
  ...over,
});

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  h.sent = [];
  h.items = [
    waiting(LONG, "Company handbook", { listOmitted: { texts: ["content"] } }),
    waiting(SHORT, "Opening hours"),
  ];
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("a session's Approve all", () => {
  it("names the long request with a door to read it, and still takes it", async () => {
    act(() => root.render(<ProposedChangesSection sessionId={SESSION} />));
    const all = [...host.querySelectorAll("button")].find(
      (b) => b.textContent === "Approve all 2"
    )!;
    await act(async () => all.click());
    expect(h.sent).toEqual([]);
    const doors = [...host.querySelectorAll("[data-sweep-long] a")];
    expect(doors).toHaveLength(1);
    expect(doors[0]!.textContent).toContain("Company handbook");
    expect(doors[0]!.getAttribute("href")).toBe(`/proposal/${LONG}`);
    // Its own tab: the confirm stays as it was counted.
    expect(doors[0]!.getAttribute("target")).toBe("_blank");
    await act(async () =>
      host.querySelector<HTMLElement>("[data-sweep-go]")!.click()
    );
    expect([...h.sent.flat()].sort()).toEqual([LONG, SHORT]);
  });
});
