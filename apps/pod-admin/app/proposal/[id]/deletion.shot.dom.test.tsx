// @vitest-environment jsdom
/**
 * A waiting deletion, drawn for the screenshot harness (the readme in
 * `app/_lib/__shots__`): the real request body over the shape the pod sends
 * (`deletion-as-filed.json`), on a phone. Without `SHOTS_OUT` this still proves
 * what each state says and offers, and writes no file.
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
      // The definitions of a graph's kinds: this request holds none.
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

import deletion from "../../../../../packages/api/src/routers/proposals/__fixtures__/deletion-as-filed.json";

const SALES = "99999999-9999-4999-8999-999999999999";
const request = (removal: Record<string, unknown>) => {
  const merged = { ...deletion.review.removal, ...removal };
  const data = { id: deletion.targetId };
  return {
    ...deletion,
    workspaceId: SALES,
    status: "pending",
    targetName: merged.name ? deletion.targetName : null,
    agentUserId: "55555555-5555-4555-8555-555555555555",
    governanceReason: null,
    createdAt: new Date(Date.now() - 3_600_000),
    authorName: "Research agent",
    agentActorName: "Research agent",
    principal: { kind: "delegated", name: "Grace Hopper" },
    revertable: merged.recoverable,
    viewerCanReview: true,
    viewerCanReviewReason: "admin",
    data: { data, changeType: "delete", targetType: "entity" },
    request: {
      targetType: "entity",
      targetId: deletion.targetId,
      changeType: "delete",
      data,
    },
    review: { changes: [], removal: merged },
  };
};

const states = [
  {
    state: "recoverable",
    removal: {},
    shows: ["Ada Lovelace", "Person · Sales", "can be undone afterwards"],
    marker: "data-decision-verbs",
  },
  {
    state: "for-good",
    removal: {
      propertyCount: 12,
      relationCount: 4,
      hasDocument: true,
      roles: ["Client"],
      recoverable: false,
    },
    shows: ["Ada Lovelace", "role: Client", "The deletion can’t be undone."],
    marker: "data-decision-verbs",
  },
  {
    state: "recoverable-fr",
    removal: {},
    locale: "fr",
    shows: ["Connecté en tant que", "La suppression pourra être annulée"],
    marker: "data-decision-verbs",
  },
  {
    state: "unnamed",
    removal: { name: undefined },
    shows: ["The details can’t be shown here."],
    marker: "data-decision-reject-only",
  },
];

describe("a waiting deletion, shots", () => {
  for (const { state, removal, shows, marker, locale = "en" } of states)
    it(`draws ${state}`, async () => {
      const html = await renderShot({
        screen: "deletion",
        state,
        width: 390,
        height: 640,
        reads: reads()
          .ok("users.me", { locale } as never)
          .ok("proposals.get", request(removal) as never)
          .ok("proposals.source", { targets: [] })
          .ok("proposals.offers", { offers: [] } as never)
          .ok("proposals.approvalProgress", null as never)
          // Read by the bar's own approve and reject.
          .ok("presence.sensitivity", {
            ...DEFAULT_PRESENCE_SENSITIVITY,
            mode: "enforce",
          } as never)
          .ok("workspaces.get", { id: SALES, name: "Sales" } as never)
          .ok("workspaces.list", [{ id: SALES, name: "Sales" }] as never)
          .ok("profiles.get", {} as never)
          .ok("entities.get", {} as never)
          .ok("signals.needsYou", {
            rows: { needs_you: [] },
            context: { timelineItems: 4, sessions: {}, rows: {} },
          } as never),
        // The console's own language provider, as `app/providers.tsx` mounts it.
        element: (
          <ConsoleLocaleProvider>
            <ProposalReview proposalId={deletion.id} identity="Grace Hopper" />
          </ConsoleLocaleProvider>
        ),
        shows,
      });
      expect(html).toContain(marker);
    });
});
