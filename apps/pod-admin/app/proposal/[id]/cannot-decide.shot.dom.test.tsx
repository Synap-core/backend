// @vitest-environment jsdom
/**
 * A waiting request this person may not decide, drawn for the screenshot
 * harness (the readme in `app/_lib/__shots__`): the real request body, one
 * state per reason. Without `SHOTS_OUT` this still proves each state says its
 * sentence where the buttons would be, and writes no file.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/proposal",
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("../../(admin)/components/side-nav-role", () => ({
  useConsoleRole: () => "member",
}));
vi.mock("../../../lib/trpc", async () => {
  const mock = await import("../../_lib/__shots__/mock-trpc");
  return {
    trpc: new Proxy(mock.trpc as object, {
      // The definitions of a graph's kinds: this request holds none.
      get: (t, key) =>
        key === "useQueries" ? () => [] : (Reflect.get(t, key) as unknown),
    }),
  };
});

import { reads } from "../../_lib/__shots__/mock-trpc";
import { renderShot } from "../../_lib/__shots__/shot-harness";
import { ProposalReview } from "./ProposalReview";

const ID = "11111111-1111-4111-8111-111111111111";
const SALES = "99999999-9999-4999-8999-999999999999";
const record = {
  id: "22222222-2222-4222-8222-222222222222",
  title: "Ada Lovelace",
  global: false,
  properties: { role: "CTO" },
  profileSlug: "person",
  resolvedWorkspaceId: null,
};
const request = (reason: string) => ({
  id: ID,
  workspaceId: SALES,
  targetType: "entity",
  targetId: record.id,
  targetName: "Ada Lovelace",
  proposalType: "create",
  status: "pending",
  agentUserId: "55555555-5555-4555-8555-555555555555",
  governanceReason: null,
  createdAt: new Date(Date.now() - 3_600_000),
  authorName: "Research agent",
  agentActorName: "Research agent",
  principal: { kind: "delegated", name: "Grace Hopper" },
  revertable: true,
  viewerCanReview: false,
  viewerCanReviewReason: reason,
  data: { data: record, changeType: "create", targetType: "entity" },
  request: {
    targetType: "entity",
    targetId: record.id,
    changeType: "create",
    data: record,
  },
  review: {
    changes: [
      {
        path: "title",
        label: "Title",
        operation: "create",
        after: "Ada Lovelace",
      },
      {
        path: "properties.role",
        label: "Role",
        operation: "create",
        after: "CTO",
      },
    ],
  },
});

const states = [
  [
    "admin-needed",
    "not-authorized: requires admin",
    "You can’t decide this request. An admin of Sales can.",
  ],
  [
    "editor-needed",
    "not-authorized: requires editor",
    "You can’t decide this request. An editor of Sales can.",
  ],
  [
    "session-only",
    "session-only",
    "You can’t decide this request. Only people in its session can.",
  ],
  ["unknown", "a-newer-reason", "You can’t decide this request."],
] as const;

describe("a request this person may not decide, shots", () => {
  for (const [state, reason, says] of states)
    it(`draws ${state}`, async () => {
      const html = await renderShot({
        screen: "cannot-decide",
        state,
        width: 760,
        height: 620,
        reads: reads()
          .ok("proposals.get", request(reason) as never)
          .ok("proposals.source", { targets: [] })
          .ok("proposals.offers", { offers: [] } as never)
          .ok("proposals.approvalProgress", null as never)
          .ok("workspaces.get", { id: SALES, name: "Sales" } as never)
          .ok("workspaces.list", [{ id: SALES, name: "Sales" }] as never)
          .ok("profiles.get", {} as never)
          .ok("entities.get", {} as never)
          .ok("signals.needsYou", {
            rows: { needs_you: [] },
            context: { timelineItems: 4, sessions: {}, rows: {} },
          } as never),
        element: <ProposalReview proposalId={ID} identity="Grace Hopper" />,
        shows: [says, "Ada Lovelace"],
      });
      expect(html).toContain("data-cannot-decide");
      expect(html).not.toContain("data-decision-verbs");
    });
});
