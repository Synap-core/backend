// @vitest-environment jsdom
/**
 * Share on a view, drawn for the screenshot harness (the readme in
 * `app/_lib/__shots__`): the REAL `ShareSections`, in the state the hook hands
 * it for each answer of the pod. What the hook does with those answers is
 * `person-section.dom.test.tsx`'s. Fixture names only.
 */
import { describe, it, vi } from "vitest";

vi.mock("../../../../lib/trpc", async () => {
  const mock = await import("../../__shots__/mock-trpc");
  return { trpc: mock.trpc };
});

import { reads } from "../../__shots__/mock-trpc";
import { renderShot } from "../../__shots__/shot-harness";
import type { PersonShare } from "./person-section";
import type { ViewCopyHolder, ViewStanding } from "./person-share-model";
import { ShareSections, type ShareState } from "./share-menu";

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
  over: { locale?: "en" | "fr"; width?: number } = {}
) => {
  const all: ShareState = {
    said: "",
    copyFailed: false,
    onCopyResult: nothing,
    download: null,
    publicCopy: null,
    people: null,
    person: share,
  };
  return renderShot({
    screen: "share-view",
    state,
    width: over.width ?? 400,
    height: 640,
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
    await draw("teammate-not-in-space", notInSpace, [
      "the Viewer role in Sales",
      "Add to Sales as Viewer",
      "Send a copy",
    ]);
  });

  it("the same in French", async () => {
    await draw(
      "teammate-not-in-space-fr",
      notInSpace,
      ["le rôle Lecteur dans Sales", "Envoyer une copie"],
      { locale: "fr" }
    );
  });

  it("the same on a phone", async () => {
    await draw("teammate-not-in-space-phone", notInSpace, ["Send a copy"], {
      width: 360,
    });
  });

  it("sent: what went, and the invite link", async () => {
    await draw(
      "sent",
      person({
        outcome: {
          words: "Invitation sent to zoe@example.com. The copy holds 42 rows.",
          link: "https://example.com/invite/fixture",
        },
      }),
      ["The copy holds 42 rows.", "Copy invite link"]
    );
  });
});
