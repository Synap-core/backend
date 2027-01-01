// @vitest-environment jsdom
/**
 * What a shared view becomes, drawn for the screenshot harness (the readme in
 * `app/_lib/__shots__`), each screen from its real component. Share itself is
 * `share-menu.shot.dom.test.tsx`. Fixture names only.
 *
 *   - the page somebody outside the team opens (`SharedPage`), around the page
 *     the pod draws. That one is written by the pod's own test
 *     (`view-copy.pglite.test.ts`, with the same `SHOTS_OUT`); without it a
 *     one-line stand-in is used and only the words around it are proved;
 *   - the approval card of an agent's request, over the payload the pod files
 *     and the rows it builds from it (`share-view-as-filed.json`, pinned by
 *     `changes.html-page.test.ts`): what the reviewer decides on must be on it.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/proposal",
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("../../../(admin)/components/side-nav-role", () => ({
  useConsoleRole: () => "admin",
}));
vi.mock("../../../../lib/trpc", async () => {
  const mock = await import("../../__shots__/mock-trpc");
  return {
    trpc: new Proxy(mock.trpc as object, {
      get: (t, key) =>
        key === "useQueries" ? () => [] : (Reflect.get(t, key) as unknown),
    }),
  };
});

import { DEFAULT_PRESENCE_SENSITIVITY } from "@synap-core/types/presence";
import { ConsoleLocaleProvider } from "../../../../lib/i18n/locale-provider";
import { ProposalReview } from "../../../proposal/[id]/ProposalReview";
import { reads } from "../../__shots__/mock-trpc";
import { renderShot } from "../../__shots__/shot-harness";
import { SharedPage } from "../../shared-page/shared-page";

import filed from "../../../../../../packages/api/src/routers/proposals/__fixtures__/share-view-as-filed.json";

const pageIn = (locale: "en" | "fr") => {
  const drawn = join(
    process.env.SHOTS_OUT ?? "",
    `shared-copy.${locale}.source.html`
  );
  return process.env.SHOTS_OUT && existsSync(drawn)
    ? readFileSync(drawn, "utf8")
    : "<!doctype html><p>stand-in</p>";
};

describe("a copy of a view, as its reader opens it: shots", () => {
  for (const { state, locale, width, shows } of [
    {
      state: "desktop",
      locale: "en" as const,
      width: 1100,
      shows: ["Open deals", "Shared with you by Ada", "Rows: 3."],
    },
    {
      state: "phone-fr",
      locale: "fr" as const,
      width: 390,
      shows: ["Open deals", "Partagée avec vous par Ada", "Lignes : 3."],
    },
  ])
    it(`draws ${state}`, async () => {
      await renderShot({
        screen: "shared-copy",
        state,
        width,
        height: 720,
        locale,
        reads: reads().ok("shares.openPage", {
          title: "Open deals",
          page: pageIn(locale),
          sharedBy: "Ada",
          sharedAt: new Date("2026-12-29T10:00:00Z"),
          copy: { rows: 3, more: false },
        }),
        element: <SharedPage shareId="s-1" />,
        shows,
      });
    });
});

const { data, review } = filed;
const request = {
  ...filed,
  workspaceId: null,
  status: "pending",
  targetName: null,
  agentUserId: "55555555-5555-4555-8555-555555555555",
  // What the gate writes for any agent's share: no rule can approve it.
  governanceReason: "ADMIN",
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
      shows: [
        "Send a copy of",
        "zoe@example.com",
        "Open deals",
        "Columns sent",
        "Company",
      ],
    });
    expect(html).not.toContain("Always approve…");
    // Why it waits, in the badge and under the buttons: a share, no setting.
    expect(html).toContain("Sends it outside");
    expect(html).toContain(
      "This sends something outside, so it waits for you."
    );
    expect(html).not.toContain("Pod setting");
    expect(html).not.toContain("how your pod is run");
    // The raw payload is not on the card.
    expect(html).not.toContain("share_view");
    expect(html).not.toContain(data.resourceId);
  });
});
