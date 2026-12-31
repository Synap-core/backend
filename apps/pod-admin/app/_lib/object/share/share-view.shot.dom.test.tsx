// @vitest-environment jsdom
/**
 * Sharing a view, drawn for the screenshot harness (the readme in
 * `app/_lib/__shots__`), each screen from its real component. Fixture names only.
 *
 *   - the Share panel (`ShareSections`) in the state the hook hands it for each
 *     answer of the pod; what the hook does with them is
 *     `person-section.dom.test.tsx`'s;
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
import type { PersonShare } from "./person-section";
import type { ViewCopyHolder, ViewStanding } from "./person-share-model";
import { ShareSections, type ShareState } from "./share-menu";

import filed from "../../../../../../packages/api/src/routers/proposals/__fixtures__/share-view-as-filed.json";

const COPY = {
  rows: 42,
  more: false,
  columns: [
    { key: "title", label: "Title", core: "title" as const },
    { key: "stage", label: "Stage", core: null },
    { key: "budget", label: "Budget", core: null },
    { key: "due", label: "Due", core: null },
  ],
  leftOut: ["Company"],
};
const HOLDERS: ViewCopyHolder[] = [
  {
    shareId: "s1",
    email: "ana@example.com",
    name: "Ana Example",
    status: "joined",
    sharedAt: new Date("2026-12-28T10:00:00Z"),
  },
  {
    shareId: "s2",
    email: "leo@example.com",
    name: null,
    status: "invited",
    sharedAt: new Date("2026-12-29T10:00:00Z"),
  },
];

const nothing = () => undefined;
function person(over: Partial<PersonShare>): PersonShare {
  return {
    copies: { state: "read", data: { people: HOLDERS, truncated: false } },
    email: "",
    invalid: false,
    standing: { state: "none" },
    hasNextMove: false,
    pending: null,
    failure: null,
    outcome: null,
    copyFailed: false,
    stopping: null,
    onOpen: nothing,
    onRetry: nothing,
    onEmail: nothing,
    onSubmit: nothing,
    onAdd: nothing,
    onAskStop: nothing,
    onStop: nothing,
    onCopyResult: nothing,
    ...over,
  };
}
const asked = (email: string, standing: ViewStanding, hasNextMove = true) =>
  person({ email, standing: { state: "read", standing }, hasNextMove });

const draw = (
  state: string,
  share: PersonShare,
  shows: string[],
  over: { locale?: "en" | "fr"; width?: number; height?: number } = {}
) => {
  const all: ShareState = {
    said: "",
    copyFailed: false,
    onCopyResult: nothing,
    download: null,
    publicCopy: null,
    people: null,
    sending: null,
    person: share,
  };
  return renderShot({
    screen: "share-view",
    state,
    width: over.width ?? 400,
    height: over.height ?? 640,
    locale: over.locale,
    reads: reads(),
    element: (
      <div className={over.width ? "w-full p-4" : "w-80 p-4"}>
        <ShareSections
          link="https://example.com/open/view/v1"
          audience="page"
          share={all}
        />
      </div>
    ),
    shows,
  });
};

describe("Share on a view: shots", () => {
  it("at rest: one field, and who has a copy", async () => {
    await draw("rest", person({}), ["Ana Example", "Have a copy"]);
  });

  it("an outsider: what the copy holds, then the button", async () => {
    await draw(
      "outsider",
      asked("zoe@example.com", { mode: "copy", here: false, copy: COPY }),
      ["is not on your team here", "Rows: 42.", "Send a copy"]
    );
  });

  it("a teammate who can open it: live, and the link to send", async () => {
    await draw(
      "teammate",
      asked(
        "max@example.com",
        { mode: "live", rows: { seen: 38, of: 42, more: false } },
        false
      ),
      ["they see the live view", "38 of the 42 rows"]
    );
  });

  const notInSpace = asked("max@example.com", {
    mode: "live_blocked",
    copy: COPY,
    space: { id: "w1", name: "Sales" },
    add: { userId: "u1" },
    admins: [],
  });

  it("a teammate who can't: the whole space, or the smaller choice", async () => {
    await draw(
      "teammate-not-in-space",
      notInSpace,
      ["the Viewer role in Sales", "Add to Sales as Viewer", "Send a copy"],
      { height: 1000 }
    );
  });

  it("the same in French", async () => {
    await draw(
      "teammate-not-in-space-fr",
      notInSpace,
      ["le rôle Lecteur dans Sales", "Envoyer une copie"],
      { locale: "fr", height: 1000 }
    );
  });

  it("the same on a phone", async () => {
    await draw("teammate-not-in-space-phone", notInSpace, ["Send a copy"], {
      width: 360,
      height: 1000,
    });
  });

  it("sent: what went, and the invite link", async () => {
    await draw(
      "sent",
      person({
        copies: {
          state: "read",
          data: {
            people: [
              {
                shareId: "s3",
                email: "zoe@example.com",
                name: null,
                status: "invited",
                sharedAt: new Date("2026-12-30T10:00:00Z"),
              },
              ...HOLDERS,
            ],
            truncated: false,
          },
        },
        outcome: {
          words: "Invitation sent to zoe@example.com. The copy holds 42 rows.",
          link: "https://example.com/invite/fixture",
        },
      }),
      ["The copy holds 42 rows.", "Copy invite link"],
      { height: 720 }
    );
  });
});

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
