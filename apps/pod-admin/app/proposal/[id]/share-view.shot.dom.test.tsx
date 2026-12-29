// @vitest-environment jsdom
/**
 * An agent asks to send a copy of a view to somebody: the approval card, drawn
 * for the screenshot harness (the readme in `app/_lib/__shots__`) over the
 * payload the pod files and the rows it builds from it
 * (`share-view-as-filed.json`, pinned by `changes.html-page.test.ts`). What the
 * reviewer decides on must be on the card: who, which view, what goes.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/proposal",
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("../../(admin)/components/side-nav-role", () => ({
  useConsoleRole: () => "admin",
}));
vi.mock("../../../lib/trpc", async () => {
  const mock = await import("../../_lib/__shots__/mock-trpc");
  return {
    trpc: new Proxy(mock.trpc as object, {
      get: (t, key) =>
        key === "useQueries" ? () => [] : (Reflect.get(t, key) as unknown),
    }),
  };
});

import { DEFAULT_PRESENCE_SENSITIVITY } from "@synap-core/types/presence";
import { reads } from "../../_lib/__shots__/mock-trpc";
import { renderShot } from "../../_lib/__shots__/shot-harness";
import { ConsoleLocaleProvider } from "../../../lib/i18n/locale-provider";
import { ProposalReview } from "./ProposalReview";

import filed from "../../../../../packages/api/src/routers/proposals/__fixtures__/share-view-as-filed.json";

const { data, review } = filed;
const request = {
  ...filed,
  workspaceId: null,
  status: "pending",
  targetName: null,
  agentUserId: "55555555-5555-4555-8555-555555555555",
  governanceReason: null,
  createdAt: new Date(Date.now() - 3_600_000),
  authorName: "Research agent",
  agentActorName: "Research agent",
  principal: { kind: "delegated", name: "Grace Hopper" },
  revertable: false,
  viewerCanReview: true,
  viewerCanReviewReason: "admin",
  data: { data, changeType: "create", targetType: "share" },
  request: {
    targetType: "share",
    targetId: filed.targetId,
    changeType: "create",
    data,
  },
  review,
};

describe("a copy of a view waiting for approval, shot", () => {
  it("names the person, the view and exactly what goes", async () => {
    const html = await renderShot({
      screen: "approve-view-copy",
      state: "waiting",
      width: 760,
      height: 900,
      reads: reads()
        .ok("users.me", { locale: "en" } as never)
        .ok("proposals.get", request as never)
        .ok("proposals.source", { targets: [] })
        .ok("proposals.offers", { offers: [] } as never)
        .ok("proposals.approvalProgress", null as never)
        .ok("presence.sensitivity", {
          ...DEFAULT_PRESENCE_SENSITIVITY,
          mode: "enforce",
        } as never)
        .ok("workspaces.get", { id: "w", name: "Sales" } as never)
        .ok("workspaces.list", [] as never)
        .ok("profiles.get", {} as never)
        .ok("entities.get", {} as never)
        .ok("signals.needsYou", {
          rows: { needs_you: [] },
          context: { timelineItems: 0, sessions: {}, rows: {} },
        } as never),
      element: (
        <ConsoleLocaleProvider>
          <ProposalReview proposalId={filed.id} identity="Grace Hopper" />
        </ConsoleLocaleProvider>
      ),
      shows: ["zoe@example.com", "Open deals", "Columns sent", "Company"],
    });
    // The raw payload is not on the card.
    expect(html).not.toContain("share_view");
    expect(html).not.toContain(data.resourceId);
  });
});
